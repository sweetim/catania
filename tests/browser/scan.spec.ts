import { expect, test } from "./fixtures";

test("home page scans a host's invitation to join its board", async ({ page }) => {
  await page.goto("/");
  const multiplayer = page.getByRole("region", { name: "Cross-device play" });
  await expect(multiplayer.getByRole("link", { name: "Play across devices" })).toBeVisible();
  await multiplayer.getByRole("button", { name: "Scan to join a board" }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Scan to join a board" })).toBeVisible();
  // Chromium here exposes no camera device, so the dialog guides the player to the phone camera instead.
  await expect(dialog.getByRole("alert")).toContainText("phone's camera app");
  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await expect(dialog).toBeHidden();
});

test("closing the QR scanner while video.play is pending does not leak a scan interval", async ({ page }) => {
  await page.addInitScript(() => {
    let activeIntervals = 0;
    let trackStopped = false;
    let resolvePlay: (() => void) | null = null;
    const originalSetInterval = window.setInterval.bind(window);
    const originalClearInterval = window.clearInterval.bind(window);
    const trackedIntervals = new Set<number>();
    window.setInterval = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      const id = originalSetInterval(handler, timeout, ...args);
      if (timeout === 250) {
        trackedIntervals.add(id);
        activeIntervals = trackedIntervals.size;
      }
      return id;
    }) as typeof window.setInterval;
    window.clearInterval = ((id?: number) => {
      if (id !== undefined && trackedIntervals.delete(id)) {
        activeIntervals = trackedIntervals.size;
      }
      return originalClearInterval(id);
    }) as typeof window.clearInterval;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          const fakeStream = new MediaStream();
          fakeStream.getTracks = () => [{ stop: () => { trackStopped = true; } }] as unknown as MediaStreamTrack[];
          return fakeStream;
        },
      },
    });
    HTMLMediaElement.prototype.play = function () {
      return new Promise<void>(resolve => {
        resolvePlay = resolve;
      });
    };
    (window as unknown as Record<string, unknown>).__scanLeakCheck = {
      resolvePlay: () => resolvePlay?.(),
      state: () => ({ activeIntervals, trackStopped, playStarted: resolvePlay !== null }),
    };
  });

  await page.goto("/");
  await page.getByRole("region", { name: "Cross-device play" }).getByRole("button", { name: "Scan to join a board" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __scanLeakCheck: { state: () => { playStarted: boolean } } }).__scanLeakCheck.state().playStarted)).toBe(true);

  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await expect(dialog).toBeHidden();
  await page.evaluate(() => (window as unknown as { __scanLeakCheck: { resolvePlay: () => void } }).__scanLeakCheck.resolvePlay());
  await page.waitForTimeout(50);

  const leakState = await page.evaluate(() => (window as unknown as { __scanLeakCheck: { state: () => { activeIntervals: number; trackStopped: boolean; playStarted: boolean } } }).__scanLeakCheck.state());
  expect(leakState).toEqual({ activeIntervals: 0, trackStopped: true, playStarted: true });
});

test("native mobile QR scan request forwards the selected language", async ({ page }) => {
  await page.addInitScript(() => {
    const messages: string[] = [];
    (window as unknown as Record<string, unknown>).__CATANIA_NATIVE_APP__ = true;
    (window as unknown as Record<string, unknown>).ReactNativeWebView = {
      postMessage: (message: string) => messages.push(message),
    };
    (window as unknown as Record<string, unknown>).__nativeMessages = messages;
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("combobox", { name: "Language", exact: true }).selectOption("ja");
  await page.keyboard.press("Escape");

  await page.getByRole("region", { name: "複数の端末で遊ぶ" }).getByRole("button", { name: "読み取ってボードに参加" }).click();
  const messages = await page.evaluate(() => (window as unknown as { __nativeMessages: string[] }).__nativeMessages.map(entry => JSON.parse(entry)));
  expect(messages).toContainEqual({ type: "scanQr", language: "ja" });
});

test("in-app QR scanner accepts validated local hotspot links and rejects foreign origins", async ({ page }) => {
  await page.addInitScript(() => {
    const win = window as unknown as Record<string, unknown>;
    win.__mockQrText = "https://example.invalid/?multiplayer=1#host=host-1&secret=secret-1";
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          const fakeStream = new MediaStream();
          fakeStream.getTracks = () => [{ stop: () => {} }] as unknown as MediaStreamTrack[];
          return fakeStream;
        },
      },
    });
    Object.defineProperty(HTMLVideoElement.prototype, "videoWidth", { configurable: true, get: () => 320 });
    Object.defineProperty(HTMLVideoElement.prototype, "videoHeight", { configurable: true, get: () => 320 });
    HTMLMediaElement.prototype.play = async () => {};
    const originalGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, contextId: string, options?: unknown) {
      const context = originalGetContext.call(this, contextId as "2d", options as CanvasRenderingContext2DSettings);
      if (contextId === "2d" && context) {
        (context as CanvasRenderingContext2D).drawImage = () => {};
      }
      return context;
    } as typeof HTMLCanvasElement.prototype.getContext;
  });

  // Render real QR PNGs via qrcode on demand so jsQR actually decodes them cleanly.
  const QRCode = await import("qrcode");
  const foreignUrl = "https://example.invalid/?multiplayer=1#host=host-1&secret=secret-1";
  const localUrl = "http://127.0.0.1:49999/?multiplayer=1#host=host-1&secret=secret-1&local=127.0.0.1%3A49999";
  const foreignQr = await QRCode.toDataURL(foreignUrl, { width: 320, margin: 2 });
  const localQr = await QRCode.toDataURL(localUrl, { width: 320, margin: 2 });
  await page.route("http://127.0.0.1:49999/**", route => route.fulfill({ status: 200, contentType: "text/html", body: "<h1>Local Hotspot Joined</h1>" }));

  await page.goto("/");
  await page.evaluate(async source => {
    const image = new Image();
    image.src = source;
    await image.decode();
    (window as unknown as Record<string, unknown>).__qrImage = image;
    const originalGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, contextId: string, options?: unknown) {
      const context = originalGetContext.call(this, contextId as "2d", options as CanvasRenderingContext2DSettings);
      if (contextId === "2d" && context) {
        (context as CanvasRenderingContext2D).drawImage = function () {
          const current = (window as unknown as Record<string, unknown>).__qrImage as HTMLImageElement;
          Reflect.apply(CanvasRenderingContext2D.prototype.drawImage, this, [current, 0, 0, this.canvas.width, this.canvas.height]);
        };
      }
      return context;
    } as typeof HTMLCanvasElement.prototype.getContext;
  }, foreignQr);

  await page.getByRole("region", { name: "Cross-device play" }).getByRole("button", { name: "Scan to join a board" }).click();
  await expect(page.getByText("This invitation belongs to another address.")).toBeVisible();

  await page.evaluate(async source => {
    const image = new Image();
    image.src = source;
    await image.decode();
    (window as unknown as Record<string, unknown>).__qrImage = image;
  }, localQr);

  await expect(page).toHaveURL(localUrl);
  await expect(page.getByRole("heading", { name: "Local Hotspot Joined" })).toBeVisible();
});
