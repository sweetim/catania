import { type BrowserContext, type Locator, type Page, type TestInfo } from "@playwright/test";
import { captureScreenshot, expect, seedProfile, test as base } from "./fixtures";
import QRCode from "qrcode";
import { emptyResources, RESOURCES } from "../../src/game/engine";
import { createBoard, pirateStartTileId, seededRandom } from "../../src/game/board";
import { RESOURCE_NAMES } from "../../src/components/GameUi";
import { DEFAULT_CUSTOM_MAP_CONFIG } from "../../src/game/types";
import type { GameVariant, Resources } from "../../src/game/types";
import { GAME_VARIANT_LABELS } from "../../src/components/GameVariantSelector";
import { applyRoomSnapshotDelta } from "../../src/multiplayer/delta";
import { encodeWireMessage } from "../../src/multiplayer/protocol";
import type { RoomSnapshot, RoomSnapshotDelta } from "../../src/multiplayer/types";

const signalingPort = Number(process.env.PLAYWRIGHT_SIGNALING_PORT ?? 4176);

type WireMessage = { direction: "sent" | "received"; message: Record<string, unknown>; byteLength: number };
type WireFrame = { direction: WireMessage["direction"]; channel: number; bytes: number[] };
type ObservedWindow = Window & {
  multiplayerProbe: { documentId: string; channels: RTCDataChannel[]; frames: WireFrame[]; connections: RTCPeerConnection[]; blockedSends?: number };
};
type MultiplayerHarness = {
  newPage: (name: string, phone?: boolean, locale?: string) => Promise<Page>;
  disconnectSignaling: (page: Page) => void;
  setSignalingBlocked: (page: Page, blocked: boolean) => void;
};

const test = base.extend<{ multiplayer: MultiplayerHarness }>({
  multiplayer: async ({ browser, baseURL, viewport, isMobile, hasTouch }, use, testInfo) => {
    const contexts: BrowserContext[] = [];
    const sockets = new Map<BrowserContext, WebSocket[]>();
    const blockedSignalingContexts = new Set<BrowserContext>();
    const errors: string[] = [];
    const consoleMessages: string[] = [];
    const navigationSocketClosures: string[] = [];
    const externalRequests: string[] = [];
    const signaling: { direction: string; type: string }[] = [];
    let connectionInterrupted = false;

    async function newPage(name: string, phone = false, locale = "en-US") {
      const context = await browser.newContext({
        baseURL,
        viewport: phone ? { width: 390, height: 844 } : viewport,
        isMobile: phone || isMobile,
        hasTouch: phone || hasTouch,
        locale,
      });
      contexts.push(context);
      sockets.set(context, []);
      await context.route("**/*", route => {
        if (new URL(route.request().url()).origin === new URL(baseURL!).origin) return route.continue();
        externalRequests.push(route.request().url());
        return route.abort();
      });
      await context.routeWebSocket("**/*", route => {
        const source = new URL(route.url());
        if (!source.hostname.endsWith(".peerjs.com")) {
          if (source.host === new URL(baseURL!).host) route.connectToServer();
          else {
            externalRequests.push(route.url());
            void route.close();
          }
          return;
        }
        expect(source.pathname).toBe("/peerjs");
        expect(source.searchParams.get("id")).toBeTruthy();
        if (blockedSignalingContexts.has(context)) {
          connectionInterrupted = true;
          void route.close();
          return;
        }
        // Playwright 1.64 connectToServer has no URL override. Forward unchanged
        // signaling to a real PeerServer; browser RTCDataChannels remain native.
        const socket = new WebSocket(`ws://127.0.0.1:${signalingPort}${source.pathname}${source.search}`);
        sockets.get(context)!.push(socket);
        const pending: string[] = [];
        let pageClosedSocket = false;
        route.onMessage(message => {
          expect(typeof message, "PeerJS signaling uses text frames").toBe("string");
          signaling.push({ direction: "sent", type: JSON.parse(message.toString()).type });
          if (socket.readyState === WebSocket.OPEN) socket.send(message.toString());
          else pending.push(message.toString());
        });
        socket.addEventListener("open", () => {
          for (const message of pending.splice(0)) socket.send(message);
        });
        socket.addEventListener("message", event => {
          signaling.push({ direction: "received", type: JSON.parse(String(event.data)).type });
          route.send(String(event.data));
        });
        socket.addEventListener("error", event => {
          const message = `${name}: local PeerServer socket error: ${(event as ErrorEvent).message}`;
          // Refresh/StrictMode cleanup can close a routed socket before its local handshake finishes.
          if (pageClosedSocket) navigationSocketClosures.push(message);
          else errors.push(message);
        });
        socket.addEventListener("close", () => { void route.close({ code: 1000 }); });
        route.onClose(() => { pageClosedSocket = true; socket.close(); });
      });
      await context.addInitScript(() => {
        const probe: ObservedWindow["multiplayerProbe"] = { documentId: crypto.randomUUID(), channels: [], frames: [], connections: [] };
        (window as unknown as ObservedWindow).multiplayerProbe = probe;
        // Native STUN traffic bypasses HTTP routing; keep discovery local in tests.
        window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, {
          construct(target, argumentsList) {
            const connection = new target({ ...argumentsList[0], iceServers: [] });
            probe.connections.push(connection);
            return connection;
          },
        });
        const nativeSend = RTCDataChannel.prototype.send;
        function record(direction: WireMessage["direction"], channel: RTCDataChannel, payload: unknown) {
          const bytes = payload instanceof ArrayBuffer ? new Uint8Array(payload)
            : ArrayBuffer.isView(payload) ? new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength) : null;
          if (!bytes) throw new Error("Expected PeerJS binary data-channel framing");
          probe.frames.push({ direction, channel: probe.channels.indexOf(channel), bytes: Array.from(bytes) });
        }
        RTCDataChannel.prototype.send = function (this: RTCDataChannel, data: Parameters<RTCDataChannel["send"]>[0]) {
          if (!probe.channels.includes(this)) {
            probe.channels.push(this);
            this.addEventListener("message", event => record("received", this, event.data));
          }
          Reflect.apply(nativeSend, this, [data]);
          record("sent", this, data);
        } as RTCDataChannel["send"];
      });
      await seedProfile(context);
      const page = await context.newPage();
      page.on("console", message => consoleMessages.push(`${name} ${message.type()}: ${message.text()}`));
      page.on("pageerror", error => errors.push(`${name} pageerror: ${error.message}`));
      page.on("requestfailed", request => errors.push(`${name} ${request.failure()?.errorText}: ${request.url()}`));
      page.on("response", response => {
        if (response.status() >= 400) errors.push(`${name} HTTP ${response.status()}: ${response.url()}`);
      });
      return page;
    }

    try {
      await use({
        newPage,
        disconnectSignaling(page) {
          connectionInterrupted = true;
          const connections = sockets.get(page.context())!.filter(socket => socket.readyState === WebSocket.OPEN);
          expect(connections.length).toBeGreaterThan(0);
          for (const socket of connections) socket.close(1000, "Intentional signaling outage");
        },
        setSignalingBlocked(page, blocked) {
          if (blocked) {
            connectionInterrupted = true;
            blockedSignalingContexts.add(page.context());
          } else {
            blockedSignalingContexts.delete(page.context());
          }
        },
      });
    } finally {
      await testInfo.attach("multiplayer-browser-diagnostics", {
        body: JSON.stringify({ errors, consoleMessages, navigationSocketClosures, externalRequests, signaling }, null, 2),
        contentType: "application/json",
      });
      expect.soft(errors, "No browser exceptions or failed application requests").toEqual([]);
      expect.soft(externalRequests, "No public cloud HTTP or WebSocket connections").toEqual([]);
      if (!connectionInterrupted) expect.soft(consoleMessages.filter(message => message.includes(" error:"))).toEqual([]);
      expect.soft(signaling.filter(message => !["OPEN", "OFFER", "ANSWER", "CANDIDATE", "HEARTBEAT", "LEAVE", "EXPIRE"].includes(message.type)),
        "Only PeerJS signaling, never gameplay snapshots, travels through PeerServer").toEqual([]);
      for (const context of contexts.toReversed()) await context.close();
      for (const connections of sockets.values()) for (const socket of connections) socket.close();
    }
  },
});

const WIRE_TEXT_DECODER = new TextDecoder("utf-8", { fatal: true });
const observations = new WeakMap<Page, { documentId: string; messages: WireMessage[] }>();

async function selectGameVersion(page: Page, variant: GameVariant) {
  await page.getByRole("button", { name: "Game version", exact: true }).click();
  await page.getByRole("listbox", { name: "Game version", exact: true }).getByRole("option", { name: GAME_VARIANT_LABELS[variant], exact: true }).click();
}

async function messages(page: Page) {
  const { documentId, frames } = await page.evaluate(() => ({
    documentId: (window as unknown as ObservedWindow).multiplayerProbe.documentId,
    frames: (window as unknown as ObservedWindow).multiplayerProbe.frames.splice(0),
  }));
  if (observations.get(page)?.documentId !== documentId) observations.set(page, { documentId, messages: [] });
  const { messages } = observations.get(page)!;
  for (const { direction, bytes } of frames) {
    const payload = Uint8Array.from(bytes);
    const message = JSON.parse(WIRE_TEXT_DECODER.decode(payload)) as Record<string, unknown>;
    messages.push({ direction, message, byteLength: payload.byteLength });
  }
  return messages;
}

async function receivedSnapshots(page: Page): Promise<RoomSnapshot[]> {
  const snapshots: RoomSnapshot[] = [];
  let current: RoomSnapshot | null = null;
  for (const entry of await messages(page)) {
    if (entry.direction !== "received") continue;
    if (entry.message.type === "snapshot") {
      const next = structuredClone(entry.message.snapshot as RoomSnapshot);
      if (current && next.version < current.version) continue;
      current = next;
      snapshots.push(structuredClone(current));
    } else if (entry.message.type === "delta" && current) {
      const delta = entry.message.delta as RoomSnapshotDelta;
      if (delta.version <= current.version || delta.baseVersion !== current.version) continue;
      const applied = applyRoomSnapshotDelta(current, delta);
      if (!applied) continue;
      current = applied;
      snapshots.push(structuredClone(current));
    }
  }
  return snapshots;
}

async function latestSnapshot(page: Page): Promise<RoomSnapshot> {
  return (await receivedSnapshots(page)).at(-1)!;
}

async function screenshot(page: Page, testInfo: TestInfo, name: string) {
  await captureScreenshot(page, testInfo, name, { fullPage: true, attach: true });
}

async function noHorizontalOverflow(page: Page) {
  await expect.poll(() => page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth)))
    .toBeLessThanOrEqual(page.viewportSize()!.width);
}

async function privateScreenFits(page: Page) {
  await noHorizontalOverflow(page);
  await expect.poll(() => page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body.scrollHeight)))
    .toBeLessThanOrEqual(page.viewportSize()!.height);
  const dashboard = page.getByLabel("Your hand and actions", { exact: true });
  const bounds = await dashboard.boundingBox();
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  const scrollContainer = page.locator(".private-hand");
  const scrollTop = await scrollContainer.evaluate(element => element.scrollTop);
  await expect(async () => {
    const buttons = await dashboard.getByRole("button").all();
    for (const button of buttons) {
      expect(await button.count()).toBe(1);
      await button.scrollIntoViewIfNeeded({ timeout: 1_000 });
      const inScrollableHand = await button.evaluate(element => Boolean(element.closest(".private-hand")));
      const visibleHeight = inScrollableHand ? await scrollContainer.evaluate(element => element.clientHeight - 3) : page.viewportSize()!.height;
      expect(visibleHeight).toBeGreaterThanOrEqual(44);
      await expect(button).toBeInViewport({ ratio: Math.min(1, visibleHeight / (await button.boundingBox())!.height), timeout: 1_000 });
    }
  }).toPass({ timeout: 5_000 });
  await scrollContainer.evaluate((element, scrollTop) => { element.scrollTop = scrollTop; }, scrollTop);
  expect(await page.locator(".private-turn").evaluateAll(elements => elements
    .map(element => ({ panel: element.className, height: element.clientHeight, content: element.scrollHeight }))
    .filter(element => element.content > element.height))).toEqual([]);
}

async function expectInventory(dialog: Locator, resources: Resources) {
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  const inventory = dialog.getByRole("region", { name: "Your current resources", exact: true });
  await expect(inventory).toBeVisible();
  for (const resource of RESOURCES) {
    await expect(inventory.getByRole("listitem", { name: `${RESOURCE_NAMES[resource]}: ${resources[resource]} in hand`, exact: true })).toBeVisible();
  }
}

async function sentActions(page: Page) {
  return (await messages(page)).filter(entry => entry.direction === "sent" && entry.message.type === "action").map(entry => entry.message);
}

async function privateDialogFixture(multiplayer: MultiplayerHarness) {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const phone = await multiplayer.newPage("Alex", true);
  await requestSeat(phone, invitation, "Alex");
  await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
  await host.clock.pauseAt(new Date("2030-01-01T00:00:01Z"));
  await host.getByRole("button", { name: "Start game", exact: true }).click();
  await expect(phone.getByTestId("game-phase")).toBeVisible();
  await phone.setViewportSize({ width: 320, height: 568 });
  const snapshot = await latestSnapshot(phone);
  snapshot.version += 100;
  snapshot.game!.activePlayerId = snapshot.playerId!;
  snapshot.game!.turnNumber = 5;
  snapshot.game!.phase = { type: "actions" };
  snapshot.privatePlayer!.resources = { wood: 5, brick: 0, wool: 5, grain: 5, ore: 5 };

  // Presentation only: the host's engine remains untouched and rejects these fixture versions.
  async function present() {
    snapshot.version++;
    const frame = encodeWireMessage({ type: "snapshot", snapshot });
    await host.evaluate(bytes => {
      const channel = (window as unknown as ObservedWindow).multiplayerProbe.channels.find(channel => channel.readyState === "open")!;
      channel.send(Uint8Array.from(bytes));
    }, Array.from(frame));
    await expect.poll(async () => (await latestSnapshot(phone)).version).toBe(snapshot.version);
    await expect(phone.getByTestId("game-phase")).toHaveAttribute("data-phase", snapshot.game!.phase.type);
  }
  return { host, phone, snapshot, present };
}

async function hostGame(host: Page) {
  await host.goto("/?multiplayer=1");
  const invitation = host.getByLabel("Game invitation", { exact: true });
  await expect(invitation).toHaveValue(/#host=.+&secret=.+/);
  await expect(invitation).toHaveAttribute("readonly", "");
  const address = await invitation.inputValue();
  const url = new URL(address);
  expect(url.origin).toBe(new URL(host.url()).origin);
  expect(url.searchParams.get("multiplayer")).toBe("1");
  const parameters = new URLSearchParams(url.hash.slice(1));
  expect(parameters.get("host")).toBeTruthy();
  expect(parameters.get("secret")).toBeTruthy();
  const image = host.getByRole("img", { name: "Scan to join this game", exact: true });
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate(element => {
    const image = element as HTMLImageElement;
    return image.complete && image.naturalWidth >= 200 && image.naturalHeight >= 200;
  })).toBe(true);
  const expected = QRCode.create(address, { errorCorrectionLevel: "M" }).modules;
  const rendered = await image.evaluate((element, size) => {
    const image = element as HTMLImageElement;
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const scale = canvas.width / (size + 6);
    return Array.from({ length: size * size }, (_, index) => {
      const x = Math.floor((index % size + 3.5) * scale);
      const y = Math.floor((Math.floor(index / size) + 3.5) * scale);
      return pixels[(y * canvas.width + x) * 4]! < 128 ? 1 : 0;
    });
  }, expected.size);
  expect(rendered, "Rendered QR modules encode the exact invitation, including its secret").toEqual(Array.from(expected.data));
  await expect(host.getByRole("region", { name: "Your cards", exact: true, includeHidden: true })).toHaveCount(0);
  await expect(host.getByRole("button", { name: "Start game", exact: true })).toBeDisabled();
  return address;
}

async function requestSeat(phone: Page, invitation: string, name: string) {
  await phone.goto(invitation);
  await phone.getByLabel("Your name", { exact: true }).fill(name);
  await phone.getByRole("button", { name: "Connect to game", exact: true }).click();
}

async function expectPhase(pages: Page[], phase: string, activePlayer: string) {
  for (const page of pages) {
    await expect(page.getByTestId("game-phase")).toHaveAttribute("data-phase", phase);
    await expect(page.getByTestId("game-phase")).toHaveAttribute("data-active-player", activePlayer);
  }
}

async function chooseGameOption(page: Page, name: "Help" | "Settings" | "Reset game" | "Return to lobby" | "Show invitation" | "Leave room" | "Table activity") {
  await page.getByRole("button", { name: "Game", exact: true }).click();
  await page.getByRole("group", { name: "Game menu", exact: true }).getByRole("button", { name, exact: true }).click();
}

async function selectMenuLanguage(page: Page, currentLanguage: "en" | "ja", nextLanguage: "en" | "ja") {
  await page.getByRole("button", { name: currentLanguage === "ja" ? "ゲーム" : "Game", exact: true }).click();
  await page.getByRole("combobox", { name: currentLanguage === "ja" ? "言語" : "Language", exact: true }).selectOption(nextLanguage);
  await page.keyboard.press("Escape");
}

test("host configures 3 to 13 victory points from the lobby island header and synchronizes phones", async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const preview = host.getByRole("region", { name: "Island preview", exact: true });
  const target = preview.getByRole("button", { name: "Victory points to win", exact: true });
  const chooseVictoryTarget = async (points: number) => {
    await target.click();
    await host.getByRole("listbox", { name: "Victory points to win", exact: true }).getByRole("option", { name: String(points), exact: true }).click();
  };
  await expect(host.getByRole("button", { name: "Victory points to win", exact: true })).toHaveCount(1);
  await expect(preview.locator(".board-controls").getByRole("button", { name: "Victory points to win", exact: true })).toHaveCount(0);
  await expect(target).toContainText("10 VP to win");
  await target.click();
  const targetOptions = host.getByRole("listbox", { name: "Victory points to win", exact: true }).getByRole("option");
  await expect(targetOptions).toHaveText(Array.from({ length: 11 }, (_, index) => String(index + 3)));
  await expect(targetOptions.filter({ hasText: /^10$/ })).toHaveAttribute("aria-selected", "true");
  for (const option of await targetOptions.all()) await expect(option).toHaveCSS("height", "44px");
  await host.keyboard.press("Escape");
  await expect(targetOptions).toHaveCount(0);
  await expect(target.locator("..")).toContainText("10 VP to win");
  const phone = await multiplayer.newPage("Alex", true);
  await requestSeat(phone, invitation, "Alex");
  await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
  await expect(phone.getByRole("button", { name: "Victory points to win", exact: true })).toHaveCount(0);

  await target.focus();
  await expect(target).toBeFocused();
  await target.press("ArrowDown");
  await expect(target).toContainText("11 VP to win");
  await expect.poll(async () => (await latestSnapshot(phone)).victoryPointsToWin).toBe(11);
  await target.press("ArrowUp");
  await expect(target).toContainText("10 VP to win");

  for (const [variant, defaultTarget] of [["original", 10], ["seafarers", 13], ["four-islands", 12], ["fog-islands", 12], ["foggy-world", 12], ["mystery-world", 12]] as const) {
    await selectGameVersion(host, variant);
    await expect(target).toContainText(`${defaultTarget} VP`);
    const mapCode = await host.getByRole("textbox", { name: "Map code", exact: true }).inputValue();
    for (const points of [3, 13, 7]) {
      await chooseVictoryTarget(points);
      await expect(preview.getByText(new RegExp(`^${points} VP(?: to win)?$`)).filter({ visible: true })).toBeVisible();
      await expect.poll(async () => (await latestSnapshot(phone)).victoryPointsToWin).toBe(points);
      await expect(host.getByRole("textbox", { name: "Map code", exact: true })).toHaveValue(mapCode);
    }
    for (const device of [host, phone]) {
      await chooseGameOption(device, "Help");
      const help = device.getByRole("dialog", { name: "Help", exact: true });
      await expect(help).toContainText("Good neighbors. Clever trades. 7 victory points.");
      await expect(help).toContainText("Reach 7 points on your own turn to win.");
      await expect(help).not.toContainText(`Reach ${defaultTarget} points`);
      await device.keyboard.press("Escape");
    }
  }

  await selectMenuLanguage(host, "en", "ja");
  const japaneseTarget = host.getByRole("button", { name: "勝利に必要な勝利点", exact: true });
  await japaneseTarget.click();
  await host.getByRole("listbox", { name: "勝利に必要な勝利点", exact: true }).getByRole("option", { name: "3", exact: true }).click();
  await expect.poll(async () => (await latestSnapshot(phone)).victoryPointsToWin).toBe(3);
  await host.getByRole("button", { name: "ゲーム", exact: true }).click();
  await host.getByRole("button", { name: "ヘルプ", exact: true }).click();
  await expect(host.getByRole("dialog")).toContainText("自分のターンに3点に到達すると勝利です。");
  await host.keyboard.press("Escape");
  await selectMenuLanguage(host, "ja", "en");
  await selectGameVersion(host, "original");
  await expect(target).toContainText("10 VP");
  await chooseVictoryTarget(7);
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await noHorizontalOverflow(host);
  await screenshot(host, testInfo, "configured-lobby-victory-target");
  const originalViewport = host.viewportSize()!;
  await host.setViewportSize({ width: 320, height: 568 });
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeInViewport({ ratio: 1 });
  const boardBounds = (await preview.locator(".multiplayer-lobby-map").boundingBox())!;
  for (const points of [3, 13, 7]) {
    await chooseVictoryTarget(points);
    await expect(preview.getByText(new RegExp(`^${points} VP(?: to win)?$`)).filter({ visible: true })).toBeVisible();
    const targetBounds = (await target.boundingBox())!;
    expect(targetBounds.height).toBeGreaterThanOrEqual(44);
    expect(targetBounds.x).toBeGreaterThanOrEqual(0);
    expect(targetBounds.x + targetBounds.width).toBeLessThanOrEqual(320);
    expect(targetBounds.y + targetBounds.height).toBeLessThanOrEqual(boardBounds.y);
  }
  await noHorizontalOverflow(host);
  await screenshot(host, testInfo, "narrow-lobby-victory-target");
  await host.setViewportSize(originalViewport);

  await host.setViewportSize({ width: 1280, height: 720 });
  for (const points of [3, 13, 7]) {
    await chooseVictoryTarget(points);
    await expect(preview.getByText(new RegExp(`^${points} VP(?: to win)?$`)).filter({ visible: true })).toBeVisible();
  }
  await expect.poll(async () => (await latestSnapshot(phone)).victoryPointsToWin).toBe(7);
  await host.setViewportSize(originalViewport);

  await host.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
  await host.clock.pauseAt(new Date("2030-01-01T00:00:01Z"));
  await host.getByRole("button", { name: "Start game", exact: true }).click();
  await expect(phone.getByTestId("game-phase")).toBeVisible();
  await expect(target).toHaveCount(0);
  await expect.poll(async () => (await latestSnapshot(phone)).game!.victoryPointsToWin).toBe(7);
  await expect(host.locator(".board-controls").getByText(/^7 VP(?: to win)?$/).filter({ visible: true })).toBeVisible();
  await chooseGameOption(host, "Reset game");
  await host.getByRole("dialog").getByRole("button", { name: "Reset game", exact: true }).click();
  await expect.poll(async () => (await latestSnapshot(phone)).game!.victoryPointsToWin).toBe(7);
  await chooseGameOption(host, "Return to lobby");
  await host.getByRole("dialog").getByRole("button", { name: "Return to lobby", exact: true }).click();
  await expect(target).toContainText("7 VP");
  await expect.poll(async () => (await latestSnapshot(phone)).victoryPointsToWin).toBe(7);
});

test("Custom World dialog keeps full map height on tablet and desktop and lets a join request take an open seat without scrolling", async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const phone = await multiplayer.newPage("hellooworld", true);
  await requestSeat(phone, invitation, "hellooworld");
  const map = host.locator(".multiplayer-lobby-map");
  const players = host.locator(".multiplayer-lobby-players");
  const island = host.getByRole("region", { name: "Island preview", exact: true });
  const openSeats = host.getByRole("list", { name: "Open seats", exact: true });
  const baselineHeights = new Map<string, number>();
  for (const viewport of [{ width: 720, height: 1100 }, { width: 1024, height: 720 }, { width: 1440, height: 1000 }]) {
    await host.setViewportSize(viewport);
    baselineHeights.set(`${viewport.width}x${viewport.height}`, (await map.boundingBox())!.height);
  }
  await host.setViewportSize({ width: 720, height: 1100 });
  await selectGameVersion(host, "custom-world");
  const dialog = host.getByRole("dialog", { name: "Customize the map", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("status")).toHaveText("All 42 tiles assigned.");
  await expect(dialog.locator("[data-terrain-segment]")).toHaveCount(8);
  await expect(dialog.locator('[data-terrain-segment="volcano"]')).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Increase Gold tiles", exact: true })).toBeVisible();
  await screenshot(host, testInfo, "custom-lobby-dialog-720-1100");
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(dialog).toBeHidden();
  const customizeButton = host.getByRole("button", { name: "Customize the map", exact: true });
  await expect(customizeButton).toBeVisible();

  for (const viewport of [{ width: 720, height: 1100 }, { width: 1024, height: 720 }, { width: 1440, height: 1000 }]) {
    await host.setViewportSize(viewport);
    await expect(openSeats.getByRole("listitem").first().getByText("hellooworld", { exact: true })).toBeVisible();
    await expect(openSeats.getByText("Player needed", { exact: true })).toHaveCount(2);
    await expect(host.getByRole("button", { name: "Admit hellooworld", exact: true })).toBeInViewport({ ratio: 1 });
    await expect(host.getByRole("button", { name: "Decline hellooworld", exact: true })).toBeInViewport({ ratio: 1 });
    await expect.poll(() => host.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body.scrollHeight))).toBeLessThanOrEqual(viewport.height);
    await noHorizontalOverflow(host);
    const playersHeight = await players.evaluate(element => ({ content: element.scrollHeight, available: element.clientHeight }));
    expect(playersHeight.content).toBeLessThanOrEqual(playersHeight.available + 1);
    const islandHeight = await island.evaluate(element => ({ content: element.scrollHeight, available: element.clientHeight }));
    expect(islandHeight.content).toBeLessThanOrEqual(islandHeight.available + 1);
    const customMapHeight = (await map.boundingBox())!.height;
    expect(Math.abs(customMapHeight - baselineHeights.get(`${viewport.width}x${viewport.height}`)!)).toBeLessThanOrEqual(1);
    await screenshot(host, testInfo, `custom-lobby-closed-${viewport.width}-${viewport.height}`);
    await customizeButton.click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Increase Gold tiles", exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Done", exact: true })).toBeInViewport({ ratio: 1 });
    await screenshot(host, testInfo, `custom-lobby-dialog-${viewport.width}-${viewport.height}`);
    await dialog.getByRole("button", { name: "Done", exact: true }).click();
    await expect(dialog).toBeHidden();
  }

  // Verify Japanese localization in the dialog and tablet lobby without overflow.
  await host.setViewportSize({ width: 1024, height: 720 });
  await selectMenuLanguage(host, "en", "ja");
  await noHorizontalOverflow(host);
  const japaneseCustomizeButton = host.getByRole("button", { name: "マップをカスタマイズ", exact: true });
  await expect(japaneseCustomizeButton).toBeVisible();
  await japaneseCustomizeButton.click();
  const japaneseDialog = host.getByRole("dialog", { name: "マップをカスタマイズ", exact: true });
  await expect(japaneseDialog).toBeVisible();
  await expect(japaneseDialog.getByRole("status")).toHaveText("42枚すべてのタイルを割り振りました。");
  await expect(japaneseDialog.getByRole("button", { name: "完了", exact: true })).toBeInViewport({ ratio: 1 });
  await screenshot(host, testInfo, "custom-lobby-dialog-ja-1024-720");
  await japaneseDialog.getByRole("button", { name: "完了", exact: true }).click();
  await expect(japaneseDialog).toBeHidden();
});

test("Custom World lobby lets the host shape the island and share it with phones", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const phone = await multiplayer.newPage("Alex", true);
  await requestSeat(phone, invitation, "Alex");
  await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
  await selectGameVersion(host, "custom-world");
  const dialog = host.getByRole("dialog", { name: "Customize the map", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("All 42 tiles assigned.", { exact: true })).toBeVisible();
  await expect.poll(async () => (await latestSnapshot(phone)).variant).toBe("custom-world");
  await expect.poll(async () => (await latestSnapshot(phone)).customMapConfig).toEqual(DEFAULT_CUSTOM_MAP_CONFIG);
  await dialog.getByRole("button", { name: "Decrease Sea tiles", exact: true }).click();
  await dialog.getByRole("button", { name: "Increase Gold tiles", exact: true }).click();
  await expect(dialog.getByText("All 42 tiles assigned.", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(dialog).toBeHidden();
  const mapCode = await host.getByRole("textbox", { name: "Map code", exact: true }).inputValue();
  const configured = { ...DEFAULT_CUSTOM_MAP_CONFIG, gold: 3, sea: 12 };
  await expect.poll(async () => (await latestSnapshot(phone)).customMapConfig).toEqual(configured);
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Start game", exact: true }).click();
  await expect(host.locator(".board-surface")).toHaveAttribute("data-variant", "custom-world");
  await expect(host.getByRole("img", { name: /, gold,/ })).toHaveCount(3);
  await expect(host.getByRole("img", { name: /, sea,/ })).toHaveCount(12);
  await expect(phone.getByTestId("game-phase")).toHaveAttribute("data-phase", "setup-settlement");
  const snapshot = await latestSnapshot(phone);
  expect(snapshot.mapSeed).toBeUndefined();
  expect(snapshot.customMapConfig).toEqual(configured);
  expect(createBoard(seededRandom(mapCode), "custom-world", configured)
    .tiles.filter(tile => tile.terrain === "gold")).toHaveLength(3);
  await noHorizontalOverflow(host);
  await screenshot(host, testInfo, "custom-world-lobby");
});

test("Custom World tornado appears on the shared board and in phone snapshots", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const phone = await multiplayer.newPage("Alex", true);
  await requestSeat(phone, invitation, "Alex");
  await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
  await selectGameVersion(host, "custom-world");
  const dialog = host.getByRole("dialog", { name: "Customize the map", exact: true });
  const tornadoCheckbox = dialog.getByRole("checkbox", { name: "Tornado", exact: true });
  await expect(tornadoCheckbox).not.toBeChecked();
  await tornadoCheckbox.check();
  await expect.poll(async () => (await latestSnapshot(phone)).customMapConfig).toEqual({ ...DEFAULT_CUSTOM_MAP_CONFIG, tornado: true });
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(dialog).toBeHidden();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
  await host.clock.pauseAt(new Date("2030-01-01T00:00:01Z"));
  await host.getByRole("button", { name: "Start game", exact: true }).click();

  const board = host.getByRole("region", { name: "Shared game board", exact: true });
  const token = board.locator("g[data-tornado-tile]");
  await expect(token).toBeVisible();
  await expect(token).toHaveAttribute("data-tornado-motion", "idle");
  const tornadoTileId = (await token.getAttribute("data-tornado-tile"))!;
  const snapshot = await latestSnapshot(phone);
  expect(snapshot.game!.tornadoEnabled).toBe(true);
  expect(snapshot.game!.board).toBeUndefined();
  await expect.poll(async () => (await latestSnapshot(phone)).game?.tornadoTileId).toBe(tornadoTileId);
  const mapCode = (await host.getByRole("button", { name: "Copy map code", exact: true }).innerText()).trim();
  const tornadoBoard = createBoard(seededRandom(mapCode), "custom-world", { ...DEFAULT_CUSTOM_MAP_CONFIG, tornado: true });
  expect(["wood", "brick", "wool", "grain", "ore", "gold"]).toContain(tornadoBoard.tiles.find(tile => tile.id === tornadoTileId)!.terrain);
  await expect(board.getByRole("img", { name: /^Tornado on .+; production blocked$/ })).toBeVisible();
  await expect(board.getByRole("img", { name: /, blocked by the tornado$/ })).toHaveCount(1);
  await expect(board.getByRole("img", { name: "Robber on desert; production blocked", exact: true })).toBeVisible();
  await expect(phone.getByTestId("game-phase")).toHaveAttribute("data-phase", "setup-settlement");
  await noHorizontalOverflow(host);
  await screenshot(host, testInfo, "custom-world-tornado-start");
});

test("multiplayer admission, actions and reset work without randomUUID", { tag: "@desktop-only" }, async ({ multiplayer }) => {
  const host = await multiplayer.newPage("Host");
  await host.addInitScript(() => {
    Object.defineProperty(crypto, "randomUUID", { configurable: true, value: undefined });
  });
  const invitation = await hostGame(host);
  const phones: Page[] = [];
  for (const name of ["Ada", "Grace", "Linus"]) {
    const phone = await multiplayer.newPage(name, true);
    await phone.addInitScript(() => {
      Object.defineProperty(crypto, "randomUUID", { configurable: true, value: undefined });
    });
    phones.push(phone);
    await requestSeat(phone, invitation, name);
    await host.getByRole("button", { name: `Admit ${name}`, exact: true }).click();
  }
  await host.getByRole("button", { name: "Start game", exact: true }).click();
  await expect(host.getByTestId("game-phase")).toHaveAttribute("data-phase", "setup-settlement");
  const initial = await latestSnapshot(phones[0]!);
  expect(initial.game!.gameId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  for (let placement = 0; placement < 6; placement++) {
    await host.getByRole("button", { name: /^Place settlement at / }).first().click();
    await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
    await host.getByRole("button", { name: /^Build road at / }).first().click();
    await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
  }
  const activeName = initial.game!.players.find(player => player.id === initial.game!.activePlayerId)!.name;
  await expectPhase([host, ...phones], "roll", activeName);
  const activePhone = phones[["Ada", "Grace", "Linus"].indexOf(activeName)]!;
  await activePhone.getByRole("button", { name: "Roll the dice", exact: true }).click();
  await expect.poll(async () => (await latestSnapshot(activePhone)).game!.dice).not.toBeNull();
  const sharedStatus = host.getByRole("region", { name: "Table status", exact: true });
  await expect(sharedStatus.locator(".shared-turn-badge")).toHaveText("Turn 1");
  await expect(sharedStatus.locator(".shared-turn-badge .shared-turn-dot")).toBeVisible();
  const sharedDice = sharedStatus.getByRole("group", { name: "Shared dice", exact: true });
  await expect(sharedDice.locator(".roll-die")).toHaveCount(2);
  await expect(sharedDice).toHaveText("");
  expect(await sentActions(activePhone)).toContainEqual(expect.objectContaining({ action: { type: "roll" } }));
  await chooseGameOption(host, "Reset game");
  await host.getByRole("dialog", { name: "Reset this game?", exact: true }).getByRole("button", { name: "Reset game", exact: true }).click();
  await expectPhase([host, ...phones], "setup-settlement", activeName);
  expect((await latestSnapshot(activePhone)).game!.gameId).not.toBe(initial.game!.gameId);
});

test("invited phone avatar follows profile switching before joining", async ({ page }, testInfo) => {
  await page.goto("/?multiplayer=1#host=profile-ui-host&secret=profile-ui-secret");
  const menuButton = page.getByRole("button", { name: "Menu", exact: true });
  await expect(menuButton.locator(".profile-avatar")).toHaveText("A");
  await page.getByRole("textbox", { name: "Your name", exact: true }).fill("Guest");
  await menuButton.click();
  await page.getByRole("button", { name: "Profile", exact: true }).click();
  await expect(page.getByRole("listitem").filter({ has: page.getByRole("button", { name: "Continue as Alex", exact: true }) })).toContainText("Current profile");
  const creation = page.getByRole("form", { name: "Create a profile", exact: true });
  await creation.getByLabel("Profile name", { exact: true }).fill("Sam");
  await creation.getByRole("button", { name: "Create and continue", exact: true }).click();
  await expect(menuButton.locator(".profile-avatar")).toHaveText("S");
  await expect(page.getByRole("textbox", { name: "Your name", exact: true })).toHaveValue("Guest");
  await menuButton.click();
  await noHorizontalOverflow(page);
  await screenshot(page, testInfo, "invited-phone-profile-avatar");
});

test("completed multiplayer games save replayable profile history only once", { tag: "@desktop-only" }, async ({ multiplayer }) => {
  const { host, phone, snapshot, present } = await privateDialogFixture(multiplayer);
  snapshot.mapSeed = "ABCDEFGH";
  snapshot.game!.phase = { type: "finished" };
  snapshot.game!.winnerId = snapshot.playerId;
  const player = snapshot.game!.players.find(player => player.id === snapshot.playerId)!;
  player.score = 10;
  await present();
  for (let request = 0; request < 2; request++) {
    const frame = encodeWireMessage({ type: "request-profile" });
    await host.evaluate(bytes => {
      const channel = (window as unknown as ObservedWindow).multiplayerProbe.channels.find(channel => channel.readyState === "open")!;
      channel.send(Uint8Array.from(bytes));
    }, Array.from(frame));
    await expect.poll(() => phone.evaluate(() => JSON.parse(localStorage.getItem("catania.profiles")!)[0])).toMatchObject({
      games: 1, wins: 1, totalPoints: 10,
      history: [{
        gameId: snapshot.game!.gameId,
        mapCode: "ABCDEFGH",
        variant: snapshot.game!.variant,
        won: true, points: 10, turnCount: 5, completedAt: expect.any(String),
      }],
    });
  }
});

test("Japanese phones localize a shared English game without changing its state or names", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("English host");
  const invitation = await hostGame(host);
  const englishPhone = await multiplayer.newPage("English phone", true);
  await requestSeat(englishPhone, invitation, "Sam");
  await host.getByRole("button", { name: "Admit Sam", exact: true }).click();
  const japanesePhone = await multiplayer.newPage("Japanese phone", true, "ja-JP");
  await japanesePhone.goto(invitation);
  await expect(japanesePhone.locator("html")).toHaveAttribute("lang", "ja");
  await japanesePhone.getByRole("textbox", { name: "あなたの名前", exact: true }).fill("太郎");
  await japanesePhone.getByRole("button", { name: "ゲームに接続", exact: true }).click();
  await host.getByRole("button", { name: "Admit 太郎", exact: true }).click();
  await selectMenuLanguage(host, "en", "ja");
  await host.getByRole("button", { name: "コンピューターを追加", exact: true }).click();
  await expect(host.getByRole("button", { name: "コンピューター1の名前を変更", exact: true })).toBeVisible();
  await selectMenuLanguage(host, "ja", "en");
  await expect(host.getByRole("button", { name: "Rename コンピューター1", exact: true })).toBeVisible();
  await host.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
  await host.clock.pauseAt(new Date("2030-01-01T00:00:01Z"));
  await host.getByRole("button", { name: "Start game", exact: true }).click();
  await expect(japanesePhone.getByTestId("game-phase")).toBeVisible();
  await expect(englishPhone.getByTestId("game-phase")).toBeVisible();
  await expect(japanesePhone.getByText(/ゲーム開始 — 席/)).toHaveCount(0);
  await expect(englishPhone.getByText(/Game started — Seat/)).toHaveCount(0);
  for (const screen of [host, englishPhone]) {
    await screen.getByRole("button", { name: "Game", exact: true }).click();
    await expect(screen.getByRole("button", { name: "Profile", exact: true, includeHidden: true })).toHaveCount(0);
    await screen.keyboard.press("Escape");
  }
  const before = await latestSnapshot(japanesePhone);
  await expect(japanesePhone.getByRole("region", { name: "現在の資源", exact: true })).toBeVisible();
  await expect(japanesePhone.getByRole("region", { name: "あなたのプレイヤー情報", exact: true })).toContainText("太郎");
  await expect(englishPhone.getByRole("region", { name: "Your current resources", exact: true })).toBeVisible();
  await expect(englishPhone.getByRole("region", { name: "Your player summary", exact: true })).toContainText("Sam");
  await expect(japanesePhone.getByRole("button", { name: "サイコロを振る", exact: true })).toBeVisible();
  await expect(englishPhone.getByRole("button", { name: "Roll the dice", exact: true })).toBeVisible();

  await japanesePhone.getByRole("button", { name: "ゲーム", exact: true }).click();
  await expect(japanesePhone.getByRole("button", { name: "プロフィール", exact: true, includeHidden: true })).toHaveCount(0);
  await japanesePhone.getByRole("button", { name: "ヘルプ", exact: true }).click();
  await expect(japanesePhone.getByRole("dialog")).toContainText("盤面は共有、手札はそれぞれのスマートフォンで。");
  await japanesePhone.keyboard.press("Escape");

  const sentBefore = (await messages(japanesePhone)).filter(entry => entry.direction === "sent").length;
  await selectMenuLanguage(japanesePhone, "ja", "en");
  await expect(japanesePhone.getByRole("region", { name: "Your current resources", exact: true })).toBeVisible();
  await expect(japanesePhone.getByRole("region", { name: "Your player summary", exact: true })).toContainText("太郎");
  await expect(host.locator("html")).toHaveAttribute("lang", "en");
  await expect(englishPhone.locator("html")).toHaveAttribute("lang", "en");
  expect((await latestSnapshot(japanesePhone)).version).toBe(before.version);
  expect((await latestSnapshot(japanesePhone)).privatePlayer).toEqual(before.privatePlayer);
  expect((await messages(japanesePhone)).filter(entry => entry.direction === "sent")).toHaveLength(sentBefore);
  await selectMenuLanguage(japanesePhone, "en", "ja");
  await selectMenuLanguage(host, "en", "ja");
  await expect(host.getByRole("region", { name: "共有ゲームボード", exact: true })).toBeVisible();
  await expect(englishPhone.locator("html")).toHaveAttribute("lang", "en");
  await noHorizontalOverflow(host);
  await screenshot(host, testInfo, "japanese-shared-board");
  await japanesePhone.setViewportSize({ width: 320, height: 568 });
  await noHorizontalOverflow(japanesePhone);
  await expect(japanesePhone.getByRole("button", { name: "ゲーム", exact: true })).toBeInViewport({ ratio: 1 });
  await japanesePhone.getByRole("button", { name: "ゲーム", exact: true }).click();
  await expect(japanesePhone.getByRole("combobox", { name: "言語", exact: true })).toBeInViewport({ ratio: 1 });
  await screenshot(japanesePhone, testInfo, "japanese-private-phone-game-menu");
  await japanesePhone.keyboard.press("Escape");
  await screenshot(japanesePhone, testInfo, "japanese-private-phone");
});

for (const variant of ["original", "seafarers"] as const) {
  test(`host Reset game restores ${variant} setup on every phone without changing seats`, async ({ multiplayer }, testInfo) => {
    const host = await multiplayer.newPage("Host");
    const invitation = await hostGame(host);
    await selectGameVersion(host, variant);
    const phones: Page[] = [];
    for (const name of ["Ada", "Grace", "Linus"]) {
      const phone = await multiplayer.newPage(name, true);
      phones.push(phone);
      await requestSeat(phone, invitation, name);
      await host.getByRole("button", { name: `Admit ${name}`, exact: true }).click();
    }
    await host.getByRole("button", { name: "Start game", exact: true }).click();
    await expect(host.getByTestId("game-phase")).toHaveAttribute("data-phase", "setup-settlement");
    for (const phone of phones) await expect(phone.getByTestId("game-phase")).toHaveAttribute("data-phase", "setup-settlement");
    const initialSnapshots = await Promise.all(phones.map(phone => latestSnapshot(phone)));
    const initial = initialSnapshots[0]!;
    const activeName = initial.game!.players.find(player => player.id === initial.game!.activePlayerId)!.name;
    const credentials = await Promise.all(phones.map(phone => phone.evaluate(() => Object.entries(sessionStorage))));
    for (const phone of phones) {
      await phone.getByRole("button", { name: "Game", exact: true }).click();
      await expect(phone.getByRole("button", { name: "Reset game", exact: true })).toHaveCount(0);
      await phone.keyboard.press("Escape");
    }
    await host.getByRole("button", { name: /^Place settlement at/ }).first().click();
    await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
    await expectPhase([host, ...phones], "setup-road", activeName);
    const progressed = await latestSnapshot(phones[0]!);
    await host.getByRole("button", { name: /^Build road at/ }).first().click();
    await chooseGameOption(host, "Reset game");
    const confirmation = host.getByRole("dialog", { name: "Reset this game?", exact: true });
    await expect(confirmation).toBeInViewport({ ratio: 1 });
    await confirmation.getByRole("button", { name: "Keep playing", exact: true }).click();
    await expect(host.getByRole("group", { name: "Placement confirmation" })).toBeVisible();
    expect((await latestSnapshot(phones[0]!)).version).toBe(progressed.version);
    await chooseGameOption(host, "Reset game");
    await screenshot(host, testInfo, `host-reset-${variant}-confirmation`);
    await confirmation.getByRole("button", { name: "Reset game", exact: true }).click();
    await expectPhase([host, ...phones], "setup-settlement", activeName);
    await expect(host.getByRole("group", { name: "Placement confirmation" })).toHaveCount(0);
    await expect(host.getByRole("img", { name: /'s (settlement|road|ship) at / })).toHaveCount(0);
    for (const [index, phone] of phones.entries()) {
      const reset = await latestSnapshot(phone);
      expect(reset.game).toEqual({ ...initialSnapshots[index]!.game, gameId: reset.game!.gameId });
      expect(reset.game!.gameId).not.toBe(initial.game!.gameId);
      expect(reset.version).toBe(progressed.version + 1);
      expect(reset.playerId).toBe(initial.players[index]!.id);
      expect(reset.privatePlayer!.resources).toEqual(emptyResources());
      expect(reset.players).toEqual(initial.players);
      expect(await phone.evaluate(() => Object.entries(sessionStorage))).toEqual(credentials[index]);
      await expect(phone.getByRole("region", { name: "Dice tray", exact: true })).toBeVisible();
      await noHorizontalOverflow(phone);
    }
    await host.getByRole("button", { name: /^Place settlement at/ }).first().click();
    await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
    await expectPhase([host, ...phones], "setup-road", activeName);
  });
}

test("host Return to lobby ends a running game for everyone with the same island and players", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const mapCodeInput = host.getByRole("textbox", { name: "Map code", exact: true });
  const mapCode = await mapCodeInput.inputValue();
  const names = ["Ada", "Grace", "Linus"];
  const phones: Page[] = [];
  for (const name of names) {
    const phone = await multiplayer.newPage(name, true);
    phones.push(phone);
    await requestSeat(phone, invitation, name);
    await host.getByRole("button", { name: `Admit ${name}`, exact: true }).click();
  }
  await host.getByRole("button", { name: "Start game", exact: true }).click();
  await expect(host.getByTestId("game-phase")).toHaveAttribute("data-phase", "setup-settlement");
  for (const phone of phones) await expect(phone.getByTestId("game-phase")).toHaveAttribute("data-phase", "setup-settlement");
  const initial = await latestSnapshot(phones[0]!);
  const credentials = await Promise.all(phones.map(phone => phone.evaluate(() => Object.entries(sessionStorage))));
  await host.getByRole("button", { name: /^Place settlement at/ }).first().click();
  await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
  await expect(host.getByTestId("game-phase")).toHaveAttribute("data-phase", "setup-road");
  await expect(host.getByRole("img", { name: /'s settlement at / })).toHaveCount(1);
  const progressed = await latestSnapshot(phones[0]!);
  const progressedSettlements = await Promise.all(phones.map(async phone => (await latestSnapshot(phone)).game!.capabilities!.pieceCounts.settlements));
  expect(progressedSettlements.reduce((sum, count) => sum + count, 0)).toBe(1);

  for (const phone of phones) {
    await phone.getByRole("button", { name: "Game", exact: true }).click();
    await expect(phone.getByRole("button", { name: "Return to lobby", exact: true })).toHaveCount(0);
    await phone.keyboard.press("Escape");
  }

  await chooseGameOption(host, "Return to lobby");
  const confirmation = host.getByRole("dialog", { name: "Return to the lobby?", exact: true });
  await expect(confirmation).toContainText("same island and players");
  await expect(confirmation).toBeInViewport({ ratio: 1 });
  await confirmation.getByRole("button", { name: "Keep playing", exact: true }).click();
  await expect(host.getByTestId("game-phase")).toHaveAttribute("data-phase", "setup-road");
  expect((await latestSnapshot(phones[0]!)).version).toBe(progressed.version);

  await chooseGameOption(host, "Return to lobby");
  await screenshot(host, testInfo, "host-return-to-lobby-confirmation");
  await confirmation.getByRole("button", { name: "Return to lobby", exact: true }).click();
  await expect(host.getByRole("heading", { name: "Scan. Join. Settle in.", exact: true })).toBeVisible();
  // The lobby keeps the same island and roster.
  await expect(mapCodeInput).toHaveValue(mapCode);
  await expect(host.getByRole("list", { name: "Players", exact: true })).toContainText("Ada");
  for (const [index, phone] of phones.entries()) {
    const lobby = await latestSnapshot(phone);
    expect(lobby.game).toBeNull();
    expect(lobby.version).toBe(progressed.version + 1);
    expect(lobby.players.map(player => player.name)).toEqual(names);
    expect(lobby.playerId).toBe(initial.players[index]!.id);
    expect(await phone.evaluate(() => Object.entries(sessionStorage))).toEqual(credentials[index]);
    await expect(phone.getByRole("heading", { name: `Welcome, ${names[index]}.`, exact: true })).toBeVisible();
    await expect(phone.getByText("Your seat is reserved. The host will start when everyone is connected.", { exact: true })).toBeVisible();
  }

  await host.getByRole("button", { name: "Start game", exact: true }).click();
  await expect(host.getByTestId("game-phase")).toHaveAttribute("data-phase", "setup-settlement");
  await expect.poll(async () => (await latestSnapshot(phones[0]!)).game?.phase.type).toBe("setup-settlement");
  const restarted = await latestSnapshot(phones[0]!);
  await expectPhase([host, ...phones], "setup-settlement",
    restarted.game!.players.find(player => player.id === restarted.game!.activePlayerId)!.name);
  await expect(host.getByRole("button", { name: "Copy map code", exact: true })).toContainText(mapCode);
  await expect(host.getByRole("img", { name: /'s settlement at / })).toHaveCount(0);
  expect(restarted.game!.capabilities!.pieceCounts).toEqual({ settlements: 0, cities: 0, roads: 0, ships: 0 });
  expect(restarted.game!.gameId).not.toBe(initial.game!.gameId);
  for (const phone of phones) await expect(phone.getByRole("region", { name: "Dice tray", exact: true })).toBeVisible();
});

test("room Game menu shares navigation and preserves host and player leave behavior", async ({ multiplayer, isMobile }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  await host.getByRole("button", { name: "Game", exact: true }).click();
  await expect(host.getByRole("group", { name: "Game menu" }).getByRole("button")).toHaveText(["Help", "Settings", "Leave room"]);
  await expect(host.getByRole("group", { name: "Game menu" }).getByRole("combobox", { name: "Language", exact: true })).toBeVisible();
  await host.keyboard.press("Escape");
  const phone = await multiplayer.newPage("Alex", true);
  await requestSeat(phone, invitation, "Alex");
  await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
  await phone.getByRole("button", { name: "Game", exact: true }).click();
  await expect(phone.getByRole("group", { name: "Game menu" }).getByRole("button")).toHaveText(["Help", "Leave room"]);
  await expect(phone.getByRole("group", { name: "Game menu" }).getByRole("combobox", { name: "Language", exact: true })).toBeVisible();
  await phone.keyboard.press("Escape");
  for (let player = 0; player < 2; player++) await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Start game", exact: true }).click();
  await expect(host.getByTestId("game-phase")).toHaveAttribute("data-active-player", "Alex", { timeout: 15_000 });

  for (const [name, page, options] of [
    ["host", host, ["Help", "Table activity", "Settings", "Reset game", "Return to lobby", "Show invitation", "Leave room"]],
    ["phone", phone, ["Help", "Players & bank", "Table activity", "Settings", "Leave room"]],
  ] as const) {
    if (isMobile) await page.setViewportSize({ width: 320, height: 568 });
    if (name === "phone") {
      // The private player screen has no header bar; its Game menu lives in the turn controls.
      await expect(page.getByRole("banner")).toHaveCount(0);
      await expect(page.locator(".private-turn").getByRole("button", { name: "Game", exact: true })).toBeVisible();
    }
    const gameButton = page.getByRole("button", { name: "Game", exact: true });
    const menu = page.getByRole("group", { name: "Game menu", exact: true });
    const languageSelector = menu.getByRole("combobox", { name: "Language", exact: true });
    const content = name === "host" ? page.getByTestId("game-phase") : page.getByLabel("Your hand and actions", { exact: true });
    const bounds = await content.boundingBox();
    await expect(gameButton).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("button", { name: "Leave room", exact: true })).toBeHidden();
    await expect(page.getByRole("combobox")).toHaveCount(0);
    await gameButton.focus();
    await page.keyboard.press("Enter");
    await expect(gameButton).toHaveAttribute("aria-expanded", "true");
    await expect(menu).toBeInViewport({ ratio: 1 });
    await expect(menu.getByRole("button")).toHaveText([...options]);
    for (const option of await menu.getByRole("button").all()) {
      await expect(option).toBeInViewport({ ratio: 1 });
      expect((await option.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await expect(languageSelector).toBeInViewport({ ratio: 1 });
    expect((await languageSelector.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await content.boundingBox()).toEqual(bounds);
    await screenshot(page, testInfo, `${name}-game-menu`);
    await page.keyboard.press("Tab");
    await expect(menu.getByRole("button", { name: "Help", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(gameButton).toBeFocused();
    await page.keyboard.press("Space");
    await expect(menu).toBeVisible();
    await (name === "host" ? page.locator("header") : page.locator(".private-player-summary")).click({ position: { x: 8, y: 8 } });
    await expect(menu).toBeHidden();
    await gameButton.focus();
    await page.keyboard.press("Enter");
    for (let step = 0; step < options.length; step++) await page.keyboard.press("Tab");
    await expect(languageSelector).toBeFocused();
    await languageSelector.selectOption("ja");
    await expect(page.locator("html")).toHaveAttribute("lang", "ja");
    await expect(page.getByRole("group", { name: "ゲームメニュー", exact: true })).toBeVisible();
    await page.getByRole("combobox", { name: "言語", exact: true }).selectOption("en");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(menu).toBeVisible();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(menu).toBeHidden();

    await chooseGameOption(page, "Help");
    const help = page.getByRole("dialog", { name: "Help", exact: true });
    await expect(help).toBeInViewport({ ratio: 1 });
    await expect(help.getByRole("list", { name: "Available builds and purchases" }).getByRole("listitem")).toHaveCount(4);
    await expect(help.getByRole("list", { name: "All development cards" }).getByRole("listitem")).toHaveCount(5);
    await expect(help).toContainText("One shared board, private phones.");
    await expect(help).not.toContainText("not a secure multiplayer room");
    await screenshot(page, testInfo, `${name}-room-help`);
    await page.keyboard.press("Escape");
    await expect(gameButton).toBeFocused();
    await expect(menu).toBeHidden();

    await chooseGameOption(page, "Leave room");
    const confirmation = page.getByRole("dialog", { name: name === "host" ? "Close this room?" : "Leave this room?", exact: true });
    await expect(confirmation).toContainText(name === "host" ? "ends the game for everyone" : "Your seat stays reserved");
    await confirmation.getByRole("button", { name: "Keep playing", exact: true }).click();
    await expect(confirmation).toHaveCount(0);
    await expect(gameButton).toBeFocused();
    await chooseGameOption(page, "Leave room");
    await page.keyboard.press("Escape");
    await expect(confirmation).toHaveCount(0);
    await expect(gameButton).toBeFocused();
    expect(await content.boundingBox()).toEqual(bounds);
    await noHorizontalOverflow(page);
  }

  await chooseGameOption(phone, "Leave room");
  await phone.getByRole("dialog", { name: "Leave this room?" }).getByRole("button", { name: "Leave room", exact: true }).click();
  await expect(phone.getByRole("link", { name: "Play across devices", exact: true })).toBeVisible();
  await expect(host.getByRole("status").filter({ hasText: "Alex disconnected" })).toBeVisible();
  await phone.goto(invitation);
  await expect(phone.getByLabel("Your hand and actions", { exact: true })).toBeVisible();
  await expect(host.getByRole("status").filter({ hasText: "Alex disconnected" })).toHaveCount(0);
  await chooseGameOption(host, "Leave room");
  await host.getByRole("dialog", { name: "Close this room?" }).getByRole("button", { name: "Leave room", exact: true }).click();
  await expect(host.getByRole("link", { name: "Play across devices", exact: true })).toBeVisible();
  const roomClosed = phone.getByRole("dialog", { name: "Room closed", exact: true });
  await expect(roomClosed).toBeVisible();
  await roomClosed.getByRole("button", { name: "Close dialog", exact: true }).click();
  await expect(phone.getByRole("status").filter({ hasText: "Offline" })).toBeVisible();
  await chooseGameOption(phone, "Help");
  await expect(phone.getByRole("dialog", { name: "Help", exact: true })).toBeVisible();
});

test("room Game settings update the shared board and persist across play modes", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const map = host.locator(".board-viewport");
  await chooseGameOption(host, "Settings");
  const settings = host.getByRole("dialog", { name: "Settings", exact: true });
  const blockedLocations = settings.getByRole("checkbox", { name: "Show blocked settlement locations", exact: true });
  const water = settings.getByRole("checkbox", { name: "Fill board with water", exact: true });
  await expect(blockedLocations).toBeChecked();
  await expect(water).not.toBeChecked();
  await expect(blockedLocations).toHaveAccessibleDescription(/distance rule prevents building/);
  await expect(water).toHaveAccessibleDescription(/entire map area/);
  await blockedLocations.uncheck();
  await water.check();
  await screenshot(host, testInfo, "room-board-settings");
  await host.keyboard.press("Escape");
  await expect(host.getByRole("button", { name: "Game", exact: true })).toBeFocused();
  await expect(map).toHaveCSS("background-image", /radial-gradient/);

  const phone = await multiplayer.newPage("Alex", true);
  await requestSeat(phone, invitation, "Alex");
  await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
  for (let player = 0; player < 2; player++) await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Start game", exact: true }).click();
  await expect(host.getByTestId("game-phase")).toHaveAttribute("data-active-player", "Alex", { timeout: 15_000 });
  await host.getByRole("button", { name: /^Place settlement at / }).first().click();
  await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
  await expectPhase([host, phone], "setup-road", "Alex");
  await expect(map).toHaveCSS("background-image", /radial-gradient/);
  const markers = host.getByRole("img", { name: /^Settlement blocked at / });
  await expect(markers).toHaveCount(0);
  const bounds = await map.boundingBox();
  const targets = host.getByRole("button", { name: /^Build road at / });
  const labels = await targets.evaluateAll(elements => elements.map(element => element.getAttribute("aria-label")));
  const snapshot = await latestSnapshot(phone);

  await chooseGameOption(host, "Settings");
  await blockedLocations.check();
  await water.uncheck();
  await settings.getByRole("button", { name: "Close dialog", exact: true }).click();
  await expect(markers.first()).toBeVisible();
  await expect(map).toHaveCSS("background-image", "none");
  expect(await map.boundingBox()).toEqual(bounds);
  expect(await targets.evaluateAll(elements => elements.map(element => element.getAttribute("aria-label")))).toEqual(labels);
  expect((await latestSnapshot(phone)).version).toBe(snapshot.version);
  await screenshot(host, testInfo, "room-board-settings-applied");
  await chooseGameOption(host, "Settings");
  await blockedLocations.uncheck();
  await water.check();
  await host.keyboard.press("Escape");
  await expect.poll(() => host.evaluate(() => [localStorage.getItem("catania.showBlockedSettlementLocations"), localStorage.getItem("catania.fillBoardWithWater")])).toEqual(["false", "true"]);

  await chooseGameOption(host, "Leave room");
  await host.getByRole("dialog", { name: "Close this room?" }).getByRole("button", { name: "Leave room", exact: true }).click();
  await expect(host.getByRole("link", { name: "Play across devices", exact: true })).toBeVisible();
  await expect(map).toHaveCSS("background-image", /radial-gradient/);
  await hostGame(host);
  await chooseGameOption(host, "Settings");
  await expect(blockedLocations).not.toBeChecked();
  await expect(water).toBeChecked();
});

test("lobby shows required seats and lets the host add or remove computer players", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const readiness = host.getByRole("status").filter({ hasText: "seats filled" });
  const openSeats = host.getByRole("list", { name: "Open seats", exact: true });
  const roster = host.getByRole("list", { name: "Players", exact: true });
  const addComputer = host.getByRole("button", { name: "Add computer", exact: true });
  const startGame = host.getByRole("button", { name: "Start game", exact: true });
  await expect(readiness).toContainText("3 more players needed to start.");
  await expect(readiness).toHaveAttribute("data-ready", "false");
  await expect(openSeats.getByRole("listitem")).toHaveCount(4);
  await expect(openSeats.getByText("Player needed", { exact: true })).toHaveCount(3);
  await expect(openSeats.getByText("Optional fourth player", { exact: true })).toBeVisible();
  await expect(startGame).toHaveAttribute("aria-describedby", "lobby-readiness");

  const phone = await multiplayer.newPage("Alex", true);
  await requestSeat(phone, invitation, "Alex");
  await expect(host.getByRole("button", { name: "Admit Alex", exact: true })).toBeVisible();
  await expect(readiness).toContainText("3 more players needed to start.");
  await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
  await expect(readiness).toContainText("2 more players needed to start.");
  await expect(phone.getByRole("status").filter({ hasText: "seats filled" })).toContainText("2 more players needed to start.");
  await expect(phone.getByRole("button", { name: "Add computer", exact: true })).toHaveCount(0);
  await expect(phone.getByRole("button", { name: /^Add computer to seat / })).toHaveCount(0);
  await noHorizontalOverflow(host);
  await screenshot(host, testInfo, "lobby-missing-players");

  await addComputer.click();
  await expect(readiness).toContainText("1 more player needed to start.");
  await expect(readiness).toHaveAttribute("data-ready", "false");
  await expect(startGame).toBeDisabled();
  await expect(roster.getByRole("img", { name: "Computer player", exact: true })).toHaveCount(1);
  await expect(roster.getByText("Computer", { exact: true })).toHaveCount(0);
  await addComputer.click();
  await expect(readiness).toContainText("Ready to start with 3 players.");
  await expect(readiness).toHaveAttribute("data-ready", "true");
  await expect(startGame).toBeEnabled();
  await expect(openSeats.getByRole("listitem")).toHaveCount(1);
  await expect(openSeats.getByText("Optional fourth player", { exact: true })).toBeVisible();
  await expect(phone.getByRole("button", { name: /^Remove Computer / })).toHaveCount(0);
  await noHorizontalOverflow(host);
  await screenshot(host, testInfo, "lobby-human-and-computers");

  await openSeats.getByRole("button", { name: "Add computer to seat 4", exact: true }).click();
  await expect(readiness).toContainText("Ready to start with 4 players.");
  await expect(addComputer).toBeDisabled();
  await expect(openSeats).toHaveCount(0);
  await expect(roster.getByRole("listitem")).toHaveCount(4);
  await host.getByRole("button", { name: "Remove Computer 1", exact: true }).click();
  await host.getByRole("button", { name: "Remove Computer 2", exact: true }).click();
  await expect(readiness).toContainText("1 more player needed to start.");
  await expect(readiness).toHaveAttribute("data-ready", "false");
  await expect(startGame).toBeDisabled();
  await addComputer.click();
  await expect(startGame).toBeEnabled();
  await expect(roster.getByText("Alex", { exact: true })).toBeVisible();
  await expect(roster.getByText("Computer 3", { exact: true })).toBeVisible();
  await host.setViewportSize({ width: 320, height: 844 });
  await noHorizontalOverflow(host);
  await screenshot(host, testInfo, "lobby-computers-compact");
});

test("host renames computer players and colored avatars replace dots before names", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const phone = await multiplayer.newPage("Alex", true);
  await requestSeat(phone, invitation, "Alex");
  await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  const roster = host.getByRole("list", { name: "Players", exact: true });
  await expect(roster.getByRole("img", { name: "Computer player", exact: true })).toHaveCount(2);
  await expect(roster.getByRole("img", { name: "Human player", exact: true })).toHaveCount(1);
  const human = roster.getByRole("listitem").filter({ has: host.getByText("Alex", { exact: true }) });
  const humanNameBounds = await human.getByText("Alex", { exact: true }).boundingBox();
  const humanAvatar = human.getByRole("img", { name: "Human player", exact: true });
  const humanAvatarBounds = await humanAvatar.boundingBox();
  expect(humanAvatarBounds!.x + humanAvatarBounds!.width).toBeLessThanOrEqual(humanNameBounds!.x);
  const humanColor = (await latestSnapshot(phone)).players.find(player => player.name === "Alex")!.color;
  expect(await humanAvatar.evaluate((element, color) => {
    const reference = document.createElement("span");
    reference.style.color = color;
    return getComputedStyle(element).color === reference.style.color;
  }, humanColor)).toBe(true);
  await expect(human.getByText("Connected", { exact: true })).toBeVisible();
  await expect(roster.getByText("Computer", { exact: true })).toHaveCount(0);
  await expect(host.getByRole("button", { name: "Rename Alex", exact: true })).toHaveCount(0);
  await expect(phone.getByRole("button", { name: /^Rename / })).toHaveCount(0);
  await host.getByRole("button", { name: "Rename Computer 1", exact: true }).click();
  const dialog = host.getByRole("dialog", { name: "Rename computer", exact: true });
  const input = dialog.getByLabel("Computer name", { exact: true });
  const save = dialog.getByRole("button", { name: "Save name", exact: true });
  await expect(input).toHaveValue("Computer 1");
  await input.fill("");
  await expect(save).toBeDisabled();
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await input.fill("  aLeX  ");
  await expect(save).toBeDisabled();
  await expect(dialog.getByText("That name is already in the room. Choose another name.", { exact: true })).toBeVisible();
  await input.fill("Computer 2");
  await expect(save).toBeDisabled();
  await input.fill("Atlas");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(host.getByRole("button", { name: "Rename Computer 1", exact: true })).toBeFocused();
  await host.getByRole("button", { name: "Rename Computer 1", exact: true }).click();
  await input.fill("  Atlas  ");
  await save.click();
  await expect(dialog).toHaveCount(0);
  const renamed = roster.getByRole("listitem").filter({ has: host.getByRole("button", { name: "Rename Atlas", exact: true }) });
  await expect(renamed.getByRole("img", { name: "Computer player", exact: true })).toBeVisible();
  await expect(renamed.getByRole("button", { name: "Remove Atlas", exact: true })).toBeVisible();
  await expect(phone.getByRole("list", { name: "Players", exact: true }).getByText("Atlas", { exact: true })).toBeVisible();
  const nameBounds = await renamed.getByRole("button", { name: "Rename Atlas", exact: true }).boundingBox();
  const avatarBounds = await renamed.getByRole("img", { name: "Computer player", exact: true }).boundingBox();
  expect(avatarBounds!.x + avatarBounds!.width).toBeLessThanOrEqual(nameBounds!.x);
  await expect(renamed.getByRole("img")).toHaveCount(1);
  await noHorizontalOverflow(host);
  await screenshot(host, testInfo, "lobby-renamed-computer");
  await host.setViewportSize({ width: 320, height: 844 });
  await host.getByRole("button", { name: "Rename Atlas", exact: true }).click();
  await input.fill("Harbor Master");
  await noHorizontalOverflow(host);
  await screenshot(host, testInfo, "rename-computer-compact");
  await input.press("Enter");
  await expect(roster.getByRole("button", { name: "Rename Harbor Master", exact: true })).toBeVisible();
  await noHorizontalOverflow(host);
  await screenshot(host, testInfo, "lobby-avatars-compact");
});

test("lobby leaves a 16px gap below navigation and omits redundant copy", async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  await hostGame(host);
  await expect(host.getByText("One island. Your own hand.", { exact: true })).toHaveCount(0);
  await expect(host.getByText("Shuffle until you find your island. Starting the game keeps this exact map.", { exact: true })).toHaveCount(0);
  await expect(host.getByText("Play with three or four human or computer players. Turn order is randomized when the game starts.", { exact: true })).toHaveCount(0);
  const header = await host.getByRole("banner").boundingBox();
  const island = await host.getByRole("region", { name: "Island preview", exact: true }).boundingBox();
  expect(island!.y - header!.y - header!.height).toBeCloseTo(16, 0);
  await noHorizontalOverflow(host);
  await screenshot(host, testInfo, "lobby-navigation-gap");
});

test("desktop lobby fits the map left and invitation above players right without scrolling", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  await host.setViewportSize({ width: 1440, height: 1000 });
  await hostGame(host);
  await expect(host.getByText("Shared board / Connected", { exact: true })).toHaveCount(0);
  await expect(host.getByRole("button", { name: "Victory points to win", exact: true }).locator("svg").filter({ visible: true })).toHaveCount(2);
  await expect(host.getByRole("heading", { name: "Your island awaits.", exact: true })).toHaveCSS("font-size", "20px");
  await expect(host.getByRole("heading", { name: "Scan. Join. Settle in.", exact: true })).toHaveCSS("font-size", "20px");
  await expect(host.getByRole("heading", { name: "Who is joining?", exact: true })).toHaveCSS("font-size", "20px");
  for (const playerCount of [0, 4]) {
    if (playerCount === 4) {
      for (let player = 0; player < 4; player++) await host.getByRole("button", { name: "Add computer", exact: true }).click();
    }
    for (const viewport of [{ width: 1440, height: 1000 }, { width: 1366, height: 768 }, { width: 1024, height: 720 }]) {
      await host.setViewportSize(viewport);
      await expect.poll(() => host.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body.scrollHeight))).toBeLessThanOrEqual(viewport.height);
      await noHorizontalOverflow(host);
      const header = await host.getByRole("banner").boundingBox();
      const main = await host.getByRole("main").boundingBox();
      expect(main!.y).toBeCloseTo(header!.y + header!.height, 0);
      const invitation = host.getByRole("img", { name: "Scan to join this game", exact: true });
      await expect(invitation).toBeInViewport({ ratio: 1 });
      expect((await invitation.boundingBox())!.width).toBeGreaterThanOrEqual(144);
      if (viewport.height === 1000) expect((await invitation.boundingBox())!.width).toBe(240);
      const map = host.getByRole("region", { name: "Island map. Use the zoom controls to enlarge, then scroll or drag to pan.", exact: true });
      await expect(map).toBeInViewport({ ratio: 1 });
      expect((await map.boundingBox())!.height).toBeGreaterThanOrEqual(400);
      const mapScroll = await map.evaluate(element => ({
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
      }));
      expect(mapScroll.scrollWidth).toBeLessThanOrEqual(mapScroll.clientWidth);
      expect(mapScroll.scrollHeight).toBeLessThanOrEqual(mapScroll.clientHeight);
      const islandBounds = await host.getByRole("region", { name: "Island preview", exact: true }).boundingBox();
      const invitationBounds = await host.getByRole("region", { name: "Room invitation", exact: true }).boundingBox();
      const playersBounds = await host.locator(".multiplayer-lobby-players").boundingBox();
      expect(islandBounds!.y - header!.y - header!.height).toBeCloseTo(16, 0);
      expect(islandBounds!.x + islandBounds!.width).toBeLessThanOrEqual(invitationBounds!.x);
      expect(islandBounds!.y).toBeCloseTo(invitationBounds!.y, 0);
      expect(playersBounds!.x).toBeCloseTo(invitationBounds!.x, 0);
      expect(playersBounds!.y).toBeGreaterThanOrEqual(invitationBounds!.y + invitationBounds!.height);
      const playersHeight = await host.locator(".multiplayer-lobby-players").evaluate(element => ({ content: element.scrollHeight, available: element.clientHeight }));
      expect(playersHeight.content).toBeLessThanOrEqual(playersHeight.available + 1);
      for (const button of await host.getByRole("main").getByRole("button").all()) await expect(button).toBeInViewport({ ratio: 1 });
      await screenshot(host, testInfo, `desktop-lobby-${viewport.width}-${viewport.height}-${playerCount}-players`);
    }
  }
});

test("tablet lobby keeps the island, invitation and roster in view without scrolling", async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  await hostGame(host);
  const island = host.getByRole("region", { name: "Island preview", exact: true });
  const invitation = host.getByRole("region", { name: "Room invitation", exact: true });
  const players = host.locator(".multiplayer-lobby-players");
  const map = host.getByRole("region", { name: "Island map. Use the zoom controls to enlarge, then scroll or drag to pan.", exact: true });
  const expectRosterToFit = async () => {
    const rosterHeight = await players.evaluate(element => ({ content: element.scrollHeight, available: element.clientHeight }));
    expect(rosterHeight.content).toBeLessThanOrEqual(rosterHeight.available + 1);
  };
  const expectEverythingInView = async (viewport: { width: number; height: number }, name: string) => {
    await expect.poll(() => host.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body.scrollHeight))).toBeLessThanOrEqual(viewport.height);
    await noHorizontalOverflow(host);
    await expect(map).toBeInViewport({ ratio: 1 });
    await expect(host.getByRole("img", { name: "Scan to join this game", exact: true })).toBeInViewport({ ratio: 1 });
    for (const button of await host.getByRole("main").getByRole("button").all()) await expect(button).toBeInViewport({ ratio: 1 });
    await screenshot(host, testInfo, name);
  };
  for (const playerCount of [0, 4]) {
    if (playerCount === 4) {
      for (let player = 0; player < 4; player++) await host.getByRole("button", { name: "Add computer", exact: true }).click();
    }
    for (const viewport of [{ width: 720, height: 1100 }, { width: 768, height: 1024 }]) {
      await host.setViewportSize(viewport);
      const header = (await host.getByRole("banner").boundingBox())!;
      const islandBounds = (await island.boundingBox())!;
      const invitationBounds = (await invitation.boundingBox())!;
      const playersBounds = (await players.boundingBox())!;
      expect(islandBounds.y).toBeCloseTo(header.y + header.height + 16, 0);
      expect(invitationBounds.y).toBeGreaterThanOrEqual(islandBounds.y + islandBounds.height);
      expect(playersBounds.y).toBeCloseTo(invitationBounds.y, 0);
      expect(playersBounds.x).toBeGreaterThanOrEqual(invitationBounds.x + invitationBounds.width);
      expect((await map.boundingBox())!.height).toBeGreaterThanOrEqual(280);
      await expectRosterToFit();
      await expectEverythingInView(viewport, `tablet-lobby-${viewport.width}-${viewport.height}-${playerCount}-players`);
    }
  }
  await host.setViewportSize({ width: 1023, height: 768 });
  const header = (await host.getByRole("banner").boundingBox())!;
  const islandBounds = (await island.boundingBox())!;
  const invitationBounds = (await invitation.boundingBox())!;
  const playersBounds = (await players.boundingBox())!;
  expect(islandBounds.y).toBeCloseTo(header.y + header.height + 16, 0);
  expect(islandBounds.x + islandBounds.width).toBeLessThanOrEqual(invitationBounds.x);
  expect(islandBounds.y).toBeCloseTo(invitationBounds.y, 0);
  expect(playersBounds.x).toBeCloseTo(invitationBounds.x, 0);
  expect(playersBounds.y).toBeGreaterThanOrEqual(invitationBounds.y + invitationBounds.height);
  expect((await map.boundingBox())!.height).toBeGreaterThanOrEqual(400);
  await expectRosterToFit();
  await expectEverythingInView({ width: 1023, height: 768 }, "tablet-lobby-1023x768-4-players");
});

test("lobby uses the map zoom bar theme control and ends the invitation at the copy button", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const changeTheme = host.getByRole("button", { name: "Change theme", exact: true });
  await expect(changeTheme).toHaveAttribute("title", "Change theme: Illustrated Island");
  const toolbar = host.getByRole("region", { name: "Island preview", exact: true }).locator(".board-controls");
  await expect(toolbar.getByRole("button", { name: "Change theme", exact: true })).toHaveCount(1);
  await expect(toolbar.getByRole("group", { name: "Map zoom controls", exact: true })).toBeVisible();
  await expect(host.locator(".multiplayer-lobby-players").getByRole("button", { name: "Change theme", exact: true })).toHaveCount(0);
  await expect(host.getByRole("radio")).toHaveCount(0);
  await expect(host.getByText("Use the same Wi-Fi. Each human player needs their own phone; computer players do not. This board does not occupy a player seat.", { exact: true })).toHaveCount(0);
  await expect(host.getByText("This invitation uses localhost", { exact: false })).toHaveCount(0);
  const copyInvitation = host.getByRole("button", { name: "Copy invitation", exact: true });
  expect(await copyInvitation.evaluate(element => element.parentElement?.nextElementSibling)).toBeNull();
  await expect(host.getByRole("img", { name: "Scan to join this game", exact: true })).toBeVisible();
  await expect(host.getByLabel("Game invitation", { exact: true })).toHaveValue(invitation);
  await expect(host.getByRole("region", { name: "Island preview", exact: true })).toBeVisible();
  await changeTheme.click();
  const dialog = host.getByRole("dialog", { name: "Choose your theme", exact: true });
  await expect(dialog.getByRole("radio")).toHaveCount(6);
  await expect(dialog.getByRole("button", { name: "Close dialog", exact: true })).toBeFocused();
  await dialog.getByRole("radio", { name: "Mediterranean Ceramic", exact: true }).check();
  await expect(host.getByRole("region", { name: "Island preview", exact: true }).locator(".board-surface")).toHaveAttribute("data-theme", "ceramic");
  await screenshot(host, testInfo, "lobby-theme-dialog");
  await dialog.getByRole("button", { name: "Close dialog", exact: true }).click();
  await expect(changeTheme).toBeFocused();
  await expect(changeTheme).toHaveAttribute("title", "Change theme: Mediterranean Ceramic");
  await expect(host.getByRole("radio")).toHaveCount(0);
  await noHorizontalOverflow(host);
  await testInfo.attach("lobby-viewport", {
    body: JSON.stringify(await host.evaluate(() => ({ width: innerWidth, height: innerHeight, pageHeight: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight) }))),
    contentType: "application/json",
  });
  await screenshot(host, testInfo, "compact-lobby-theme");
  await host.setViewportSize({ width: 320, height: 844 });
  await changeTheme.click();
  await noHorizontalOverflow(host);
  await dialog.getByRole("radio", { name: "Pixel-Art Kingdom", exact: true }).check();
  await host.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(changeTheme).toBeFocused();
  await expect(changeTheme).toHaveAttribute("title", "Change theme: Pixel-Art Kingdom");
  expect(await toolbar.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await noHorizontalOverflow(host);
  await screenshot(host, testInfo, "compact-lobby-theme-320px");
});

test("invitation copies inline with temporary confirmation and a selectable failure fallback", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  await host.evaluate(() => {
    const copiedInvitations: string[] = [];
    Object.assign(window, { copiedInvitations });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copiedInvitations.push(text); } } });
  });
  await host.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
  await host.clock.pauseAt(new Date("2030-01-01T00:00:01Z"));
  const input = host.getByLabel("Game invitation", { exact: true });
  const copy = host.getByRole("button", { name: "Copy invitation", exact: true });
  const confirmation = copy.getByRole("status");
  await expect(copy).toHaveAttribute("title", "Copy invitation");
  const inputBounds = await input.boundingBox();
  const copyBounds = await copy.boundingBox();
  expect(copyBounds!.x).toBeGreaterThanOrEqual(inputBounds!.x + inputBounds!.width);
  expect(copyBounds!.y).toBeCloseTo(inputBounds!.y, 0);
  expect(copyBounds!.width).toBeLessThanOrEqual(48);
  await copy.click();
  await expect(confirmation).toHaveText("Copied");
  await expect(copy).toHaveAttribute("title", "Invitation copied");
  expect(await host.evaluate(() => (window as unknown as { copiedInvitations: string[] }).copiedInvitations)).toEqual([invitation]);
  await noHorizontalOverflow(host);
  await screenshot(host, testInfo, "invitation-inline-copied");
  await host.clock.runFor(1_500);
  await copy.press("Enter");
  await host.clock.runFor(1_000);
  await expect(confirmation).toHaveText("Copied");
  await host.clock.runFor(1_000);
  await expect(confirmation).toHaveText("");
  await expect(copy).toHaveAttribute("title", "Copy invitation");
  expect(await host.evaluate(() => (window as unknown as { copiedInvitations: string[] }).copiedInvitations)).toEqual([invitation, invitation]);

  await copy.click();
  await expect(confirmation).toHaveText("Copied");
  await host.evaluate(() => { navigator.clipboard.writeText = async () => { throw new DOMException("Clipboard permission denied", "NotAllowedError"); }; });
  await copy.click();
  await expect(confirmation).toHaveText("");
  await expect(host.getByRole("alert")).toHaveText("Select and copy the invitation link to share it.");
  await input.focus();
  expect(await input.evaluate(element => {
    const input = element as HTMLInputElement;
    return input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0);
  })).toBe(invitation);
  await expect(input).toHaveValue(invitation);
  await host.evaluate(() => { navigator.clipboard.writeText = async () => { }; });
  await copy.click();
  await expect(host.getByRole("alert")).toHaveCount(0);
  await expect(confirmation).toHaveText("Copied");
  await host.setViewportSize({ width: 320, height: 844 });
  await noHorizontalOverflow(host);
  const compactInputBounds = await input.boundingBox();
  const compactCopyBounds = await copy.boundingBox();
  expect(compactCopyBounds!.x).toBeGreaterThanOrEqual(compactInputBounds!.x + compactInputBounds!.width);
  expect(compactCopyBounds!.y).toBeCloseTo(compactInputBounds!.y, 0);
  expect((await host.getByRole("img", { name: "Scan to join this game", exact: true }).boundingBox())!.width).toBeGreaterThanOrEqual(254);
  await screenshot(host, testInfo, "invitation-inline-copied-compact");
  await host.clock.runFor(2_000);
  await expect(confirmation).toHaveText("");
});

test("shared board header shows and copies the host-only map code", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const phone = await multiplayer.newPage("Alex", true);
  await requestSeat(phone, invitation, "Alex");
  await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
  for (let player = 0; player < 2; player++) await host.getByRole("button", { name: "Add computer", exact: true }).click();
  const mapSeed = await host.getByRole("textbox", { name: "Map code", exact: true }).inputValue();
  await host.getByRole("button", { name: "Start game", exact: true }).click();
  await expect(host.getByTestId("game-phase")).toHaveAttribute("data-phase", "setup-settlement");
  const copy = host.getByRole("button", { name: "Copy map code", exact: true });
  const confirmation = copy.getByRole("status");
  await expect(copy).toHaveText(mapSeed);
  await expect(copy).toHaveAttribute("title", "Copy map code");
  await expect(copy.locator("svg")).toHaveCount(2);
  await expect(copy).toBeInViewport({ ratio: 1 });
  await expect(phone.getByRole("button", { name: "Copy map code", exact: true })).toHaveCount(0);
  await host.evaluate(() => {
    const copiedMapCodes: string[] = [];
    Object.assign(window, { copiedMapCodes });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copiedMapCodes.push(text); } } });
  });
  await host.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
  await host.clock.pauseAt(new Date("2030-01-01T00:00:01Z"));
  await copy.click();
  await expect(confirmation).toHaveText("Copied");
  await expect(copy).toHaveAttribute("title", "Map code copied");
  expect(await host.evaluate(() => (window as unknown as { copiedMapCodes: string[] }).copiedMapCodes)).toEqual([mapSeed]);
  await host.clock.runFor(2_000);
  await expect(confirmation).toHaveText(mapSeed);
  await expect(copy).toHaveAttribute("title", "Copy map code");
  await host.evaluate(() => { navigator.clipboard.writeText = async () => { throw new DOMException("Clipboard permission denied", "NotAllowedError"); }; });
  await copy.click();
  await expect(confirmation).toHaveText(mapSeed);
  await expect(host.getByRole("alert")).toHaveText("Map code could not be copied.");
  await host.evaluate(() => {
    const windowWithCodes = window as unknown as { copiedMapCodes: string[] };
    navigator.clipboard.writeText = async (text: string) => { windowWithCodes.copiedMapCodes.push(text); };
  });
  await copy.click();
  await expect(host.getByRole("alert")).toHaveCount(0);
  await expect(confirmation).toHaveText("Copied");
  await host.clock.runFor(2_000);
  await selectMenuLanguage(host, "en", "ja");
  const japaneseCopy = host.getByRole("button", { name: "マップコードをコピー", exact: true });
  const japaneseConfirmation = japaneseCopy.getByRole("status");
  await expect(japaneseCopy).toHaveAttribute("title", "マップコードをコピー");
  await expect(japaneseConfirmation).toHaveText(mapSeed);
  await japaneseCopy.click();
  await expect(japaneseConfirmation).toHaveText("コピーしました");
  expect(await host.evaluate(() => (window as unknown as { copiedMapCodes: string[] }).copiedMapCodes)).toEqual([mapSeed, mapSeed, mapSeed]);
  await host.clock.runFor(2_000);
  await selectMenuLanguage(host, "ja", "en");
  await expect(copy).toHaveText(mapSeed);
  await noHorizontalOverflow(host);
  await screenshot(host, testInfo, "shared-board-map-code");
});

test("host map seed toolbar automatically loads complete codes across languages and widths", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  await hostGame(host);
  for (const language of ["en", "ja"] as const) {
    if (language === "ja") await selectMenuLanguage(host, "en", "ja");
    const labels = language === "ja"
      ? { preview: "島のプレビュー", code: "マップコード", replay: "このマップを再現", copy: "マップコードをコピー", shuffle: "島の配置をシャッフル" }
      : { preview: "Island preview", code: "Map code", replay: "Replay map", copy: "Copy map code", shuffle: "Shuffle island preview" };
    const preview = host.getByRole("region", { name: labels.preview, exact: true });
    const toolbar = preview.locator(".board-surface > .board-header-controls").getByRole("form", { name: labels.code, exact: true });
    const input = toolbar.getByRole("textbox", { name: labels.code, exact: true });
    const shuffle = toolbar.getByRole("button", { name: labels.shuffle, exact: true });
    await expect(toolbar.getByRole("button", { name: labels.replay, exact: true })).toHaveCount(0);
    await expect(toolbar.getByRole("button")).toHaveCount(2);
    await expect(toolbar.getByRole("button", { name: labels.copy, exact: true })).toBeEnabled();
    await expect(input).toHaveAttribute("maxlength", "8");
    const islandLayout = () => preview.locator('svg g[role="img"]').evaluateAll(elements => elements.map(element => element.getAttribute("aria-label")));
    for (const width of [1440, 390, 320]) {
      await host.setViewportSize({ width, height: 900 });
      await expect(toolbar).toBeVisible();
      await expect(toolbar.locator("label > span")).toBeVisible();
      expect(await toolbar.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      await input.fill("testmap2");
      await expect(input).toHaveValue(/^TESTMAP2$/i);
      const selectedIsland = await islandLayout();
      await input.fill("225DV7H");
      expect(await islandLayout()).toEqual(selectedIsland);
      await expect(host.getByRole("alert")).toHaveCount(0);
      await input.press("4");
      await expect.poll(islandLayout).not.toEqual(selectedIsland);
      await input.fill("testmap2");
      await expect(input).toHaveValue(/^TESTMAP2$/i);
      await expect.poll(islandLayout).toEqual(selectedIsland);
      await input.press("Enter");
      expect(await islandLayout()).toEqual(selectedIsland);
      await shuffle.click();
      await expect(input).not.toHaveValue("TESTMAP2");
      await expect.poll(islandLayout).not.toEqual(selectedIsland);
      expect(await input.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      await input.fill("");
      await expect(host.getByRole("alert")).toHaveCount(0);
      await expect(shuffle).toBeEnabled();
      await input.fill("TESTMAP2");
      await expect(input).toHaveValue("TESTMAP2");
      await expect.poll(islandLayout).toEqual(selectedIsland);
      await noHorizontalOverflow(host);
      await screenshot(host, testInfo, `host-map-seed-${language}-${width}`);
    }
    const selectedIsland = await islandLayout();
    await input.fill("TESTMAP");
    await input.press("Enter");
    await expect(host.getByRole("alert")).toHaveText(language === "ja"
      ? "8文字の有効なマップコードを入力してください。"
      : "Enter a valid 8-character map code.");
    expect(await islandLayout()).toEqual(selectedIsland);
    await input.fill("INVALID?");
    await expect(host.getByRole("alert")).toHaveCount(1);
    expect(await islandLayout()).toEqual(selectedIsland);
    await input.fill("225DV7H4");
    await expect(host.getByRole("alert")).toHaveCount(0);
    await expect.poll(islandLayout).not.toEqual(selectedIsland);
  }
});

for (const shuffleCount of [0, 2]) {
  test(`host starts with the lobby map after ${shuffleCount} shuffles`, { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
    const host = await multiplayer.newPage("Host");
    const invitation = await hostGame(host);
    const preview = host.getByRole("region", { name: "Island preview", exact: true });
    const islandLayout = (context: Locator) => context.locator('svg g[role="img"]').evaluateAll(elements => elements.map(element => ({
      label: element.getAttribute("aria-label"),
      points: element.querySelector("polygon")?.getAttribute("points") ?? null,
      transform: element.getAttribute("transform"),
    })));
    await expect(preview.locator('svg g[role="img"]')).toHaveCount(29);
    await expect(preview.getByRole("button", { name: /^Place settlement at / })).toHaveCount(0);
    let selectedIsland = await islandLayout(preview);
    for (let shuffle = 0; shuffle < shuffleCount; shuffle++) {
      await preview.getByRole("button", { name: "Shuffle island preview", exact: true }).click();
      await expect.poll(() => islandLayout(preview)).not.toEqual(selectedIsland);
      selectedIsland = await islandLayout(preview);
    }
    await host.getByRole("button", { name: "Change theme", exact: true }).click();
    const themeDialog = host.getByRole("dialog", { name: "Choose your theme", exact: true });
    await themeDialog.getByRole("radio", { name: /Mediterranean Ceramic/ }).check();
    await themeDialog.getByRole("button", { name: "Close dialog", exact: true }).click();
    await expect(preview.locator(".board-surface")).toHaveAttribute("data-theme", "ceramic");
    expect(await islandLayout(preview)).toEqual(selectedIsland);
    const phone = await multiplayer.newPage("Alex", true);
    await requestSeat(phone, invitation, "Alex");
    await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
    await host.getByRole("button", { name: "Add computer", exact: true }).click();
    await host.getByRole("button", { name: "Add computer", exact: true }).click();
    await expect(phone.getByRole("heading", { name: "Welcome, Alex.", exact: true })).toBeVisible();
    await expect(phone.getByRole("button", { name: "Shuffle island preview", exact: true })).toHaveCount(0);
    await expect(phone.getByRole("region", { name: "Island preview", exact: true })).toHaveCount(0);
    expect(await latestSnapshot(phone)).not.toHaveProperty("previewBoard");
    expect(await islandLayout(preview)).toEqual(selectedIsland);
    await preview.getByRole("button", { name: "Zoom in", exact: true }).click();
    await expect(preview.getByLabel("Zoom level", { exact: true })).toHaveText("125%");
    await preview.getByRole("button", { name: "Zoom out", exact: true }).click();
    await expect(preview.getByLabel("Zoom level", { exact: true })).toHaveText("100%");
    await noHorizontalOverflow(host);
    await screenshot(host, testInfo, "selected-lobby-map");
    if (shuffleCount === 2) {
      await host.setViewportSize({ width: 320, height: 844 });
      await noHorizontalOverflow(host);
      expect(await preview.locator(".board-controls").evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      await screenshot(host, testInfo, "selected-lobby-map-compact");
    }
    await host.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
    await host.clock.pauseAt(new Date("2030-01-01T00:00:01Z"));
    await host.getByRole("button", { name: "Start game", exact: true }).click();
    const board = host.getByRole("region", { name: "Shared game board", exact: true });
    await expect.poll(() => islandLayout(board)).toEqual(selectedIsland);
    await expect(board.getByRole("img", { name: "Robber on desert; production blocked", exact: true })).toBeVisible();
    await expect(board.locator(".board-surface")).toHaveAttribute("data-theme", "ceramic");
    await expect(preview).toHaveCount(0);
    await expect(host.getByRole("button", { name: "Shuffle island preview", exact: true })).toHaveCount(0);
    await noHorizontalOverflow(host);
    await screenshot(host, testInfo, "started-selected-map");
  });
}

test("host removes a human seat and the phone needs fresh admission to rejoin", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const phone = await multiplayer.newPage("Alex", true);
  await requestSeat(phone, invitation, "Alex");
  await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  const startGame = host.getByRole("button", { name: "Start game", exact: true });
  await expect(startGame).toBeEnabled();
  await expect(phone.getByRole("button", { name: /^Remove / })).toHaveCount(0);
  const storageKey = `catania:multiplayer:${new URLSearchParams(new URL(invitation).hash.slice(1)).get("host")}`;
  await expect.poll(() => phone.evaluate(key => sessionStorage.getItem(key), storageKey)).not.toBeNull();
  const previousCredential = await phone.evaluate(key => sessionStorage.getItem(key), storageKey);
  await phone.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
  await phone.clock.pauseAt(new Date("2030-01-01T00:00:01Z"));
  await host.getByRole("button", { name: "Remove Alex", exact: true }).click();
  await expect(host.getByRole("status").filter({ hasText: "seats filled" })).toContainText("1 more player needed to start.");
  await expect(startGame).toBeDisabled();
  await expect(phone.getByRole("alert")).toContainText("removed");
  await expect(phone.getByRole("heading", { name: "Not connected", exact: true })).toBeVisible();
  await expect(phone.getByRole("heading", { name: "Welcome, Alex.", exact: true })).toHaveCount(0);
  await expect(phone.getByRole("list", { name: "Players", exact: true })).toHaveCount(0);
  expect(await phone.evaluate(key => sessionStorage.getItem(key), storageKey)).toBeNull();
  await phone.clock.runFor(4_000);
  await expect(host.getByRole("button", { name: "Admit Alex", exact: true })).toHaveCount(0);
  await screenshot(phone, testInfo, "removed-human-notification");
  await phone.getByRole("button", { name: "Reconnect", exact: true }).click();
  await expect(host.getByRole("button", { name: "Admit Alex", exact: true })).toBeVisible();
  await expect(startGame).toBeDisabled();
  await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
  await expect(phone.getByRole("heading", { name: "Welcome, Alex.", exact: true })).toBeVisible();
  await expect.poll(() => phone.evaluate(key => sessionStorage.getItem(key), storageKey)).not.toBe(previousCredential);
  await expect(startGame).toBeEnabled();
  await noHorizontalOverflow(host);
  await screenshot(host, testInfo, "human-readmitted-after-removal");
});

test("shared tabletop shows only single-device player seats and map at desktop and mobile sizes", async ({ multiplayer, isMobile }, testInfo) => {
  const playerCount = isMobile ? 4 : 3;
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const phone = await multiplayer.newPage("AlexandertheExplorer", true);
  await requestSeat(phone, invitation, "AlexandertheExplorer");
  await host.getByRole("button", { name: "Admit AlexandertheExplorer", exact: true }).click();
  for (let player = 1; player < playerCount; player++) await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Start game", exact: true }).click();
  await expect(host.getByTestId("game-phase")).toHaveAttribute("data-active-player", "AlexandertheExplorer", { timeout: 15_000 });
  const snapshot = await latestSnapshot(phone);
  const game = snapshot.game!;
  const board = host.getByRole("region", { name: "Shared game board", exact: true });
  await expect(board.locator(".board-viewport")).toHaveCSS("scrollbar-width", "none");
  const roster = host.getByRole("list", { name: "Players", exact: true });
  const viewports = isMobile ? [{ width: 390, height: 844 }, { width: 844, height: 390 }, { width: 320, height: 568 }, { width: 768, height: 1024 }, { width: 820, height: 1180 }, { width: 1024, height: 768 }]
    : [{ width: 1440, height: 900 }, { width: 1280, height: 720 }, { width: 1024, height: 768 }, { width: 768, height: 1024 }, { width: 820, height: 1180 }];

  for (const viewport of viewports) {
    await host.setViewportSize(viewport);
    const boardBounds = (await board.boundingBox())!;
    const rosterBounds = (await roster.boundingBox())!;
    await expect(host.getByRole("button", { name: "Game", exact: true })).toBeInViewport({ ratio: 1 });
    await expect(board).toBeInViewport({ ratio: 1 });
    await expect(board.getByRole("group", { name: "Map zoom controls" })).toBeInViewport({ ratio: 1 });
    expect(boardBounds.y).toBeGreaterThanOrEqual(rosterBounds.y + rosterBounds.height);
    expect(boardBounds.width).toBe(rosterBounds.width);
    expect(boardBounds.height).toBeGreaterThan(viewport.height * 0.45);
    await expect(roster.getByRole("listitem")).toHaveCount(playerCount);
    const highestScore = Math.max(...game.players.map(player => player.score));
    for (const [index, player] of game.players.entries()) {
      const seat = roster.getByRole("listitem").filter({ has: host.getByText(player.name, { exact: true }) });
      await expect(seat.locator(".player-number")).toHaveText(player.control === "human" ? player.name.trim()[0]!.toUpperCase() : String(index + 1));
      await expect(seat.locator(".player-score > .font-serif")).toHaveText(String(player.score));
      await expect(seat.getByRole("img", { name: `${player.resourceCount} resource cards`, exact: true })).toBeVisible();
      await expect(seat.getByRole("img", { name: `${player.developmentCount} development cards`, exact: true })).toBeVisible();
      await expect(seat.locator(".player-seat")).toHaveClass(player.id === game.activePlayerId ? /player-seat-active/ : /^(?!.*player-seat-active)/);
      if (player.score === highestScore && game.players.some(other => other.score < highestScore)) await expect(seat.locator(".player-seat")).toHaveClass(/player-seat-leading/);
      expect(await seat.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      const row = await seat.locator(".player-number, .player-name, .player-card-counts, .player-score").evaluateAll(elements => elements.map(element => {
        const bounds = element.getBoundingClientRect();
        return { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom, center: bounds.top + bounds.height / 2 };
      }));
      const stacked = await seat.locator(".player-seat > div").evaluate(element => getComputedStyle(element).display === "grid");
      if (stacked) {
        expect(Math.abs(row[1]!.center - row[0]!.center)).toBeLessThan(1);
        expect(row[2]!.top).toBeGreaterThanOrEqual(row[1]!.bottom);
        expect(row[3]!.left).toBeGreaterThanOrEqual(row[1]!.right);
      } else {
        for (let index = 1; index < row.length; index++) {
          expect(Math.abs(row[index]!.center - row[0]!.center)).toBeLessThan(1);
          expect(row[index]!.left).toBeGreaterThanOrEqual(row[index - 1]!.right);
        }
      }
      await expect(seat.locator(".player-card-counts")).toHaveCSS("flex-direction", "row");
    }
    if (viewport.width < 700) {
      await roster.getByRole("listitem").last().scrollIntoViewIfNeeded();
      await expect(roster.getByRole("listitem").last()).toBeInViewport({ ratio: 1 });
      expect(await roster.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
      await roster.getByRole("listitem").first().scrollIntoViewIfNeeded();
      expect(await board.boundingBox()).toEqual(boardBounds);
    } else {
      expect(await roster.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      await expect(roster.getByRole("listitem").first()).toBeInViewport({ ratio: 1 });
      await expect(roster.getByRole("listitem").last()).toBeInViewport({ ratio: 1 });
    }
    await noHorizontalOverflow(host);
    expect(await host.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body.scrollHeight))).toBeLessThanOrEqual(viewport.height);
    const tableStatus = host.getByRole("region", { name: "Table status", exact: true });
    await expect(tableStatus).toBeVisible();
    const statusIsland = tableStatus.locator(".shared-status-island");
    await expect(statusIsland).not.toContainText("AlexandertheExplorer");
    await expect(statusIsland).not.toContainText("Place settlement");
    const turnBadge = statusIsland.locator(".shared-turn-badge");
    await expect(turnBadge).toHaveText("Setup");
    await expect(turnBadge.locator(".shared-turn-dot")).toBeVisible();
    const sharedDice = tableStatus.getByRole("group", { name: "Shared dice", exact: true });
    await expect(sharedDice).toBeVisible();
    await expect(sharedDice.locator(".roll-die")).toHaveCount(2);
    expect(await statusIsland.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    const statusIslandBounds = (await statusIsland.boundingBox())!;
    const turnBadgeBounds = (await turnBadge.boundingBox())!;
    const sharedDiceBounds = (await sharedDice.boundingBox())!;
    for (const childBounds of [turnBadgeBounds, sharedDiceBounds]) {
      expect(childBounds.x).toBeGreaterThanOrEqual(statusIslandBounds.x);
      expect(childBounds.x + childBounds.width).toBeLessThanOrEqual(statusIslandBounds.x + statusIslandBounds.width + 1);
    }
    await expect(tableStatus.getByRole("region", { name: "Resource bank", exact: true })).toBeVisible();
    const diceChart = tableStatus.getByRole("figure", { name: "Dice rolls", exact: true });
    await expect(diceChart).toBeVisible();
    await expect(diceChart.getByRole("img")).toHaveCount(11);
    if (viewport.width >= 700) {
      const chartBounds = (await diceChart.boundingBox())!;
      const bankBounds = (await tableStatus.getByRole("region", { name: "Resource bank", exact: true }).boundingBox())!;
      expect(chartBounds.x).toBeGreaterThan(statusIslandBounds.x + statusIslandBounds.width);
      expect(bankBounds.x).toBeGreaterThan(chartBounds.x + chartBounds.width);
      expect(Math.abs(chartBounds.y - statusIslandBounds.y)).toBeLessThan(2);
      expect(Math.abs(bankBounds.y - statusIslandBounds.y)).toBeLessThan(2);
    }
    for (const name of ["Your cards", "Build a little bigger", "Turn status", "Dice tray", "Roll result"]) {
      await expect(host.getByRole("region", { name, exact: true, includeHidden: true })).toHaveCount(0);
    }
    await expect(host.getByRole("navigation", { name: "Game views", includeHidden: true })).toHaveCount(0);
    await expect(host.getByRole("button", { name: /^(Build road|Build settlement|Upgrade to city|Roll the dice|End turn|Make a trade|Buy a card)$/, includeHidden: true })).toHaveCount(0);
    await screenshot(host, testInfo, `shared-board-${viewport.width}-${viewport.height}`);
  }

  await board.getByRole("button", { name: /^Place settlement at / }).first().click();
  await expect(board.getByRole("button", { name: "Confirm placement", exact: true })).toBeInViewport({ ratio: 1 });
  await expect(board.getByRole("group", { name: "Placement confirmation", exact: true }).locator(".placement-confirmation-player")).toHaveText("AlexandertheExplorer");
  await board.getByRole("button", { name: "Confirm placement", exact: true }).click();
  await expectPhase([host, phone], "setup-road", "AlexandertheExplorer");
  await expect(board.getByRole("img", { name: /AlexandertheExplorer's settlement at / }).locator("text")).toHaveText("A");
  await expect(roster.getByRole("listitem").filter({ has: host.getByText("AlexandertheExplorer", { exact: true }) }).locator(".player-number")).toHaveText("A");
});

test("Seafarers lobby selection synchronizes phones and allows coastal ships and ship movement on the shared board", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  await selectGameVersion(host, "seafarers");
  await expect(host.locator(".terrain-hex")).toHaveCount(42);
  const phone = await multiplayer.newPage("Alex", true);
  await requestSeat(phone, invitation, "Alex");
  await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  expect((await latestSnapshot(phone)).variant).toBe("seafarers");
  await host.getByRole("button", { name: "Start game", exact: true }).click();
  const seafarersMapSeed = (await host.getByRole("button", { name: "Copy map code", exact: true }).innerText()).trim();
  const seafarersBoard = createBoard(seededRandom(seafarersMapSeed), "seafarers");
  const initialPirateTileId = pirateStartTileId(seafarersBoard);
  for (let placement = 0; placement < 2; placement++) {
    await expectPhase([host, phone], "setup-settlement", "Alex");
    const legalVertexLabels = await host.getByRole("button", { name: /^Place settlement at vertex-\d+$/ }).evaluateAll(
      elements => elements.map(element => element.getAttribute("aria-label")!),
    );
    const legalVertexIds = legalVertexLabels.map(label => label.replace("Place settlement at ", ""));
    const vertexId = legalVertexIds.find(id => {
      const vertex = seafarersBoard.vertices.find(candidate => candidate.id === id)!;
      return seafarersBoard.edges.some(edge => vertex.edgeIds.includes(edge.id) &&
        seafarersBoard.tiles.some(tile => tile.terrain === "sea" && tile.id !== initialPirateTileId && edge.vertexIds.every(vertexId => tile.vertexIds.includes(vertexId))));
    })!;
    expect(vertexId).toBeDefined();
    await host.getByRole("button", { name: `Place settlement at ${vertexId}`, exact: true }).click();
    await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
    await expectPhase([host, phone], "setup-road", "Alex");
    await expect(phone.getByRole("button", { name: "Choose ships", exact: true })).toHaveCount(0);
    await expect(host.getByRole("button", { name: "Choose ships", exact: true })).toHaveCount(0);
    const legalEdgeLabels = await host.getByRole("button", { name: /^Build (?:road|ship) at edge-\d+$/ }).evaluateAll(
      elements => elements.map(element => element.getAttribute("aria-label")!),
    );
    const legalEdgeIds = legalEdgeLabels.map(label => label.replace(/^Build (?:road|ship) at /, ""));
    const coastalEdgeId = legalEdgeIds.find(id => {
      const edge = seafarersBoard.edges.find(candidate => candidate.id === id)!;
      const adjacentTiles = seafarersBoard.tiles.filter(tile => edge.vertexIds.every(vertexId => tile.vertexIds.includes(vertexId)));
      return adjacentTiles.some(tile => tile.terrain === "sea" && tile.id !== initialPirateTileId);
    })!;
    expect(coastalEdgeId).toBeDefined();
    const target = host.getByRole("button", { name: new RegExp(`^Build (road|ship) at ${coastalEdgeId}$`) });
    await expect(target).toBeVisible();
    await target.click();
    const routeDialog = host.getByRole("group", { name: "Placement confirmation" });
    const shipChoice = routeDialog.getByRole("button", { name: "Build ship", exact: true });
    if (await shipChoice.isVisible()) {
      await expect(routeDialog.getByText("Road or ship here?", { exact: true })).toBeVisible();
      await shipChoice.click();
    } else {
      await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
    }
  }
  await expect(phone.getByRole("button", { name: "Roll the dice", exact: true })).toBeEnabled({ timeout: 45_000 });
  await host.evaluate(() => {
    Object.defineProperty(crypto, "getRandomValues", { configurable: true, value: (values: Uint32Array) => values.fill(0) });
  });
  await phone.getByRole("button", { name: "Roll the dice", exact: true }).click();
  await expectPhase([host, phone], "actions", "Alex");
  await phone.getByRole("button", { name: "Move ship", exact: true }).click();
  await host.getByRole("button", { name: /^Move ship at / }).first().click();
  await host.getByRole("button", { name: /^Move ship at / }).first().click();
  await expect(host.getByText("Move the ship here?", { exact: true })).toBeVisible();
  const before = (await latestSnapshot(phone)).privatePlayer!.resources;
  await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
  await expect.poll(async () => (await latestSnapshot(phone)).game!.shipMoved).toBe(true);
  expect((await latestSnapshot(phone)).privatePlayer!.resources).toEqual(before);
  await noHorizontalOverflow(host);
  await privateScreenFits(phone);
  await screenshot(host, testInfo, "seafarers-shared-ships");
  await screenshot(phone, testInfo, "seafarers-private-controls");
});

test("Foggy World synchronizes cell-first discovery, cell-specific nodes, and phone route choices", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  await selectGameVersion(host, "foggy-world");
  const mapCode = host.getByRole("textbox", { name: "Map code", exact: true });
  await mapCode.fill("77889999");
  await mapCode.press("Enter");
  const phones = new Map<string, Page>();
  for (const name of ["Alex", "Sam", "Taylor"]) {
    const phone = await multiplayer.newPage(name, true);
    phones.set(name, phone);
    await requestSeat(phone, invitation, name);
    await host.getByRole("button", { name: `Admit ${name}`, exact: true }).click();
  }
  await host.getByRole("button", { name: "Start game", exact: true }).click();
  const activeName = (await host.getByTestId("game-phase").getAttribute("data-active-player"))!;
  const phone = phones.get(activeName)!;
  await expectPhase([host, ...phones.values()], "setup-reveal", activeName);
  const initial = await latestSnapshot(phone);
  expect(initial.boardTargets).toBeUndefined();
  expect(initial.game!.board).toBeUndefined();
  expect(initial.game!.capabilities!.fogWorld).toBe(true);
  await expect(host.getByRole("button", { name: /^Place settlement at / })).toHaveCount(0);
  await expect(host.getByRole("button", { name: /^Choose starting cell at / })).toHaveCount(42);
  await host.getByRole("button", { name: "Choose starting cell at tile-0", exact: true }).click();
  await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
  await expect(host.getByRole("img", { name: /Unexplored fog; terrain and number concealed/ })).toHaveCount(41);
  await expect(host.getByRole("img", { name: /'s settlement at / })).toHaveCount(0);
  await expect(host.getByRole("button", { name: /^Choose starting cell at / })).toHaveCount(41);
  await expect(host.getByRole("button", { name: "Choose starting cell at tile-0", exact: true })).toHaveCount(0);
  await expect(host.getByRole("button", { name: /^Place settlement at / })).toHaveCount(0);
  for (const viewer of phones.values()) {
    await expect.poll(async () => (await latestSnapshot(viewer)).version).toBeGreaterThan(initial.version);
    const snapshot = await latestSnapshot(viewer);
    expect(snapshot.game!.board).toBeUndefined();
    expect(snapshot.boardTargets).toBeUndefined();
    expect(JSON.stringify(snapshot)).not.toContain("fogDiscoveryDeck");
    expect(JSON.stringify(snapshot)).not.toContain("fogDiscoveriesByTileId");
  }
  await expectPhase([host, ...phones.values()], "setup-reveal", activeName);
  for (const viewer of phones.values()) {
    const snapshot = await latestSnapshot(viewer);
    expect(snapshot.game!.phase).toEqual({ type: "setup-reveal" });
    expect(snapshot.game!.capabilities!.pieceCounts.settlements).toBe(0);
  }
  await host.getByRole("button", { name: "Choose starting cell at tile-1", exact: true }).click();
  await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
  await expectPhase([host, ...phones.values()], "setup-settlement", activeName);
  const foggyBoardModel = createBoard(seededRandom("77889999"), "foggy-world");
  const expectedTileOneVertices = foggyBoardModel.tiles.find(tile => tile.id === "tile-1")!.vertexIds.toSorted();
  const actualTileOneVertices = (await host.getByRole("button", { name: /^Place settlement at vertex-\d+$/ }).evaluateAll(
    elements => elements.map(element => element.getAttribute("aria-label")!.replace("Place settlement at ", "")),
  )).toSorted();
  expect(actualTileOneVertices).toEqual(expectedTileOneVertices);
  await expect(host.getByRole("button", { name: /^Choose starting cell at / })).toHaveCount(0);
  await expect(host.getByRole("img", { name: /'s settlement at / })).toHaveCount(0);
  for (const viewer of phones.values()) {
    const snapshot = await latestSnapshot(viewer);
    expect(snapshot.game!.phase).toEqual({ type: "setup-settlement", tileId: "tile-1" });
    expect(snapshot.game!.board).toBeUndefined();
  }
  expect((await latestSnapshot(phone)).privatePlayer!.resources).toEqual({ ...emptyResources(), grain: 1 });
  await expect(host.getByRole("img", { name: /Unexplored fog; terrain and number concealed/ })).toHaveCount(40);
  await host.getByRole("button", { name: "Place settlement at vertex-3", exact: true }).click();
  await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
  await expectPhase([host, ...phones.values()], "setup-road", activeName);
  await expect(phone.getByRole("button", { name: "Choose ships", exact: true })).toHaveCount(0);
  await expect(host.getByRole("button", { name: "Build road at edge-3", exact: true })).toBeVisible();
  await expect(host.getByRole("button", { name: "Build road at edge-2", exact: true })).toHaveCount(0);
  await host.getByRole("button", { name: "Build road at edge-3", exact: true }).click();
  const routeDialog = host.getByRole("group", { name: "Placement confirmation" });
  await expect(routeDialog.getByText("Road or ship here?", { exact: true })).toBeVisible();
  await routeDialog.getByRole("button", { name: "Build ship", exact: true }).click();
  await expect(host.getByRole("img", { name: `${activeName}'s ship at edge-3`, exact: true })).toBeVisible();
  await expect.poll(async () => (await latestSnapshot(phone)).game!.capabilities!.pieceCounts.ships).toBe(1);
  for (const viewer of phones.values()) {
    await expect.poll(async () => (await latestSnapshot(viewer)).game!.phase.type).toBe("setup-reveal");
    const snapshot = await latestSnapshot(viewer);
    expect(snapshot.game!.activePlayerId).not.toBe(initial.game!.activePlayerId);
  }
  for (const [tileId, vertexId, edgeId] of [
    ["tile-2", "vertex-7", "edge-7"],
    ["tile-13", "vertex-39", "edge-46"],
  ]) {
    await host.getByRole("button", { name: `Choose starting cell at ${tileId}`, exact: true }).click();
    await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
    await host.getByRole("button", { name: `Place settlement at ${vertexId}`, exact: true }).click();
    await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
    const snapshot = await latestSnapshot(phone);
    const currentPhone = phones.get(snapshot.game!.players.find(player => player.id === snapshot.game!.activePlayerId)!.name)!;
    await expect(currentPhone.getByRole("button", { name: "Choose roads", exact: true })).toHaveCount(0);
    await host.getByRole("button", { name: `Build road at ${edgeId}`, exact: true }).click();
    const routeDialog = host.getByRole("group", { name: "Placement confirmation" });
    await expect(routeDialog).toBeVisible();
    const roadChoice = routeDialog.getByRole("button", { name: "Build road", exact: true });
    if (await roadChoice.isVisible()) await roadChoice.click();
    else await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
    await expect.poll(async () => (await latestSnapshot(phone)).game!.phase.type).toBe("setup-reveal");
  }
  await expect(host.getByRole("button", { name: "Choose starting cell at tile-1", exact: true })).toHaveCount(0);
  await expect(host.getByRole("button", { name: "Choose starting cell at tile-12", exact: true })).toBeVisible();
  await expect(host.getByRole("button", { name: "Place settlement at vertex-9", exact: true })).toBeVisible();
  for (const viewer of phones.values()) {
    const snapshot = await latestSnapshot(viewer);
    expect(snapshot.game!.board).toBeUndefined();
    expect(snapshot.boardTargets).toBeUndefined();
    expect(JSON.stringify(snapshot)).not.toContain("fogDiscoveriesByTileId");
  }
  const fogCountBeforeReuse = await host.getByRole("img", { name: /Unexplored fog; terrain and number concealed/ }).count();
  const before = await latestSnapshot(phone);
  await host.getByRole("button", { name: "Place settlement at vertex-9", exact: true }).click();
  await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
  await expect.poll(async () => (await latestSnapshot(phone)).game!.phase).toEqual({ type: "setup-road", vertexId: "vertex-9" });
  const reused = await latestSnapshot(phone);
  await expect(host.getByRole("img", { name: /Unexplored fog; terrain and number concealed/ })).toHaveCount(fogCountBeforeReuse);
  expect(reused.game!.bank.grain).toBe(before.game!.bank.grain - 1);
  await expect(host.getByRole("button", { name: /^Place settlement at / })).toHaveCount(0);
  expect(await host.getByRole("button", { name: /^Build (?:road|ship) at / }).count()).toBeGreaterThan(0);
  const currentPhone = phones.get(reused.game!.players.find(player => player.id === reused.game!.activePlayerId)!.name)!;
  await expect(currentPhone.getByRole("button", { name: "Choose ships", exact: true })).toHaveCount(0);
  await expect(host.getByRole("button", { name: "Choose roads", exact: true })).toHaveCount(0);
  await expect(host.getByRole("button", { name: /^Build (road|ship) at / }).first()).toBeVisible();
  await noHorizontalOverflow(host);
  await privateScreenFits(phone);
  await screenshot(host, testInfo, "foggy-world-shared-nodes");
});

test("Seafarers gold choices are available off-turn on a narrow phone and send only selected bank resources", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  snapshot.variant = "seafarers";
  snapshot.game!.variant = "seafarers";
  snapshot.game!.activePlayerId = snapshot.game!.players.find(player => player.id !== snapshot.playerId)!.id;
  snapshot.game!.phase = { type: "gold", required: { [snapshot.playerId!]: 2 } };
  snapshot.game!.bank = { wood: 1, brick: 0, wool: 0, grain: 0, ore: 1 };
  await present();
  const choices = phone.getByRole("dialog", { name: "Choose 2 gold resources", exact: true });
  await expect(choices).toBeVisible();
  await expect(choices.getByRole("columnheader")).toHaveText(["Resource", "In hand", "Pick"]);
  await expect(choices.getByRole("row").filter({ has: phone.getByRole("rowheader", { name: "Wool" }) }).getByRole("cell"))
    .toHaveText(["5", "Out of stock"]);
  const collect = choices.getByRole("button", { name: "Collect 2 resources", exact: true });
  const progress = choices.getByRole("status");
  const addOre = choices.getByRole("button", { name: "Add Ore", exact: true });
  const removeOre = choices.getByRole("button", { name: "Remove Ore", exact: true });
  await expect(collect).toBeDisabled();
  await expect(removeOre).toBeDisabled();
  await addOre.click();
  await expect(addOre).toBeDisabled();
  await expect(progress).toHaveText("Selected 1 of 2");
  await choices.getByRole("button", { name: "Add Wood", exact: true }).click();
  await expect(collect).toBeEnabled();
  await removeOre.click();
  await expect(collect).toBeDisabled();
  await addOre.click();
  await expect(progress).toHaveText("Selected 2 of 2");
  await expect(collect).toBeInViewport({ ratio: 1 });
  await privateScreenFits(phone);
  await screenshot(phone, testInfo, "seafarers-gold-choice");
  await collect.click();
  await expect.poll(async () => (await sentActions(phone)).at(-1)).toMatchObject({
    type: "action", action: { type: "choose-gold", resources: { wood: 1, brick: 0, wool: 0, grain: 0, ore: 1 } },
  });
});

test("Japanese gold picker shows the available count and keeps Collect visible across screen sizes", { tag: "@desktop-only" }, async ({ multiplayer }) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  await selectMenuLanguage(phone, "en", "ja");
  const game = snapshot.game!;
  game.phase = { type: "gold", required: { [snapshot.playerId!]: 2 } };
  game.bank = { wood: 0, brick: 0, wool: 0, grain: 0, ore: 1 };
  await present();
  const choices = phone.getByRole("dialog", { name: "金鉱から資源を1枚選ぶ", exact: true });
  await expect(choices.getByRole("status")).toHaveText("1枚中0枚を選択");
  await expect(choices.getByRole("columnheader")).toHaveText(["資源", "手札", "選択"]);
  const collect = choices.getByRole("button", { name: "資源を1枚受け取る", exact: true });
  await expect(collect).toBeDisabled();
  await choices.getByRole("button", { name: "鉱石を追加", exact: true }).click();
  await expect(collect).toBeEnabled();
  for (const viewport of [{ width: 320, height: 568 }, { width: 768, height: 840 }, { width: 1440, height: 1000 }]) {
    await phone.setViewportSize(viewport);
    await expect(collect).toBeInViewport({ ratio: 1 });
    expect(await choices.evaluate(dialog => dialog.scrollWidth)).toBeLessThanOrEqual(
      await choices.evaluate(dialog => dialog.clientWidth),
    );
  }
});

test("one private phone plays with two computers that complete setup automatically", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const phone = await multiplayer.newPage("Alex", true);
  await requestSeat(phone, invitation, "Alex");
  await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await expect(phone.getByRole("list", { name: "Players", exact: true }).getByRole("listitem")).toHaveCount(3);
  await host.getByRole("button", { name: "Start game", exact: true }).click();

  // Only the human's two settlements and roads are placed through the shared board.
  for (let placement = 0; placement < 2; placement++) {
    await expect(host.getByTestId("game-phase")).toHaveAttribute("data-active-player", "Alex", { timeout: 15_000 });
    await expectPhase([host, phone], "setup-settlement", "Alex");
    await host.getByRole("button", { name: /^Place settlement at / }).first().click();
    await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
    await expectPhase([host, phone], "setup-road", "Alex");
    await host.getByRole("button", { name: /^Build road at / }).first().click();
    await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
  }
  const tradeRequest = phone.getByRole("dialog", { name: "Trade request", exact: true });
  await phone.addLocatorHandler(tradeRequest, async dialog => {
    await dialog.getByRole("button", { name: "Decline", exact: true }).click();
  });
  await expect(phone.getByRole("button", { name: "Roll the dice", exact: true })).toBeEnabled({ timeout: 20_000 });
  await phone.removeLocatorHandler(tradeRequest);
  await expectPhase([host, phone], "roll", "Alex");
  const snapshots = await receivedSnapshots(phone);
  // Computers earlier in turn order may already have built more by the human's first roll.
  const completedSetup = snapshots.find(snapshot => snapshot.game?.phase.type === "roll" && snapshot.game.turnNumber === 1)?.game;
  expect(completedSetup?.capabilities?.pieceCounts).toEqual({ settlements: 2, cities: 0, roads: 2, ships: 0 });
  expect(await host.getByRole("img", { name: /'s settlement at / }).count()).toBeGreaterThanOrEqual(6);
  expect(await host.getByRole("img", { name: /'s road at / }).count()).toBeGreaterThanOrEqual(6);
  const computerTurns = snapshots.filter(snapshot => snapshot.game?.players.find(player => player.id === snapshot.game?.activePlayerId)?.control === "computer");
  expect(computerTurns.length).toBeGreaterThan(0);
  for (const snapshot of computerTurns) {
    expect(snapshot.boardTargets).toBeUndefined();
    expect(snapshot.game!.board).toBeUndefined();
    expect(snapshot.privatePlayer?.name).toBe("Alex");
    for (const player of snapshot.game!.players) {
      expect(player).not.toHaveProperty("resources");
      expect(player).not.toHaveProperty("developmentCards");
    }
  }
  await expect(host.getByRole("region", { name: "Your cards", exact: true, includeHidden: true })).toHaveCount(0);
  await expect(host.getByRole("button", { name: "Add computer", exact: true })).toHaveCount(0);
  await expect(host.getByRole("button", { name: /^Rename / })).toHaveCount(0);
  await expect(host.getByRole("button", { name: /^Remove / })).toHaveCount(0);
  await noHorizontalOverflow(host);
  await noHorizontalOverflow(phone);
  await screenshot(host, testInfo, "computer-setup-complete");
  await screenshot(phone, testInfo, "human-private-hand-with-computers");
});

test("phone landing menu opens the settings dialog", { tag: "@desktop-only" }, async ({ multiplayer }) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const phone = await multiplayer.newPage("Phone", true);
  await phone.goto(invitation);
  await phone.getByRole("button", { name: "Menu", exact: true }).click();
  await phone.getByRole("group", { name: "Main menu", exact: true }).getByRole("button", { name: "Settings", exact: true }).click();
  const settings = phone.getByRole("dialog", { name: "Settings", exact: true });
  await expect(settings.getByRole("checkbox", { name: "Vibrate when your turn starts", exact: true })).toBeChecked();
  await settings.getByRole("button", { name: "Close dialog", exact: true }).click();
  await expect(settings).toHaveCount(0);
});

test("private phone vibrates when its turn arrives and the settings toggle silences it", { tag: "@desktop-only" }, async ({ multiplayer }) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const phone = await multiplayer.newPage("Alex", true);
  await phone.addInitScript(() => {
    const vibrations: (number | number[])[] = [];
    navigator.vibrate = ((pattern: VibratePattern) => {
      vibrations.push(typeof pattern === "number" ? pattern : Array.from(pattern));
      return true;
    }) as typeof navigator.vibrate;
    (window as Window & { vibrations?: (number | number[])[] }).vibrations = vibrations;
  });
  await requestSeat(phone, invitation, "Alex");
  await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
  for (let player = 0; player < 2; player++) await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
  await host.clock.pauseAt(new Date("2030-01-01T00:00:01Z"));
  await host.getByRole("button", { name: "Start game", exact: true }).click();
  await expect(phone.getByTestId("game-phase")).toBeVisible();

  const vibrations = () => phone.evaluate(() => (window as Window & { vibrations?: (number | number[])[] }).vibrations ?? []);
  const snapshot = await latestSnapshot(phone);
  const computer = snapshot.game!.players.find(player => player.control === "computer")!;
  snapshot.version += 100;

  // Presentation only: the host's engine stays untouched and rejects these fixture versions.
  async function present(activePlayerId: string, activePlayerName: string) {
    snapshot.version++;
    snapshot.game!.activePlayerId = activePlayerId;
    const frame = encodeWireMessage({ type: "snapshot", snapshot });
    await host.evaluate(bytes => {
      const channel = (window as unknown as ObservedWindow).multiplayerProbe.channels.find(channel => channel.readyState === "open")!;
      channel.send(Uint8Array.from(bytes));
    }, Array.from(frame));
    await expect.poll(async () => (await latestSnapshot(phone)).version).toBe(snapshot.version);
    await expect(phone.getByTestId("game-phase")).toHaveAttribute("data-active-player", activePlayerName);
  }

  // A computer's turn stays silent; the turn arriving at the phone vibrates once.
  await present(computer.id, computer.name);
  expect(await vibrations()).toEqual([]);
  await present(snapshot.playerId!, "Alex");
  await expect.poll(vibrations).toEqual([[80, 60, 80]]);

  await chooseGameOption(phone, "Settings");
  const settings = phone.getByRole("dialog", { name: "Settings", exact: true });
  await settings.getByRole("checkbox", { name: "Vibrate when your turn starts", exact: true }).uncheck();
  await settings.getByRole("button", { name: "Close dialog", exact: true }).click();
  await expect.poll(() => phone.evaluate(() => localStorage.getItem("catania.vibrateOnYourTurn"))).toBe("false");

  await present(computer.id, computer.name);
  await present(snapshot.playerId!, "Alex");
  expect(await vibrations()).toEqual([[80, 60, 80]]);
});

test("computer turns run without phones or shared-board input", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  await hostGame(host);
  for (let player = 0; player < 3; player++) {
    await host.getByRole("button", { name: "Add computer", exact: true }).click();
  }
  await host.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
  await host.clock.pauseAt(new Date("2030-01-01T00:00:01Z"));
  await host.getByRole("button", { name: "Start game", exact: true }).click();
  await expect(host.getByTestId("game-phase")).toHaveAttribute("data-phase", "setup-settlement");
  await expect(host.getByRole("button", { name: /^Place settlement at / })).toHaveCount(0);
  await expect(host.getByRole("button", { name: /^Build (road|settlement|city)$/, includeHidden: true })).toHaveCount(0);
  await host.clock.runFor(450);
  await expect(host.getByRole("img", { name: /'s settlement at / })).toHaveCount(1);
  await expect(host.getByTestId("game-phase")).toHaveAttribute("data-phase", "setup-road");
  await expect(host.getByRole("button", { name: /^Build road at / })).toHaveCount(0);
  await host.clock.runFor(11 * 450);
  await expect(host.getByRole("img", { name: /'s settlement at / })).toHaveCount(6);
  await expect(host.getByRole("img", { name: /'s road at / })).toHaveCount(6);
  await expect(host.getByTestId("game-phase")).toHaveAttribute("data-phase", "roll");
  await host.clock.runFor(450);
  await expect(host.getByTestId("game-phase")).not.toHaveAttribute("data-phase", "roll");
  await screenshot(host, testInfo, "automatic-computer-turn");
  await chooseGameOption(host, "Leave room");
  await host.getByRole("dialog", { name: "Close this room?" }).getByRole("button", { name: "Leave room", exact: true }).click();
  await host.clock.runFor(2_000);
  await expect(host.getByRole("link", { name: "Play across devices", exact: true })).toBeVisible();
});

test("private player header matches the single-device hand and total score", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  const game = snapshot.game!;
  const player = snapshot.privatePlayer!;
  const statistics = game.players.find(other => other.id === player.id)!;
  player.name = "AlexandertheExplorer";
  statistics.name = player.name;
  player.resources = { wood: 19, brick: 19, wool: 19, grain: 19, ore: 19 };
  player.developmentCards = [{ id: "development-1", kind: "knight", purchasedTurn: 1 }, { id: "development-2", kind: "victory-point", purchasedTurn: 1 }];
  statistics.resourceCount = 95;
  statistics.developmentCount = 2;
  statistics.knightsPlayed = 12;
  statistics.longestRoad = 15;
  statistics.score = 7;
  statistics.islands = 2;
  snapshot.privateScore = 8;
  game.awards = { largestArmy: player.id, longestRoad: player.id };
  await present();

  const header = phone.getByRole("region", { name: "Your current resources", exact: true });
  await expect(header.getByRole("heading")).toHaveCount(0);
  await expect(header.locator(".player-seat")).toHaveCount(0);
  const summary = phone.getByRole("region", { name: "Your player summary", exact: true });
  const seat = summary.locator(".player-seat");
  await expect(seat.getByText("95 cards", { exact: true })).toBeVisible();
  await expect(seat.getByText("95 cards", { exact: true })).toHaveClass(/card-count-at-risk/);
  await expect(seat.getByRole("img", { name: "1 victory point cards", exact: true })).toBeVisible();
  await expect(seat.locator(".player-number")).toHaveText(player.name.trim()[0]!.toUpperCase());
  const playerColor = await phone.evaluate(color => { const style = document.createElement("span").style; style.backgroundColor = color; return style.backgroundColor; }, player.color);
  await expect(seat.locator(".player-number")).toHaveCSS("background-color", playerColor);
  await expect(seat.locator(".player-name")).toHaveText(player.name);
  await expect(seat).toHaveClass(/player-seat-active/);
  await expect(seat).toHaveClass(/player-seat-leading/);
  await expect(seat.locator(".player-score > span")).toHaveText(["VP", "8"]);
  await expect(seat).not.toContainText("total");
  for (const label of ["95 resource cards", "2 development cards", "12 knights played", "15 connected roads", "Largest Army (+2 victory points)", "Longest Road (+2 victory points)", "Island bonus: 1 island (+2 victory points)"]) {
    await expect(seat.getByRole("img", { name: label, exact: true })).toBeVisible();
  }
  const islandAward = seat.getByRole("img", { name: "Island bonus: 1 island (+2 victory points)", exact: true });
  await expect(islandAward.locator("strong")).toHaveText("1");

  for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 667 }, { width: 844, height: 390 }, { width: 1440, height: 900 }]) {
    await phone.setViewportSize(viewport);
    await privateScreenFits(phone);
    expect(await seat.locator(".player-seat-badge").evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await summary.scrollIntoViewIfNeeded();
    await expect(summary).toBeInViewport({ ratio: 1 });
    expect(await summary.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect((await seat.locator(".player-name").boundingBox())!.width).toBeGreaterThan(30);
    for (const statistic of await seat.getByRole("img").all()) await expect(statistic).toBeInViewport({ ratio: 1 });
    const islandIconBounds = (await islandAward.locator("svg").boundingBox())!;
    const islandCountBounds = (await islandAward.locator("strong").boundingBox())!;
    expect(islandCountBounds.x - islandIconBounds.x - islandIconBounds.width).toBeCloseTo(1, 0);
    expect(islandCountBounds.y).toBeGreaterThan(islandIconBounds.y + islandIconBounds.height / 2);
    expect(islandCountBounds.y + islandCountBounds.height - islandIconBounds.y - islandIconBounds.height).toBeCloseTo(2, 0);
    const summaryBounds = (await summary.boundingBox())!;
    const handBounds = (await phone.locator(".private-hand").boundingBox())!;
    const turnBounds = (await phone.locator(".private-turn").boundingBox())!;
    if (viewport.width < 700) {
      expect(handBounds.width).toBe(summaryBounds.width);
      expect(handBounds.y - summaryBounds.y - summaryBounds.height).toBe(8);
    } else {
      expect(turnBounds.x).toBeGreaterThan(handBounds.x + handBounds.width - 1);
      expect(handBounds.y).toBeCloseTo(turnBounds.y, 0);
      expect(handBounds.y - summaryBounds.y - summaryBounds.height).toBeGreaterThanOrEqual(8);
    }
    await expect(seat.locator(".player-seat-badge")).toBeInViewport({ ratio: 1 });
    await screenshot(phone, testInfo, `private-player-header-${viewport.width}-${viewport.height}`);
  }

  const opponent = game.players.find(other => other.id !== player.id)!;
  game.activePlayerId = opponent.id;
  statistics.score = 2;
  opponent.score = 3;
  snapshot.privateScore = 4;
  await present();
  await expect(seat).not.toHaveClass(/player-seat-active/);
  await expect(seat).not.toHaveClass(/player-seat-leading/);
  await expect(seat.locator(".player-score > span")).toHaveText(["VP", "4"]);
  await expect(seat).not.toContainText("total");
  snapshot.privateScore = 2;
  player.resources = { wood: 1, brick: 1, wool: 1, grain: 1, ore: 1 };
  await present();
  await expect(seat.locator(".player-score > span")).toHaveText(["VP", "2"]);
  await expect(seat).not.toContainText("total");
  await expect(seat.getByText("5 cards", { exact: true })).not.toHaveClass(/card-count-at-risk/);
});

test("private build grid stays compact and pinned without stretching when development cards change", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  const player = snapshot.privatePlayer!;
  const dashboard = phone.getByLabel("Your hand and actions", { exact: true });
  const hand = phone.getByRole("region", { name: "Your cards", exact: true });
  const building = hand.getByRole("region", { name: "Build a little bigger", exact: true });
  const rows = building.locator(".build-options > button");
  for (const kinds of [[], ["victory-point"], ["knight", "victory-point", "road-building", "year-of-plenty", "monopoly"]] as const) {
    player.developmentCards = kinds.map((kind, index) => ({ id: `development-${index}`, kind, purchasedTurn: 1 }));
    snapshot.privateScore = kinds.some(kind => kind === "victory-point") ? 1 : 0;
    await present();
    for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 844, height: 390 }, { width: 1440, height: 1000 }, { width: 570, height: 1908 }]) {
      await phone.setViewportSize(viewport);
      await privateScreenFits(phone);
      await expect(rows).toHaveCount(4);
      const firstRowBounds = (await rows.nth(0).boundingBox())!;
      const secondRowBounds = (await rows.nth(1).boundingBox())!;
      const singleColumn = viewport.width < 700 && viewport.height >= 820;
      if (singleColumn) {
        expect(secondRowBounds.y).toBeGreaterThan(firstRowBounds.y + firstRowBounds.height - 1);
        expect(Math.abs(secondRowBounds.x - firstRowBounds.x)).toBeLessThanOrEqual(1);
      } else {
        expect(secondRowBounds.x).toBeGreaterThan(firstRowBounds.x + firstRowBounds.width - 1);
        expect(Math.abs(secondRowBounds.y - firstRowBounds.y)).toBeLessThanOrEqual(1);
      }
      for (const [index, label] of ["Build road", "Build settlement", "Upgrade to city", "Buy a card"].entries()) {
        const row = rows.nth(index);
        await expect(row).toContainText(label);
        await expect(row).toHaveAccessibleName(label);
        const geometry = await row.evaluate(element => {
          const bounds = element.getBoundingClientRect();
          const content = element.firstElementChild!;
          const icon = content.firstElementChild!.getBoundingClientRect();
          const cost = element.querySelector(".build-cost")!.getBoundingClientRect();
          return {
            width: bounds.width, height: bounds.height, parentWidth: element.parentElement!.getBoundingClientRect().width,
            iconWidth: icon.width, iconHeight: icon.height, costBottom: cost.bottom, boundsBottom: bounds.bottom,
            costLeftGap: cost.left - bounds.left, costRightGap: bounds.right - cost.right
          };
        });
        if (singleColumn) {
          expect(geometry.width).toBeGreaterThan(geometry.parentWidth * 0.9);
          expect(geometry.height).toBeGreaterThanOrEqual(48);
        } else {
          expect(geometry.width).toBeLessThan(geometry.parentWidth * 0.55);
          expect(geometry.height).toBeGreaterThanOrEqual(54);
        }
        expect(geometry.iconWidth).toBe(24);
        expect(geometry.iconHeight).toBe(24);
        expect(geometry.costBottom).toBeLessThanOrEqual(geometry.boundsBottom);
        expect(geometry.costRightGap).toBeLessThanOrEqual(geometry.costLeftGap + 1);
      }
      await expect(rows.last().locator("svg").first()).toHaveAttribute("viewBox", "0 0 24 28");
      await expect(building.getByRole("button", { name: "Make a trade", exact: true })).toHaveText("Make a trade");
      if (viewport.width < 700) {
        expect(await phone.locator(".private-turn").evaluate(element =>
          element.getBoundingClientRect().top - element.previousElementSibling!.getBoundingClientRect().bottom,
        )).toBe(8);
      } else {
        const handBounds = (await hand.boundingBox())!;
        const turnBounds = (await phone.locator(".private-turn").boundingBox())!;
        expect(turnBounds.x).toBeGreaterThan(handBounds.x + handBounds.width - 1);
      }
      await dashboard.evaluate(element => { element.scrollTop = 0; });
      await screenshot(phone, testInfo, `private-sidebar-${kinds.length}-types-${viewport.width}-${viewport.height}`);
    }
  }
  snapshot.buildMode = "city";
  await present();
  await expect(rows.nth(2)).toHaveAttribute("aria-pressed", "true");
  await expect(rows.nth(2)).toHaveClass(/border-forest bg-moss/);
  await expect(rows.nth(0)).toHaveAttribute("aria-pressed", "false");
  await expect(phone.getByRole("button", { name: "Cancel placement", exact: true })).toBeVisible();
});

test("private mobile roll screen fits Seafarers actions without clipping and emphasizes primary roll CTA", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  const game = snapshot.game!;
  const player = snapshot.privatePlayer!;
  game.variant = "seafarers";
  game.phase = { type: "roll" };
  game.dice = null;
  game.turnNumber = 2;
  player.resources = { wood: 1, brick: 1, wool: 3, grain: 1, ore: 0 };
  player.developmentCards = [];
  await present();

  await phone.setViewportSize({ width: 390, height: 844 });
  await privateScreenFits(phone);

  const hand = phone.locator(".private-hand");
  const turnControls = phone.getByRole("region", { name: "Turn controls", exact: true });
  const rollButton = turnControls.getByRole("button", { name: "Roll the dice", exact: true });

  await expect(turnControls.getByRole("heading", { name: "Your turn", exact: true })).toBeVisible();
  await expect(turnControls.getByRole("region", { name: "Dice tray", exact: true })).toBeVisible();
  await expect(hand.getByRole("heading")).toHaveCount(0);
  await expect(hand.getByText("Roll first to build or trade.", { exact: true })).toHaveCount(0);
  const summary = phone.getByRole("region", { name: "Your player summary", exact: true });
  await expect(summary.getByText("6 cards", { exact: true })).toBeVisible();
  await expect(summary.getByRole("img", { name: /victory point cards/ })).toHaveCount(0);
  const badgePosition = await summary.evaluate(region => {
    const score = region.querySelector(".player-score")!.getBoundingClientRect();
    const badge = region.querySelector(".player-seat-badge")!.getBoundingClientRect();
    return { badgeTop: badge.top, scoreBottom: score.bottom };
  });
  expect(badgePosition.badgeTop).toBeGreaterThanOrEqual(badgePosition.scoreBottom - 4);
  const rollTurnCardHeight = (await turnControls.locator(".turn-card").boundingBox())!.height;

  await expect(rollButton).toHaveCSS("background-color", "rgb(37, 59, 54)");
  await expect(rollButton).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(turnControls.locator(".turn-card")).toHaveCSS("background-color", "rgb(233, 237, 223)");
  await expect(turnControls.locator(".turn-number")).toHaveCSS("background-color", "rgb(233, 237, 223)");

  for (const label of ["Build road", "Build ship", "Build settlement", "Upgrade to city", "Move ship", "Buy a card", "Make a trade"]) {
    await expect(hand.getByRole("button", { name: label, exact: true })).toBeInViewport({ ratio: 1 });
  }
  expect(await hand.evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
  const bottomAnchor = await phone.locator(".private-dashboard").evaluate(dashboard => {
    const turn = dashboard.querySelector(".private-turn")!.getBoundingClientRect();
    return dashboard.getBoundingClientRect().bottom - turn.bottom;
  });
  expect(bottomAnchor).toBeLessThanOrEqual(4);
  await screenshot(phone, testInfo, "private-seafarers-roll-mobile");

  game.dice = [6, 2];
  game.phase = { type: "actions" };
  player.resources = { ...player.resources, wool: player.resources.wool + 1 };
  await present();
  const rollResult = turnControls.getByRole("region", { name: "Roll result", exact: true });
  await expect(rollResult).toBeVisible();
  await expect(rollResult.getByText("You received", { exact: true })).toBeVisible();
  const rewardMetrics = await rollResult.evaluate(summary => {
    const content = summary.querySelector(".roll-summary-content")!;
    const reward = summary.querySelector(".roll-summary-resource")!;
    const summaryBounds = summary.getBoundingClientRect();
    const contentBounds = content.getBoundingClientRect();
    const rewardBounds = reward.getBoundingClientRect();
    return {
      overflowY: content.scrollHeight - content.clientHeight,
      clippedBottom: rewardBounds.bottom - Math.min(summaryBounds.bottom, contentBounds.bottom),
      clippedTop: Math.max(summaryBounds.top, contentBounds.top) - rewardBounds.top,
    };
  });
  expect(rewardMetrics.overflowY).toBeLessThanOrEqual(1);
  expect(rewardMetrics.clippedBottom).toBeLessThanOrEqual(0.5);
  expect(rewardMetrics.clippedTop).toBeLessThanOrEqual(0.5);
  await expect(hand.getByText("Roll first to build or trade.", { exact: true })).toHaveCount(0);
  expect(Math.abs((await turnControls.locator(".turn-card").boundingBox())!.height - rollTurnCardHeight)).toBeLessThanOrEqual(1);
  await screenshot(phone, testInfo, "private-seafarers-roll-reward-mobile");

  game.phase = { type: "gold", required: { [player.id]: 1 } };
  await present();
  expect(Math.abs((await turnControls.locator(".turn-card").boundingBox())!.height - rollTurnCardHeight)).toBeLessThanOrEqual(1);
});

test("private build buttons explain resources, legal spots, settlement stock and city limits", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  const player = snapshot.privatePlayer!;
  const game = snapshot.game!;
  await present();
  const building = phone.getByRole("region", { name: "Build a little bigger", exact: true });
  const road = building.getByRole("button", { name: /^Build road\b/ });
  const settlement = building.getByRole("button", { name: /^Build settlement\b/ });
  const city = building.getByRole("button", { name: "Upgrade to city", exact: true });
  const explanation = building.locator("#settlement-build-explanation");
  const cityExplanation = building.locator("#city-build-explanation");
  const stockReason = "All 5 settlements are on the board. Upgrade one to a city to free a settlement piece.";
  const cityCapReason = "All 4 cities are on the board.";
  const noSettlementReason = "You have no settlements to upgrade. Build a settlement first.";

  // The empty board offers no legal spot; missing resources explain every row,
  // and the city explanation stays hidden while the upgrade is unaffordable.
  player.resources = { wood: 5, brick: 0, wool: 5, grain: 1, ore: 2 };
  await present();
  await expect(road).toBeDisabled();
  await expect(road).toHaveAttribute("title", "You need more resources.");
  await expect(settlement).toBeDisabled();
  await expect(settlement).toHaveAttribute("title", "You need more resources.");
  await expect(city).toBeDisabled();
  await expect(city).toHaveAttribute("title", "You need more resources.");
  await expect(city).not.toHaveAttribute("aria-describedby");
  await expect(cityExplanation).toHaveCount(0);
  await expect(explanation).toHaveCount(0);

  // With enough resources but no settlement on the board, the city row explains why.
  player.resources = { wood: 5, brick: 0, wool: 5, grain: 5, ore: 5 };
  await present();
  await expect(city).toBeDisabled();
  await expect(city).toHaveAttribute("title", noSettlementReason);
  await expect(city).toHaveAttribute("aria-describedby", "city-build-explanation");
  await expect(city).toHaveAccessibleDescription(noSettlementReason);
  await expect(cityExplanation).toHaveText(noSettlementReason);

  // Five settlements exhaust the stock even with resources and roads to spare.
  game.capabilities!.pieceCounts = { settlements: 5, cities: 0, roads: 1, ships: 0 };
  game.capabilities!.canPlace = { road: true, ship: false, settlement: false, city: true, moveShip: false, sabotage: false };
  player.resources = { wood: 5, brick: 5, wool: 5, grain: 5, ore: 5 };
  await present();
  await expect(settlement).toBeDisabled();
  await expect(settlement).toHaveAttribute("title", stockReason);
  await expect(settlement).toHaveAttribute("aria-describedby", "settlement-build-explanation");
  await expect(settlement).toHaveAccessibleDescription(stockReason);
  await expect(explanation).toHaveText(stockReason);
  await settlement.scrollIntoViewIfNeeded();
  await noHorizontalOverflow(phone);
  await screenshot(phone, testInfo, "private-settlement-stock-exhausted");

  // Upgrading one settlement to a city frees the piece next to the player's road.
  game.capabilities!.pieceCounts = { settlements: 4, cities: 1, roads: 1, ships: 0 };
  game.capabilities!.canPlace = { road: true, ship: false, settlement: true, city: true, moveShip: false, sabotage: false };
  await present();
  await expect(settlement).toBeEnabled();
  await expect(settlement).toHaveAttribute("title", "Select a location on the board.");
  await expect(settlement).not.toHaveAttribute("aria-describedby");
  await expect(explanation).toHaveCount(0);
  await expect(city).toBeEnabled();
  await expect(road).toBeEnabled();
  await screenshot(phone, testInfo, "private-settlement-stock-recovered");

  // Four cities reach the upgrade cap even with resources and a settlement to spare.
  game.capabilities!.pieceCounts = { settlements: 1, cities: 4, roads: 1, ships: 0 };
  game.capabilities!.canPlace = { road: true, ship: false, settlement: true, city: false, moveShip: false, sabotage: false };
  await present();
  await expect(city).toBeDisabled();
  await expect(city).toHaveAttribute("title", cityCapReason);
  await expect(city).toHaveAttribute("aria-describedby", "city-build-explanation");
  await expect(city).toHaveAccessibleDescription(cityCapReason);
  await expect(cityExplanation).toHaveText(cityCapReason);
  await city.scrollIntoViewIfNeeded();
  await noHorizontalOverflow(phone);
  await screenshot(phone, testInfo, "private-city-cap-exhausted");

  // Without settlements on the board there is nothing left to upgrade.
  game.capabilities!.pieceCounts = { settlements: 0, cities: 2, roads: 1, ships: 0 };
  game.capabilities!.canPlace = { road: true, ship: false, settlement: true, city: false, moveShip: false, sabotage: false };
  await present();
  await expect(city).toBeDisabled();
  await expect(city).toHaveAttribute("title", noSettlementReason);
  await expect(city).toHaveAttribute("aria-describedby", "city-build-explanation");
  await expect(city).toHaveAccessibleDescription(noSettlementReason);
  await expect(cityExplanation).toHaveText(noSettlementReason);
  await screenshot(phone, testInfo, "private-city-no-settlements");
});

test("host and three private phones play over real PeerJS channels and recover a refreshed seat", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  await noHorizontalOverflow(host);
  await screenshot(host, testInfo, "host-invitation");
  const phones = new Map<string, Page>();
  for (const name of ["Alex", "Sam", "Taylor"]) {
    const phone = await multiplayer.newPage(name, true);
    phones.set(name, phone);
    await requestSeat(phone, invitation, name);
    await expect(host.getByRole("button", { name: `Admit ${name}`, exact: true })).toBeVisible();
    await expect(phone.getByRole("region", { name: "Your cards", exact: true, includeHidden: true })).toHaveCount(0);
    await expect(host.getByRole("button", { name: "Start game", exact: true })).toBeDisabled();
    await expect.poll(async () => (await messages(phone)).filter(entry => entry.message.type === "snapshot").length).toBeGreaterThan(0);
    const waiting = await latestSnapshot(phone);
    expect(waiting.game).toBeNull();
    expect(waiting.privatePlayer).toBeNull();
    expect(waiting).not.toHaveProperty("pendingPlayers");
    await host.getByRole("button", { name: `Admit ${name}`, exact: true }).click();
    await expect.poll(async () => (await latestSnapshot(phone)).playerId).toBeTruthy();
  }
  const pages = [host, ...phones.values()];
  for (const page of pages) {
    const roster = page.getByRole("list", { name: "Players", exact: true });
    await expect(roster.getByRole("listitem")).toHaveCount(3);
    for (const name of phones.keys()) await expect(roster.getByText(name, { exact: true })).toBeVisible();
  }
  await expect(host.getByRole("button", { name: "Start game", exact: true })).toBeEnabled();
  await host.getByRole("button", { name: "Start game", exact: true }).click();

  const setupPlayers: string[] = [];
  for (let placement = 0; placement < 6; placement++) {
    await expect(host.getByTestId("game-phase")).toHaveAttribute("data-phase", "setup-settlement");
    const activePlayer = (await host.getByTestId("game-phase").getAttribute("data-active-player"))!;
    expect(phones.has(activePlayer)).toBe(true);
    setupPlayers.push(activePlayer);
    await expectPhase(pages, "setup-settlement", activePlayer);
    await host.getByRole("button", { name: /^Place settlement at / }).first().click();
    await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
    await expectPhase(pages, "setup-road", activePlayer);
    await expect(host.getByRole("img", { name: /'s settlement at / })).toHaveCount(placement + 1);
    const expectedSettlementsForActive = placement < 3 ? 1 : 2;
    await expect.poll(async () => (await latestSnapshot(phones.get(activePlayer)!)).game!.capabilities!.pieceCounts.settlements)
      .toBe(expectedSettlementsForActive);
    await host.getByRole("button", { name: /^Build road at / }).first().click();
    await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
    await expect(host.getByRole("img", { name: /'s road at / })).toHaveCount(placement + 1);
    await expect.poll(async () => (await latestSnapshot(phones.get(activePlayer)!)).game!.capabilities!.pieceCounts.roads)
      .toBe(expectedSettlementsForActive);
  }
  const firstRound = setupPlayers.slice(0, 3);
  expect(new Set(firstRound).size).toBe(3);
  expect(setupPlayers).toEqual([...firstRound, ...firstRound.toReversed()]);
  const activeName = firstRound[0]!;
  const activePhone = phones.get(activeName)!;
  await expectPhase(pages, "roll", activeName);

  for (const [name, phone] of phones) {
    await expect(phone.getByRole("region", { name: "Your cards", exact: true })).toBeVisible();
    await expect(phone.getByRole("region", { name: "Your current resources", exact: true })).toHaveCount(1);
    for (const action of ["Roll the dice", "End turn", "Build road", "Build settlement", "Upgrade to city", "Buy a card"]) {
      await expect(phone.getByRole("button", { name: action, exact: true })).toBeVisible();
    }
    const snapshots = await receivedSnapshots(phone);
    for (const snapshot of snapshots) {
      expect(Object.keys(snapshot).sort()).toEqual(["version", "variant", "victoryPointsToWin", "players", "game", "playerId", "privatePlayer", "privateThefts", "privateMonopolies", "privateScore", "buildMode"].sort());
      expect(snapshot).not.toHaveProperty("pendingPlayers");
      expect(snapshot).not.toHaveProperty("boardTargets");
      expect(snapshot.privateThefts).toEqual([]);
      expect(snapshot.privateMonopolies).toEqual([]);
      if (!snapshot.game) continue;
      expect(snapshot.privatePlayer?.name).toBe(name);
      expect(snapshot.privatePlayer?.id).toBe(snapshot.playerId);
      expect(snapshot.game).not.toHaveProperty("board");
      expect(snapshot.game).not.toHaveProperty("robberTileId");
      expect(snapshot.game).not.toHaveProperty("pirateTileId");
      expect(snapshot.game).not.toHaveProperty("shipsBuiltThisTurn");
      expect(snapshot.game).toHaveProperty("capabilities");
      expect(snapshot.game).not.toHaveProperty("developmentDeck");
      expect(snapshot.game).not.toHaveProperty("thefts");
      expect(snapshot.game.phase).not.toHaveProperty("pendingKnight");
      for (const player of snapshot.game.players) {
        expect(player).not.toHaveProperty("resources");
        expect(player).not.toHaveProperty("developmentCards");
        expect(player.resourceCount).toEqual(expect.any(Number));
        expect(player.developmentCount).toEqual(expect.any(Number));
      }
    }
    const ownSnapshot = await latestSnapshot(phone);
    for (const [resource, count] of Object.entries(ownSnapshot.privatePlayer!.resources)) {
      const label = resource[0]!.toUpperCase() + resource.slice(1);
      await expect(phone.getByRole("listitem", { name: `${label}: ${count} in hand`, exact: true })).toBeVisible();
    }
    await expect(phone.getByRole("navigation", { name: "Table information", exact: true })).toHaveCount(0);
    await expect.poll(() => phone.evaluate(() => (window as unknown as ObservedWindow).multiplayerProbe.channels.some(channel => channel.readyState === "open"))).toBe(true);
    await privateScreenFits(phone);
  }
  await expect(host.getByRole("region", { name: "Your cards", exact: true, includeHidden: true })).toHaveCount(0);
  await expect(host.getByRole("region", { name: "Your current resources", includeHidden: true })).toHaveCount(0);
  await expect(host.getByRole("region", { name: "Robbery notification", exact: true, includeHidden: true })).toHaveCount(0);
  await noHorizontalOverflow(host);
  await screenshot(host, testInfo, "host-completed-setup");
  await screenshot(activePhone, testInfo, "phone-private-hand");
  for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 667 }, { width: 844, height: 390 }, { width: 1440, height: 900 }]) {
    await activePhone.setViewportSize(viewport);
    await privateScreenFits(activePhone);
    await screenshot(activePhone, testInfo, `private-hand-${viewport.width}-${viewport.height}`);
  }
  await activePhone.setViewportSize({ width: 390, height: 844 });

  const inactivePhone = phones.get(firstRound[1]!)!;
  await expect(inactivePhone.getByRole("button", { name: "Roll the dice", exact: true })).toBeDisabled();
  const beforeRejectedRoll = await latestSnapshot(inactivePhone);
  const requestId = crypto.randomUUID();
  const command = encodeWireMessage({ type: "action", requestId, version: beforeRejectedRoll.version, action: { type: "roll" } });
  await inactivePhone.evaluate(bytes => {
    const channel = (window as unknown as ObservedWindow).multiplayerProbe.channels.find(channel => channel.readyState === "open")!;
    channel.send(Uint8Array.from(bytes));
  }, Array.from(command));
  await expect.poll(async () => (await messages(inactivePhone)).find(entry => entry.direction === "received" && entry.message.type === "result" && entry.message.requestId === requestId)?.message.error)
    .toEqual({ key: "Wait for your turn to perform this action." });
  await expectPhase(pages, "roll", activeName);
  expect((await latestSnapshot(activePhone)).game!.dice).toBeNull();

  const beforeRefresh = await latestSnapshot(activePhone);
  const hostId = new URLSearchParams(new URL(invitation).hash.slice(1)).get("host")!;
  const storageKey = `catania:multiplayer:${hostId}`;
  const credential = await activePhone.evaluate(key => sessionStorage.getItem(key), storageKey);
  expect(credential).toBeTruthy();
  await activePhone.reload();
  await expect(activePhone.getByRole("button", { name: "Roll the dice", exact: true })).toBeEnabled({ timeout: 15_000 });
  const afterRefresh = await latestSnapshot(activePhone);
  expect(afterRefresh.playerId).toBe(beforeRefresh.playerId);
  expect(afterRefresh.privatePlayer).toEqual(beforeRefresh.privatePlayer);
  expect(await activePhone.evaluate(key => sessionStorage.getItem(key), storageKey)).toBe(credential);
  await expect(host.getByRole("button", { name: /^Admit / })).toHaveCount(0);
  await expect(host.getByRole("list", { name: "Players", exact: true }).getByRole("listitem")).toHaveCount(3);

  await activePhone.emulateMedia({ reducedMotion: "no-preference" });
  await inactivePhone.emulateMedia({ reducedMotion: "reduce" });
  await activePhone.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
  await activePhone.clock.pauseAt(new Date("2030-01-01T00:00:01Z"));
  await activePhone.getByRole("button", { name: "Roll the dice", exact: true }).click();
  const rollResult = activePhone.getByRole("region", { name: "Roll result", exact: true });
  await expect(rollResult).toHaveAttribute("data-stage", "rolling");
  await expect(activePhone.getByRole("img", { name: "Dice rolling", exact: true })).toBeVisible();
  expect(await rollResult.locator("svg").first().evaluate(element => getComputedStyle(element).animationName)).toBe("dice-tumble");
  await expect(host.getByTestId("game-phase")).not.toHaveAttribute("data-phase", "roll");
  await expect(activePhone.getByTestId("game-phase")).not.toHaveAttribute("data-phase", "roll");
  const rolled = (await latestSnapshot(activePhone)).game!;
  expect(rolled.dice).toHaveLength(2);
  for (const die of rolled.dice!) {
    expect(die).toBeGreaterThanOrEqual(1);
    expect(die).toBeLessThanOrEqual(6);
  }
  const total = rolled.dice![0] + rolled.dice![1];
  await activePhone.clock.runFor(550);
  await expect(rollResult).toHaveAttribute("data-stage", "complete");
  await expect(rollResult.getByRole("img", { name: `Dice: ${rolled.dice![0]} and ${rolled.dice![1]}`, exact: true })).toBeVisible();
  await expect(activePhone.getByRole("status", { name: "Roll announcement" })).toHaveText(`${activeName} rolled ${rolled.dice![0]} + ${rolled.dice![1]} = ${total}.`);
  await expect(inactivePhone.getByRole("region", { name: "Roll result", exact: true })).toHaveAttribute("data-stage", "complete");
  expect(await inactivePhone.locator(".roll-die").first().evaluate(element => getComputedStyle(element).animationName)).toBe("none");
  expect(rolled.phase.type).toBe(total === 7 ? "robber" : "actions");
  await expectPhase(pages, rolled.phase.type, activeName);
  const { capabilities: _activeCapabilities, ...sharedRolled } = rolled;
  for (const phone of phones.values()) {
    await expect.poll(async () => {
      const { capabilities: _phoneCapabilities, ...sharedGame } = (await latestSnapshot(phone)).game!;
      return sharedGame;
    }).toEqual(sharedRolled);
  }
  await expect(host.getByRole("region", { name: "Roll result", exact: true, includeHidden: true })).toHaveCount(0);
  await expect(host.getByRole("group", { name: "Shared dice", exact: true })
    .getByRole("img", { name: `Dice: ${rolled.dice![0]} and ${rolled.dice![1]}`, exact: true })).toBeVisible();
  await expect(host.getByRole("figure", { name: "Dice rolls", exact: true }).getByRole("img", { name: `${total} appeared 1 times`, exact: true })).toBeVisible();
  await screenshot(host, testInfo, "host-shared-roll");
  await screenshot(activePhone, testInfo, "phone-after-roll");
  await activePhone.clock.resume();
  await activePhone.reload();
  await expect(activePhone.getByRole("region", { name: "Roll result", exact: true })).toHaveAttribute("data-stage", "complete");
  await expect(activePhone.getByRole("img", { name: `Dice: ${rolled.dice![0]} and ${rolled.dice![1]}`, exact: true })).toBeVisible();
  await privateScreenFits(activePhone);
});

test("private robbery notices overlay resources without moving build buttons or turn controls", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  const player = snapshot.privatePlayer!;
  const game = snapshot.game!;
  const opponent = game.players.find(other => other.id !== player.id)!;
  opponent.name = "AlexandertheExplorer";
  snapshot.privateThefts = [];
  await phone.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
  await phone.clock.pauseAt(new Date("2030-01-01T00:00:01Z"));
  const notice = phone.getByRole("region", { name: "Robbery notification", exact: true });
  const announcement = phone.getByRole("status", { name: "Robbery result", exact: true });
  const dismiss = notice.getByRole("button", { name: "Dismiss robbery notification", exact: true });
  const turnControls = phone.getByRole("region", { name: "Turn controls", exact: true });
  const hand = phone.getByRole("region", { name: "Your cards", exact: true });
  const cards = hand.getByRole("region", { name: "Your current resources", exact: true });
  const buildRoad = hand.getByRole("button", { name: "Build road", exact: true });

  for (const lost of [true, false]) {
    game.activePlayerId = lost ? opponent.id : player.id;
    player.resources.ore = lost ? 4 : 5;
    await present();
    const turnBeforeNotice = await turnControls.boundingBox();
    const handBeforeNotice = await hand.boundingBox();
    const cardsBeforeNotice = await cards.boundingBox();
    const buildBeforeNotice = await buildRoad.boundingBox();
    snapshot.privateThefts.push({ id: lost ? 1 : 2, thiefId: lost ? opponent.id : player.id, victimId: lost ? player.id : opponent.id, resource: "ore" });
    await present();
    expect(await turnControls.boundingBox()).toEqual(turnBeforeNotice);
    expect(await hand.boundingBox()).toEqual(handBeforeNotice);
    expect(await cards.boundingBox()).toEqual(cardsBeforeNotice);
    expect(await buildRoad.boundingBox()).toEqual(buildBeforeNotice);
    const title = lost ? `${opponent.name} robbed you` : `You stole from ${opponent.name}`;
    const description = lost ? `${opponent.name} robbed you of 1 Ore.` : `You stole 1 Ore from ${opponent.name}.`;
    await expect(notice).toHaveCount(1);
    await expect(notice.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await expect(notice.getByText(`${lost ? "-1" : "+1"}`, { exact: true })).toBeVisible();
    await expect(notice.locator(".resource-card")).toBeVisible();
    await expect(announcement).toHaveText(description);
    await expect(announcement).toHaveAttribute("aria-atomic", "true");

    for (const { width, height, reducedMotion } of [
      { width: 320, height: 568, reducedMotion: "no-preference" },
      { width: 390, height: 844, reducedMotion: "reduce" },
      { width: 1440, height: 900, reducedMotion: "no-preference" },
      { width: 320, height: 568, reducedMotion: "reduce" },
    ] as const) {
      await phone.setViewportSize({ width, height });
      await phone.emulateMedia({ reducedMotion });
      await privateScreenFits(phone);
      await notice.scrollIntoViewIfNeeded();
      await expect(notice).toBeInViewport({ ratio: 1 });
      await expect(notice.getByRole("heading", { name: title, exact: true })).toBeInViewport({ ratio: 1 });
      await expect(notice.locator(".resource-card")).toBeInViewport({ ratio: 1 });
      await expect(dismiss).toBeInViewport({ ratio: 1 });
      expect(await notice.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      await expect(cards.getByRole("region", { name: "Robbery notification", exact: true })).toBeVisible();
      const noticeBounds = (await notice.boundingBox())!;
      const headingBounds = (await notice.getByRole("heading").boundingBox())!;
      const resourceBounds = (await notice.locator(".resource-card").boundingBox())!;
      const amountBounds = (await notice.getByText(lost ? "-1" : "+1", { exact: true }).boundingBox())!;
      const turnBounds = (await turnControls.boundingBox())!;
      const cardBounds = (await cards.boundingBox())!;
      expect(resourceBounds.y).toBeGreaterThanOrEqual(headingBounds.y + headingBounds.height);
      expect(amountBounds.x).toBeGreaterThan(resourceBounds.x + resourceBounds.width);
      expect(noticeBounds.y).toBeGreaterThanOrEqual(cardBounds.y);
      expect(noticeBounds.y).toBeLessThan(cardBounds.y + cardBounds.height);
      if (width < 700) expect(noticeBounds.y + noticeBounds.height).toBeLessThanOrEqual(turnBounds.y);
      else expect(noticeBounds.x + noticeBounds.width).toBeLessThanOrEqual(turnBounds.x);
      if (reducedMotion === "reduce") {
        await expect(notice).toHaveCSS("animation-name", "none");
        await expect(notice.locator(".resource-card")).toHaveCSS("animation-name", "none");
      }
      await expect(announcement).toHaveText(description);
      await screenshot(phone, testInfo, `private-robbery-${lost ? "victim" : "thief"}-${width}-${height}-${reducedMotion}`);
    }

    // Larger screens still scroll the stack; off-screen time must not expire a notice.
    await phone.emulateMedia({ reducedMotion: lost ? "no-preference" : "reduce" });
    await phone.setViewportSize({ width: 844, height: 400 });
    const building = phone.getByRole("button", { name: "Build a little bigger", exact: true });
    if (await building.getAttribute("aria-expanded") === "false") {
      await building.focus();
      await phone.keyboard.press("Enter");
    }
    await hand.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await expect(notice).not.toBeInViewport({ ratio: 0.5 });
    await phone.clock.fastForward(10_000);
    await expect(notice).toBeVisible();
    await expect(announcement).toHaveText(description);
    await phone.setViewportSize({ width: 320, height: 568 });
    await notice.scrollIntoViewIfNeeded();
    await expect(notice).toBeInViewport({ ratio: 1 });
    const turnBeforeExpiry = await turnControls.boundingBox();
    const handBeforeExpiry = await hand.boundingBox();
    const buildBeforeExpiry = await buildRoad.boundingBox();
    await phone.clock.fastForward(2_500);
    await present();
    await phone.clock.fastForward(2_499);
    await expect(notice).toHaveCount(1);
    await expect(announcement).toHaveText(description);
    await phone.clock.fastForward(1);
    await expect(notice).toHaveCount(0);
    await expect(announcement).toHaveText("");
    expect(await turnControls.boundingBox()).toEqual(turnBeforeExpiry);
    expect(await hand.boundingBox()).toEqual(handBeforeExpiry);
    expect(await buildRoad.boundingBox()).toEqual(buildBeforeExpiry);
    await present();
    await expect(notice).toHaveCount(0);
    await expect(announcement).toHaveText("");
    player.resources.wood--;
    await present();
    await expect(phone.getByRole("listitem", { name: `Wood: ${player.resources.wood} in hand`, exact: true })).toBeVisible();
    await expect(notice).toHaveCount(0);
    await expect(announcement).toHaveText("");
  }
  expect(await sentActions(phone)).toEqual([]);
});

test("private robbery notices time each queued event and ignore unrelated resource losses", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  await phone.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
  await phone.clock.pauseAt(new Date("2030-01-01T00:00:01Z"));
  const player = snapshot.privatePlayer!;
  const game = snapshot.game!;
  const [thief, victim] = game.players.filter(other => other.id !== player.id);
  const statistics = game.players.find(other => other.id === player.id)!;
  const notice = phone.getByRole("region", { name: "Robbery notification", exact: true });
  const announcement = phone.getByRole("status", { name: "Robbery result", exact: true });
  const dismiss = notice.getByRole("button", { name: "Dismiss robbery notification", exact: true });
  snapshot.privateThefts = [];
  statistics.resourceCount = 20;
  thief!.resourceCount = 3;
  await present();
  await expect(phone.getByRole("listitem", { name: "Ore: 5 in hand", exact: true })).toBeVisible();

  // Spending or discarding changes counts without creating a theft event.
  player.resources.ore--;
  statistics.resourceCount--;
  thief!.resourceCount--;
  await present();
  await expect(phone.getByRole("listitem", { name: "Ore: 4 in hand", exact: true })).toBeVisible();
  await expect(notice).toHaveCount(0);
  await expect(announcement).toHaveText("");

  snapshot.privateThefts = [
    { id: 1, thiefId: thief!.id, victimId: player.id, resource: "ore" },
    { id: 2, thiefId: player.id, victimId: victim!.id, resource: "wool" },
  ];
  await present();
  await expect(notice).toHaveCount(1);
  await expect(notice.getByRole("heading", { name: `${thief!.name} robbed you`, exact: true })).toBeVisible();
  await expect(announcement).toHaveText(`${thief!.name} robbed you of 1 Ore.`);
  await expect(notice.getByRole("heading", { name: `You stole from ${victim!.name}`, exact: true })).toHaveCount(0);
  await notice.scrollIntoViewIfNeeded();
  await expect(notice).toBeInViewport({ ratio: 1 });
  await phone.clock.fastForward(2_500);

  // An identical later theft is still a distinct event, and cannot replace the unread first one.
  snapshot.privateThefts.push({ id: 3, thiefId: thief!.id, victimId: player.id, resource: "ore" });
  await present();
  await expect(notice).toHaveCount(1);
  await expect(announcement).toHaveText(`${thief!.name} robbed you of 1 Ore.`);
  await expect(notice.getByText("2 more", { exact: true })).toBeVisible();
  await notice.scrollIntoViewIfNeeded();
  await expect(notice).toBeInViewport({ ratio: 1 });
  await noHorizontalOverflow(phone);
  await screenshot(phone, testInfo, "private-robbery-queued");

  await phone.clock.fastForward(2_499);
  await expect(announcement).toHaveText(`${thief!.name} robbed you of 1 Ore.`);
  await phone.clock.fastForward(1);
  await expect(notice).toHaveCount(1);
  await expect(notice.getByRole("heading", { name: `You stole from ${victim!.name}`, exact: true })).toBeVisible();
  await expect(notice.getByText("+1", { exact: true })).toBeVisible();
  await expect(announcement).toHaveText(`You stole 1 Wool from ${victim!.name}.`);
  await notice.scrollIntoViewIfNeeded();
  await expect(notice).toBeInViewport({ ratio: 1 });
  await dismiss.focus();
  await phone.clock.fastForward(2_500);
  await present();
  await phone.clock.fastForward(2_499);
  await expect(announcement).toHaveText(`You stole 1 Wool from ${victim!.name}.`);
  // Manual keyboard dismissal preserves focus for the next distinct, identical theft.
  await phone.keyboard.press("Enter");
  await expect(notice).toHaveCount(1);
  await expect(notice.getByRole("heading", { name: `${thief!.name} robbed you`, exact: true })).toBeVisible();
  await expect(dismiss).toBeFocused();
  await expect(announcement).toHaveText(`${thief!.name} robbed you of 1 Ore.`);
  await expect(notice.getByText("-1", { exact: true })).toBeVisible();
  await expect(notice.getByText(/more/)).toHaveCount(0);
  await notice.scrollIntoViewIfNeeded();
  await expect(notice).toBeInViewport({ ratio: 1 });
  await phone.clock.fastForward(4_999);
  await expect(notice).toHaveCount(1);
  await expect(announcement).toHaveText(`${thief!.name} robbed you of 1 Ore.`);
  await phone.clock.fastForward(1);
  await expect(notice).toHaveCount(0);
  await expect(announcement).toHaveText("");
  await present();
  await expect(notice).toHaveCount(0);
  await expect(announcement).toHaveText("");
  expect(await sentActions(phone)).toEqual([]);

  // Reconnecting remounts the action controls, but must retain notice acknowledgements.
  await phone.evaluate(() => {
    const channel = (window as unknown as ObservedWindow).multiplayerProbe.channels.find(channel => channel.readyState === "open")!;
    channel.close();
  });
  await expect(phone.getByRole("alert")).toContainText(/connection to the host was lost/i);
  await expect(notice).toHaveCount(0);
  await expect(announcement).toHaveText("");
  await phone.getByRole("button", { name: "Reconnect", exact: true }).click();
  await expect.poll(() => phone.evaluate(() => (window as unknown as ObservedWindow).multiplayerProbe.channels.some(channel => channel.readyState === "open"))).toBe(true);
  await present();
  await expect(phone.getByRole("alert")).toHaveCount(0);
  await expect(notice).toHaveCount(0);
  await expect(announcement).toHaveText("");
  snapshot.privateThefts.push({ id: 4, thiefId: thief!.id, victimId: player.id, resource: "grain" });
  await present();
  await expect(notice.getByRole("heading", { name: `${thief!.name} robbed you`, exact: true })).toBeVisible();
  await expect(notice.getByText(/more/)).toHaveCount(0);
});

test("private monopoly notices report each victim's losses and queue behind unread theft notices", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  const receivedSnapshot = await latestSnapshot(phone);
  await phone.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
  await phone.clock.pauseAt(new Date("2030-01-01T00:00:01Z"));
  expect(await latestSnapshot(phone)).toEqual(receivedSnapshot);
  const player = snapshot.privatePlayer!;
  const game = snapshot.game!;
  const opponent = game.players.find(other => other.id !== player.id)!;
  snapshot.privateThefts = [];
  const monopolyNotice = phone.getByRole("region", { name: "Monopoly notification", exact: true });
  const monopolyAnnouncement = phone.getByRole("status", { name: "Monopoly result", exact: true });
  const robberyNotice = phone.getByRole("region", { name: "Robbery notification", exact: true });
  const robberyAnnouncement = phone.getByRole("status", { name: "Robbery result", exact: true });

  snapshot.privateMonopolies = [{ id: 2, playerId: opponent.id, resource: "ore", losses: { [player.id]: 3 } }];
  player.resources.ore = 2;
  await present();
  await expect(monopolyNotice).toHaveCount(1);
  await expect(monopolyNotice.getByRole("heading", { name: `${opponent.name}'s Monopoly`, exact: true })).toBeVisible();
  await expect(monopolyNotice.getByText("-3", { exact: true })).toBeVisible();
  await expect(monopolyAnnouncement).toHaveText(`You lost 3 ${RESOURCE_NAMES.ore} to ${opponent.name}'s Monopoly.`);
  await expect(monopolyNotice.getByText(/more/)).toHaveCount(0);
  await expect(robberyNotice).toHaveCount(0);
  await monopolyNotice.scrollIntoViewIfNeeded();
  await expect(monopolyNotice).toBeInViewport({ ratio: 1 });
  const monopolyHeading = (await monopolyNotice.getByRole("heading").boundingBox())!;
  const monopolyResource = (await monopolyNotice.locator(".resource-card").boundingBox())!;
  const monopolyAmount = (await monopolyNotice.getByText("-3", { exact: true }).boundingBox())!;
  expect(monopolyResource.y).toBeGreaterThanOrEqual(monopolyHeading.y + monopolyHeading.height);
  expect(monopolyAmount.x).toBeGreaterThan(monopolyResource.x + monopolyResource.width);
  await noHorizontalOverflow(phone);
  await screenshot(phone, testInfo, "private-monopoly-victim");

  // A later unread theft queues behind the monopoly notice instead of overlapping it.
  snapshot.privateThefts.push({ id: 3, thiefId: opponent.id, victimId: player.id, resource: "wool" });
  await present();
  await expect(monopolyNotice).toHaveCount(1);
  await expect(monopolyNotice.getByText("1 more", { exact: true })).toBeVisible();
  await expect(robberyNotice).toHaveCount(0);
  await expect(robberyAnnouncement).toHaveText("");

  await monopolyNotice.getByRole("button", { name: "Dismiss Monopoly notification", exact: true }).click();
  await expect(monopolyNotice).toHaveCount(0);
  await expect(monopolyAnnouncement).toHaveText("");
  await expect(robberyNotice).toHaveCount(1);
  await expect(robberyAnnouncement).toHaveText(`${opponent.name} robbed you of 1 ${RESOURCE_NAMES.wool}.`);
  expect(await sentActions(phone)).toEqual([]);
});

test("private custom-target cards and victory instructions use the configured points", { tag: "@desktop-only" }, async ({ multiplayer }) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  const game = snapshot.game!;
  const player = snapshot.privatePlayer!;
  snapshot.victoryPointsToWin = 3;
  game.victoryPointsToWin = 3;
  player.developmentCards = [{ id: "development-1", kind: "victory-point", purchasedTurn: 1 }];
  snapshot.privateScore = 1;
  await present();
  const hand = phone.getByRole("region", { name: "Your development cards", exact: true });
  await expect(hand).toContainText("Counts automatically toward victory on your turn");
  await expect(hand).not.toContainText("ten points");
  await hand.getByRole("button", { name: /^Victory point/ }).click();
  await expect(phone.getByRole("dialog")).toContainText("Counts automatically toward victory on your turn");
  await expect(phone.getByRole("dialog")).not.toContainText("ten points");
  await phone.keyboard.press("Escape");

  game.phase = { type: "finished" };
  game.winnerId = player.id;
  const winner = game.players.find(other => other.id === player.id)!;
  winner.score = 3;
  winner.scoreBreakdown = { public: 2, total: 3, settlements: 2, cities: 0, hidden: 1, longestRoad: 0, largestArmy: 0 };
  snapshot.privateScore = 3;
  await present();
  await expect(phone.getByRole("dialog")).toContainText("Alex takes the island.");
  await phone.getByRole("button", { name: "View your hand", exact: true }).click();
  await expect(phone.getByTestId("game-phase")).toContainText("The first player to reach 3 victory points on their turn wins.");
  await expect(phone.getByTestId("game-phase")).not.toContainText("reach 10 victory points");
});

test("private instructions give one placement prompt and group development cards like single-device play", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  const player = snapshot.privatePlayer!;
  const game = snapshot.game!;
  const instructions = phone.getByTestId("game-phase");
  const developmentHand = phone.getByRole("region", { name: "Your development cards", exact: true });

  game.phase = { type: "setup-settlement" };
  await present();
  const settlementTitle = instructions.getByRole("heading", { name: "Place your settlement on the shared board", exact: true });
  await expect(settlementTitle).toBeInViewport({ ratio: 1 });
  await expect(phone.locator(".placement-mode-banner")).toHaveCount(0);
  await expect(settlementTitle).toHaveCSS("white-space", "normal");
  await expect(instructions).toContainText("Choose a highlighted intersection for your first settlement.");
  await expect(instructions).toContainText("Leave at least two edges between settlements.");
  await expect(instructions.locator(".turn-card")).toHaveCSS("background-color", "rgb(233, 237, 223)");
  await expect(developmentHand).toHaveCount(0);
  await expect(phone.getByRole("button", { name: /^Development cards \(/ })).toHaveCount(0);
  await privateScreenFits(phone);
  const expandInstructions = instructions.getByRole("button", { name: "Expand instructions", exact: true });
  await expect(expandInstructions).toBeVisible();
  await expandInstructions.click();
  await expect(instructions.locator(".turn-card")).toHaveAttribute("data-expanded", "true");
  await expect(instructions.getByRole("button", { name: "Collapse instructions", exact: true })).toBeVisible();
  await privateScreenFits(phone);
  await instructions.getByRole("button", { name: "Collapse instructions", exact: true }).click();
  await expect(instructions.locator(".turn-card")).not.toHaveAttribute("data-expanded", "true");
  await screenshot(phone, testInfo, "private-setup-instructions");
  await selectMenuLanguage(phone, "en", "ja");
  await expect(instructions.getByRole("heading", { name: "共有ボードに開拓地を配置してください", exact: true })).toBeInViewport({ ratio: 1 });
  await selectMenuLanguage(phone, "ja", "en");

  game.capabilities!.secondSettlement = true;
  await present();
  await expect(instructions).toContainText("Choose a highlighted intersection for your second settlement.");
  game.phase = { type: "robber", returnPhase: "roll" };
  game.canCancelKnight = true;
  await present();
  await expect(instructions.getByRole("heading", { name: "Move the robber.", exact: true })).toBeVisible();
  await expect(instructions).toContainText("Confirm a new hex on the shared board or cancel Knight.");
  await expect(phone.getByRole("button", { name: "Cancel Knight", exact: true })).toBeEnabled();

  game.phase = { type: "actions" };
  game.canCancelKnight = false;
  player.developmentCards = (["knight", "victory-point", "road-building", "year-of-plenty", "monopoly", "knight"] as const)
    .map((kind, index) => ({ id: `development-${index}`, kind, purchasedTurn: index === 0 ? game.turnNumber : 1 }));
  snapshot.privateScore = 1;
  await present();
  await expect(instructions.getByRole("heading", { name: "Make your next move.", exact: true })).toBeVisible();
  await expect(developmentHand.getByRole("listitem")).toHaveCount(5);
  await expect(developmentHand.getByRole("button", { name: /^Knight/ })).toContainText("2 cards");
  await expect(developmentHand).toContainText("Only played Knights count toward Largest Army");

  for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 844, height: 390 }, { width: 1440, height: 900 }]) {
    await phone.setViewportSize(viewport);
    await privateScreenFits(phone);
    expect(await developmentHand.getByRole("list").evaluate(element => element.clientHeight >= 44 && element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await phone.locator(".private-instructions .turn-title, .private-turn .roll-summary-content").evaluateAll(elements => elements.every(element => element.scrollHeight <= element.clientHeight))).toBe(true);
    expect(await phone.locator(".private-instructions .turn-description").evaluate(element => {
      const style = getComputedStyle(element);
      return Math.abs(element.getBoundingClientRect().height - Number.parseFloat(style.lineHeight) * 2) <= 1;
    })).toBe(true);
    await screenshot(phone, testInfo, `private-development-list-${viewport.width}-${viewport.height}`);
  }
  await phone.setViewportSize({ width: 320, height: 568 });
  expect(await phone.locator(".private-hand").evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
  for (const name of ["Knight", "Victory point", "Road building", "Year of plenty", "Monopoly"]) {
    await developmentHand.getByRole("button", { name: new RegExp(`^${name}`) }).click();
    const inspector = phone.getByRole("dialog", { name: "A card up your sleeve", exact: true });
    const selected = inspector.getByRole("button", { name: new RegExp(`^${name}`), pressed: true });
    await expect(selected).toHaveCount(1);
    if (name === "Knight") {
      await expect(inspector.getByRole("button", { name: /^Knight/ })).toHaveCount(1);
      await expect(inspector.getByRole("button", { name: /^Knight/ })).toContainText("1 ready");
      await expect(inspector.getByRole("button", { name: "Confirm Knight", exact: true })).toBeEnabled();
    }
    if (name === "Victory point") await expect(inspector.getByRole("button", { name: /^Confirm / })).toHaveCount(0);
    await inspector.getByRole("button", { name: "Close dialog", exact: true }).click();
    await privateScreenFits(phone);
  }
  expect(await phone.locator(".private-hand").evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
  player.developmentCards = [];
  snapshot.privateScore = 0;
  await present();
  await expect(developmentHand).toHaveCount(0);
  await privateScreenFits(phone);
});

test("private dialogs keep development cards, discards, theft and trades accessible without page scrolling", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  const player = snapshot.privatePlayer!;
  const game = snapshot.game!;
  const opponent = game.players.find(other => other.id !== player.id)!;
  player.developmentCards = (["knight", "victory-point", "road-building", "year-of-plenty", "monopoly", "knight"] as const)
    .map((kind, index) => ({ id: `development-${index}`, kind, purchasedTurn: index === 5 ? game.turnNumber : 1 }));
  game.bank.ore = 0;

  await present();
  await privateScreenFits(phone);
  await phone.getByRole("region", { name: "Your development cards", exact: true }).getByRole("button", { name: /^Knight/ }).click();
  const cards = phone.getByRole("dialog", { name: "A card up your sleeve", exact: true });
  await expect(cards.getByRole("button", { name: /^Knight/ })).toHaveCount(1);
  await expect(cards.getByRole("button", { name: /^Knight/ })).toContainText("×2");
  await expect(cards.getByRole("button", { name: /^Knight/ })).toContainText("1 ready");
  await expect(cards.getByRole("button", { name: "Confirm Knight", exact: true })).toBeEnabled();
  await expect(cards).toContainText("Only played Knights count toward Largest Army");
  await cards.getByRole("button", { name: /^Victory point/ }).click();
  await expect(cards.getByRole("button", { name: /^Victory point/ })).toHaveAttribute("aria-pressed", "true");
  await expect(cards).toContainText("Counted automatically toward your ten points");
  await expect(cards.getByRole("button", { name: /^Confirm / })).toHaveCount(0);
  await expect(cards.getByRole("region", { name: "Your current resources" })).toHaveCount(0);
  await cards.getByRole("button", { name: /^Road building/ }).click();
  await expect(cards.getByRole("button", { name: "Confirm Road building", exact: true })).toBeEnabled();
  await cards.getByRole("button", { name: /^Year of plenty/ }).click();
  await expectInventory(cards, player.resources);
  await expect(cards.getByRole("button", { name: "Confirm Year of plenty", exact: true })).toBeDisabled();
  await expect(cards).toContainText("Choose 2 more resources from the bank.");
  await expect(cards.getByRole("button", { name: "Add Ore to Take from the bank", exact: true })).toBeDisabled();
  await cards.getByRole("button", { name: "Add Wood to Take from the bank", exact: true }).click();
  await expect(cards).toContainText("Choose 1 more resource from the bank.");
  await cards.getByRole("button", { name: "Add Wood to Take from the bank", exact: true }).click();
  await expect(cards.getByRole("button", { name: "Confirm Year of plenty", exact: true })).toBeEnabled();
  await cards.getByRole("button", { name: /^Monopoly/ }).click();
  await expectInventory(cards, player.resources);
  await cards.getByRole("button", { name: "Claim Grain", exact: true }).click();
  await expect(cards.getByRole("button", { name: "Claim Grain", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(cards.getByRole("button", { name: "Confirm Monopoly", exact: true })).toBeEnabled();
  await noHorizontalOverflow(phone);
  await screenshot(phone, testInfo, "private-development-dialog");
  await present();
  await expect(cards.getByRole("button", { name: "Confirm Monopoly", exact: true })).toBeDisabled();
  await expect(cards.getByRole("alert")).toContainText("The game changed");
  await cards.getByRole("button", { name: "Close dialog", exact: true }).click();

  // Verify a newly bought card shows why it cannot be played yet.
  player.developmentCards = [{ id: "development-99", kind: "knight", purchasedTurn: game.turnNumber }];
  await present();
  await phone.getByRole("region", { name: "Your development cards", exact: true }).getByRole("button", { name: /^Knight/ }).click();
  await expect(cards.getByRole("button", { name: /^Knight/ })).toContainText("Available next turn");
  await expect(cards).toContainText("Wait until your next turn to play this card.");
  await expect(cards.getByRole("button", { name: "Confirm Knight", exact: true })).toBeDisabled();
  await cards.getByRole("button", { name: "Close dialog", exact: true }).click();

  // Verify phone Game menu opens "All players and bank" and "Table activity" dialogs.
  await phone.locator(".private-turn").getByRole("button", { name: "Game", exact: true }).click();
  await phone.getByRole("group", { name: "Game menu", exact: true }).getByRole("button", { name: "Players & bank", exact: true }).click();
  const tableDialog = phone.getByRole("dialog", { name: "All players and bank", exact: true });
  await expect(tableDialog).toBeVisible();
  await expect(tableDialog.getByRole("region", { name: "Resource bank", exact: true })).toBeVisible();
  await expect(tableDialog).toContainText(opponent.name);
  await tableDialog.getByRole("button", { name: "Close dialog", exact: true }).click();

  await phone.locator(".private-turn").getByRole("button", { name: "Game", exact: true }).click();
  await phone.getByRole("group", { name: "Game menu", exact: true }).getByRole("button", { name: "Table activity", exact: true }).click();
  const activityDialog = phone.getByRole("dialog", { name: "Table activity", exact: true });
  await expect(activityDialog).toBeVisible();
  await activityDialog.getByRole("button", { name: "Close dialog", exact: true }).click();

  // Verify build-unavailable explanations sit below the 2-column build grid rather than splitting it.
  const previousSettlements = game.capabilities!.pieceCounts.settlements;
  game.capabilities!.pieceCounts.settlements = 5;
  await present();
  const settlementNote = phone.locator("#settlement-build-explanation");
  await expect(settlementNote).toBeVisible();
  expect(await settlementNote.evaluate(element => Boolean(element.closest(".private-build-grid")))).toBe(false);
  game.capabilities!.pieceCounts.settlements = previousSettlements;
  await present();

  await phone.getByRole("button", { name: "Make a trade", exact: true }).click();
  const trade = phone.getByRole("dialog", { name: "A fair exchange", exact: true });
  await expect(trade.getByRole("button", { name: "Bank & ports", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(trade.getByRole("region", { name: "Your current resources" })).toHaveCount(0);
  await expect(trade.getByRole("button", { name: "Give Wood", exact: true })).toHaveAccessibleDescription("In hand: 5. 4:1");
  await expect(trade.getByRole("button", { name: "Give Brick", exact: true })).toBeDisabled();
  await expect(trade.getByRole("button", { name: "Receive Ore", exact: true })).toBeDisabled();
  await trade.getByRole("button", { name: "Receive Brick", exact: true }).click();
  await expect(trade.getByRole("status", { name: "Hand after exchange", exact: true })).toHaveText("After exchange: 1 Wood, 1 Brick in your hand. Other cards stay the same.");
  await expect(trade.getByRole("button", { name: "Confirm exchange", exact: true })).toBeEnabled();
  await trade.getByRole("button", { name: "Bank & ports", exact: true }).scrollIntoViewIfNeeded();
  await noHorizontalOverflow(phone);
  await screenshot(phone, testInfo, "private-bank-selectors-320");
  await phone.setViewportSize({ width: 1440, height: 900 });
  await noHorizontalOverflow(phone);
  await screenshot(phone, testInfo, "private-bank-dialog-desktop");
  await phone.setViewportSize({ width: 320, height: 568 });
  await trade.getByRole("button", { name: "Receive Wood", exact: true }).click();
  await expect(trade.getByRole("button", { name: "Confirm exchange", exact: true })).toBeDisabled();
  await trade.getByRole("button", { name: "Player trade", exact: true }).click();
  await expectInventory(trade, player.resources);
  await expect(trade.getByRole("button", { name: "Request cards", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(trade.getByRole("group", { name: "You offer", exact: true })).toHaveCount(0);
  await expect(trade.getByRole("button", { name: "Ask for these cards", exact: true })).toBeDisabled();
  await trade.getByRole("button", { name: "Add Wood to You ask for", exact: true }).click();
  await expect(trade.getByRole("button", { name: "Ask for these cards", exact: true })).toBeEnabled();
  await trade.getByRole("button", { name: "Exact offer", exact: true }).click();
  const offer = trade.getByRole("button", { name: "Put the offer on the table", exact: true });
  await expect(offer).toBeDisabled();
  await expect(trade.getByRole("button", { name: "Add Brick to You offer", exact: true })).toBeDisabled();
  await trade.getByRole("button", { name: "Add Wood to You offer", exact: true }).click();
  await expect(offer).toBeDisabled();
  await trade.getByRole("button", { name: "Remove Wood from You ask for", exact: true }).click();
  await trade.getByRole("button", { name: "Add Ore to You ask for", exact: true }).click();
  await expect(offer).toBeEnabled();
  await noHorizontalOverflow(phone);
  await screenshot(phone, testInfo, "private-trade-editor");
  await present();
  await expect(offer).toBeDisabled();
  await expect(trade.getByRole("alert")).toContainText("The game changed");
  await trade.getByRole("button", { name: "Close dialog", exact: true }).click();

  await phone.getByRole("button", { name: "Buy a card", exact: true }).click();
  const buy = phone.getByRole("dialog", { name: "Buy a development card?", exact: true });
  await expect(buy.locator(".eyebrow")).toHaveCount(0);
  await expect(buy.getByRole("region", { name: "Your current resources", includeHidden: true })).toHaveCount(0);
  await expect(buy.getByRole("img", { name: "Cost: 1 Wool, 1 Grain, 1 Ore", exact: true })).toBeVisible();
  await noHorizontalOverflow(phone);
  await screenshot(phone, testInfo, "private-buy-development-dialog");
  expect(await sentActions(phone)).toEqual([]);
  await buy.getByRole("button", { name: "Cancel", exact: true }).click();
  await phone.getByRole("button", { name: "Buy a card", exact: true }).click();
  await buy.getByRole("button", { name: "Buy", exact: true }).click();
  await expect.poll(() => sentActions(phone)).toEqual([expect.objectContaining({ version: snapshot.version, action: { type: "buy-development" } })]);
  await expect(phone.getByRole("alert")).toContainText("The game changed");

  game.phase = { type: "discard", required: { [player.id]: 2 } };
  await present();
  const discard = phone.getByRole("dialog", { name: "Discard 2 cards", exact: true });
  await expectInventory(discard, player.resources);
  await expect(discard).toContainText("Selected 0 of 2");
  await expect(discard).toContainText("20 cards left");
  await expect(discard.getByRole("button", { name: "Confirm discard", exact: true })).toBeDisabled();
  await expect(discard.getByRole("button", { name: "Add Brick to Return to the bank", exact: true })).toBeDisabled();
  await discard.getByRole("button", { name: "Add Wood to Return to the bank", exact: true }).click({ clickCount: 2 });
  await expect(discard.getByRole("button", { name: "Confirm discard", exact: true })).toBeEnabled();
  await expect(discard).toContainText("18 cards left");
  await noHorizontalOverflow(phone);
  await screenshot(phone, testInfo, "private-discard-dialog");
  await discard.getByRole("button", { name: "Close dialog", exact: true }).click();
  await privateScreenFits(phone);
  await phone.getByRole("button", { name: "Discard 2", exact: true }).click();
  await expect(discard).toContainText("Selected 2 of 2");

  opponent.resourceCount = 3;
  game.phase = { type: "steal", victimIds: [opponent.id], returnPhase: "actions" };
  await present();
  await expect(discard).toHaveCount(0);
  const theft = phone.getByRole("dialog", { name: "Choose a player to steal from", exact: true });
  const victim = theft.getByRole("button", { name: `${game.players.findIndex(other => other.id === opponent.id) + 1} ${opponent.name} 3 resources`, exact: true });
  await victim.click();
  const confirmTheft = phone.getByRole("dialog", { name: "Confirm theft", exact: true });
  await expect(confirmTheft).toContainText(`Steal one random resource from ${opponent.name}.`);
  await expect(confirmTheft.getByRole("region", { name: "Your current resources" })).toHaveCount(0);
  expect(await sentActions(phone)).toHaveLength(1);
  await confirmTheft.getByRole("button", { name: "Cancel", exact: true }).click();
  await theft.getByRole("button", { name: "Close dialog", exact: true }).click();
  await privateScreenFits(phone);
  await phone.getByRole("button", { name: "Choose player", exact: true }).click();
  await victim.click();
  await noHorizontalOverflow(phone);
  await screenshot(phone, testInfo, "private-theft-confirmation");
  await confirmTheft.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect.poll(async () => (await sentActions(phone)).at(-1)).toMatchObject({ version: snapshot.version, action: { type: "steal", playerId: opponent.id } });
  await expect(theft).toBeVisible();
  await expect(theft.getByRole("alert")).toContainText("The game changed");
  await theft.getByRole("button", { name: "Close dialog", exact: true }).click();
  await expect(theft).toHaveCount(0);
  await expect(phone.getByRole("alert")).toContainText("The game changed");
  await phone.getByRole("button", { name: "Choose player", exact: true }).click();
  await expect(theft).toBeVisible();

  await phone.emulateMedia({ reducedMotion: "no-preference" });
  game.phase = { type: "finished" };
  game.variant = "four-islands";
  snapshot.variant = "four-islands";
  game.winnerId = opponent.id;
  const winner = game.players.find(player => player.id === opponent.id)!;
  winner.score = 12;
  winner.scoreBreakdown = { public: 11, total: 12, settlements: 2, cities: 4, longestRoad: 2, largestArmy: 1, islands: 2, hidden: 1 };
  await present();
  // No gameplay dialog blocks the finished game; the victory pops up over the phone instead.
  await expect(phone.locator("dialog")).toHaveCount(0);
  await expect(phone.getByTestId("game-phase")).toContainText(`${opponent.name} wins!`);
  const victory = phone.getByRole("dialog", { name: `${opponent.name} takes the island.`, exact: true });
  await expect(victory).toBeVisible();
  await expect(victory).toContainText("12");
  await expect(victory.locator("dd")).toHaveText(["2", "4", "2", "1", "2", "1"]);
  await expect(victory.locator("dl > div svg")).toHaveCount(6);
  const islandRow = victory.locator("dl > div").filter({ hasText: "Island bonuses" });
  await expect(islandRow.locator("dd")).toHaveText("2");
  await expect(islandRow.locator("dt")).toContainText("1 × 2 VP");
  await expect(islandRow.locator(".victory-chip")).toHaveClass(/text-\[#b58a2d\]/);
  await expect(victory).toContainText("2 × 1 VP");
  await expect(victory).toContainText("2 × 2 VP");
  await expect(victory).toContainText("1 × 1 VP");
  const confetti = victory.locator("canvas.confetti-layer");
  await expect(confetti).toBeVisible();
  await expect(confetti).toHaveAttribute("aria-hidden", "true");
  await expect(confetti).toHaveCSS("pointer-events", "none");
  await expect.poll(async () => confetti.evaluate(element => {
    const canvas = element as HTMLCanvasElement;
    if (canvas.width === 0 || canvas.height === 0) return 0;
    const context = canvas.getContext("2d");
    if (!context) return 0;
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let visiblePixels = 0;
    for (let index = 3; index < data.length; index += 16) {
      if (data[index]! > 0) visiblePixels++;
    }
    return visiblePixels;
  })).toBeGreaterThan(20);
  await expect(victory.getByRole("button", { name: "Leave room", exact: true })).toBeVisible();
  // The gold exit leads as a full-width bar and the lone quiet exit spans its own full-width row below.
  const victoryActions = victory.locator(".victory-actions");
  await expect(async () => {
    const victoryActionsBox = (await victoryActions.boundingBox())!;
    const leaveRoomBox = (await victory.getByRole("button", { name: "Leave room", exact: true }).boundingBox())!;
    const viewHandBox = (await victory.getByRole("button", { name: "View your hand", exact: true }).boundingBox())!;
    expect(leaveRoomBox.width).toBeCloseTo(victoryActionsBox.width, 0);
    expect(viewHandBox.width, "View your hand fills its row instead of collapsing into the corner").toBeCloseTo(victoryActionsBox.width, 0);
    expect(viewHandBox.y).toBeGreaterThan(leaveRoomBox.y);
  }).toPass();
  await noHorizontalOverflow(phone);
  await screenshot(phone, testInfo, "victory-popup-phone");
  await victory.getByRole("button", { name: "View your hand", exact: true }).click();
  await expect(victory).toHaveCount(0);
  await expect(phone.getByTestId("game-phase")).toContainText(`${opponent.name} wins!`);
  await privateScreenFits(phone);
});

test("victory confetti skips particle animation when reduced motion is preferred", { tag: "@desktop-only" }, async ({ multiplayer }) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  await phone.emulateMedia({ reducedMotion: "reduce" });
  const game = snapshot.game!;
  const opponent = game.players.find(other => other.id !== snapshot.playerId)!;
  game.phase = { type: "finished" };
  game.winnerId = opponent.id;
  opponent.score = 10;
  opponent.scoreBreakdown = { public: 10, total: 10, settlements: 4, cities: 4, longestRoad: 2, largestArmy: 0, islands: 0, hidden: 0 };
  await present();

  const victory = phone.getByRole("dialog", { name: `${opponent.name} takes the island.`, exact: true });
  await expect(victory).toBeVisible();
  const confetti = victory.locator("canvas.confetti-layer");
  await expect(confetti).toHaveAttribute("data-confetti-state", "reduced");
  await expect(confetti).toBeHidden();
});

test("declining a computer trade request identifies the open trade and survives newer same-trade snapshots", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  const game = snapshot.game!;
  const requester = game.players.find(other => other.control === "computer")!;
  const responder = game.players.find(other => other.control === "computer" && other.id !== requester.id)!;
  game.activePlayerId = requester.id;
  game.phase = { type: "actions" };
  game.trade = { offeredBy: requester.id, give: null, receive: { ...emptyResources(), ore: 1 }, responses: {} };
  await present();
  const request = phone.getByRole("dialog", { name: "Trade request", exact: true });
  await expect(request).toBeVisible();
  await expect(request.getByText(`From ${requester.name}`, { exact: true })).toBeVisible();
  // The other computer answers while this phone still shows the earlier snapshot: same trade, newer version.
  game.trade!.responses[responder.id] = false;
  await present();
  await expect(request).toBeVisible();
  const decline = request.getByRole("button", { name: "Decline", exact: true });
  await expect(decline).toBeEnabled();
  await decline.click();
  // The decline travels with the viewed trade's identity so the host can accept it despite the version bump.
  await expect.poll(() => sentActions(phone)).toEqual([expect.objectContaining({
    version: snapshot.version,
    action: { type: "respond-trade", accept: false },
    trade: { offeredBy: requester.id, give: null, receive: { ...emptyResources(), ore: 1 } },
  })]);
  await expect(request).toHaveCount(0);
});

test("trade request dialog keeps actions visible and previews the proposed return on mobile", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  const player = snapshot.privatePlayer!;
  const game = snapshot.game!;
  const requester = game.players.find(other => other.control === "computer")!;
  player.resources = { wood: 1, brick: 1, wool: 3, grain: 2, ore: 1 };
  game.activePlayerId = requester.id;
  game.phase = { type: "actions" };
  game.trade = {
    offeredBy: requester.id,
    give: null,
    receive: { ...emptyResources(), wood: 1 },
    responses: {},
    expiresAt: Date.now() + 15_000,
  };
  await phone.setViewportSize({ width: 390, height: 700 });
  await present();

  const request = phone.getByRole("dialog", { name: "Trade request", exact: true });
  const decline = request.getByRole("button", { name: "Decline", exact: true });
  const propose = request.getByRole("button", { name: "Propose price", exact: true });
  await expect(request).toBeVisible();
  await expect(request.getByText(`From ${requester.name}`, { exact: true })).toBeVisible();
  await expect(request.getByText("Computer players wait up to 15 seconds for prices.", { exact: true })).toHaveCount(0);
  await expect(request.getByText("Choose below", { exact: true })).toBeVisible();
  await expectInventory(request, player.resources);
  await noHorizontalOverflow(phone);

  for (const viewport of [{ width: 390, height: 700 }, { width: 320, height: 568 }]) {
    await phone.setViewportSize(viewport);
    const dialogBox = (await request.boundingBox())!;
    const declineBox = (await decline.boundingBox())!;
    const proposeBox = (await propose.boundingBox())!;
    expect(declineBox.y + declineBox.height).toBeLessThanOrEqual(dialogBox.y + dialogBox.height + 1);
    expect(proposeBox.y + proposeBox.height).toBeLessThanOrEqual(dialogBox.y + dialogBox.height + 1);
    expect(proposeBox.height).toBeLessThanOrEqual(48);
  }
  await phone.setViewportSize({ width: 390, height: 700 });
  await screenshot(phone, testInfo, "trade-request-dialog-initial");

  await request.getByRole("button", { name: "Add Wood to You want in return", exact: true }).click();
  await expect(request.getByText("Choose different resources than the ones you give.", { exact: true })).toBeVisible();
  await expect(propose).toBeDisabled();
  await request.getByRole("button", { name: "Remove Wood from You want in return", exact: true }).click();
  await request.getByRole("button", { name: "Add Ore to You want in return", exact: true }).click();
  await expect(request.getByRole("img", { name: "You receive: 1 Ore", exact: true })).toBeVisible();
  await expect(propose).toBeEnabled();
  await screenshot(phone, testInfo, "trade-request-dialog-selected");

  player.resources = { wood: 3, brick: 0, wool: 0, grain: 1, ore: 0 };
  game.trade.receive = { ...emptyResources(), wool: 1 };
  await present();
  const missingNotice = request.getByText("Missing 1 Wool", { exact: true });
  await expect(missingNotice).toBeVisible();
  await expect(propose).toBeDisabled();
  await expect(propose).toHaveAccessibleDescription("Missing 1 Wool");
  await screenshot(phone, testInfo, "trade-request-dialog-missing");
});

test("a computer trade request stays answerable after the phone chose a price and another computer replied", { tag: "@desktop-only" }, async ({ multiplayer }) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  const game = snapshot.game!;
  const requester = game.players.find(other => other.control === "computer")!;
  const responder = game.players.find(other => other.control === "computer" && other.id !== requester.id)!;
  game.activePlayerId = requester.id;
  game.phase = { type: "actions" };
  game.trade = { offeredBy: requester.id, give: null, receive: { ...emptyResources(), ore: 1 }, responses: {} };
  await present();
  const request = phone.getByRole("dialog", { name: "Trade request", exact: true });
  await request.getByRole("button", { name: "Add Wood to You want in return", exact: true }).click();
  const propose = request.getByRole("button", { name: "Propose price", exact: true });
  await expect(propose).toBeEnabled();
  game.trade!.responses[responder.id] = false;
  await present();
  await expect(request.getByRole("alert")).toHaveCount(0);
  await expect(propose).toBeEnabled();
  await propose.click();
  await expect.poll(() => sentActions(phone)).toEqual([expect.objectContaining({
    action: { type: "propose-trade", price: { ...emptyResources(), wood: 1 } },
    trade: { offeredBy: requester.id, give: null, receive: { ...emptyResources(), ore: 1 } },
  })]);
});

test("dismissed mandatory private dialogs stay reachable on phones and while builds are collapsed", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  const player = snapshot.privatePlayer!;
  const game = snapshot.game!;
  const opponent = game.players.find(other => other.id !== player.id)!;
  const buildDisclosure = phone.getByRole("button", { name: "Build a little bigger", exact: true });

  for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 844, height: 400 }]) {
    await phone.setViewportSize(viewport);
    if (viewport.width < 700) {
      await expect(buildDisclosure).toHaveCount(0);
      await expect(phone.getByRole("button", { name: "Buy a card", exact: true })).toBeVisible();
      await expect(phone.getByRole("button", { name: "Make a trade", exact: true })).toBeVisible();
    } else {
      await expect(buildDisclosure).toHaveAttribute("aria-expanded", "true");
      await buildDisclosure.click();
      await expect(buildDisclosure).toHaveAttribute("aria-expanded", "false");
      await expect(phone.getByRole("button", { name: "Buy a card", exact: true })).toHaveCount(0);
      await expect(phone.getByRole("button", { name: "Make a trade", exact: true })).toHaveCount(0);
    }

    game.phase = { type: "discard", required: { [player.id]: 2 } };
    game.trade = null;
    await present();
    const discard = phone.getByRole("dialog", { name: "Discard 2 cards", exact: true });
    await expect(discard).toBeVisible();
    await discard.getByRole("button", { name: "Close dialog", exact: true }).click();
    const discardReentry = phone.getByRole("button", { name: "Discard 2", exact: true });
    await expect(discardReentry).toBeInViewport();
    await discardReentry.click();
    await expect(discard).toBeVisible();
    await discard.getByRole("button", { name: "Close dialog", exact: true }).click();

    game.phase = { type: "steal", victimIds: [opponent.id], returnPhase: "actions" };
    await present();
    const theft = phone.getByRole("dialog", { name: "Choose a player to steal from", exact: true });
    await expect(theft).toBeVisible();
    await theft.getByRole("button", { name: "Close dialog", exact: true }).click();
    const stealReentry = phone.getByRole("button", { name: "Choose player", exact: true });
    await expect(stealReentry).toBeInViewport();
    await stealReentry.click();
    await expect(theft).toBeVisible();
    await theft.getByRole("button", { name: "Close dialog", exact: true }).click();

    game.phase = { type: "actions" };
    game.trade = { offeredBy: opponent.id, give: { ...emptyResources(), wood: 1 }, receive: { ...emptyResources(), ore: 1 }, responses: {} };
    await present();
    const offer = phone.getByRole("dialog", { name: "Trade offer", exact: true });
    await expect(offer).toBeVisible();
    await offer.getByRole("button", { name: "Close dialog", exact: true }).click();
    const tradeReentry = phone.getByRole("button", { name: "View trade", exact: true });
    await expect(tradeReentry).toBeInViewport();
    await tradeReentry.click();
    await expect(offer).toBeVisible();
    await offer.getByRole("button", { name: "Close dialog", exact: true }).click();
    if (viewport.width < 700) {
      await expect(buildDisclosure).toHaveCount(0);
    } else {
      await expect(buildDisclosure).toHaveAttribute("aria-expanded", "false");
    }
    await screenshot(phone, testInfo, `private-mandatory-reentry-${viewport.width}`);
    await noHorizontalOverflow(phone);
  }
});

test("private phones keep the turn and dice panel in view while the hand scrolls", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  snapshot.privatePlayer!.developmentCards = (["knight", "victory-point", "road-building", "year-of-plenty", "monopoly"] as const).map((kind, index) => ({ id: `development-${index}`, kind, purchasedTurn: 1 }));
  snapshot.game!.phase = { type: "roll" };
  await present();
  const hand = phone.locator(".private-hand");
  const turnControls = phone.getByRole("region", { name: "Turn controls", exact: true });
  const rollButton = phone.getByRole("button", { name: "Roll the dice", exact: true });

  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
    await phone.setViewportSize(viewport);
    await expect(rollButton).toBeVisible();
    await expect(hand).toHaveCSS("scrollbar-width", "none");
    await expect(phone.locator(".private-dashboard")).toHaveCSS("scrollbar-width", "none");
    expect(await hand.evaluate(element => element.scrollHeight)).toBeGreaterThan(await hand.evaluate(element => element.clientHeight));
    await hand.evaluate(element => { element.scrollTop = element.scrollHeight; });
    expect(await hand.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    await expect(turnControls).toBeInViewport({ ratio: 1 });
    await expect(rollButton).toBeInViewport({ ratio: 1 });
    await hand.evaluate(element => { element.scrollTop = 0; });
    await expect(turnControls).toBeInViewport({ ratio: 1 });
    await expect(rollButton).toBeInViewport({ ratio: 1 });
    await noHorizontalOverflow(phone);
    await screenshot(phone, testInfo, `private-pinned-turn-${viewport.width}`);
  }
});

test("private trade responses preserve drafts and confirmations across version changes", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  const player = snapshot.privatePlayer!;
  const game = snapshot.game!;
  const [opponent, otherOpponent] = game.players.filter(other => other.id !== player.id);
  game.trade = { offeredBy: player.id, give: null, receive: { ...emptyResources(), ore: 1 }, responses: { [otherOpponent!.id]: false } };
  await present();
  const request = phone.getByRole("dialog", { name: "Trade request", exact: true });
  const response = request.getByRole("group", { name: `${opponent!.name}'s trade response`, exact: true });
  const otherResponse = request.getByRole("group", { name: `${otherOpponent!.name}'s trade response`, exact: true });
  await expectInventory(request, player.resources);
  await expect(response).toContainText("not answered");
  await expect(otherResponse).toContainText("declined");
  await expect(request.getByRole("button", { name: "Withdraw request", exact: true })).toBeEnabled();
  game.trade.responses = { [opponent!.id]: { ...emptyResources(), wood: 2 }, [otherOpponent!.id]: { ...emptyResources(), wood: 7, brick: 1 } };
  await present();
  await expect(response.getByRole("img", { name: "You give: 2 Wood", exact: true })).toBeVisible();
  await expect(otherResponse.getByRole("button", { name: "Complete trade", exact: true })).toBeDisabled();
  await expect(otherResponse.getByRole("button", { name: "Complete trade", exact: true })).toHaveAccessibleDescription("Missing 2 Wood, 1 Brick");
  const original = structuredClone(game.trade);
  const originalResponses = await request.getByRole("group", { name: /'s trade response$/ }).allTextContents();
  await request.getByRole("button", { name: "Change offer", exact: true }).click();
  const editor = phone.getByRole("dialog", { name: "A fair exchange", exact: true });
  await expect(editor.getByRole("button", { name: "Player trade", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(editor.getByRole("button", { name: "Request cards", exact: true })).toHaveAttribute("aria-pressed", "true");
  await editor.getByRole("button", { name: "Exact offer", exact: true }).click();
  await expect(editor.getByRole("button", { name: "Exact offer", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(editor.getByRole("group", { name: "You ask for", exact: true }).getByRole("status", { name: "Ore selected", exact: true })).toHaveText("1");
  await editor.getByRole("button", { name: "Add Wood to You offer", exact: true }).click();
  await editor.getByRole("button", { name: "Add Brick to You ask for", exact: true }).click();
  await phone.keyboard.press("Escape");
  await expect(request.getByRole("group", { name: /'s trade response$/ })).toHaveText(originalResponses);
  expect((await latestSnapshot(phone)).game!.trade).toEqual(original);
  await request.getByRole("button", { name: "Change offer", exact: true }).click();
  await editor.getByRole("button", { name: "Exact offer", exact: true }).click();
  await expect(editor.getByRole("group", { name: "You offer", exact: true }).getByRole("status", { name: "Wood selected", exact: true })).toHaveText("0");
  await editor.getByRole("button", { name: "Close dialog", exact: true }).click();

  const complete = response.getByRole("button", { name: "Complete trade", exact: true });
  await complete.click();
  const confirmation = phone.getByRole("dialog", { name: `Trade with ${opponent!.name}`, exact: true });
  await expectInventory(confirmation, player.resources);
  await expect(confirmation.getByRole("img", { name: "You give: 2 Wood", exact: true })).toBeVisible();
  await expect(confirmation.getByRole("img", { name: "You receive: 1 Ore", exact: true })).toBeVisible();
  await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(request.getByRole("group", { name: /'s trade response$/ })).toHaveText(originalResponses);
  expect((await latestSnapshot(phone)).game!.trade).toEqual(original);
  await complete.click();
  // An unrelated opponent's response keeps the confirmation valid.
  game.trade.responses[otherOpponent!.id] = false;
  await present();
  await expect(confirmation.getByRole("button", { name: "Confirm", exact: true })).toBeEnabled();
  await expect(confirmation.getByRole("alert")).toHaveCount(0);
  // Changing the selected partner's price invalidates the confirmation.
  game.trade.responses[opponent!.id] = { ...emptyResources(), wood: 3 };
  await present();
  await expect(confirmation.getByRole("button", { name: "Confirm", exact: true })).toBeDisabled();
  await expect(confirmation.getByRole("alert")).toContainText("The game changed");
  await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
  await noHorizontalOverflow(phone);
  await screenshot(phone, testInfo, "private-trade-responses");

  game.trade.give = { ...emptyResources(), wood: 2 };
  await present();
  const offer = phone.getByRole("dialog", { name: "Trade offer", exact: true });
  await expect(offer.getByRole("group", { name: `${opponent!.name}'s trade response`, exact: true })).toContainText("accepted");
  await expect(offer.getByRole("button", { name: "Withdraw offer", exact: true })).toBeEnabled();
  await offer.getByRole("button", { name: "Close dialog", exact: true }).click();
  await privateScreenFits(phone);

  game.activePlayerId = opponent!.id;
  game.trade = { offeredBy: opponent!.id, give: { ...emptyResources(), brick: 1 }, receive: { ...emptyResources(), wood: 6 }, responses: {} };
  await present();
  await expect(offer.getByRole("button", { name: "Accept offer", exact: true })).toBeDisabled();
  await expect(offer.getByRole("button", { name: "Decline", exact: true })).toBeEnabled();
  // The hand holds five Wood, so the six requested Wood cards stay sharp but dimmed.
  const unavailableWood = offer.getByRole("img", { name: "You give: 6 Wood", exact: true }).locator(".resource-card");
  await expect(unavailableWood).toHaveCSS("filter", "none");
  await expect(unavailableWood).toHaveCSS("opacity", "0.5");
  game.trade.receive.wood = 1;
  await present();
  await expect(offer.getByRole("button", { name: "Accept offer", exact: true })).toBeEnabled();
  const availableWood = offer.getByRole("img", { name: "You give: 1 Wood", exact: true }).locator(".resource-card");
  await expect(availableWood).toHaveCSS("filter", "none");
  await expect(availableWood).toHaveCSS("opacity", "1");
  game.trade.give = null;
  await present();
  const propose = request.getByRole("button", { name: "Propose price", exact: true });
  const decline = request.getByRole("button", { name: "Decline", exact: true });
  await expect(request.getByText("Choose below", { exact: true })).toBeVisible();
  await expectInventory(request, player.resources);
  const dialogBox = (await request.boundingBox())!;
  const declineBox = (await decline.boundingBox())!;
  const proposeBox = (await propose.boundingBox())!;
  expect(declineBox.y + declineBox.height).toBeLessThanOrEqual(dialogBox.y + dialogBox.height + 1);
  expect(proposeBox.y + proposeBox.height).toBeLessThanOrEqual(dialogBox.y + dialogBox.height + 1);
  await expect(propose).toBeDisabled();
  await request.getByRole("button", { name: "Add Wood to You want in return", exact: true }).click();
  await expect(request.getByText("Choose different resources than the ones you give.", { exact: true })).toBeVisible();
  await expect(propose).toBeDisabled();
  await request.getByRole("button", { name: "Remove Wood from You want in return", exact: true }).click();
  await request.getByRole("button", { name: "Add Ore to You want in return", exact: true }).click();
  await expect(request.getByRole("img", { name: "You receive: 1 Ore", exact: true })).toBeVisible();
  await expect(propose).toBeEnabled();
  await present();
  await expect(propose).toBeEnabled();
  await expect(request.getByRole("status", { name: "Ore selected", exact: true })).toHaveText("1");
  await expect(request.getByRole("alert")).toHaveCount(0);
  expect(await sentActions(phone)).toEqual([]);
  await request.getByRole("button", { name: "Close dialog", exact: true }).click();
  await phone.getByRole("button", { name: "View trade", exact: true }).click();
  await expect(request.getByRole("status", { name: "Ore selected", exact: true })).toHaveText("0");
  await request.getByRole("button", { name: "Add Ore to You want in return", exact: true }).click();
  await noHorizontalOverflow(phone);
  await screenshot(phone, testInfo, "private-trade-price");
  await propose.click();
  await expect.poll(() => sentActions(phone)).toEqual([expect.objectContaining({ version: snapshot.version, action: { type: "propose-trade", price: { ...emptyResources(), ore: 1 } } })]);
  await expect(phone.getByRole("alert")).toContainText("The game changed");
  game.trade = null;
  await present();
  await expect(request).toHaveCount(0);
});

test("bank, exact offers and negotiated prices exchange real hands only after confirmation", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  await host.addInitScript(() => {
    let seed = 1;
    Object.defineProperty(crypto, "getRandomValues", {
      configurable: true, value: (values: Uint32Array) => {
        for (let index = 0; index < values.length; index++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          values[index] = seed;
        }
        return values;
      }
    });
  });
  const invitation = await hostGame(host);
  const phones = new Map<string, Page>();
  for (const name of ["Alex", "Sam", "Taylor"]) {
    const phone = await multiplayer.newPage(name);
    await phone.emulateMedia({ reducedMotion: "reduce" });
    phones.set(name, phone);
    await requestSeat(phone, invitation, name);
    await host.getByRole("button", { name: `Admit ${name}`, exact: true }).click();
  }
  await host.getByRole("button", { name: "Start game", exact: true }).click();
  for (let placement = 0; placement < 6; placement++) {
    await host.getByRole("button", { name: /^Place settlement at / }).first().click();
    await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
    await host.getByRole("button", { name: /^Build road at / }).first().click();
    await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
  }
  await expect(host.getByTestId("game-phase")).toHaveAttribute("data-phase", "roll");
  const activeName = (await host.getByTestId("game-phase").getAttribute("data-active-player"))!;
  const activePhone = phones.get(activeName)!;
  await expect(activePhone.getByRole("button", { name: "Roll the dice", exact: true })).toBeEnabled();
  const mapSeed = (await host.getByRole("button", { name: "Copy map code", exact: true }).innerText()).trim();
  const tradeBoard = createBoard(seededRandom(mapSeed));
  const activeSettlementVertexIds = new Set(
    await host.getByRole("img", { name: new RegExp(`^${activeName}'s settlement at vertex-\\d+$`) }).evaluateAll(
      (elements, prefix) => elements.map(element => element.getAttribute("aria-label")!.replace(prefix, "")),
      `${activeName}'s settlement at `,
    ),
  );
  const productionTile = tradeBoard.tiles.find(tile => tile.terrain !== "desert" && tile.vertexIds.some(vertexId => activeSettlementVertexIds.has(vertexId)))!;
  const give = RESOURCES.find(resource => resource === productionTile.terrain)!;
  const firstDie = Math.max(1, productionTile.number! - 6);
  // Control only browser entropy: normal setup and production fund the real engine's hands.
  await host.evaluate(dice => {
    let index = 0;
    Object.defineProperty(crypto, "getRandomValues", {
      configurable: true, value: (values: Uint32Array) => {
        for (let position = 0; position < values.length; position++) values[position] = Math.floor(((dice[index++ % 2]! - 0.5) / 6) * 0x100000000);
        return values;
      }
    });
  }, [firstDie, productionTile.number! - firstDie]);
  for (let turn = 0; turn < 7; turn++) {
    const name = (await host.getByTestId("game-phase").getAttribute("data-active-player"))!;
    const currentPhone = phones.get(name)!;
    await currentPhone.getByRole("button", { name: "Roll the dice", exact: true }).click();
    await expectPhase([host, ...phones.values()], "actions", name);
    const snapshot = await latestSnapshot(activePhone);
    if (name === activeName && snapshot.privatePlayer!.resources[give] >= snapshot.game!.capabilities!.tradeRatios[give]) break;
    await currentPhone.getByRole("button", { name: "End turn", exact: true }).click();
    await expect(host.getByTestId("game-phase")).toHaveAttribute("data-phase", "roll");
  }
  const beforeBank = await latestSnapshot(activePhone);
  expect(beforeBank.game!.activePlayerId).toBe(beforeBank.playerId);
  const ratio = beforeBank.game!.capabilities!.tradeRatios[give];
  expect(beforeBank.privatePlayer!.resources[give]).toBeGreaterThanOrEqual(ratio);
  const receive = RESOURCES.find(resource => resource !== give && beforeBank.game!.bank[resource] > 0)!;
  const buildToggle = activePhone.getByRole("button", { name: "Build a little bigger", exact: true });
  if (await buildToggle.count() > 0 && await buildToggle.getAttribute("aria-expanded") === "false") await buildToggle.click();
  await activePhone.getByRole("button", { name: "Make a trade", exact: true }).click();
  const editor = activePhone.getByRole("dialog", { name: "A fair exchange", exact: true });
  await editor.getByRole("button", { name: `Give ${RESOURCE_NAMES[give]}`, exact: true }).click();
  await editor.getByRole("button", { name: `Receive ${RESOURCE_NAMES[receive]}`, exact: true }).click();
  const bankHand = { ...beforeBank.privatePlayer!.resources, [give]: beforeBank.privatePlayer!.resources[give] - ratio, [receive]: beforeBank.privatePlayer!.resources[receive] + 1 };
  const bank = { ...beforeBank.game!.bank, [give]: beforeBank.game!.bank[give] + ratio, [receive]: beforeBank.game!.bank[receive] - 1 };
  await expect(editor.getByRole("status", { name: "Hand after exchange", exact: true })).toContainText(`After exchange: ${bankHand[give]} ${RESOURCE_NAMES[give]}, ${bankHand[receive]} ${RESOURCE_NAMES[receive]}`);
  expect((await latestSnapshot(activePhone)).privatePlayer!.resources).toEqual(beforeBank.privatePlayer!.resources);
  await editor.getByRole("button", { name: "Confirm exchange", exact: true }).click();
  await expect.poll(async () => (await latestSnapshot(activePhone)).privatePlayer!.resources).toEqual(bankHand);
  expect((await latestSnapshot(activePhone)).game!.bank).toEqual(bank);

  const responderPhone = [...phones.values()].find(phone => phone !== activePhone)!;
  const responder = (await latestSnapshot(responderPhone)).privatePlayer!;
  const payment = RESOURCES.find(resource => resource !== receive && responder.resources[resource] > 0)!;
  expect(payment).toBeTruthy();
  await activePhone.getByRole("button", { name: "Make a trade", exact: true }).click();
  await editor.getByRole("button", { name: "Player trade", exact: true }).click();
  await editor.getByRole("button", { name: "Exact offer", exact: true }).click();
  await editor.getByRole("button", { name: `Add ${RESOURCE_NAMES[receive]} to You offer`, exact: true }).click();
  await editor.getByRole("button", { name: `Add ${RESOURCE_NAMES[payment]} to You ask for`, exact: true }).click();
  await editor.getByRole("button", { name: "Put the offer on the table", exact: true }).click();
  const offer = activePhone.getByRole("dialog", { name: "Trade offer", exact: true });
  await responderPhone.getByRole("dialog", { name: "Trade offer", exact: true }).getByRole("button", { name: "Accept offer", exact: true }).click();
  const response = offer.getByRole("group", { name: `${responder.name}'s trade response`, exact: true });
  await expect(response).toContainText("accepted");
  const original = (await latestSnapshot(activePhone)).game!.trade;
  const complete = response.getByRole("button", { name: "Complete trade", exact: true });
  await complete.click();
  const confirmation = activePhone.getByRole("dialog", { name: `Trade with ${responder.name}`, exact: true });
  await expectInventory(confirmation, bankHand);
  expect((await latestSnapshot(activePhone)).privatePlayer!.resources).toEqual(bankHand);
  expect((await latestSnapshot(responderPhone)).privatePlayer!.resources).toEqual(responder.resources);
  await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
  expect((await latestSnapshot(activePhone)).game!.trade).toEqual(original);
  await complete.click();
  await noHorizontalOverflow(activePhone);
  await screenshot(activePhone, testInfo, "real-trade-confirmation");
  await confirmation.getByRole("button", { name: "Confirm", exact: true }).click();
  const exchangedHand = { ...bankHand, [receive]: bankHand[receive] - 1, [payment]: bankHand[payment] + 1 };
  const exchangedResponder = { ...responder.resources, [receive]: responder.resources[receive] + 1, [payment]: responder.resources[payment] - 1 };
  await expect.poll(async () => (await latestSnapshot(activePhone)).privatePlayer!.resources).toEqual(exchangedHand);
  await expect.poll(async () => (await latestSnapshot(responderPhone)).privatePlayer!.resources).toEqual(exchangedResponder);

  // Request the reverse exchange and negotiate its price through the same real channels.
  await activePhone.getByRole("button", { name: "Make a trade", exact: true }).click();
  await expect(editor.getByRole("button", { name: "Player trade", exact: true })).toHaveAttribute("aria-pressed", "true");
  await editor.getByRole("button", { name: `Add ${RESOURCE_NAMES[receive]} to You ask for`, exact: true }).click();
  await editor.getByRole("button", { name: "Ask for these cards", exact: true }).click();
  const request = responderPhone.getByRole("dialog", { name: "Trade request", exact: true });
  await request.getByRole("button", { name: `Add ${RESOURCE_NAMES[payment]} to You want in return`, exact: true }).click();
  await request.getByRole("button", { name: "Propose price", exact: true }).click();
  await activePhone.getByRole("dialog", { name: "Trade request", exact: true }).getByRole("group", { name: `${responder.name}'s trade response`, exact: true }).getByRole("button", { name: "Complete trade", exact: true }).click();
  expect((await latestSnapshot(activePhone)).privatePlayer!.resources).toEqual(exchangedHand);
  await confirmation.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect.poll(async () => (await latestSnapshot(activePhone)).privatePlayer!.resources).toEqual(bankHand);
  await expect.poll(async () => (await latestSnapshot(responderPhone)).privatePlayer!.resources).toEqual(responder.resources);
  for (const phone of phones.values()) {
    await expect.poll(async () => (await latestSnapshot(phone)).game!.trade).toBeNull();
    expect((await latestSnapshot(phone)).game!.bank).toEqual(bank);
    await expect(phone.getByRole("alert")).toHaveCount(0);
    await privateScreenFits(phone);
  }
});

test("multi-device trade UX covers responder state, non-clobbering dialogs, disconnected status, sticky editor, and outcome notices", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  await phone.evaluate(() => {
    const vibrations: (number | number[])[] = [];
    navigator.vibrate = ((pattern: VibratePattern) => {
      vibrations.push(typeof pattern === "number" ? pattern : Array.from(pattern));
      return true;
    }) as typeof navigator.vibrate;
    (window as Window & { vibrations?: (number | number[])[] }).vibrations = vibrations;
  });
  const vibrations = () => phone.evaluate(() => (window as Window & { vibrations?: (number | number[])[] }).vibrations ?? []);
  const player = snapshot.privatePlayer!;
  const game = snapshot.game!;
  const [opponent, otherOpponent] = game.players.filter(other => other.id !== player.id);

  // 1. Non-clobbering: opening Players & bank must not be forcefully closed by an incoming trade,
  // while incoming trade vibrates once and updates turn instructions + View trade badge.
  await phone.getByRole("button", { name: "Game", exact: true }).click();
  await phone.getByRole("group", { name: "Game menu", exact: true }).getByRole("button", { name: "Players & bank", exact: true }).click();
  const tableDialog = phone.getByRole("dialog", { name: "All players and bank", exact: true });
  await expect(tableDialog).toBeVisible();
  opponent!.resourceCount = 4;
  game.activePlayerId = opponent!.id;
  game.phase = { type: "actions" };
  game.trade = {
    offeredBy: opponent!.id,
    give: null,
    receive: { ...emptyResources(), ore: 1 },
    responses: {},
    expiresAt: Date.now() + 12_000,
  };
  await present();
  await expect(tableDialog).toBeVisible();
  await expect.poll(vibrations).toEqual([[60]]);
  await tableDialog.getByRole("button", { name: "Close dialog", exact: true }).click();

  await expect(phone.getByTestId("game-phase")).toContainText("Trade on the table.");
  const viewTrade = phone.getByRole("button", { name: "View trade", exact: true });
  await expect(viewTrade).toHaveAccessibleDescription("Waiting for your response");
  await viewTrade.click();

  // 2. Requester card count & live countdown are shown; missing cards hide the price stepper.
  const requestDialog = phone.getByRole("dialog", { name: "Trade request", exact: true });
  await expect(requestDialog).toBeVisible();
  await expect(requestDialog.getByText("4 cards", { exact: true })).toBeVisible();
  await expect(requestDialog.getByRole("timer")).toBeVisible();

  player.resources = { wood: 1, brick: 0, wool: 1, grain: 1, ore: 0 };
  await present();
  await expect(requestDialog.getByText("Missing 1 Ore", { exact: true })).toBeVisible();
  await expect(requestDialog.getByRole("group", { name: "You want in return", exact: true })).toHaveCount(0);
  await expect(requestDialog.getByRole("button", { name: "Propose price", exact: true })).toBeDisabled();
  await expect(requestDialog.getByRole("button", { name: "Decline", exact: true })).toBeEnabled();

  // 3. After responder has proposed a price, View trade shows Proposed badge and reopening prefills it.
  player.resources = { wood: 1, brick: 1, wool: 1, grain: 1, ore: 2 };
  game.trade.responses[player.id] = { ...emptyResources(), brick: 2 };
  await present();
  await requestDialog.getByRole("button", { name: "Close dialog", exact: true }).click();
  await expect(viewTrade).toHaveAccessibleDescription("You proposed a price.");
  await expect(phone.getByTestId("game-phase")).toContainText(`${opponent!.name} is reviewing trade responses.`);
  await viewTrade.click();
  await expect(requestDialog.getByText("Your proposed price", { exact: true })).toBeVisible();
  await expect(requestDialog.getByRole("group", { name: "You want in return", exact: true }).getByRole("status", { name: "Brick selected", exact: true })).toHaveText("2");
  await expect(requestDialog.getByRole("button", { name: "Update price", exact: true })).toBeEnabled();
  await requestDialog.getByRole("button", { name: "Close dialog", exact: true }).click();

  // 4. Withdrawing the trade closes the open dialog without a banner.
  await viewTrade.click();
  await expect(requestDialog).toBeVisible();
  game.trade = null;
  game.log.push({ key: "{player} withdraws the trade offer.", parameters: { player: opponent!.name } });
  await present();
  await expect(requestDialog).toHaveCount(0);
  const turnControls = phone.getByRole("region", { name: "Turn controls", exact: true });
  const closedMessage = turnControls.getByText("Trade closed", { exact: true });
  await expect(viewTrade).toHaveCount(0);
  await expect(closedMessage).toHaveCount(0);
  await expect(phone.getByRole("region", { name: "Trade notification", exact: true })).toHaveCount(0);
  await screenshot(phone, testInfo, "trade-withdrawn-no-banner");

  game.trade = { offeredBy: opponent!.id, give: null, receive: { ...emptyResources(), ore: 1 }, responses: {} };
  await present();
  await expect(requestDialog).toBeVisible();
  await requestDialog.getByRole("button", { name: "Close dialog", exact: true }).click();
  game.trade = null;
  game.log.push({ key: "{player} begins a turn.", parameters: { player: otherOpponent!.name } });
  await present();
  await expect(viewTrade).toHaveCount(0);
  await expect(closedMessage).toHaveCount(0);
  await expect(phone.getByRole("region", { name: "Trade notification", exact: true })).toHaveCount(0);

  // 5. Offerer view: disconnected human shows "disconnected", View trade shows ready count,
  // Change offer stays enabled when opponent answers, Bank tab defaults to affordable resource & warns,
  // and TradeDialog submit bar stays pinned on narrow mobile screens.
  game.activePlayerId = player.id;
  player.resources = { wood: 0, brick: 0, wool: 4, grain: 1, ore: 0 };
  otherOpponent!.control = "human";
  otherOpponent!.connected = false;
  game.trade = {
    offeredBy: player.id,
    give: { ...emptyResources(), grain: 1 },
    receive: { ...emptyResources(), ore: 1 },
    responses: { [opponent!.id]: { ...emptyResources(), grain: 1 } },
  };
  await present();
  const offerDialog = phone.getByRole("dialog", { name: "Trade offer", exact: true });
  await expect(offerDialog.getByRole("group", { name: `${otherOpponent!.name}'s trade response`, exact: true })).toContainText("disconnected");
  await offerDialog.getByRole("button", { name: "Close dialog", exact: true }).click();
  await expect(viewTrade).toHaveAccessibleDescription("1 ready, 1 of 2 answered");
  await viewTrade.click();

  await offerDialog.getByRole("button", { name: "Change offer", exact: true }).click();
  const editor = phone.getByRole("dialog", { name: "A fair exchange", exact: true });
  await expect(editor.getByRole("button", { name: "Exact offer", exact: true })).toHaveAttribute("aria-pressed", "true");
  // Another opponent replies while editing: editor stays enabled and does not go stale.
  game.trade.responses[otherOpponent!.id] = false;
  await present();
  await expect(editor.getByRole("alert")).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "Put the offer on the table", exact: true })).toBeEnabled();

  for (const viewport of [{ width: 390, height: 700 }, { width: 320, height: 568 }]) {
    await phone.setViewportSize(viewport);
    const submit = editor.getByRole("button", { name: "Put the offer on the table", exact: true });
    const dialogBox = (await editor.boundingBox())!;
    const submitBox = (await submit.boundingBox())!;
    expect(submitBox.y + submitBox.height).toBeLessThanOrEqual(dialogBox.y + dialogBox.height + 1);
  }
  await phone.setViewportSize({ width: 390, height: 700 });
  await screenshot(phone, testInfo, "trade-dialog-sticky-mobile");

  // Switching to Bank & ports defaults to Wool (the affordable resource) and warns about withdrawing open trade.
  await editor.getByRole("button", { name: "Bank & ports", exact: true }).click();
  await expect(editor.getByRole("button", { name: "Give Wool", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(editor.getByRole("button", { name: "Confirm exchange", exact: true })).toBeEnabled();
  await expect(editor.getByText("Confirming a bank exchange will withdraw your open player trade.", { exact: true })).toBeVisible();
});

test("open trades do not shift the shared board; only trade partners get a phone receipt", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  await host.addInitScript(() => {
    let seed = 7;
    Object.defineProperty(crypto, "getRandomValues", {
      configurable: true, value: (values: Uint32Array) => {
        for (let index = 0; index < values.length; index++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          values[index] = seed;
        }
        return values;
      }
    });
  });
  const invitation = await hostGame(host);
  const phones = new Map<string, Page>();
  for (const name of ["Alex", "Sam", "Taylor"]) {
    const phone = await multiplayer.newPage(name, true);
    await phone.emulateMedia({ reducedMotion: "reduce" });
    phones.set(name, phone);
    await requestSeat(phone, invitation, name);
    await host.getByRole("button", { name: `Admit ${name}`, exact: true }).click();
  }
  await host.getByRole("button", { name: "Start game", exact: true }).click();
  for (let placement = 0; placement < 6; placement++) {
    await host.getByRole("button", { name: /^Place settlement at / }).first().click();
    await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
    await host.getByRole("button", { name: /^Build road at / }).first().click();
    await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
  }
  await expect(host.getByTestId("game-phase")).toHaveAttribute("data-phase", "roll");
  // Roll non-7 dice so every turn lands directly in the actions phase.
  await host.evaluate(() => {
    const dice = [3, 5];
    let index = 0;
    Object.defineProperty(crypto, "getRandomValues", {
      configurable: true, value: (values: Uint32Array) => {
        for (let position = 0; position < values.length; position++) values[position] = Math.floor(((dice[index++ % 2]! - 0.5) / 6) * 0x100000000);
        return values;
      }
    });
  });
  let activePhone!: Page;
  let responderPhone!: Page;
  let observerPhone!: Page;
  let giveResource!: typeof RESOURCES[number];
  let askResource!: typeof RESOURCES[number];
  for (let turn = 0; turn < 12; turn++) {
    const activeName = (await host.getByTestId("game-phase").getAttribute("data-active-player"))!;
    const currentPhone = phones.get(activeName)!;
    await currentPhone.getByRole("button", { name: "Roll the dice", exact: true }).click();
    await expectPhase([host, ...phones.values()], "actions", activeName);
    const activeSnap = await latestSnapshot(currentPhone);
    const owned = RESOURCES.find(resource => activeSnap.privatePlayer!.resources[resource] > 0);
    if (owned) {
      const otherEntries = [...phones.entries()].filter(([name]) => name !== activeName);
      for (const [, candidatePhone] of otherEntries) {
        const candidateSnap = await latestSnapshot(candidatePhone);
        const wanted = RESOURCES.find(resource => resource !== owned && candidateSnap.privatePlayer!.resources[resource] > 0);
        if (wanted) {
          activePhone = currentPhone;
          responderPhone = candidatePhone;
          observerPhone = otherEntries.find(([, page]) => page !== candidatePhone)![1];
          giveResource = owned;
          askResource = wanted;
          break;
        }
      }
      if (activePhone) break;
    }
    await currentPhone.getByRole("button", { name: "End turn", exact: true }).click();
    await expect(host.getByTestId("game-phase")).toHaveAttribute("data-phase", "roll");
  }
  expect(activePhone).toBeTruthy();

  const activeName = (await latestSnapshot(activePhone)).privatePlayer!.name;
  const responderName = (await latestSnapshot(responderPhone)).privatePlayer!.name;
  const sharedBoard = host.getByRole("region", { name: "Shared game board", exact: true });
  const boardBoxBeforeTrade = await sharedBoard.boundingBox();
  expect(boardBoxBeforeTrade).not.toBeNull();

  const buildToggle = activePhone.getByRole("button", { name: "Build a little bigger", exact: true });
  if (await buildToggle.count() > 0 && await buildToggle.getAttribute("aria-expanded") === "false") await buildToggle.click();
  await activePhone.getByRole("button", { name: "Make a trade", exact: true }).click();
  const editor = activePhone.getByRole("dialog", { name: "A fair exchange", exact: true });
  await editor.getByRole("button", { name: "Player trade", exact: true }).click();
  await editor.getByRole("button", { name: "Exact offer", exact: true }).click();
  await editor.getByRole("button", { name: `Add ${RESOURCE_NAMES[giveResource]} to You offer`, exact: true }).click();
  await editor.getByRole("button", { name: `Add ${RESOURCE_NAMES[askResource]} to You ask for`, exact: true }).click();
  await editor.getByRole("button", { name: "Put the offer on the table", exact: true }).click();

  await expect(responderPhone.getByRole("dialog", { name: "Trade offer", exact: true })).toBeVisible();
  await expect(host.getByRole("region", { name: "Open trade", exact: true })).toHaveCount(0);
  const boardBoxDuringTrade = await sharedBoard.boundingBox();
  expect(boardBoxDuringTrade).toEqual(boardBoxBeforeTrade);
  await noHorizontalOverflow(host);

  await responderPhone.getByRole("dialog", { name: "Trade offer", exact: true }).getByRole("button", { name: "Accept offer", exact: true }).click();

  // Reopening View trade on responder confirms their accepted state.
  await responderPhone.getByRole("button", { name: "View trade", exact: true }).click();
  await expect(responderPhone.getByRole("dialog", { name: "Trade offer", exact: true }).getByText("You accepted this offer.", { exact: true })).toBeVisible();
  await responderPhone.getByRole("dialog", { name: "Trade offer", exact: true }).getByRole("button", { name: "Close dialog", exact: true }).click();

  // Observer declines while active player already opened Confirm trade — confirmation stays valid and succeeds!
  await activePhone.getByRole("dialog", { name: "Trade offer", exact: true }).getByRole("group", { name: `${responderName}'s trade response`, exact: true }).getByRole("button", { name: "Complete trade", exact: true }).click();
  const confirmation = activePhone.getByRole("dialog", { name: `Trade with ${responderName}`, exact: true });
  await expect(confirmation).toBeVisible();
  await observerPhone.getByRole("dialog", { name: "Trade offer", exact: true }).getByRole("button", { name: "Decline", exact: true }).click();
  await expect(confirmation.getByRole("button", { name: "Confirm", exact: true })).toBeEnabled();
  await confirmation.getByRole("button", { name: "Confirm", exact: true }).click();

  await expect(host.getByRole("region", { name: "Open trade", exact: true })).toHaveCount(0);
  for (const [phone, partner] of [[activePhone, responderName], [responderPhone, activeName]] as const) {
    const resources = phone.getByRole("region", { name: "Your current resources", exact: true });
    const receipt = resources.getByRole("region", { name: "Trade notification", exact: true });
    await expect(receipt).toContainText(`Traded with ${partner}`);
    for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
      await phone.setViewportSize(viewport);
      await expect(receipt).toBeInViewport({ ratio: 1 });
      const heading = (await receipt.getByRole("heading").boundingBox())!;
      const gave = receipt.getByRole("img", { name: /^You gave:/ });
      const received = receipt.getByRole("img", { name: /^You received:/ });
      const gaveLabel = (await gave.getByText("You gave", { exact: true }).boundingBox())!;
      const receivedLabel = (await received.getByText("You received", { exact: true }).boundingBox())!;
      const gaveCard = (await gave.locator(".resource-card").boundingBox())!;
      const receivedCard = (await received.locator(".resource-card").boundingBox())!;
      expect(gaveLabel.y).toBeGreaterThanOrEqual(heading.y + heading.height);
      expect(gaveCard.y).toBeGreaterThanOrEqual(gaveLabel.y + gaveLabel.height);
      expect(receivedCard.y).toBeGreaterThanOrEqual(receivedLabel.y + receivedLabel.height);
      expect(receivedCard.x).toBeGreaterThan(gaveCard.x + gaveCard.width);
    }
    const build = phone.getByRole("button", { name: "Build road", exact: true });
    const buildBeforeDismiss = await build.boundingBox();
    const resourceBounds = (await resources.boundingBox())!;
    const receiptBounds = (await receipt.boundingBox())!;
    expect(receiptBounds.y).toBeLessThan(resourceBounds.y + resourceBounds.height);
    if (phone === responderPhone) await screenshot(phone, testInfo, "trade-participant-receipt-overlay");
    await receipt.getByRole("button", { name: "Dismiss trade notification", exact: true }).click();
    await expect(receipt).toHaveCount(0);
    expect(await build.boundingBox()).toEqual(buildBeforeDismiss);
    await expect(phone.getByRole("region", { name: "Resource collection", exact: true })).toHaveCount(0);
  }
  const publicTrade = `${activeName} trades with ${responderName}.`;
  await expect(observerPhone.getByRole("region", { name: "Trade notification", exact: true })).toHaveCount(0);
  await screenshot(observerPhone, testInfo, "trade-spectator-no-notice");
  await chooseGameOption(observerPhone, "Table activity");
  await expect(observerPhone.getByRole("dialog", { name: "Table activity", exact: true })).toContainText(publicTrade);
});

for (const [stage, expectedError] of [
  ["answer", "Timed out waiting for the host's connection answer"],
  ["direct", "The host answered, but the direct WebRTC connection timed out"],
  ["state", "Connected to the host, but timed out waiting for the initial game state"],
] as const) {
  test(`connection timeout diagnostics distinguish ${stage} and clear on retry`, async ({ multiplayer }, testInfo) => {
    const host = await multiplayer.newPage("Host");
    const phone = await multiplayer.newPage("Alex");
    if (stage === "direct") {
      for (const page of [host, phone]) await page.addInitScript(() => {
        const nativeSetRemoteDescription = RTCPeerConnection.prototype.setRemoteDescription;
        RTCPeerConnection.prototype.setRemoteDescription = function (description) {
          return Reflect.apply(nativeSetRemoteDescription, this, [{ type: description.type, sdp: description.sdp?.replace(/^a=candidate:.*\r?\n/gm, "") }]);
        };
        RTCPeerConnection.prototype.addIceCandidate = async () => { };
      });
    }
    const invitation = await hostGame(host);
    let offerSent = false;
    if (stage === "answer") await phone.routeWebSocket(/\/peerjs\?/, route => {
      route.onMessage(message => { if (JSON.parse(message.toString()).type === "OFFER") offerSent = true; });
      route.send(JSON.stringify({ type: "OPEN" }));
    });
    if (stage === "state") await phone.addInitScript(() => {
      RTCDataChannel.prototype.send = function () {
        const probe = (window as unknown as ObservedWindow).multiplayerProbe;
        probe.blockedSends = (probe.blockedSends ?? 0) + 1;
      };
    });
    await phone.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
    await phone.clock.pauseAt(new Date("2030-01-01T00:00:01Z"));
    await requestSeat(phone, invitation, "Alex");
    if (stage === "answer") await expect.poll(() => offerSent).toBe(true);
    else if (stage === "direct") await expect.poll(() => phone.evaluate(() =>
      (window as unknown as ObservedWindow).multiplayerProbe.connections.some(connection => connection.remoteDescription?.type === "answer"))).toBe(true);
    else await expect.poll(() => phone.evaluate(() => (window as unknown as ObservedWindow).multiplayerProbe.blockedSends ?? 0)).toBeGreaterThan(0);
    await phone.clock.runFor(15_000);
    const alert = phone.getByRole("alert");
    await expect(alert).toContainText(expectedError);
    await expect(alert).toContainText("Connection details: ICE");
    const parameters = new URLSearchParams(new URL(invitation).hash.slice(1));
    await expect(alert).not.toContainText(parameters.get("host")!);
    await expect(alert).not.toContainText(parameters.get("secret")!);
    await noHorizontalOverflow(phone);
    await screenshot(phone, testInfo, `connection-timeout-${stage}`);
    await phone.clock.runFor(2_000);
    await expect(alert).toHaveCount(0);
    await expect(phone.getByRole("status").filter({ hasText: "Private player screen" })).toContainText("Connecting to the host...");
  });
}

test("signaling and data-channel loss report failure and recover the reserved seat", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const phones: Page[] = [];
  for (const name of ["Alex", "Sam", "Taylor"]) {
    const phone = await multiplayer.newPage(name, true);
    phones.push(phone);
    await requestSeat(phone, invitation, name);
    await host.getByRole("button", { name: `Admit ${name}`, exact: true }).click();
    await expect(phone.getByRole("heading", { name: `Welcome, ${name}.`, exact: true })).toBeVisible();
  }
  const phone = phones[0]!;
  const originalSeat = (await latestSnapshot(phone)).playerId;
  await expect(host.getByRole("button", { name: "Start game", exact: true })).toBeEnabled();

  multiplayer.disconnectSignaling(host);
  await expect(host.getByRole("alert")).toContainText("PeerJS signaling disconnected");
  await expect(host.getByRole("button", { name: "Start game", exact: true })).toBeEnabled();
  expect(await phone.evaluate(() => (window as unknown as ObservedWindow).multiplayerProbe.channels.some(channel => channel.readyState === "open")),
    "Losing signaling does not replace or close an established native data channel").toBe(true);
  await screenshot(host, testInfo, "host-signaling-interrupted");
  await expect(host.getByRole("alert")).toHaveCount(0);
  await expect(host.getByRole("button", { name: "Start game", exact: true })).toBeEnabled();

  await phone.evaluate(() => {
    const channel = (window as unknown as ObservedWindow).multiplayerProbe.channels.find(channel => channel.readyState === "open")!;
    channel.close();
  });
  await expect(phone.getByRole("alert")).toContainText("Connection to the host was lost");
  await expect(host.getByRole("button", { name: "Start game", exact: true })).toBeDisabled();
  await expect(host.getByRole("status").filter({ hasText: "seats filled" })).toContainText("Waiting for Alex to reconnect.");
  const disconnectedLobbyRow = host.getByRole("list", { name: "Players", exact: true }).getByRole("listitem").filter({ hasText: "Alex" });
  await expect(disconnectedLobbyRow).toHaveAttribute("data-disconnected", "true");
  await expect(disconnectedLobbyRow.locator(".player-disconnected-pill")).toBeVisible();
  await phone.getByRole("button", { name: "Reconnect", exact: true }).click();
  await expect(phone.getByRole("alert")).toHaveCount(0);
  await expect(host.getByRole("button", { name: "Start game", exact: true })).toBeEnabled();
  await expect(disconnectedLobbyRow).not.toHaveAttribute("data-disconnected", "true");
  expect((await latestSnapshot(phone)).playerId).toBe(originalSeat);
  await expect(host.getByRole("button", { name: /^Admit / })).toHaveCount(0);
  for (const page of [host, ...phones]) await expect(page.getByRole("list", { name: "Players", exact: true }).getByRole("listitem")).toHaveCount(3);
});

test("a lost phone rejoins mid-game from the host's invitation without host admission", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const phone = await multiplayer.newPage("Alex", true);
  await requestSeat(phone, invitation, "Alex");
  await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
  await host.clock.pauseAt(new Date("2030-01-01T00:00:01Z"));
  await host.getByRole("button", { name: "Start game", exact: true }).click();
  await expect(phone.getByTestId("game-phase")).toBeVisible();
  const original = await latestSnapshot(phone);

  // The phone leaves the room entirely (ended up on the home page, PWA session gone,
  // seat credential unavailable to any fresh device).
  await chooseGameOption(phone, "Leave room");
  await phone.getByRole("dialog", { name: "Leave this room?", exact: true }).getByRole("button", { name: "Leave room", exact: true }).click();
  await expect(phone.getByRole("link", { name: "Play across devices", exact: true })).toBeVisible();
  await expect(host.getByRole("status").filter({ hasText: "Alex disconnected" })).toBeVisible();

  // The disconnected seat shows an integrated dashed offline treatment without shifting row height,
  // and the table status bar surfaces a one-click invitation button.
  const seatItems = host.getByRole("list", { name: "Players", exact: true }).getByRole("listitem");
  const alexSeat = seatItems.filter({ hasText: "Alex" }).locator(".player-seat");
  const connectedSeat = seatItems.filter({ hasNotText: "Alex" }).first().locator(".player-seat");
  await expect(alexSeat).toHaveAttribute("data-disconnected", "true");
  await expect(alexSeat).toHaveCSS("border-top-style", "dashed");
  await expect(alexSeat.locator(".player-disconnected-pill")).toBeVisible();
  const alexBounds = await alexSeat.boundingBox();
  const connectedBounds = await connectedSeat.boundingBox();
  expect(Math.abs((alexBounds?.height ?? 0) - (connectedBounds?.height ?? 0))).toBeLessThanOrEqual(1);

  const tableStatus = host.getByRole("region", { name: "Table status", exact: true });
  await expect(tableStatus).toHaveAttribute("data-has-disconnected", "true");
  const activePlayerName = await host.getByTestId("game-phase").getAttribute("data-active-player");
  const disconnectedNotice = tableStatus.locator(".shared-table-disconnected");
  await expect(disconnectedNotice).toBeVisible();
  await expect(disconnectedNotice).toHaveAttribute("data-blocking", activePlayerName === "Alex" ? "true" : "false");
  await expect(disconnectedNotice).toContainText(activePlayerName === "Alex" ? "Waiting for Alex to reconnect." : "Alex disconnected");
  await noHorizontalOverflow(host);
  await alexSeat.scrollIntoViewIfNeeded();
  await screenshot(host, testInfo, "midgame-disconnected-seat");

  // The host can open the room invitation directly from the disconnection bar while the game keeps running.
  await disconnectedNotice.getByRole("button", { name: "Show invitation", exact: true }).click();
  const invitationDialog = host.getByRole("dialog", { name: "Room invitation", exact: true });
  await expect(invitationDialog).toBeVisible();
  await expect(invitationDialog.getByRole("img", { name: "Scan to join this game", exact: true })).toBeVisible();
  const reinvitation = await invitationDialog.getByLabel("Game invitation", { exact: true }).inputValue();
  expect(reinvitation).toBe(invitation);
  await host.keyboard.press("Escape");
  await expect(invitationDialog).toHaveCount(0);

  // Opening the invitation from the Game menu remains available as well.
  await chooseGameOption(host, "Show invitation");
  await expect(invitationDialog).toBeVisible();
  await host.keyboard.press("Escape");
  await expect(invitationDialog).toHaveCount(0);

  // A fresh phone with the same player profile reclaims the disconnected seat automatically.
  const rejoin = await multiplayer.newPage("Rejoin phone", true);
  await requestSeat(rejoin, reinvitation, "Alex");
  await expect(rejoin.getByLabel("Your hand and actions", { exact: true })).toBeVisible();
  await expect(host.getByRole("status").filter({ hasText: "Alex disconnected" })).toHaveCount(0);
  await expect(alexSeat).not.toHaveAttribute("data-disconnected", "true");
  await expect(tableStatus).not.toHaveAttribute("data-has-disconnected", "true");
  await expect(disconnectedNotice).toHaveCount(0);
  const rejoined = await latestSnapshot(rejoin);
  expect(rejoined.playerId).toBe(original.playerId);
  expect(rejoined.game!.gameId).toBe(original.game!.gameId);
  expect(rejoined.privatePlayer).toEqual(original.privatePlayer);
  expect(await rejoin.evaluate(() => Object.entries(sessionStorage).some(([key, value]) => key.startsWith("catania:multiplayer:") && value))).toBe(true);

  // An unrelated device with an unknown profile and name still cannot join the running game.
  const stranger = await multiplayer.newPage("Stranger", true);
  await stranger.context().addInitScript(() => {
    localStorage.setItem("catania.profiles", JSON.stringify([{ id: "profile-2", name: "Sam", games: 0, wins: 0, totalPoints: 0, lastRecordedGameId: null }]));
    localStorage.setItem("catania.profile.active", "profile-2");
  });
  await requestSeat(stranger, reinvitation, "Sam");
  await expect(stranger.getByRole("alert")).toContainText("This game has started. Only a disconnected player's device can rejoin their seat.");
  await expect(rejoin.getByTestId("game-phase")).toBeVisible();
  await screenshot(host, testInfo, "midgame-invitation-rejoin");
});

test("a lost phone rejoins a 4-seat lobby or returned lobby without admission and replaces stale connections", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const phone = await multiplayer.newPage("Alex", true);
  await requestSeat(phone, invitation, "Alex");
  await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
  await expect(phone.getByRole("heading", { name: "Welcome, Alex.", exact: true })).toBeVisible();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();

  const startGame = host.getByRole("button", { name: "Start game", exact: true });
  await expect(startGame).toBeEnabled();
  const originalSeat = (await latestSnapshot(phone)).playerId;

  // Player leaves in a 4-seat lobby; the host shows disconnection and no Admit button.
  await chooseGameOption(phone, "Leave room");
  await phone.getByRole("dialog", { name: "Leave this room?", exact: true }).getByRole("button", { name: "Leave room", exact: true }).click();
  await expect(phone.getByRole("link", { name: "Play across devices", exact: true })).toBeVisible();
  await expect(host.getByRole("status").filter({ hasText: "seats filled" })).toContainText("Waiting for Alex to reconnect.");
  await expect(startGame).toBeDisabled();
  await expect(host.getByRole("button", { name: /^Admit / })).toHaveCount(0);

  // Scanning the QR / opening the invitation in a fresh context (empty sessionStorage) reclaims the lobby seat automatically.
  const rejoinLobby = await multiplayer.newPage("Rejoin lobby", true);
  await requestSeat(rejoinLobby, invitation, "Alex");
  await expect(rejoinLobby.getByRole("heading", { name: "Welcome, Alex.", exact: true })).toBeVisible();
  await expect(rejoinLobby.getByText("Your seat is reserved. The host will start when everyone is connected.", { exact: true })).toBeVisible();
  await expect(rejoinLobby.getByRole("heading", { name: "Waiting for admission", exact: true })).toHaveCount(0);
  await expect(host.getByRole("button", { name: /^Admit / })).toHaveCount(0);
  await expect(host.getByRole("status").filter({ hasText: "seats filled" })).not.toContainText("Waiting for Alex to reconnect.");
  await expect(startGame).toBeEnabled();
  await expect(host.getByRole("list", { name: "Players", exact: true }).getByRole("listitem")).toHaveCount(4);
  expect((await latestSnapshot(rejoinLobby)).playerId).toBe(originalSeat);

  // Starting and returning to the lobby also allows same-device stale-connection replacement and reconnect.
  await startGame.click();
  await expect(rejoinLobby.getByTestId("game-phase")).toBeVisible();
  await chooseGameOption(host, "Return to lobby");
  await host.getByRole("dialog", { name: "Return to the lobby?", exact: true }).getByRole("button", { name: "Return to lobby", exact: true }).click();
  await expect(rejoinLobby.getByRole("heading", { name: "Welcome, Alex.", exact: true })).toBeVisible();

  const zombieLobby = await multiplayer.newPage("Zombie lobby", true);
  await requestSeat(zombieLobby, invitation, "Alex");
  await expect(zombieLobby.getByRole("heading", { name: "Welcome, Alex.", exact: true })).toBeVisible();
  await expect(rejoinLobby.getByRole("alert")).toContainText("This seat reconnected on another connection.");
  await expect(startGame).toBeEnabled();
  await expect(host.getByRole("button", { name: /^Admit / })).toHaveCount(0);

  await startGame.click();
  await expect(zombieLobby.getByLabel("Your hand and actions", { exact: true })).toBeVisible();
  const zombieMidgame = await multiplayer.newPage("Zombie midgame", true);
  await requestSeat(zombieMidgame, invitation, "Alex");
  await expect(zombieMidgame.getByLabel("Your hand and actions", { exact: true })).toBeVisible();
  await expect(zombieLobby.getByRole("alert")).toContainText("This seat reconnected on another connection.");
  await expect(host.getByRole("status").filter({ hasText: "Alex disconnected" })).toHaveCount(0);
  expect((await latestSnapshot(zombieMidgame)).playerId).toBe(originalSeat);
  await screenshot(host, testInfo, "lobby-and-zombie-qr-rejoin");
});

for (const locale of ["en-US", "ja-JP"] as const) {
  test(`phone connecting and closed lobby states avoid Waiting for admission at 320px in ${locale}`, async ({ multiplayer }, testInfo) => {
    const host = await multiplayer.newPage(`Host-${locale}`);
    const invitation = await hostGame(host);
    const connectingPhone = await multiplayer.newPage(`Connecting-${locale}`, true, locale);
    await connectingPhone.setViewportSize({ width: 320, height: 568 });
    await connectingPhone.routeWebSocket(/\/peerjs\?/, route => {
      route.onMessage(() => {});
      route.send(JSON.stringify({ type: "OPEN" }));
    });
    const isJapanese = locale === "ja-JP";
    const nameLabel = isJapanese ? "あなたの名前" : "Your name";
    const connectLabel = isJapanese ? "ゲームに接続" : "Connect to game";
    const expectedConnecting = isJapanese ? "ホストに接続中…" : "Connecting to the host...";
    const expectedConnectingBody = isJapanese
      ? "共有ボードに接続しています。切断された席に戻る場合は、自動的に再接続されます。"
      : "Connecting to the shared board. If you are rejoining a disconnected seat, you will reconnect automatically.";
    const waitingHeading = isJapanese ? "参加承認を待っています" : "Waiting for admission";
    const closedHeading = isJapanese ? "ルームが閉じられました" : "Room closed";

    await connectingPhone.goto(invitation);
    await connectingPhone.getByLabel(nameLabel, { exact: true }).fill("Alex");
    await connectingPhone.getByRole("button", { name: connectLabel, exact: true }).click();

    await expect(connectingPhone.getByRole("heading", { name: expectedConnecting, exact: true })).toBeVisible();
    await expect(connectingPhone.getByText(expectedConnectingBody, { exact: true })).toBeVisible();
    await expect(connectingPhone.getByRole("heading", { name: waitingHeading, exact: true })).toHaveCount(0);
    await noHorizontalOverflow(connectingPhone);
    await screenshot(connectingPhone, testInfo, `phone-connecting-${locale}`);

    const waitingPhone = await multiplayer.newPage(`Waiting-${locale}`, true, locale);
    await waitingPhone.setViewportSize({ width: 320, height: 568 });
    await waitingPhone.goto(invitation);
    await waitingPhone.getByLabel(nameLabel, { exact: true }).fill("Sam");
    await waitingPhone.getByRole("button", { name: connectLabel, exact: true }).click();
    await expect(waitingPhone.getByRole("heading", { name: waitingHeading, exact: true })).toBeVisible();
    await noHorizontalOverflow(waitingPhone);

    await chooseGameOption(host, "Leave room");
    await host.getByRole("dialog", { name: "Close this room?", exact: true }).getByRole("button", { name: "Leave room", exact: true }).click();
    const closedDialog = waitingPhone.getByRole("dialog", { name: closedHeading, exact: true });
    await expect(closedDialog).toBeVisible({ timeout: 10_000 });
    await waitingPhone.keyboard.press("Escape");
    await expect(closedDialog).toHaveCount(0);
    await expect(waitingPhone.getByRole("heading", { name: closedHeading, exact: true })).toBeVisible();
    await expect(waitingPhone.getByRole("heading", { name: waitingHeading, exact: true })).toHaveCount(0);
    await expect(waitingPhone.getByRole("button", { name: isJapanese ? "名前を変更" : "Change name", exact: true })).toHaveCount(0);
  });
}

test("phones start and reset without banners and still report returning to the lobby and room closure", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const alex = await multiplayer.newPage("Alex", true);
  await alex.setViewportSize({ width: 320, height: 568 });
  await requestSeat(alex, invitation, "Alex");
  await expect(alex.locator(".waiting-dots")).toBeVisible();
  await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Start game", exact: true }).click();

  await expect(host.getByTestId("game-phase")).toHaveAttribute("data-active-player", "Alex", { timeout: 15_000 });
  const phoneTurn = alex.getByRole("region", { name: "Turn controls", exact: true });
  const settlementTitle = phoneTurn.getByRole("heading", { name: "Place your settlement on the shared board", exact: true });
  await expect(settlementTitle).toBeInViewport({ ratio: 1 });
  await expect(phoneTurn.getByText(/Game started/)).toHaveCount(0);
  await expect(alex.locator(".placement-mode-banner")).toHaveCount(0);
  const startedGameId = (await latestSnapshot(alex)).game!.gameId;
  await screenshot(alex, testInfo, "phone-game-start-no-banner");

  // Host Game menu exposes Table activity dialog.
  await host.getByRole("button", { name: "Game", exact: true }).click();
  await host.getByRole("group", { name: "Game menu", exact: true }).getByRole("button", { name: "Table activity", exact: true }).click();
  const hostActivity = host.getByRole("dialog", { name: "Table activity", exact: true });
  await expect(hostActivity).toBeVisible();
  await hostActivity.getByRole("button", { name: "Close dialog", exact: true }).click();

  // Confirm the phone receives the reset before checking that no notice appeared.
  await chooseGameOption(host, "Reset game");
  await host.getByRole("dialog", { name: "Reset this game?", exact: true }).getByRole("button", { name: "Reset game", exact: true }).click();
  await expect.poll(async () => {
    const resetGameId = (await latestSnapshot(alex)).game?.gameId;
    return Boolean(resetGameId && resetGameId !== startedGameId);
  }).toBe(true);
  await expect(alex.getByTestId("game-phase")).toHaveAttribute("data-phase", "setup-settlement");
  await expect(phoneTurn.getByText("The host reset the game.", { exact: true })).toHaveCount(0);
  await expect(settlementTitle).toBeInViewport({ ratio: 1 });
  await expect(alex.locator(".placement-mode-banner")).toHaveCount(0);
  await screenshot(alex, testInfo, "phone-game-reset-no-banner");

  // Host Return to lobby notifies the phone in the lobby.
  await chooseGameOption(host, "Return to lobby");
  await host.getByRole("dialog", { name: "Return to the lobby?", exact: true }).getByRole("button", { name: "Return to lobby", exact: true }).click();
  await expect(alex.getByRole("status").filter({ hasText: "The host returned everyone to the lobby." })).toBeVisible();
  await screenshot(alex, testInfo, "phone-returned-to-lobby-notice");

  // Closing the room presents a clear Room closed dialog on phones.
  await chooseGameOption(host, "Leave room");
  await host.getByRole("dialog", { name: "Close this room?", exact: true }).getByRole("button", { name: "Leave room", exact: true }).click();
  const closedDialog = alex.getByRole("dialog", { name: "Room closed", exact: true });
  await expect(closedDialog).toBeVisible({ timeout: 10_000 });
  await expect(closedDialog.getByRole("link", { name: "Start another room", exact: true })).toBeVisible();
  await expect(closedDialog.getByRole("link", { name: "Back to home", exact: true })).toBeVisible();
  await screenshot(alex, testInfo, "phone-room-closed-dialog");
});

test("private phone shows inline roll gains, mandatory choices, development reveal, and sabotage notices", { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  await phone.emulateMedia({ reducedMotion: "reduce" });
  await phone.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
  await phone.clock.pauseAt(new Date("2030-01-01T00:00:01Z"));
  const player = snapshot.privatePlayer!;
  const game = snapshot.game!;
  const opponent = game.players.find(other => other.id !== player.id)!;

  // Roll gains update the dice tray and hand without an overlay, even with a private notice queued.
  game.phase = { type: "roll" };
  game.dice = null;
  await present();
  game.phase = { type: "actions" };
  game.dice = [2, 4];
  player.resources = { ...player.resources, wood: player.resources.wood + 2 };
  await present();
  const rollResult = phone.getByRole("region", { name: "Roll result", exact: true });
  const rewards = rollResult.getByRole("listitem", { name: "Wood +2", exact: true });
  const wood = phone.getByRole("listitem", { name: `Wood: ${player.resources.wood} in hand`, exact: true });
  await expect(wood.getByLabel("Received 2 Wood", { exact: true })).toBeVisible();
  await expect(phone.getByRole("status", { name: "Resource receipt", exact: true })).toHaveText("You received +2 Wood.");
  await expect(rewards).toBeVisible();
  await expect(phone.getByRole("region", { name: "Resource collection", exact: true })).toHaveCount(0);
  await screenshot(phone, testInfo, "phone-roll-gains-no-popup");
  snapshot.privateThefts.push({ id: 1, thiefId: opponent.id, victimId: player.id, resource: "ore" });
  player.resources.ore--;
  await present();
  const robbery = phone.getByRole("region", { name: "Robbery notification", exact: true });
  const nextAction = phone.getByRole("button", { name: "End turn", exact: true });
  for (const width of [320, 390]) {
    await phone.setViewportSize({ width, height: width === 320 ? 568 : 844 });
    await expect(robbery).toBeInViewport({ ratio: 1 });
    await expect(wood).toBeInViewport({ ratio: 1 });
    await expect(rewards).toBeInViewport({ ratio: 1 });
    await expect(nextAction).toBeInViewport({ ratio: 1 });
    await expect(nextAction).toBeEnabled();
    await expect(phone.getByRole("region", { name: "Resource collection", exact: true })).toHaveCount(0);
    await screenshot(phone, testInfo, `roll-gains-and-robbery-overlay-${width}`);
    await expect(robbery).toBeInViewport({ ratio: 1 });
  }
  await robbery.getByRole("button", { name: "Dismiss robbery notification", exact: true }).click();

  // Rolled 7 highlights dice tray with seven state and opens Discard modal after settling.
  game.turnNumber += 1;
  game.phase = { type: "roll" };
  game.dice = null;
  await present();
  game.phase = { type: "discard", required: { [player.id]: 4 } };
  game.dice = [3, 4];
  await present();
  await expect(rollResult).toHaveAttribute("data-seven", "true");
  await expect(rollResult).toContainText("Robber activates!");
  const discardDialog = phone.getByRole("dialog", { name: "Discard 4 cards", exact: true });
  await expect(discardDialog).toBeVisible();
  await discardDialog.getByRole("button", { name: "Close dialog", exact: true }).click();

  // Gold phase auto-opens a modal dialog and stays reachable if closed; queued players see waiting copy.
  game.phase = { type: "gold", required: { [opponent.id]: 1, [player.id]: 2 } };
  await present();
  await expect(phone.getByTestId("game-phase")).toContainText(`${opponent.name} is choosing gold. Your turn to choose 2 next.`);
  game.phase = { type: "gold", required: { [player.id]: 2 } };
  await present();
  const goldDialog = phone.getByRole("dialog", { name: "Choose 2 gold resources", exact: true });
  await expect(goldDialog).toBeVisible();
  await goldDialog.getByRole("button", { name: "Close dialog", exact: true }).click();
  await phone.getByRole("button", { name: "Choose gold (2)", exact: true }).click();
  await expect(goldDialog).toBeVisible();
  await goldDialog.getByRole("button", { name: "Close dialog", exact: true }).click();

  // Buying a development card reveals the drawn card in a celebratory modal.
  game.phase = { type: "actions" };
  game.activePlayerId = player.id;
  player.resources = { wood: 1, brick: 1, wool: 2, grain: 2, ore: 2 };
  await present();
  // Prevent the untouched fixture host from replying with a synthetic version-mismatch error during the presentation check.
  await phone.evaluate(() => {
    const channel = (window as unknown as ObservedWindow).multiplayerProbe.channels.find(channel => channel.readyState === "open")!;
    (channel as unknown as { __originalSend?: RTCDataChannel["send"] }).__originalSend = channel.send.bind(channel);
    channel.send = () => {};
  });
  await phone.getByRole("button", { name: "Buy a card", exact: true }).click();
  await phone.getByRole("dialog", { name: "Buy a development card?", exact: true }).getByRole("button", { name: "Buy", exact: true }).click();
  player.developmentCards = [...player.developmentCards, { id: "development-77", kind: "victory-point", purchasedTurn: game.turnNumber }];
  await present();
  await phone.evaluate(() => {
    const channel = (window as unknown as ObservedWindow).multiplayerProbe.channels.find(channel => channel.readyState === "open")!;
    const original = (channel as unknown as { __originalSend?: RTCDataChannel["send"] }).__originalSend;
    if (original) channel.send = original;
  });
  const drawnDialog = phone.getByRole("dialog", { name: "Development card drawn", exact: true });
  await expect(drawnDialog).toBeVisible();
  await expect(drawnDialog).toContainText("Victory point");
  await expect(drawnDialog).toContainText("Counts immediately toward your victory points.");
  await screenshot(phone, testInfo, "phone-development-card-drawn");
  await drawnDialog.getByRole("button", { name: "Got it", exact: true }).click();
  await expect(drawnDialog).toHaveCount(0);

  // Opponent sabotage of a player's building triggers a PrivateNotices sabotage notification.
  game.activePlayerId = opponent.id;
  await present();
  game.log = [...game.log.slice(-11), {
    key: "{player} destroys {victim}'s settlement.",
    parameters: { player: opponent.name, victim: player.name },
  }];
  await present();
  const sabotageNotice = phone.getByRole("region", { name: "Sabotage notification", exact: true });
  await phone.setViewportSize({ width: 320, height: 568 });
  await expect(sabotageNotice).toBeInViewport({ ratio: 1 });
  const sabotageHeading = sabotageNotice.getByRole("heading", { name: "Sabotage", exact: true });
  await expect(sabotageHeading.locator("svg")).toBeVisible();
  const sabotageMessage = `${opponent.name} destroyed your settlement.`;
  await expect(sabotageNotice.getByText(sabotageMessage, { exact: true })).toBeVisible();
  await expect(phone.getByRole("status", { name: "Sabotage result", exact: true })).toHaveText(sabotageMessage);
  const headingBounds = (await sabotageHeading.boundingBox())!;
  const pieceBounds = (await sabotageNotice.locator('.piece-icon[data-piece="settlement"]').boundingBox())!;
  expect(pieceBounds.y).toBeGreaterThanOrEqual(headingBounds.y + headingBounds.height);
  const buildRoad = phone.getByRole("button", { name: "Build road", exact: true });
  const buildBeforeDismiss = await buildRoad.boundingBox();
  await screenshot(phone, testInfo, "phone-sabotage-notification");
  await selectMenuLanguage(phone, "en", "ja");
  const japaneseNotice = phone.getByRole("region", { name: "破壊工作のお知らせ", exact: true });
  await expect(japaneseNotice.getByRole("heading", { name: "破壊工作", exact: true })).toBeVisible();
  await expect(japaneseNotice.getByText(`${opponent.name}があなたの開拓地を破壊しました。`, { exact: true })).toBeVisible();
  await selectMenuLanguage(phone, "ja", "en");
  await sabotageNotice.getByRole("button", { name: "Dismiss sabotage notification", exact: true }).click();
  await expect(sabotageNotice).toHaveCount(0);
  expect(await buildRoad.boundingBox()).toEqual(buildBeforeDismiss);

  game.log = [...game.log.slice(-11), {
    key: "{player} reduces {victim}'s city to a settlement.",
    parameters: { player: opponent.name, victim: player.name },
  }];
  await present();
  await expect(sabotageNotice.getByText(`${opponent.name} reduced your city to a settlement.`, { exact: true })).toBeVisible();
});

test("host and phone keep multiplayer parity for Reveal tornado location, Blessing, Calm the storm, Golden alchemy, and Disaster Survivor (+3 VP)", { tag: "@desktop-only" }, async ({ multiplayer }) => {
  // 1. Real host + phone room with Fog + Tornado + Reveal tornado location enabled.
  const host = await multiplayer.newPage("host");
  await host.goto("/?multiplayer=1");
  await selectGameVersion(host, "custom-world");
  const dialog = host.getByRole("dialog", { name: "Customize the map", exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("checkbox", { name: "Fog", exact: true }).check();
  await dialog.getByRole("checkbox", { name: "Tornado", exact: true }).check();
  const revealToggle = dialog.getByRole("checkbox", { name: "Reveal tornado location", exact: true });
  await expect(revealToggle).toBeEnabled();
  await revealToggle.check();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(dialog).toBeHidden();

  const invitationUrl = await host.locator("#room-invitation-url").inputValue();
  const alex = await multiplayer.newPage("alex", true);
  await requestSeat(alex, invitationUrl, "Alex");
  await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
  const sam = await multiplayer.newPage("sam", true);
  await requestSeat(sam, invitationUrl, "Sam");
  await host.getByRole("button", { name: "Admit Sam", exact: true }).click();
  const jordan = await multiplayer.newPage("jordan", true);
  await requestSeat(jordan, invitationUrl, "Jordan");
  await host.getByRole("button", { name: "Admit Jordan", exact: true }).click();
  await host.getByRole("button", { name: "Start game", exact: true }).click();

  await expect(host.getByTestId("game-phase")).toBeVisible();
  await expect(host.locator("g[data-tornado-tile]")).toBeVisible();
  await expect(host.getByRole("img", { name: "Tornado in fog; location revealed", exact: true })).toBeVisible();
  await expect(host.getByRole("img", { name: /Unexplored fog; terrain and number concealed/ })).toHaveCount(42);
  const alexSnapshot = await latestSnapshot(alex);
  expect(alexSnapshot.game?.revealTornadoLocation).toBe(true);
  expect(alexSnapshot.game?.tornadoTileId).toBeTruthy();
  expect(alexSnapshot.game?.board).toBeUndefined();
  expect(alexSnapshot.game?.capabilities?.fogWorld).toBe(true);

  // 2. Private phone + PlayerSeat UI parity for Blessing, Calm the storm, Golden alchemy, volcano-gold cancel, and Disaster Survivor (+3 VP).
  const fixture = await privateDialogFixture(multiplayer);
  const { phone, snapshot, present } = fixture;
  const player = snapshot.privatePlayer!;
  const game = snapshot.game!;
  game.tornadoEnabled = true;
  game.activePlayerId = player.id;
  player.blessed = true;
  const publicSelf = game.players.find(candidate => candidate.id === player.id)!;
  publicSelf.blessed = true;
  publicSelf.disasterLosses = 3;
  publicSelf.score = 3;
  game.awards.disasterSurvivor = player.id;
  game.phase = { type: "volcano-gold", returnPhase: "actions" };
  game.canCancelVolcanoGold = true;
  player.developmentCards = [
    { id: "development-89", kind: "calm-storm", purchasedTurn: 1 },
    { id: "development-90", kind: "gild-volcano", purchasedTurn: 1 },
  ];
  await present();

  const handCards = phone.getByRole("region", { name: "Your development cards", exact: true });
  await expect(handCards).toContainText("Calm the storm");
  await expect(handCards).toContainText("Golden alchemy");
  await expect(phone.getByRole("img", { name: "Blessed against volcanoes and tornadoes", exact: true })).toBeVisible();
  await expect(phone.getByRole("img", { name: "3 pieces lost to disasters", exact: true })).toBeVisible();
  await expect(phone.getByRole("img", { name: "Disaster Survivor (+3 victory points)", exact: true })).toBeVisible();
  await expect(phone.getByText("Choose a volcano hex on the shared board", { exact: true })).toBeVisible();
  await expect(phone.getByRole("button", { name: "Cancel Golden alchemy", exact: true })).toBeEnabled();

  game.phase = { type: "actions" };
  game.canCancelVolcanoGold = false;
  player.resources = { wood: 0, brick: 0, wool: 1, grain: 1, ore: 1 };
  await present();

  await phone.evaluate(() => {
    const channel = (window as unknown as ObservedWindow).multiplayerProbe.channels.find(channel => channel.readyState === "open")!;
    (channel as unknown as { __originalSend?: RTCDataChannel["send"] }).__originalSend = channel.send.bind(channel);
    channel.send = () => {};
  });

  await phone.getByRole("button", { name: "Buy a card", exact: true }).click();
  await phone.getByRole("dialog", { name: "Buy a development card?", exact: true }).getByRole("button", { name: "Buy", exact: true }).click();
  player.developmentCards = [...player.developmentCards, { id: "development-88", kind: "blessing", purchasedTurn: game.turnNumber }];
  await present();
  await phone.evaluate(() => {
    const channel = (window as unknown as ObservedWindow).multiplayerProbe.channels.find(channel => channel.readyState === "open")!;
    const original = (channel as unknown as { __originalSend?: RTCDataChannel["send"] }).__originalSend;
    if (original) channel.send = original;
  });

  const drawnDialog = phone.getByRole("dialog", { name: "Development card drawn", exact: true });
  await expect(drawnDialog).toBeVisible();
  await expect(drawnDialog).toContainText("Blessing");
  await expect(drawnDialog).toContainText("Playable starting on your next turn.");
  await drawnDialog.getByRole("button", { name: "Got it", exact: true }).click();
});

for (const locale of ["en-US", "ja-JP"] as const) {
  test(`moving the robber on the shared board opens the steal dialog on the active phone in ${locale}`, { tag: "@desktop-only" }, async ({ multiplayer }, testInfo) => {
    const japanese = locale === "ja-JP";
    const labels = japanese ? {
      invitation: "ゲームへの招待",
      yourName: "あなたの名前",
      connect: "ゲームに接続",
      admit: (name: string) => `${name}の参加を承認`,
      startGame: "ゲームを開始",
      copyMapCode: "マップコードをコピー",
      placeSettlement: /に開拓地を配置$/,
      buildRoad: /に街道を建設$/,
      confirmPlacement: "配置を確定",
      rollDice: "サイコロを振る",
      moveRobberTile: /^盗賊を/,
      confirmRobberPopup: "ここに盗賊を移動しますか？",
      tablePhase: "ゲームの進行状況",
      choosingTheft: (name: string) => `${name}が奪う相手を選んでいます`,
      stealDialog: "資源を奪う相手を選ぶ",
      confirmTheftDialog: "強奪の確認",
      confirmTheftButton: "確定",
      robberyNotice: "資源強奪のお知らせ",
      victimLabel: (seatNumber: number, name: string, count: number) => `${seatNumber} ${name} 資源${count}枚`,
    } : {
      invitation: "Game invitation",
      yourName: "Your name",
      connect: "Connect to game",
      admit: (name: string) => `Admit ${name}`,
      startGame: "Start game",
      copyMapCode: "Copy map code",
      placeSettlement: /^Place settlement at /,
      buildRoad: /^Build road at /,
      confirmPlacement: "Confirm placement",
      rollDice: "Roll the dice",
      moveRobberTile: /^Move robber to /,
      confirmRobberPopup: "Move the robber here?",
      tablePhase: "Table phase",
      choosingTheft: (name: string) => `${name} is choosing a theft target`,
      stealDialog: "Choose a player to steal from",
      confirmTheftDialog: "Confirm theft",
      confirmTheftButton: "Confirm",
      robberyNotice: "Robbery notification",
      victimLabel: (seatNumber: number, name: string, count: number) => `${seatNumber} ${name} ${count} resources`,
    };

    const host = await multiplayer.newPage("Host", false, locale);
    await host.addInitScript(() => {
      let seed = 1;
      Object.defineProperty(crypto, "getRandomValues", {
        configurable: true,
        value: (values: Uint32Array) => {
          for (let index = 0; index < values.length; index++) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            values[index] = seed;
          }
          return values;
        },
      });
    });
    await host.goto("/?multiplayer=1");
    const invitationField = host.getByLabel(labels.invitation, { exact: true });
    await expect(invitationField).toHaveValue(/#host=.+&secret=.+/);
    const invitation = await invitationField.inputValue();

    const phones = new Map<string, Page>();
    for (const name of ["Alex", "Sam", "Taylor"]) {
      const phone = await multiplayer.newPage(name, true, locale);
      phones.set(name, phone);
      await phone.goto(invitation);
      await phone.getByLabel(labels.yourName, { exact: true }).fill(name);
      await phone.getByRole("button", { name: labels.connect, exact: true }).click();
      await host.getByRole("button", { name: labels.admit(name), exact: true }).click();
      await expect.poll(async () => (await latestSnapshot(phone)).playerId).toBeTruthy();
    }
    await host.getByRole("button", { name: labels.startGame, exact: true }).click();
    await expect(host.getByTestId("game-phase")).toBeVisible();
    const mapSeed = (await host.getByRole("button", { name: labels.copyMapCode, exact: true }).innerText()).trim();
    const board = createBoard(seededRandom(mapSeed));

    const settlementOwnersByVertex = new Map<string, string>();
    for (let placement = 0; placement < 6; placement++) {
      await expect(host.getByTestId("game-phase")).toHaveAttribute("data-phase", "setup-settlement");
      const ownerName = (await host.getByTestId("game-phase").getAttribute("data-active-player"))!;
      const settlementButton = host.getByRole("button", { name: labels.placeSettlement }).first();
      const vertexMatch = (await settlementButton.getAttribute("aria-label"))?.match(/vertex-\d+/);
      expect(vertexMatch).toBeTruthy();
      settlementOwnersByVertex.set(vertexMatch![0], ownerName);
      await settlementButton.click();
      await host.getByRole("button", { name: labels.confirmPlacement, exact: true }).click();
      await host.getByRole("button", { name: labels.buildRoad }).first().click();
      await host.getByRole("button", { name: labels.confirmPlacement, exact: true }).click();
    }

    const pages = [host, ...phones.values()];
    await expect(host.getByTestId("game-phase")).toHaveAttribute("data-phase", "roll");
    const activeName = (await host.getByTestId("game-phase").getAttribute("data-active-player"))!;
    const activePhone = phones.get(activeName)!;
    await expectPhase(pages, "roll", activeName);
    await activePhone.setViewportSize({ width: 320, height: 568 });
    await expect(activePhone.getByRole("button", { name: labels.rollDice, exact: true })).toBeEnabled();

    // Deterministically force the next two Uint32Array(1) draws (dice 3 and 4) to roll a 7.
    await host.evaluate(() => {
      const previous = crypto.getRandomValues.bind(crypto);
      const forcedValues = [0x60000000, 0x90000000];
      Object.defineProperty(crypto, "getRandomValues", {
        configurable: true,
        value: <T extends ArrayBufferView>(array: T): T => {
          if (array instanceof Uint32Array && array.length === 1 && forcedValues.length > 0) {
            array[0] = forcedValues.shift()!;
            if (forcedValues.length === 0) {
              Object.defineProperty(crypto, "getRandomValues", { configurable: true, value: previous });
            }
            return array;
          }
          return previous(array);
        },
      });
    });

    await activePhone.getByRole("button", { name: labels.rollDice, exact: true }).click();
    await expectPhase(pages, "robber", activeName);

    const robberSnapshot = await latestSnapshot(activePhone);
    const legalTiles = board.tiles.filter(tile => tile.terrain !== "desert");
    let targetIndex = -1;
    let chosenVictimName = "";
    for (let index = 0; index < legalTiles.length; index++) {
      const tile = legalTiles[index]!;
      const adjacentOpponentNames = new Set<string>();
      for (const vertexId of tile.vertexIds) {
        const ownerName = settlementOwnersByVertex.get(vertexId);
        if (ownerName && ownerName !== activeName) {
          adjacentOpponentNames.add(ownerName);
        }
      }
      const richVictimName = [...adjacentOpponentNames].find(name =>
        (robberSnapshot.game!.players.find(player => player.name === name)?.resourceCount ?? 0) > 0,
      );
      if (richVictimName) {
        targetIndex = index;
        chosenVictimName = richVictimName;
        break;
      }
    }
    expect(targetIndex).toBeGreaterThanOrEqual(0);
    const victimPlayer = robberSnapshot.game!.players.find(player => player.name === chosenVictimName)!;
    const victimSeatNumber = robberSnapshot.game!.players.indexOf(victimPlayer) + 1;
    const victimPhone = phones.get(victimPlayer.name)!;
    const bystanderPhone = [...phones.entries()].find(([name]) => name !== activeName && name !== victimPlayer.name)![1];

    await host.getByRole("button", { name: labels.moveRobberTile }).nth(targetIndex).click();
    await expect(host.getByRole("group", { name: japanese ? "配置の確認" : "Placement confirmation", exact: true }))
      .toContainText(labels.confirmRobberPopup);
    await host.getByRole("button", { name: labels.confirmPlacement, exact: true }).click();

    await expectPhase(pages, "steal", activeName);
    const phaseBanner = host.getByRole("status", { name: labels.tablePhase, exact: true });
    await expect(phaseBanner).toBeVisible();
    await expect(phaseBanner).toHaveAttribute("data-urgent", "true");
    await expect(phaseBanner).toContainText(labels.choosingTheft(activeName));

    const stealDialog = activePhone.getByRole("dialog", { name: labels.stealDialog, exact: true });
    await expect(stealDialog).toBeVisible();
    const victimChoice = stealDialog.getByRole("button", {
      name: labels.victimLabel(victimSeatNumber, victimPlayer.name, victimPlayer.resourceCount),
      exact: true,
    });
    await expect(victimChoice).toBeVisible();
    await noHorizontalOverflow(activePhone);
    expect(await stealDialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await screenshot(host, testInfo, `e2e-shared-steal-${locale}`);
    await screenshot(activePhone, testInfo, `e2e-phone-steal-${locale}`);

    for (const [name, phone] of phones) {
      if (name === activeName) continue;
      await expect(phone.getByRole("dialog", { name: labels.stealDialog, exact: true })).toHaveCount(0);
      await expect(phone.locator("dialog")).toHaveCount(0);
    }

    await victimChoice.click();
    const confirmTheft = activePhone.getByRole("dialog", { name: labels.confirmTheftDialog, exact: true });
    await expect(confirmTheft).toBeVisible();
    await confirmTheft.getByRole("button", { name: labels.confirmTheftButton, exact: true }).click();

    await expectPhase(pages, "actions", activeName);
    await expect(phaseBanner).toHaveCount(0);
    await expect(activePhone.getByRole("region", { name: labels.robberyNotice, exact: true })).toBeVisible();
    await expect(victimPhone.getByRole("region", { name: labels.robberyNotice, exact: true })).toBeVisible();
    await expect(bystanderPhone.getByRole("region", { name: labels.robberyNotice, exact: true, includeHidden: true })).toHaveCount(0);
    await expect(host.getByRole("region", { name: labels.robberyNotice, exact: true, includeHidden: true })).toHaveCount(0);
  });

  test(`host recovers dropped signaling on Show invitation and lets disconnected phones rejoin mid-game in ${locale}`, async ({ multiplayer }, testInfo) => {
    const isJapanese = locale === "ja-JP";
    const host = await multiplayer.newPage(`Host-${locale}`);
    const invitation = await hostGame(host);
    const alex = await multiplayer.newPage(`Alex-${locale}`, true);
    await requestSeat(alex, invitation, "Alex");
    await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
    const sam = await multiplayer.newPage(`Sam-${locale}`, true);
    await requestSeat(sam, invitation, "Sam");
    await host.getByRole("button", { name: "Admit Sam", exact: true }).click();
    await host.getByRole("button", { name: "Add computer", exact: true }).click();
    await host.getByRole("button", { name: "Start game", exact: true }).click();
    await expect(alex.getByTestId("game-phase")).toBeVisible();
    await expect(sam.getByTestId("game-phase")).toBeVisible();
    const originalSeat = (await latestSnapshot(alex)).playerId;

    if (isJapanese) {
      await selectMenuLanguage(host, "en", "ja");
    }

    // Drop host PeerJS signaling mid-game while blocking automatic retries briefly.
    multiplayer.setSignalingBlocked(host, true);
    multiplayer.disconnectSignaling(host);

    const statusText = isJapanese ? "共有ボード / 接続が切れました" : "Shared board / Connection lost";
    const reconnectLabel = isJapanese ? "再接続" : "Reconnect";
    const showInvitationLabel = isJapanese ? "招待を表示" : "Show invitation";
    const invitationTitle = isJapanese ? "ルームへの招待" : "Room invitation";
    const tableStatusLabel = isJapanese ? "ゲームの状況" : "Table status";
    const gameMenuTrigger = isJapanese ? "ゲーム" : "Game";
    const gameMenuGroup = isJapanese ? "ゲームメニュー" : "Game menu";

    await expect(host.getByText(statusText, { exact: true })).toBeVisible();
    await expect(host.getByRole("button", { name: reconnectLabel, exact: true })).toBeVisible();
    await expect(host.getByRole("alert")).toBeVisible();

    // Connected phones remain playable over direct WebRTC while host signaling is down.
    expect(await sam.evaluate(() => (window as unknown as ObservedWindow).multiplayerProbe.channels.some(channel => channel.readyState === "open"))).toBe(true);
    await expect(sam.getByLabel("Your hand and actions", { exact: true })).toBeVisible();

    // Alex closes/leaves the app completely; Sam observes the disconnection immediately on the table.
    await chooseGameOption(alex, "Leave room");
    await alex.getByRole("dialog", { name: "Leave this room?", exact: true }).getByRole("button", { name: "Leave room", exact: true }).click();
    await expect(alex.getByRole("link", { name: "Play across devices", exact: true })).toBeVisible();
    await expect(host.getByRole("region", { name: tableStatusLabel, exact: true }).locator(".shared-table-disconnected")).toBeVisible();

    // Check host signaling-lost status bar and Room invitation dialog at 320px narrow width.
    const originalViewport = host.viewportSize()!;
    await host.setViewportSize({ width: 320, height: 568 });
    await noHorizontalOverflow(host);
    await host.getByRole("button", { name: gameMenuTrigger, exact: true }).click();
    await host.getByRole("group", { name: gameMenuGroup, exact: true }).getByRole("button", { name: showInvitationLabel, exact: true }).click();
    const invitationDialog = host.getByRole("dialog", { name: invitationTitle, exact: true });
    await expect(invitationDialog).toBeVisible();
    await expect(invitationDialog.getByRole("alert")).toBeVisible();
    await expect(invitationDialog.getByRole("button", { name: reconnectLabel, exact: true })).toBeVisible();
    await noHorizontalOverflow(host);
    await screenshot(host, testInfo, `host-signaling-lost-invitation-${locale}`);
    await host.keyboard.press("Escape");
    await expect(invitationDialog).toHaveCount(0);
    await host.setViewportSize(originalViewport);

    // Unblock signaling and open Show invitation from the disconnected status bar: signaling recovers automatically.
    multiplayer.setSignalingBlocked(host, false);
    await host.getByRole("region", { name: tableStatusLabel, exact: true }).getByRole("button", { name: showInvitationLabel, exact: true }).click();
    await expect(invitationDialog).toBeVisible();
    await expect(invitationDialog.getByRole("alert")).toHaveCount(0, { timeout: 10_000 });
    const reinvitation = await invitationDialog.getByLabel(isJapanese ? "ゲームへの招待" : "Game invitation", { exact: true }).inputValue();
    expect(reinvitation).toBe(invitation);
    await screenshot(host, testInfo, `host-signaling-recovered-invitation-${locale}`);
    await host.keyboard.press("Escape");
    await expect(invitationDialog).toHaveCount(0);
    await expect(host.getByText(statusText, { exact: true })).toHaveCount(0);
    await expect(host.getByRole("alert")).toHaveCount(0);

    // Reopening the invitation on a fresh phone immediately reclaims Alex's seat without host admission.
    const rejoin = await multiplayer.newPage(`Rejoin-${locale}`, true);
    await requestSeat(rejoin, reinvitation, "Alex");
    await expect(rejoin.getByLabel("Your hand and actions", { exact: true })).toBeVisible();
    expect((await latestSnapshot(rejoin)).playerId).toBe(originalSeat);
    await expect(host.getByRole("region", { name: tableStatusLabel, exact: true }).locator(".shared-table-disconnected")).toHaveCount(0);
    await expect(sam.getByLabel("Your hand and actions", { exact: true })).toBeVisible();
  });
}

test("WebRTC gameplay uses compact incremental deltas without board payloads and recovers skipped versions via resync", { tag: "@desktop-only" }, async ({ multiplayer }) => {
  const host = await multiplayer.newPage("Host");
  const invitation = await hostGame(host);
  const alex = await multiplayer.newPage("Alex", true);
  await requestSeat(alex, invitation, "Alex");
  await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Start game", exact: true }).click();

  await expect(alex.getByTestId("game-phase")).toBeVisible();
  // Complete Alex's two setup placements; computers finish setup automatically.
  for (let placement = 0; placement < 2; placement++) {
    await expectPhase([host, alex], "setup-settlement", "Alex");
    await host.getByRole("button", { name: /^Place settlement at / }).first().click();
    await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
    await expectPhase([host, alex], "setup-road", "Alex");
    await host.getByRole("button", { name: /^Build road at / }).first().click();
    await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
  }
  const tradeRequest = alex.getByRole("dialog", { name: "Trade request", exact: true });
  await alex.addLocatorHandler(tradeRequest, async dialog => {
    await dialog.getByRole("button", { name: "Decline", exact: true }).click();
  });
  await expect(alex.getByRole("button", { name: "Roll the dice", exact: true })).toBeEnabled({ timeout: 20_000 });
  await alex.removeLocatorHandler(tradeRequest);
  await alex.getByRole("button", { name: "Roll the dice", exact: true }).click();
  await expect.poll(async () => (await latestSnapshot(alex)).game?.phase.type).not.toBe("roll");

  const receivedBeforeResync = (await messages(alex)).filter(entry => entry.direction === "received");
  const receivedDeltas = receivedBeforeResync.filter(entry => entry.message.type === "delta");
  expect(receivedDeltas.length).toBeGreaterThanOrEqual(4);
  for (const entry of receivedBeforeResync) {
    expect(entry.byteLength).toBeLessThan(16_300);
  }
  for (const entry of receivedDeltas) {
    expect(entry.byteLength).toBeLessThan(2_000);
    const delta = entry.message.delta as Record<string, unknown>;
    expect(delta).not.toHaveProperty("boardTargets");
    expect(delta).not.toHaveProperty("previewBoard");
    const gameDelta = delta.game as Record<string, unknown> | undefined;
    if (gameDelta) {
      expect(gameDelta).not.toHaveProperty("board");
      expect(gameDelta).not.toHaveProperty("robberTileId");
      expect(gameDelta).not.toHaveProperty("pirateTileId");
      expect(gameDelta).not.toHaveProperty("shipsBuiltThisTurn");
    }
  }

  // Inject a delta with a skipped baseVersion from the host channel: phone must send { type: "resync" }
  // and recover cleanly with a fresh full snapshot from the host without disconnecting.
  const snapshotBeforeGap = await latestSnapshot(alex);
  const snapshotsBeforeGap = receivedBeforeResync.filter(entry => entry.message.type === "snapshot").length;
  const skippedDeltaFrame = encodeWireMessage({
    type: "delta",
    delta: {
      baseVersion: snapshotBeforeGap.version + 1,
      version: snapshotBeforeGap.version + 2,
      boardThemeId: "ceramic",
    },
  });
  await host.evaluate(bytes => {
    const channel = (window as unknown as ObservedWindow).multiplayerProbe.channels.find(channel => channel.readyState === "open")!;
    channel.send(Uint8Array.from(bytes));
  }, Array.from(skippedDeltaFrame));

  await expect.poll(async () =>
    (await messages(alex)).filter(entry => entry.direction === "sent" && entry.message.type === "resync").length,
  ).toBe(1);
  await expect.poll(async () =>
    (await messages(alex)).filter(entry => entry.direction === "received" && entry.message.type === "snapshot").length,
  ).toBe(snapshotsBeforeGap + 1);
  await expect(alex.getByLabel("Your hand and actions", { exact: true })).toBeVisible();
  expect((await latestSnapshot(alex)).version).toBeGreaterThanOrEqual(snapshotBeforeGap.version);
});

test("multiplayer shared board and phone show volcano +2 gold harvest, eruption toast, and gold selection", { tag: "@desktop-only" }, async ({ multiplayer }) => {
  const host = await multiplayer.newPage("Host");
  await host.emulateMedia({ reducedMotion: "no-preference" });
  await host.goto("/?multiplayer=1");
  await host.getByRole("button", { name: "Game version", exact: true }).click();
  await host.getByRole("option", { name: "Volcano Islands" }).click();
  const mapCodeInput = host.getByRole("textbox", { name: "Map code", exact: true });
  await mapCodeInput.fill("23456789");
  await mapCodeInput.press("Enter");
  await expect(host.locator(".volcano-artwork")).toHaveCount(3);

  const invitation = await host.getByLabel("Game invitation", { exact: true }).inputValue();
  const alex = await multiplayer.newPage("Alex", true);
  await requestSeat(alex, invitation, "Alex");
  await host.getByRole("button", { name: "Admit Alex", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Add computer", exact: true }).click();
  await host.getByRole("button", { name: "Start game", exact: true }).click();

  await expect(alex.getByTestId("game-phase")).toBeVisible();
  const board = createBoard(seededRandom("23456789"), "volcano-islands");
  const mainVolcano = board.tiles.find(tile => tile.terrain === "volcano" && tile.islandId === "main")!;
  const volcanoNumber = mainVolcano.number!;
  const matchingVolcanoes = board.tiles.filter(tile => tile.terrain === "volcano" && tile.number === volcanoNumber);
  const mainVolcanoIndex = matchingVolcanoes.findIndex(tile => tile.id === mainVolcano.id);
  const volcanoSelectionDraw = matchingVolcanoes.length > 1 ? [(mainVolcanoIndex + 0.5) / matchingVolcanoes.length] : [];
  const volcanoDice: [number, number] = volcanoNumber <= 7 ? [1, volcanoNumber - 1] : [volcanoNumber - 6, 6];
  const tilesById = new Map(board.tiles.map(tile => [tile.id, tile]));
  const verticesById = new Map(board.vertices.map(vertex => [vertex.id, vertex]));
  let alexVolcanoCorner = "";

  for (let placement = 0; placement < 2; placement++) {
    await expectPhase([host, alex], "setup-settlement", "Alex");
    const legalButtons = host.locator('[role="button"][aria-label^="Place settlement at "]');
    await legalButtons.first().waitFor();
    const legalLabels = await legalButtons.evaluateAll(
      elements => elements.map(element => element.getAttribute("aria-label") ?? ""),
    );
    const legalVertices = legalLabels.map(label => label.replace("Place settlement at ", ""));
    const chosenVertex = placement === 0
      ? (mainVolcano.vertexIds.find(id =>
          legalVertices.includes(id) &&
          verticesById.get(id)!.tileIds.every(tileId => tileId === mainVolcano.id || tilesById.get(tileId)!.number !== volcanoNumber),
        ) ?? mainVolcano.vertexIds.find(id => legalVertices.includes(id)) ?? legalVertices[0]!)
      : (legalVertices.find(id => !mainVolcano.vertexIds.includes(id)) ?? legalVertices[0]!);
    if (placement === 0) alexVolcanoCorner = chosenVertex;
    await host.getByRole("button", { name: `Place settlement at ${chosenVertex}`, exact: true }).click();
    await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
    await expectPhase([host, alex], "setup-road", "Alex");
    await host.getByRole("button", { name: /^Build (road|ship) at / }).first().click();
    await host.getByRole("button", { name: "Confirm placement", exact: true }).click();
  }

  const tradeRequest = alex.getByRole("dialog", { name: "Trade request", exact: true });
  await alex.addLocatorHandler(tradeRequest, async dialog => {
    await dialog.getByRole("button", { name: "Decline", exact: true }).click();
  });
  await expect(alex.getByRole("button", { name: "Roll the dice", exact: true })).toBeEnabled({ timeout: 20_000 });
  await alex.removeLocatorHandler(tradeRequest);

  const boardLabels = await host.locator(".board-surface [aria-label]").evaluateAll(
    elements => elements.map(element => element.getAttribute("aria-label") ?? ""),
  );
  const hasPieceAt = (locationId: string) => boardLabels.some(label => label.includes("'s ") && label.endsWith(` at ${locationId}`));
  const harmlessIndex = mainVolcano.vertexIds.findIndex(vertexId =>
    vertexId !== alexVolcanoCorner &&
    !hasPieceAt(vertexId) &&
    verticesById.get(vertexId)!.edgeIds.every(edgeId => !hasPieceAt(edgeId)),
  );
  const emptyCornerIndex = harmlessIndex >= 0
    ? harmlessIndex
    : mainVolcano.vertexIds.findIndex(vertexId => vertexId !== alexVolcanoCorner && !hasPieceAt(vertexId));

  // Force the host roll to match mainVolcano and strike an empty corner so Alex harvests +2 gold.
  await host.evaluate(values => {
    let index = 0;
    Object.defineProperty(crypto, "getRandomValues", {
      configurable: true,
      value: (target: Uint32Array) => {
        for (let position = 0; position < target.length; position++) {
          const fraction = values[index++] ?? 0;
          target[position] = Math.floor(fraction * 0x100000000);
        }
        return target;
      },
    });
  }, [(volcanoDice[0] - 0.5) / 6, (volcanoDice[1] - 0.5) / 6, ...volcanoSelectionDraw, 0 / 3, (emptyCornerIndex + 0.5) / mainVolcano.vertexIds.length]);

  await alex.getByRole("button", { name: "Roll the dice", exact: true }).click();
  await expectPhase([host, alex], "gold", "Alex");

  await expect(host.locator(".board-harvest-chip", { hasText: "+2" }).first()).toBeVisible();
  await expect(host.getByRole("status", { name: "Table announcement", exact: true })).toContainText("Volcano erupted harmlessly");
  await expect(host.getByRole("status", { name: "Table phase", exact: true })).toContainText("Choosing gold: Alex (2)");

  const choices = alex.getByRole("dialog", { name: "Choose 2 gold resources", exact: true });
  await expect(choices).toBeVisible();
  await choices.getByRole("button", { name: "Close dialog", exact: true }).click();
  const phoneRoll = alex.getByRole("region", { name: "Roll result", exact: true });
  await expect(phoneRoll.getByRole("listitem", { name: "Gold +2", exact: true })).toBeVisible();
  await alex.getByRole("button", { name: "Choose gold (2)", exact: true }).click();
  await expect(choices).toBeVisible();
  await choices.getByRole("button", { name: "Add Wood", exact: true }).click();
  await choices.getByRole("button", { name: "Add Ore", exact: true }).click();
  await choices.getByRole("button", { name: "Collect 2 resources", exact: true }).click();
  await expectPhase([host, alex], "actions", "Alex");
});

test("multiplayer phone dice tray shows gold and lava-struck reasons across EN/JA and 320px", { tag: "@desktop-only" }, async ({ multiplayer }) => {
  const { phone, snapshot, present } = await privateDialogFixture(multiplayer);
  const game = snapshot.game!;
  const player = snapshot.privatePlayer!;

  // 1. Gold reward chip on phone MultiplayerDice without false "No resources received."
  game.phase = { type: "roll" };
  game.dice = null;
  await present();

  game.dice = [3, 3];
  game.phase = { type: "gold", required: { [player.id]: 4 } };
  await present();

  await phone.getByRole("dialog", { name: "Choose 4 gold resources", exact: true }).getByRole("button", { name: "Close dialog", exact: true }).click();
  const phoneRoll = phone.getByRole("region", { name: "Roll result", exact: true });
  await expect(phoneRoll.getByRole("listitem", { name: "Gold +4", exact: true })).toBeVisible();
  await expect(phoneRoll.getByText("No resources received.", { exact: true })).toHaveCount(0);
  await privateScreenFits(phone);

  // 2. Struck by lava on 0-gold roll shows specific strike text in EN and JA.
  game.phase = { type: "roll" };
  game.dice = null;
  game.turnNumber = 6;
  await present();

  game.dice = [3, 3];
  game.phase = { type: "actions" };
  game.lastEruption = {
    id: 1,
    tileId: "tile-0",
    turnNumber: 6,
    strikes: [{ vertexId: "vertex-0", affectedPlayerId: player.id, effect: "destroyed" }],
    destroyedRoads: [],
  };
  await present();

  await expect(phoneRoll.getByText("Struck by lava — no gold produced.", { exact: true })).toBeVisible();
  await expect(phoneRoll.getByText("No resources received.", { exact: true })).toHaveCount(0);
  await privateScreenFits(phone);

  await selectMenuLanguage(phone, "en", "ja");
  const jaPhoneRoll = phone.getByRole("region", { name: "サイコロの結果", exact: true });
  await expect(jaPhoneRoll.getByText("溶岩が直撃したため、金は産出されませんでした。", { exact: true })).toBeVisible();
  await noHorizontalOverflow(phone);
  await expect.poll(() => phone.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body.scrollHeight)))
    .toBeLessThanOrEqual(phone.viewportSize()!.height);

  // 3. Protected by Blessing on 0-gold roll.
  await selectMenuLanguage(phone, "ja", "en");
  player.blessed = true;
  game.phase = { type: "roll" };
  game.dice = null;
  game.turnNumber = 7;
  await present();

  game.dice = [3, 3];
  game.phase = { type: "actions" };
  game.lastEruption = {
    id: 2,
    tileId: "tile-0",
    turnNumber: 7,
    strikes: [{ vertexId: "vertex-0", affectedPlayerId: player.id, effect: "spared" }],
    destroyedRoads: [],
  };
  await present();

  await expect(phoneRoll.getByText("Protected by Blessing — no gold on struck corner.", { exact: true })).toBeVisible();
  await privateScreenFits(phone);
});
