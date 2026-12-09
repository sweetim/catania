import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { match } from "ts-pattern";

export type EncodeGifOptions = {
  readonly inputPath: string;
  readonly outputPath: string;
  readonly framesPerSecond?: number;
  readonly inputFramesPerSecond?: number;
  readonly maximumWidth?: number;
  readonly maximumColors?: number;
  readonly ditherMethod?: string;
  readonly loopCount?: number;
  readonly ffmpegPath?: string;
  readonly ffprobePath?: string;
};

export type TrimGifOptions = {
  readonly inputPath: string;
  readonly outputPath: string;
  readonly startSeconds?: number;
  readonly durationSeconds?: number;
  readonly framesPerSecond?: number;
  readonly maximumWidth?: number;
  readonly maximumColors?: number;
  readonly ditherMethod?: string;
  readonly loopCount?: number;
  readonly ffmpegPath?: string;
  readonly ffprobePath?: string;
};

export type ExtractKeyframesOptions = {
  readonly inputPath: string;
  readonly outputDirectory: string;
  readonly count?: number;
  readonly prefix?: string;
  readonly ffmpegPath?: string;
  readonly ffprobePath?: string;
};

export type GifMetadata = {
  readonly filePath: string;
  readonly width: number;
  readonly height: number;
  readonly frameCount: number;
  readonly durationSeconds: number;
  readonly fileSizeBytes: number;
};

type ResolvedInputSource =
  | { readonly kind: "concatManifest"; readonly manifestPath: string }
  | {
      readonly kind: "imageDirectory";
      readonly directoryPath: string;
      readonly imagePaths: readonly string[];
    }
  | { readonly kind: "imagePattern"; readonly pattern: string };

type ParsedCommandLine =
  | { readonly kind: "help" }
  | {
      readonly kind: "encode";
      readonly options: EncodeGifOptions;
    }
  | {
      readonly kind: "trim";
      readonly options: TrimGifOptions;
    }
  | {
      readonly kind: "inspect";
      readonly inputPath: string;
      readonly extractKeyframesDirectory?: string;
      readonly keyframeCount?: number;
    };

type FfprobeJson = {
  readonly streams?: ReadonlyArray<{
    readonly width?: number;
    readonly height?: number;
    readonly nb_read_frames?: string;
  }>;
  readonly format?: {
    readonly duration?: string;
  };
};

const SUPPORTED_IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

function resolveExecutable(explicitPath: string | undefined, binaryName: string, fallbackPath: string): string {
  if (explicitPath !== undefined && explicitPath.length > 0) {
    return explicitPath;
  }
  const probe = spawnSync("which", [binaryName], { encoding: "utf8" });
  if (probe.status === 0) {
    const resolved = probe.stdout.trim().split("\n")[0];
    if (resolved !== undefined && resolved.length > 0) {
      return resolved;
    }
  }
  if (existsSync(fallbackPath)) {
    return fallbackPath;
  }
  throw new Error(`Could not find ${binaryName} executable in PATH or at ${fallbackPath}`);
}

function runSubprocess(executable: string, argumentsList: readonly string[]): string {
  const result = spawnSync(executable, [...argumentsList], { encoding: "utf8" });
  if (result.error !== undefined) {
    throw new Error(`Failed to execute ${executable}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const standardError = result.stderr.trim();
    throw new Error(
      `${executable} exited with status ${result.status ?? "unknown"}: ${standardError.length > 0 ? standardError : result.stdout}`,
    );
  }
  return result.stdout;
}

function buildPaletteFilterChain(options: {
  readonly framesPerSecond: number;
  readonly maximumWidth: number;
  readonly maximumColors: number;
  readonly ditherMethod: string;
}): string {
  return [
    `fps=${options.framesPerSecond}`,
    `scale='min(${options.maximumWidth},iw)':-1:flags=lanczos`,
    "split[frames][paletteSource]",
    `[paletteSource]palettegen=max_colors=${options.maximumColors}:stats_mode=diff[palette]`,
    `[frames][palette]paletteuse=dither=${options.ditherMethod}`,
  ].join(",");
}

function resolveInputSource(inputPath: string): ResolvedInputSource {
  const resolvedPath = path.resolve(inputPath);
  if (inputPath.includes("%")) {
    return { kind: "imagePattern", pattern: inputPath };
  }
  if (!existsSync(resolvedPath)) {
    throw new Error(`Input path does not exist: ${resolvedPath}`);
  }

  const fileStatus = statSync(resolvedPath);
  if (!fileStatus.isDirectory()) {
    if (resolvedPath.endsWith(".txt")) {
      return { kind: "concatManifest", manifestPath: resolvedPath };
    }
    throw new Error(
      `Unsupported file input "${resolvedPath}". Pass an ffconcat .txt manifest, an image directory, or an image pattern (e.g. frame-%03d.png).`,
    );
  }

  const defaultManifestPath = path.join(resolvedPath, "frames.txt");
  if (existsSync(defaultManifestPath)) {
    return { kind: "concatManifest", manifestPath: defaultManifestPath };
  }

  const imageEntries = readdirSync(resolvedPath)
    .filter((entry) => SUPPORTED_IMAGE_EXTENSIONS.has(path.extname(entry).toLowerCase()))
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }))
    .map((entry) => path.join(resolvedPath, entry));

  if (imageEntries.length === 0) {
    throw new Error(`No supported frame images or frames.txt found in directory: ${resolvedPath}`);
  }

  return {
    kind: "imageDirectory",
    directoryPath: resolvedPath,
    imagePaths: imageEntries,
  };
}

function escapeConcatFilePath(filePath: string): string {
  return filePath.replace(/'/g, "'\\''");
}

function buildFixedRateManifest(imagePaths: readonly string[], inputFramesPerSecond: number): string {
  const frameDurationSeconds = (1 / inputFramesPerSecond).toFixed(6);
  const lines = ["ffconcat version 1.0"];
  for (const imagePath of imagePaths) {
    lines.push(`file '${escapeConcatFilePath(imagePath)}'`);
    lines.push(`duration ${frameDurationSeconds}`);
  }
  const finalImagePath = imagePaths[imagePaths.length - 1];
  if (finalImagePath !== undefined) {
    // FFmpeg concat demuxer requires repeating the final entry so its duration is respected.
    lines.push(`file '${escapeConcatFilePath(finalImagePath)}'`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Inspects a GIF file using ffprobe and returns pixel dimensions, frame count, duration, and byte size.
 */
export async function inspectGif(inputPath: string, ffprobePath?: string): Promise<GifMetadata> {
  const resolvedInputPath = path.resolve(inputPath);
  if (!existsSync(resolvedInputPath)) {
    throw new Error(`GIF file does not exist: ${resolvedInputPath}`);
  }
  const resolvedFfprobe = resolveExecutable(ffprobePath, "ffprobe", "/usr/bin/ffprobe");
  const rawJson = runSubprocess(resolvedFfprobe, [
    "-v",
    "error",
    "-count_frames",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=width,height,nb_read_frames",
    "-show_entries",
    "format=duration",
    "-of",
    "json",
    resolvedInputPath,
  ]);
  const parsed = JSON.parse(rawJson) as FfprobeJson;
  const primaryStream = parsed.streams?.[0];
  const width = primaryStream?.width ?? 0;
  const height = primaryStream?.height ?? 0;
  const frameCount = Number(primaryStream?.nb_read_frames ?? 0);
  const durationSeconds = Number(parsed.format?.duration ?? 0);
  const fileSizeBytes = statSync(resolvedInputPath).size;

  return {
    filePath: resolvedInputPath,
    width,
    height,
    frameCount,
    durationSeconds,
    fileSizeBytes,
  };
}

/**
 * Encodes an ffconcat manifest, a sorted image directory, or a frame filename pattern into a looping GIF
 * using FFmpeg's two-stage palettegen/paletteuse pipeline.
 */
export async function encodeGifFromFrames(options: EncodeGifOptions): Promise<GifMetadata> {
  const ffmpeg = resolveExecutable(options.ffmpegPath, "ffmpeg", "/usr/bin/ffmpeg");
  const framesPerSecond = options.framesPerSecond ?? 15;
  const inputFramesPerSecond = options.inputFramesPerSecond ?? framesPerSecond;
  const maximumWidth = options.maximumWidth ?? 720;
  const maximumColors = options.maximumColors ?? 256;
  const ditherMethod = options.ditherMethod ?? "sierra2_4a";
  const loopCount = options.loopCount ?? 0;

  const resolvedOutputPath = path.resolve(options.outputPath);
  mkdirSync(path.dirname(resolvedOutputPath), { recursive: true });

  const resolvedInput = resolveInputSource(options.inputPath);
  let temporaryManifestPath: string | undefined;

  try {
    const inputArguments: string[] = match(resolvedInput)
      .with({ kind: "concatManifest" }, ({ manifestPath }) => [
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        manifestPath,
      ])
      .with({ kind: "imageDirectory" }, ({ imagePaths }) => {
        const manifestDirectory = path.dirname(resolvedOutputPath);
        temporaryManifestPath = path.join(
          manifestDirectory,
          `.encode-gif-${process.pid}-${Date.now()}.ffconcat.txt`,
        );
        writeFileSync(
          temporaryManifestPath,
          buildFixedRateManifest(imagePaths, inputFramesPerSecond),
          "utf8",
        );
        return ["-f", "concat", "-safe", "0", "-i", temporaryManifestPath];
      })
      .with({ kind: "imagePattern" }, ({ pattern }) => [
        "-framerate",
        String(inputFramesPerSecond),
        "-i",
        pattern,
      ])
      .exhaustive();

    const filterChain = buildPaletteFilterChain({
      framesPerSecond,
      maximumWidth,
      maximumColors,
      ditherMethod,
    });

    runSubprocess(ffmpeg, [
      "-y",
      ...inputArguments,
      "-vf",
      filterChain,
      "-loop",
      String(loopCount),
      resolvedOutputPath,
    ]);
  } finally {
    if (temporaryManifestPath !== undefined && existsSync(temporaryManifestPath)) {
      rmSync(temporaryManifestPath, { force: true });
    }
  }

  return inspectGif(resolvedOutputPath, options.ffprobePath);
}

/**
 * Trims and optionally rescales or retimes an existing GIF while regenerating an optimal palette.
 * Safe when inputPath and outputPath refer to the same file.
 */
export async function trimGif(options: TrimGifOptions): Promise<GifMetadata> {
  const ffmpeg = resolveExecutable(options.ffmpegPath, "ffmpeg", "/usr/bin/ffmpeg");
  const resolvedInputPath = path.resolve(options.inputPath);
  const resolvedOutputPath = path.resolve(options.outputPath);

  if (!existsSync(resolvedInputPath)) {
    throw new Error(`Input GIF does not exist: ${resolvedInputPath}`);
  }

  mkdirSync(path.dirname(resolvedOutputPath), { recursive: true });

  const sourceMetadata = await inspectGif(resolvedInputPath, options.ffprobePath);
  const framesPerSecond = options.framesPerSecond ?? 15;
  const maximumWidth = options.maximumWidth ?? Math.max(sourceMetadata.width, 1);
  const maximumColors = options.maximumColors ?? 256;
  const ditherMethod = options.ditherMethod ?? "sierra2_4a";
  const loopCount = options.loopCount ?? 0;

  const isInPlaceEdit = resolvedInputPath === resolvedOutputPath;
  const writeTargetPath = isInPlaceEdit
    ? path.join(
        path.dirname(resolvedOutputPath),
        `${path.basename(resolvedOutputPath)}.temporary-${process.pid}-${Date.now()}.gif`,
      )
    : resolvedOutputPath;

  const seekArguments: string[] = [];
  if (options.startSeconds !== undefined) {
    seekArguments.push("-ss", String(options.startSeconds));
  }
  if (options.durationSeconds !== undefined) {
    seekArguments.push("-t", String(options.durationSeconds));
  }

  const filterChain = buildPaletteFilterChain({
    framesPerSecond,
    maximumWidth,
    maximumColors,
    ditherMethod,
  });

  try {
    runSubprocess(ffmpeg, [
      "-y",
      ...seekArguments,
      "-i",
      resolvedInputPath,
      "-vf",
      filterChain,
      "-loop",
      String(loopCount),
      writeTargetPath,
    ]);

    if (isInPlaceEdit) {
      renameSync(writeTargetPath, resolvedOutputPath);
    }
  } finally {
    if (isInPlaceEdit && existsSync(writeTargetPath)) {
      rmSync(writeTargetPath, { force: true });
    }
  }

  return inspectGif(resolvedOutputPath, options.ffprobePath);
}

/**
 * Extracts evenly spaced PNG keyframes from a GIF for visual verification (start, peak, loop return).
 */
export async function extractGifKeyframes(
  options: ExtractKeyframesOptions,
): Promise<readonly string[]> {
  const ffmpeg = resolveExecutable(options.ffmpegPath, "ffmpeg", "/usr/bin/ffmpeg");
  const resolvedInputPath = path.resolve(options.inputPath);
  const resolvedOutputDirectory = path.resolve(options.outputDirectory);
  const metadata = await inspectGif(resolvedInputPath, options.ffprobePath);

  if (metadata.frameCount <= 0) {
    throw new Error(`GIF contains zero readable frames: ${resolvedInputPath}`);
  }

  mkdirSync(resolvedOutputDirectory, { recursive: true });
  const requestedCount = Math.max(1, Math.min(options.count ?? 4, metadata.frameCount));
  const prefix = options.prefix ?? "keyframe";

  const frameIndices: number[] = [];
  for (let slotIndex = 0; slotIndex < requestedCount; slotIndex += 1) {
    const rawIndex =
      requestedCount === 1
        ? 0
        : Math.round((slotIndex * (metadata.frameCount - 1)) / (requestedCount - 1));
    if (!frameIndices.includes(rawIndex)) {
      frameIndices.push(rawIndex);
    }
  }

  const extractedPaths: string[] = [];
  for (const frameIndex of frameIndices) {
    const paddedFrame = String(frameIndex).padStart(4, "0");
    const outputFilePath = path.join(resolvedOutputDirectory, `${prefix}-frame-${paddedFrame}.png`);
    runSubprocess(ffmpeg, [
      "-y",
      "-i",
      resolvedInputPath,
      "-vf",
      `select=eq(n\\,${frameIndex})`,
      "-vframes",
      "1",
      outputFilePath,
    ]);
    extractedPaths.push(outputFilePath);
  }

  return extractedPaths;
}

function readFlagValue(argumentsList: readonly string[], index: number, flagName: string): string {
  const nextValue = argumentsList[index + 1];
  if (nextValue === undefined || nextValue.startsWith("--")) {
    throw new Error(`Missing value after ${flagName}`);
  }
  return nextValue;
}

function parseOptionalNumber(rawValue: string, flagName: string): number {
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Expected numeric value for ${flagName}, received "${rawValue}"`);
  }
  return parsed;
}

function parseCommandLine(argumentsList: readonly string[]): ParsedCommandLine {
  const firstArgument = argumentsList[0];
  if (firstArgument === undefined || firstArgument === "--help" || firstArgument === "-h") {
    return { kind: "help" };
  }

  const remaining = argumentsList.slice(1);
  if (remaining.includes("--help") || remaining.includes("-h")) {
    return { kind: "help" };
  }

  let inputPath: string | undefined;
  let outputPath: string | undefined;
  let framesPerSecond: number | undefined;
  let inputFramesPerSecond: number | undefined;
  let maximumWidth: number | undefined;
  let maximumColors: number | undefined;
  let ditherMethod: string | undefined;
  let loopCount: number | undefined;
  let startSeconds: number | undefined;
  let durationSeconds: number | undefined;
  let extractKeyframesDirectory: string | undefined;
  let keyframeCount: number | undefined;

  for (let index = 0; index < remaining.length; index += 1) {
    const flag = remaining[index];
    if (flag === undefined) {
      continue;
    }
    const consumedValue = match(flag)
      .with("--input", () => {
        inputPath = readFlagValue(remaining, index, flag);
        return true;
      })
      .with("--output", () => {
        outputPath = readFlagValue(remaining, index, flag);
        return true;
      })
      .with("--fps", "--frames-per-second", () => {
        framesPerSecond = parseOptionalNumber(readFlagValue(remaining, index, flag), flag);
        return true;
      })
      .with("--input-fps", "--input-frames-per-second", () => {
        inputFramesPerSecond = parseOptionalNumber(readFlagValue(remaining, index, flag), flag);
        return true;
      })
      .with("--max-width", "--maximum-width", () => {
        maximumWidth = parseOptionalNumber(readFlagValue(remaining, index, flag), flag);
        return true;
      })
      .with("--colors", "--maximum-colors", () => {
        maximumColors = parseOptionalNumber(readFlagValue(remaining, index, flag), flag);
        return true;
      })
      .with("--dither", () => {
        ditherMethod = readFlagValue(remaining, index, flag);
        return true;
      })
      .with("--loop", () => {
        loopCount = parseOptionalNumber(readFlagValue(remaining, index, flag), flag);
        return true;
      })
      .with("--start", () => {
        startSeconds = parseOptionalNumber(readFlagValue(remaining, index, flag), flag);
        return true;
      })
      .with("--duration", () => {
        durationSeconds = parseOptionalNumber(readFlagValue(remaining, index, flag), flag);
        return true;
      })
      .with("--extract-keyframes", () => {
        extractKeyframesDirectory = readFlagValue(remaining, index, flag);
        return true;
      })
      .with("--count", () => {
        keyframeCount = parseOptionalNumber(readFlagValue(remaining, index, flag), flag);
        return true;
      })
      .otherwise(() => {
        throw new Error(`Unknown flag "${flag}". Run with --help to see supported options.`);
      });

    if (consumedValue) {
      index += 1;
    }
  }

  return match(firstArgument)
    .with("encode", () => {
      if (inputPath === undefined || outputPath === undefined) {
        throw new Error(`"encode" requires both --input and --output`);
      }
      return {
        kind: "encode" as const,
        options: {
          inputPath,
          outputPath,
          framesPerSecond,
          inputFramesPerSecond,
          maximumWidth,
          maximumColors,
          ditherMethod,
          loopCount,
        },
      };
    })
    .with("trim", () => {
      if (inputPath === undefined || outputPath === undefined) {
        throw new Error(`"trim" requires both --input and --output`);
      }
      return {
        kind: "trim" as const,
        options: {
          inputPath,
          outputPath,
          startSeconds,
          durationSeconds,
          framesPerSecond,
          maximumWidth,
          maximumColors,
          ditherMethod,
          loopCount,
        },
      };
    })
    .with("inspect", () => {
      if (inputPath === undefined) {
        throw new Error(`"inspect" requires --input`);
      }
      return {
        kind: "inspect" as const,
        inputPath,
        extractKeyframesDirectory,
        keyframeCount,
      };
    })
    .otherwise(() => {
      throw new Error(`Unknown command "${firstArgument}". Expected encode, trim, or inspect.`);
    });
}

function formatHelpText(): string {
  return [
    "Usage:",
    "  encode-gif.ts encode --input <frames.txt|dir|pattern> --output <out.gif> [--fps 15] [--input-fps 20] [--max-width 720] [--colors 256] [--dither sierra2_4a] [--loop 0]",
    "  encode-gif.ts trim   --input <in.gif> --output <out.gif> [--start 0.5] [--duration 3.0] [--fps 15] [--max-width 720] [--loop 0]",
    "  encode-gif.ts inspect --input <in.gif> [--extract-keyframes <dir> --count 4]",
  ].join("\n");
}

function formatKilobytes(byteCount: number): string {
  return `${(byteCount / 1024).toFixed(1)} KB`;
}

async function runCommandLine(): Promise<void> {
  const parsed = parseCommandLine(process.argv.slice(2));
  await match(parsed)
    .with({ kind: "help" }, async () => {
      console.log(formatHelpText());
    })
    .with({ kind: "encode" }, async ({ options }) => {
      const metadata = await encodeGifFromFrames(options);
      console.log(
        JSON.stringify(
          {
            ...metadata,
            fileSizeReadable: formatKilobytes(metadata.fileSizeBytes),
          },
          null,
          2,
        ),
      );
    })
    .with({ kind: "trim" }, async ({ options }) => {
      const metadata = await trimGif(options);
      console.log(
        JSON.stringify(
          {
            ...metadata,
            fileSizeReadable: formatKilobytes(metadata.fileSizeBytes),
          },
          null,
          2,
        ),
      );
    })
    .with({ kind: "inspect" }, async ({ inputPath, extractKeyframesDirectory, keyframeCount }) => {
      const metadata = await inspectGif(inputPath);
      const extractedKeyframes =
        extractKeyframesDirectory !== undefined
          ? await extractGifKeyframes({
              inputPath,
              outputDirectory: extractKeyframesDirectory,
              count: keyframeCount,
            })
          : undefined;
      console.log(
        JSON.stringify(
          {
            ...metadata,
            fileSizeReadable: formatKilobytes(metadata.fileSizeBytes),
            extractedKeyframes,
          },
          null,
          2,
        ),
      );
    })
    .exhaustive();
}

if (import.meta.main) {
  runCommandLine().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`encode-gif error: ${message}`);
    process.exitCode = 1;
  });
}
