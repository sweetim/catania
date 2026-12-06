import { chromium, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  encodeGifFromFrames,
  trimGif,
  type GifMetadata,
} from "./encode-gif.ts";

export type ScreencastRecorderOptions = {
  readonly outputGifPath: string;
  readonly framesPerSecond?: number;
  readonly maximumWidth?: number;
  readonly maximumCaptureWidth?: number;
  readonly maximumCaptureHeight?: number;
  readonly jpegQuality?: number;
  readonly startTrimSeconds?: number;
  readonly durationTrimSeconds?: number;
  readonly keepFramesDirectory?: boolean;
  readonly framesDirectory?: string;
  readonly ffmpegPath?: string;
  readonly ffprobePath?: string;
};

export type ScreencastRecorderResult = {
  readonly gifMetadata: GifMetadata;
  readonly capturedFrameCount: number;
  readonly manifestPath: string;
  readonly framesDirectory: string;
};

export type ScreencastRecorder = {
  readonly framesDirectory: string;
  readonly getCapturedFrameCount: () => number;
  readonly stop: () => Promise<ScreencastRecorderResult>;
};

export type DeterministicGifOptions = {
  readonly page: Page;
  readonly targetLocator: Locator;
  readonly outputGifPath: string;
  readonly durationMilliseconds: number;
  readonly framesPerSecond?: number;
  readonly maximumWidth?: number;
  readonly renderFunctionName?: string;
  readonly keepFramesDirectory?: boolean;
  readonly framesDirectory?: string;
  readonly ffmpegPath?: string;
  readonly ffprobePath?: string;
};

export type DeterministicGifResult = {
  readonly gifMetadata: GifMetadata;
  readonly capturedFrameCount: number;
  readonly framesDirectory: string;
};

type CapturedScreencastFrame = {
  readonly filePath: string;
  readonly timestampSeconds: number;
};

const CHROMIUM_FALLBACK_CANDIDATES = [
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
] as const;

/**
 * Resolves a Chromium executable path, preferring an explicit environment override or Playwright's
 * installed browser and falling back to common system Chromium binaries when ms-playwright is absent.
 */
export function resolveChromiumExecutablePath(): string | undefined {
  const overridePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (overridePath !== undefined && overridePath.length > 0 && existsSync(overridePath)) {
    return overridePath;
  }

  try {
    const playwrightExecutable = chromium.executablePath();
    if (playwrightExecutable.length > 0 && existsSync(playwrightExecutable)) {
      return playwrightExecutable;
    }
  } catch {
    // Ignore Playwright resolution failure when browser binaries were not downloaded.
  }

  for (const candidatePath of CHROMIUM_FALLBACK_CANDIDATES) {
    if (existsSync(candidatePath)) {
      return candidatePath;
    }
  }

  return undefined;
}

function escapeConcatFilePath(filePath: string): string {
  return filePath.replace(/'/g, "'\\''");
}

function buildScreencastManifest(
  capturedFrames: readonly CapturedScreencastFrame[],
  fallbackIntervalSeconds: number,
): string {
  const lines = ["ffconcat version 1.0"];
  for (let index = 0; index < capturedFrames.length; index += 1) {
    const currentFrame = capturedFrames[index];
    if (currentFrame === undefined) {
      continue;
    }
    const nextFrame = capturedFrames[index + 1];
    const intervalSeconds =
      nextFrame !== undefined
        ? Math.max(0.01, nextFrame.timestampSeconds - currentFrame.timestampSeconds)
        : fallbackIntervalSeconds;
    lines.push(`file '${escapeConcatFilePath(currentFrame.filePath)}'`);
    lines.push(`duration ${intervalSeconds.toFixed(6)}`);
  }

  const finalFrame = capturedFrames[capturedFrames.length - 1];
  if (finalFrame !== undefined) {
    // FFmpeg concat demuxer requires repeating the final entry so its duration is respected.
    lines.push(`file '${escapeConcatFilePath(finalFrame.filePath)}'`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Starts a Chrome DevTools Protocol screencast session on a Playwright page and encodes captured
 * real-time frames into a timing-accurate animated GIF when stopped.
 */
export async function startScreencastRecorder(
  context: BrowserContext,
  page: Page,
  options: ScreencastRecorderOptions,
): Promise<ScreencastRecorder> {
  const framesPerSecond = options.framesPerSecond ?? 15;
  const maximumWidth = options.maximumWidth ?? 720;
  const maximumCaptureWidth = options.maximumCaptureWidth ?? 800;
  const maximumCaptureHeight = options.maximumCaptureHeight ?? 600;
  const jpegQuality = options.jpegQuality ?? 94;

  const explicitFramesDirectory = options.framesDirectory;
  const createdTemporaryDirectory = explicitFramesDirectory === undefined;
  const framesDirectory =
    explicitFramesDirectory !== undefined
      ? path.resolve(explicitFramesDirectory)
      : mkdtempSync(path.join(os.tmpdir(), "pr-review-screencast-"));
  mkdirSync(framesDirectory, { recursive: true });

  const shouldCleanupFrames =
    options.keepFramesDirectory !== undefined
      ? !options.keepFramesDirectory
      : createdTemporaryDirectory;

  const chromeDevToolsSession = await context.newCDPSession(page);
  const capturedFrames: CapturedScreencastFrame[] = [];
  let isStopped = false;

  chromeDevToolsSession.on("Page.screencastFrame", (event) => {
    if (isStopped) {
      return;
    }
    const frameIndex = capturedFrames.length;
    const frameFilePath = path.join(
      framesDirectory,
      `frame-${String(frameIndex).padStart(4, "0")}.jpg`,
    );
    writeFileSync(frameFilePath, Buffer.from(event.data, "base64"));
    const timestampSeconds =
      typeof event.metadata.timestamp === "number"
        ? event.metadata.timestamp
        : Date.now() / 1000;
    capturedFrames.push({ filePath: frameFilePath, timestampSeconds });

    chromeDevToolsSession
      .send("Page.screencastFrameAck", { sessionId: event.sessionId })
      .catch(() => {
        // Ignore acknowledgment failures if the session closed during teardown.
      });
  });

  await chromeDevToolsSession.send("Page.startScreencast", {
    format: "jpeg",
    quality: jpegQuality,
    maxWidth: maximumCaptureWidth,
    maxHeight: maximumCaptureHeight,
    everyNthFrame: 1,
  });

  const stop = async (): Promise<ScreencastRecorderResult> => {
    if (isStopped) {
      throw new Error("Screencast recorder has already been stopped.");
    }
    isStopped = true;

    try {
      await chromeDevToolsSession.send("Page.stopScreencast").catch(() => undefined);
      await chromeDevToolsSession.detach().catch(() => undefined);

      if (capturedFrames.length === 0) {
        throw new Error(
          "Screencast captured 0 frames. Ensure the page paints visual changes while recording.",
        );
      }

      const manifestPath = path.join(framesDirectory, "frames.txt");
      const fallbackIntervalSeconds = 1 / framesPerSecond;
      writeFileSync(
        manifestPath,
        buildScreencastManifest(capturedFrames, fallbackIntervalSeconds),
        "utf8",
      );

      let gifMetadata = await encodeGifFromFrames({
        inputPath: manifestPath,
        outputPath: options.outputGifPath,
        framesPerSecond,
        maximumWidth,
        ffmpegPath: options.ffmpegPath,
        ffprobePath: options.ffprobePath,
      });

      if (options.startTrimSeconds !== undefined || options.durationTrimSeconds !== undefined) {
        gifMetadata = await trimGif({
          inputPath: options.outputGifPath,
          outputPath: options.outputGifPath,
          startSeconds: options.startTrimSeconds,
          durationSeconds: options.durationTrimSeconds,
          framesPerSecond,
          maximumWidth,
          ffmpegPath: options.ffmpegPath,
          ffprobePath: options.ffprobePath,
        });
      }

      return {
        gifMetadata,
        capturedFrameCount: capturedFrames.length,
        manifestPath,
        framesDirectory,
      };
    } finally {
      if (shouldCleanupFrames && existsSync(framesDirectory)) {
        rmSync(framesDirectory, { recursive: true, force: true });
      }
    }
  };

  return {
    framesDirectory,
    getCapturedFrameCount: () => capturedFrames.length,
    stop,
  };
}

/**
 * Steps a deterministic mockup renderer (`window[renderFunctionName](elapsedMilliseconds)`) frame
 * by frame, captures screenshots of the target locator, and encodes an exact-fps looping GIF.
 */
export async function captureDeterministicGif(
  options: DeterministicGifOptions,
): Promise<DeterministicGifResult> {
  const framesPerSecond = options.framesPerSecond ?? 20;
  const maximumWidth = options.maximumWidth ?? 720;
  const renderFunctionName = options.renderFunctionName ?? "renderFrame";
  const totalFrameCount = Math.max(
    1,
    Math.round((options.durationMilliseconds * framesPerSecond) / 1000),
  );
  const frameStepMilliseconds = 1000 / framesPerSecond;

  const explicitFramesDirectory = options.framesDirectory;
  const createdTemporaryDirectory = explicitFramesDirectory === undefined;
  const framesDirectory =
    explicitFramesDirectory !== undefined
      ? path.resolve(explicitFramesDirectory)
      : mkdtempSync(path.join(os.tmpdir(), "pr-review-deterministic-"));
  mkdirSync(framesDirectory, { recursive: true });

  const shouldCleanupFrames =
    options.keepFramesDirectory !== undefined
      ? !options.keepFramesDirectory
      : createdTemporaryDirectory;

  try {
    for (let frameIndex = 0; frameIndex < totalFrameCount; frameIndex += 1) {
      const elapsedMilliseconds = frameIndex * frameStepMilliseconds;
      await options.page.evaluate(
        ({ functionName, timeMilliseconds }) => {
          const globalRecord = window as unknown as Record<string, unknown>;
          const candidate = globalRecord[functionName];
          if (typeof candidate !== "function") {
            throw new Error(
              `Expected global function window.${functionName}(elapsedMilliseconds) to exist`,
            );
          }
          (candidate as (milliseconds: number) => void)(timeMilliseconds);
        },
        { functionName: renderFunctionName, timeMilliseconds: elapsedMilliseconds },
      );

      const framePath = path.join(
        framesDirectory,
        `frame-${String(frameIndex).padStart(4, "0")}.png`,
      );
      await options.targetLocator.screenshot({ path: framePath });
    }

    const gifMetadata = await encodeGifFromFrames({
      inputPath: framesDirectory,
      outputPath: options.outputGifPath,
      inputFramesPerSecond: framesPerSecond,
      framesPerSecond,
      maximumWidth,
      ffmpegPath: options.ffmpegPath,
      ffprobePath: options.ffprobePath,
    });

    return {
      gifMetadata,
      capturedFrameCount: totalFrameCount,
      framesDirectory,
    };
  } finally {
    if (shouldCleanupFrames && existsSync(framesDirectory)) {
      rmSync(framesDirectory, { recursive: true, force: true });
    }
  }
}
