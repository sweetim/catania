import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { Duplex } from "node:stream";
import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import { decodeClientWireMessage, encodeWireMessage } from "../../src/multiplayer/protocol";
import { HostRoom } from "../../src/multiplayer/state";

function encodeServerTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  }
  const header = Buffer.alloc(4);
  header[0] = 0x81;
  header[1] = 126;
  header.writeUInt16BE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

function startLocalTestWebSocketServer(room: HostRoom, appBaseUrl: string): Promise<{ port: number; close: () => Promise<void> }> {
  const sockets = new Set<Duplex>();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const server = createServer((request, response) => {
    const targetUrl = new URL(request.url ?? "/", appBaseUrl);
    void fetch(targetUrl)
      .then(async upstream => {
        const body = Buffer.from(await upstream.arrayBuffer());
        response.writeHead(upstream.status, {
          "Content-Type": upstream.headers.get("content-type") ?? "application/octet-stream",
        });
        response.end(body);
      })
      .catch(() => {
        response.writeHead(502);
        response.end();
      });
  });
  server.on("upgrade", (request, socket) => {
    if (request.url !== "/ws") {
      socket.destroy();
      return;
    }
    const clientKey = request.headers["sec-websocket-key"];
    if (typeof clientKey !== "string") {
      socket.destroy();
      return;
    }
    const acceptKey = createHash("sha1")
      .update(`${clientKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey}\r\n\r\n`,
    );
    sockets.add(socket);
    let buffer = Buffer.alloc(0);
    socket.on("data", chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        const opcode = buffer[0]! & 0x0f;
        const secondByte = buffer[1]!;
        let offset = 2;
        let payloadLength = secondByte & 0x7f;
        if (payloadLength === 126) {
          if (buffer.length < 4) return;
          payloadLength = buffer.readUInt16BE(2);
          offset = 4;
        }
        const total = offset + 4 + payloadLength;
        if (buffer.length < total) return;
        const mask = buffer.subarray(offset, offset + 4);
        const payload = Buffer.from(buffer.subarray(offset + 4, total));
        for (let index = 0; index < payload.length; index++) {
          payload[index] = payload[index]! ^ mask[index % 4]!;
        }
        buffer = buffer.subarray(total);
        if (opcode === 0x8) {
          socket.end();
          return;
        }
        const message = decodeClientWireMessage(encoder.encode(payload.toString("utf8")));
        if (message.type === "join") {
          room.join("browser-ws-1", message);
          const credential = room.admit("browser-ws-1");
          socket.write(encodeServerTextFrame(decoder.decode(encodeWireMessage({ type: "admitted", credential }))));
          socket.write(encodeServerTextFrame(decoder.decode(encodeWireMessage({ type: "snapshot", snapshot: room.snapshot("browser-ws-1") }))));
        }
      }
    });
    socket.on("close", () => { sockets.delete(socket); });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Unexpected server address"));
        return;
      }
      resolve({
        port: address.port,
        close: () => new Promise(done => {
          for (const socket of sockets) socket.destroy();
          server.close(() => done());
        }),
      });
    });
  });
}

async function installNativeLocalHostMock(page: Page, initialAddresses: { interfaceName: string; address: string; kind: "hotspot" | "wifi" | "lan" }[]) {
  await page.addInitScript(addresses => {
    const win = window as unknown as Record<string, unknown>;
    let currentAddresses = addresses;
    const emit = (event: unknown) => {
      const receiver = win.__cataniaNativeReceive as ((payload: unknown) => void) | undefined;
      receiver?.(event);
    };
    win.__CATANIA_NATIVE_APP__ = true;
    win.__CATANIA_LOCAL_SERVER__ = true;
    win.__setMockAddresses = (next: typeof addresses) => {
      currentAddresses = next;
      emit({ type: "localServerAddresses", addresses: currentAddresses });
    };
    win.ReactNativeWebView = {
      postMessage: (raw: string) => {
        const message = JSON.parse(raw) as { type: string };
        queueMicrotask(() => {
          if (message.type === "localServerStart") {
            emit({ type: "localServerStarted", port: 8765, addresses: currentAddresses });
          } else if (message.type === "localServerRefreshAddresses") {
            emit({ type: "localServerAddresses", addresses: currentAddresses });
          }
        });
      },
    };
  }, initialAddresses);
}

test("native host switches between waiting-for-hotspot, multi-network selector, online mode, and in-game invitation dialog", async ({ page }) => {
  await page.routeWebSocket("**/*", route => {
    if (new URL(route.url()).hostname.endsWith(".peerjs.com")) {
      void route.close();
      return;
    }
    route.connectToServer();
  });
  await installNativeLocalHostMock(page, []);

  await page.goto("/?multiplayer=1");
  await page.getByRole("button", { name: "Local hotspot / Wi-Fi" }).click();

  await expect(page.getByText("Waiting for hotspot or Wi-Fi")).toBeVisible();
  await expect(page.getByRole("button", { name: "Refresh network" })).toBeVisible();

  // Hotspot interface becomes active lazily after a guest joins the hotspot.
  await page.evaluate(() => {
    (window as unknown as { __setMockAddresses: (addresses: unknown[]) => void }).__setMockAddresses([
      { interfaceName: "bridge100", address: "172.20.10.1", kind: "hotspot" },
      { interfaceName: "en0", address: "192.168.1.42", kind: "wifi" },
    ]);
  });

  const networkSelect = page.getByRole("combobox", { name: "Local network" });
  await expect(networkSelect).toBeVisible();
  await expect(page.locator("#room-invitation-url")).toHaveValue(/^http:\/\/172\.20\.10\.1:8765\/\?multiplayer=1#/);
  await expect(page.getByRole("img", { name: "Scan to join this game" })).toBeVisible();

  await networkSelect.selectOption("192.168.1.42");
  await expect(page.locator("#room-invitation-url")).toHaveValue(/^http:\/\/192\.168\.1\.42:8765\/\?multiplayer=1#/);

  // Confirm no horizontal overflow at current viewport.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(overflow).toBe(false);

  // Start a game with 3 computers and inspect Game > Show invitation dialog.
  await page.getByRole("button", { name: "Add computer", exact: true }).click();
  await page.getByRole("button", { name: "Add computer", exact: true }).click();
  await page.getByRole("button", { name: "Add computer", exact: true }).click();
  await page.getByRole("button", { name: "Start game" }).click();

  await page.getByRole("button", { name: "Game", exact: true }).click();
  await page.getByRole("button", { name: "Show invitation", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("group", { name: "Connection mode" })).toBeVisible();
  await expect(dialog.locator("#room-invitation-url")).toHaveValue(/^http:\/\/192\.168\.1\.42:8765\/\?multiplayer=1#/);
  await dialog.getByRole("button", { name: "Online" }).click();
  await expect(dialog.getByRole("button", { name: "Online" })).toHaveAttribute("aria-pressed", "true");
});

test("native local host renders cleanly in Japanese at 320px narrow mobile width @desktop-only", async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 320, height: 568 },
    isMobile: true,
    hasTouch: true,
    locale: "ja-JP",
  });
  const page = await context.newPage();
  await page.routeWebSocket("**/*", route => {
    if (new URL(route.url()).hostname.endsWith(".peerjs.com")) {
      void route.close();
      return;
    }
    route.connectToServer();
  });
  await installNativeLocalHostMock(page, [
    { interfaceName: "bridge100", address: "172.20.10.1", kind: "hotspot" },
    { interfaceName: "en0", address: "192.168.1.42", kind: "wifi" },
  ]);

  await page.goto("/?multiplayer=1");
  const localButton = page.getByRole("button", { name: "テザリング / Wi-Fi" });
  await localButton.scrollIntoViewIfNeeded();
  await localButton.click();
  await expect(page.getByRole("combobox", { name: "ローカルネットワーク" })).toBeVisible();
  await expect(page.locator("#room-invitation-url")).toHaveValue(/^http:\/\/172\.20\.10\.1:8765\/\?multiplayer=1#/);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(overflow).toBe(false);
  await context.close();
});

test("browser guest connects over real local WebSocket and joins a hotspot room @desktop-only", async ({ page, baseURL }) => {
  const room = new HostRoom("hotspot-secret");
  const wsServer = await startLocalTestWebSocketServer(room, baseURL!);

  try {
    await page.goto(`http://127.0.0.1:${wsServer.port}/?multiplayer=1#host=local-host&secret=hotspot-secret&local=127.0.0.1%3A${wsServer.port}`);
    await expect(page.getByText("Connected directly over your phone's local hotspot or Wi-Fi network without internet access.")).toBeVisible();
    await page.getByLabel("Your name").fill("Alex");
    await page.getByRole("button", { name: "Connect to game" }).click();
    await expect(page.getByRole("heading", { name: "Welcome, Alex." })).toBeVisible();
  } finally {
    await wsServer.close();
  }
});
