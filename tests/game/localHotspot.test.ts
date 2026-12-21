import { describe, expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { LocalNetworkAddress, NativeBridgeEvent } from "../../src/nativeBridge";
import {
  buildLocalInvitationUrl,
  parseInvitationUrl,
  parsePrivateIpv4Endpoint,
} from "../../src/multiplayer/invitation";
import { decodeClientWireMessage, encodeWireMessage } from "../../src/multiplayer/protocol";
import { HostRoom } from "../../src/multiplayer/state";
import type { SessionView } from "../../src/multiplayer/types";

class FakePeer extends EventEmitter {
  static instances: FakePeer[] = [];
  readonly id: string;
  open = false;
  destroyed = false;
  disconnected = false;
  connections = new Map<string, FakeDataConnection>();

  constructor(id: string) {
    super();
    this.id = id;
    FakePeer.instances.push(this);
  }

  connect(targetId: string) {
    const client = new FakeDataConnection(this.id);
    const server = new FakeDataConnection(this.id);
    client.peer = server;
    server.peer = client;
    this.connections.set(targetId, client);
    const target = FakePeer.instances.find(peer => peer.id === targetId);
    queueMicrotask(() => {
      target?.emit("connection", server);
      client.open = true;
      server.open = true;
      client.emit("open");
      server.emit("open");
    });
    return client;
  }

  disconnect() {
    this.disconnected = true;
    this.open = false;
    this.emit("disconnected");
  }

  reconnect() {
    this.disconnected = false;
  }

  destroy() {
    this.destroyed = true;
    this.open = false;
    this.disconnected = true;
    this.emit("close");
  }
}

class FakeDataConnection extends EventEmitter {
  readonly serialization = "raw";
  readonly peerId: string;
  open = false;
  peer: FakeDataConnection | null = null;

  constructor(peerId: string) {
    super();
    this.peerId = peerId;
  }

  send(data: unknown) {
    if (!this.open || !this.peer) throw new Error("Closed");
    const target = this.peer;
    queueMicrotask(() => {
      if (target.open) target.emit("data", data);
    });
  }

  close() {
    if (!this.open) return;
    this.open = false;
    const other = this.peer;
    queueMicrotask(() => {
      this.emit("close");
      if (other && other.open) {
        other.open = false;
        other.emit("close");
      }
    });
  }
}

type InstalledBridge = {
  emit: (event: NativeBridgeEvent) => void;
  postedMessages: Record<string, unknown>[];
  disconnectClientPair: (clientId: string) => void;
  setAddresses: (addresses: LocalNetworkAddress[]) => void;
  restore: () => void;
};

function installMockNativeBridge(options: {
  initialAddresses?: LocalNetworkAddress[];
  onLine?: boolean;
  protocol?: string;
} = {}): InstalledBridge {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const previousLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const previousSessionStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const storage = new Map<string, string>();
  const postedMessages: Record<string, unknown>[] = [];
  let addresses: LocalNetworkAddress[] = options.initialAddresses ?? [
    { interfaceName: "bridge100", address: "172.20.10.1", kind: "hotspot" },
  ];
  let nextServerConnection = 1;
  const clientToServer = new Map<string, string>();
  const serverToClient = new Map<string, string>();
  const serverPort = 8765;

  const mockWindow: Record<string, unknown> = {
    __CATANIA_NATIVE_APP__: true,
    __CATANIA_LOCAL_SERVER__: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const emit = (event: NativeBridgeEvent) => {
    const receiver = mockWindow.__cataniaNativeReceive as ((payload: NativeBridgeEvent) => void) | undefined;
    receiver?.(event);
  };
  mockWindow.ReactNativeWebView = {
    postMessage: (raw: string) => {
      const message = JSON.parse(raw) as Record<string, unknown>;
      postedMessages.push(message);
      queueMicrotask(() => {
        switch (message.type) {
          case "localServerStart":
            emit({ type: "localServerStarted", port: serverPort, addresses });
            break;
          case "localServerRefreshAddresses":
            emit({ type: "localServerAddresses", addresses });
            break;
          case "localServerStop":
            for (const [serverConnectionId, clientId] of serverToClient) {
              serverToClient.delete(serverConnectionId);
              clientToServer.delete(clientId);
              emit({ type: "localServerClientClose", connectionId: serverConnectionId });
              emit({ type: "localClientClose", clientId });
            }
            emit({ type: "localServerStopped" });
            break;
          case "localClientConnect": {
            const clientId = String(message.clientId);
            const serverConnectionId = `native-server-${nextServerConnection++}`;
            clientToServer.set(clientId, serverConnectionId);
            serverToClient.set(serverConnectionId, clientId);
            emit({ type: "localServerClientOpen", connectionId: serverConnectionId });
            emit({ type: "localClientOpen", clientId });
            break;
          }
          case "localClientSend": {
            const clientId = String(message.clientId);
            const serverConnectionId = clientToServer.get(clientId);
            if (!serverConnectionId) {
              emit({ type: "localClientClose", clientId });
              return;
            }
            emit({
              type: "localServerClientMessage",
              connectionId: serverConnectionId,
              payload: String(message.payload),
            });
            break;
          }
          case "localServerSend": {
            const serverConnectionId = String(message.connectionId);
            const clientId = serverToClient.get(serverConnectionId);
            if (!clientId) {
              emit({ type: "localServerClientClose", connectionId: serverConnectionId });
              return;
            }
            emit({
              type: "localClientMessage",
              clientId,
              payload: String(message.payload),
            });
            break;
          }
          case "localClientDisconnect": {
            const clientId = String(message.clientId);
            const serverConnectionId = clientToServer.get(clientId);
            if (serverConnectionId) {
              clientToServer.delete(clientId);
              serverToClient.delete(serverConnectionId);
              emit({ type: "localServerClientClose", connectionId: serverConnectionId });
            }
            emit({ type: "localClientClose", clientId });
            break;
          }
          case "localServerCloseClient": {
            const serverConnectionId = String(message.connectionId);
            const clientId = serverToClient.get(serverConnectionId);
            if (clientId) {
              serverToClient.delete(serverConnectionId);
              clientToServer.delete(clientId);
              emit({ type: "localClientClose", clientId });
            }
            emit({ type: "localServerClientClose", connectionId: serverConnectionId });
            break;
          }
        }
      });
    },
  };

  Object.defineProperty(globalThis, "window", { configurable: true, value: mockWindow });
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: {
      origin: `${options.protocol ?? "https:"}//catania.timx.co`,
      pathname: "/",
      protocol: options.protocol ?? "https:",
    },
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { onLine: options.onLine ?? true },
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      visibilityState: "visible",
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
      removeItem: (key: string) => { storage.delete(key); },
    },
  });

  const restore = () => {
    const restoreProperty = (name: string, descriptor: PropertyDescriptor | undefined) => {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    };
    restoreProperty("window", previousWindow);
    restoreProperty("location", previousLocation);
    restoreProperty("navigator", previousNavigator);
    restoreProperty("document", previousDocument);
    restoreProperty("sessionStorage", previousSessionStorage);
  };

  return {
    emit,
    postedMessages,
    disconnectClientPair: (clientId: string) => {
      const serverConnectionId = clientToServer.get(clientId);
      if (serverConnectionId) {
        clientToServer.delete(clientId);
        serverToClient.delete(serverConnectionId);
        emit({ type: "localServerClientClose", connectionId: serverConnectionId });
      }
      emit({ type: "localClientClose", clientId });
    },
    setAddresses: (nextAddresses: LocalNetworkAddress[]) => {
      addresses = nextAddresses;
      emit({ type: "localServerAddresses", addresses });
    },
    restore,
  };
}

async function flushMicrotasks(rounds = 8) {
  for (let index = 0; index < rounds; index++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

describe("local hotspot invitation validation", () => {
  test("accepts strictly formatted private and loopback IPv4 endpoints", () => {
    expect(parsePrivateIpv4Endpoint("10.0.0.1:8765")).toEqual({ host: "10.0.0.1", port: 8765, endpoint: "10.0.0.1:8765" });
    expect(parsePrivateIpv4Endpoint("172.16.0.1:1024")).toEqual({ host: "172.16.0.1", port: 1024, endpoint: "172.16.0.1:1024" });
    expect(parsePrivateIpv4Endpoint("172.20.10.1:8765")).toEqual({ host: "172.20.10.1", port: 8765, endpoint: "172.20.10.1:8765" });
    expect(parsePrivateIpv4Endpoint("172.31.255.254:65535")).toEqual({ host: "172.31.255.254", port: 65535, endpoint: "172.31.255.254:65535" });
    expect(parsePrivateIpv4Endpoint("192.168.43.1:8765")).toEqual({ host: "192.168.43.1", port: 8765, endpoint: "192.168.43.1:8765" });
    expect(parsePrivateIpv4Endpoint("169.254.1.2:9000")).toEqual({ host: "169.254.1.2", port: 9000, endpoint: "169.254.1.2:9000" });
    expect(parsePrivateIpv4Endpoint("127.0.0.1:8765")).toEqual({ host: "127.0.0.1", port: 8765, endpoint: "127.0.0.1:8765" });
  });

  test("rejects public IPs, hostnames, leading zeros, and invalid ports", () => {
    for (const candidate of [
      "8.8.8.8:8765",
      "1.2.3.4:8765",
      "172.15.0.1:8765",
      "172.32.0.1:8765",
      "192.169.0.1:8765",
      "127.0.0.2:8765",
      "localhost:8765",
      "catania.timx.co:8765",
      "192.168.01.1:8765",
      "192.168.1.1:08765",
      "192.168.1.1:80",
      "192.168.1.1:1023",
      "192.168.1.1:65536",
      "192.168.1.1",
      "[::1]:8765",
      "192.168.1.1:abc",
    ]) {
      expect(parsePrivateIpv4Endpoint(candidate)).toBeNull();
    }
  });

  test("round-trips local hotspot invitations and rejects mismatched or public local parameters", () => {
    const url = buildLocalInvitationUrl("172.20.10.1:8765", "host-1", "secret-1");
    expect(parseInvitationUrl(url)?.localServer).toBe("172.20.10.1:8765");
    expect(parseInvitationUrl("https://catania.timx.co/?multiplayer=1#host=host-1&secret=secret-1&local=172.20.10.1%3A8765")?.localServer).toBe("172.20.10.1:8765");
    expect(parseInvitationUrl("http://192.168.43.1:8765/?multiplayer=1#host=host-1&secret=secret-1")?.localServer).toBeUndefined();
    expect(parseInvitationUrl("http://192.168.43.1:8765/?multiplayer=1#host=host-1&secret=secret-1&local=192.168.43.1%3A8765")?.localServer).toBe("192.168.43.1:8765");
    expect(parseInvitationUrl("http://172.20.10.1:8765/?multiplayer=1#host=host-1&secret=secret-1&local=192.168.1.2%3A8765")).toBeNull();
    expect(parseInvitationUrl("https://catania.timx.co/?multiplayer=1#host=host-1&secret=secret-1&local=8.8.8.8%3A8765")).toBeNull();
    expect(parseInvitationUrl("http://my-server:3000/?multiplayer=1#host=host-1&secret=secret-1")?.localServer).toBeUndefined();
  });
});

describe("native local hotspot host and guest sessions", () => {
  test("offline host defaults to local mode, waits for lazy hotspot IP, switches addresses, and keeps seated guests when changing mode", async () => {
    const originalPeerModule = await import("peerjs");
    FakePeer.instances = [];
    mock.module("peerjs", () => ({ default: FakePeer }));
    const bridge = installMockNativeBridge({ initialAddresses: [], onLine: false });
    try {
      const { hostSession, joinSession } = await import("../../src/multiplayer/session");
      let hostView: SessionView | null = null;
      let guestView: SessionView | null = null;
      const host = hostSession(view => { hostView = view; });
      await flushMicrotasks();

      expect(hostView!.connectionMode).toBe("local");
      expect(hostView!.status).toBe("connected");
      expect(hostView!.error).toBeNull();
      expect(hostView!.invitationUrl).toBeNull();
      expect(hostView!.localAddresses).toEqual([]);

      // Simulate iOS hotspot creating bridge100 only after a client joins.
      bridge.setAddresses([
        { interfaceName: "bridge100", address: "172.20.10.1", kind: "hotspot" },
        { interfaceName: "en0", address: "192.168.1.42", kind: "wifi" },
      ]);
      await flushMicrotasks();

      expect(hostView!.selectedLocalAddress).toBe("172.20.10.1");
      expect(hostView!.invitationUrl).toContain("http://172.20.10.1:8765/?multiplayer=1#");

      host.selectLocalAddress!("192.168.1.42");
      expect(hostView!.selectedLocalAddress).toBe("192.168.1.42");
      expect(hostView!.invitationUrl).toContain("http://192.168.1.42:8765/?multiplayer=1#");

      const invitation = parseInvitationUrl(hostView!.invitationUrl!)!;
      const guest = joinSession(invitation, "Ada", view => { guestView = view; });
      await flushMicrotasks();

      expect(guestView!.transport).toBe("local");
      expect(guestView!.status).toBe("connected");
      expect(hostView!.snapshot?.pendingPlayers?.[0]?.name).toBe("Ada");

      const pendingId = hostView!.snapshot!.pendingPlayers![0]!.connectionId;
      host.admit(pendingId);
      await flushMicrotasks();
      expect(guestView!.snapshot?.playerId).toBe("player-1");

      // Switching to Online and back keeps the local guest seated and connected.
      FakePeer.instances[0]?.emit("open");
      host.setConnectionMode!("online");
      await flushMicrotasks();
      expect(hostView!.connectionMode).toBe("online");
      expect(hostView!.invitationUrl).toContain("https://catania.timx.co/?multiplayer=1#");
      expect(guestView!.status).toBe("connected");
      expect(guestView!.snapshot?.playerId).toBe("player-1");

      host.setConnectionMode!("local");
      await flushMicrotasks();
      expect(hostView!.connectionMode).toBe("local");
      expect(hostView!.invitationUrl).toContain("http://192.168.1.42:8765/?multiplayer=1#");

      // Local guest reconnects automatically even when navigator.onLine is false.
      const connectEvent = bridge.postedMessages.find(message => message.type === "localClientConnect");
      expect(connectEvent).toBeDefined();
      bridge.disconnectClientPair(String(connectEvent!.clientId));
      await flushMicrotasks();
      expect(guestView!.status).toBe("disconnected");
      guest.reconnect();
      await flushMicrotasks();
      expect(guestView!.status).toBe("connected");
      expect(guestView!.snapshot?.playerId).toBe("player-1");

      // Add computers, start, reset, return to lobby, and close cleanly.
      host.addComputer("en");
      host.addComputer("en");
      host.startGame();
      await flushMicrotasks();
      expect(guestView!.snapshot?.game).not.toBeNull();

      host.resetGame();
      await flushMicrotasks();
      expect(guestView!.snapshot?.game?.turnNumber).toBe(0);

      host.endGame();
      await flushMicrotasks();
      expect(guestView!.snapshot?.game).toBeNull();

      host.announceClose?.();
      await flushMicrotasks();
      expect(guestView!.status).toBe("closed");

      guest.close();
      host.close();
    } finally {
      bridge.restore();
      mock.module("peerjs", () => ({ default: originalPeerModule.default }));
    }
  });

  test("auto-switches to local mode on PeerJS failure unless the host explicitly chose online", async () => {
    const originalPeerModule = await import("peerjs");
    FakePeer.instances = [];
    mock.module("peerjs", () => ({ default: FakePeer }));
    const bridge = installMockNativeBridge({ onLine: true });
    try {
      const { hostSession } = await import("../../src/multiplayer/session");
      let hostView: SessionView | null = null;
      const host = hostSession(view => { hostView = view; });
      await flushMicrotasks();

      expect(hostView!.connectionMode).toBe("online");
      FakePeer.instances[0]!.emit("error", { type: "network" });
      await flushMicrotasks();
      expect(hostView!.connectionMode).toBe("local");
      expect(hostView!.error).toBeNull();

      // Explicit Online selection is preserved even when signaling errors.
      host.setConnectionMode!("online");
      FakePeer.instances[0]!.emit("error", { type: "network" });
      await flushMicrotasks();
      expect(hostView!.connectionMode).toBe("online");
      expect(hostView!.signalingDisconnected).toBe(true);

      host.close();
    } finally {
      bridge.restore();
      mock.module("peerjs", () => ({ default: originalPeerModule.default }));
    }
  });

  test("supports hybrid local WebSocket and PeerJS guests in one HostRoom", async () => {
    const originalPeerModule = await import("peerjs");
    FakePeer.instances = [];
    mock.module("peerjs", () => ({ default: FakePeer }));
    const bridge = installMockNativeBridge({ onLine: true });
    try {
      const { hostSession, joinSession } = await import("../../src/multiplayer/session");
      let hostView: SessionView | null = null;
      let localGuestView: SessionView | null = null;
      let onlineGuestView: SessionView | null = null;
      const host = hostSession(view => { hostView = view; });
      await flushMicrotasks();

      FakePeer.instances[0]!.emit("open");
      await flushMicrotasks();
      const onlineInvitation = parseInvitationUrl(hostView!.invitationUrl!)!;
      const onlineGuest = joinSession(onlineInvitation, "Grace", view => { onlineGuestView = view; });
      await flushMicrotasks();
      FakePeer.instances[1]!.emit("open");
      await flushMicrotasks();

      host.setConnectionMode!("local");
      await flushMicrotasks();
      const localInvitation = parseInvitationUrl(hostView!.invitationUrl!)!;
      const localGuest = joinSession(localInvitation, "Ada", view => { localGuestView = view; });
      await flushMicrotasks();

      const pending = hostView!.snapshot!.pendingPlayers!;
      expect(pending.map(player => player.name).toSorted()).toEqual(["Ada", "Grace"]);
      for (const player of pending) host.admit(player.connectionId);
      host.addComputer("en");
      await flushMicrotasks();

      host.startGame();
      await flushMicrotasks();
      expect(localGuestView!.snapshot?.game?.players).toHaveLength(3);
      expect(onlineGuestView!.snapshot?.game?.players).toHaveLength(3);
      expect(localGuestView!.snapshot?.privatePlayer?.id).not.toBe(onlineGuestView!.snapshot?.privatePlayer?.id);

      localGuest.close();
      onlineGuest.close();
      host.close();
    } finally {
      bridge.restore();
      mock.module("peerjs", () => ({ default: originalPeerModule.default }));
    }
  });

  test("blocks browser local WebSocket join on https pages without native bridge", async () => {
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const previousLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
    const previousSessionStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
    Object.defineProperty(globalThis, "window", { configurable: true, value: { addEventListener: () => {}, removeEventListener: () => {} } });
    Object.defineProperty(globalThis, "location", { configurable: true, value: { protocol: "https:", origin: "https://catania.timx.co", pathname: "/" } });
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
    try {
      const { joinSession } = await import("../../src/multiplayer/session");
      let view: SessionView | null = null;
      const guest = joinSession({ hostId: "host-1", secret: "secret-1", localServer: "172.20.10.1:8765" }, "Ada", next => { view = next; });
      expect(view!.status).toBe("disconnected");
      expect(view!.error?.key).toContain("Open the host's http:// invitation link");
      guest.close();
    } finally {
      if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
      else Reflect.deleteProperty(globalThis, "window");
      if (previousLocation) Object.defineProperty(globalThis, "location", previousLocation);
      else Reflect.deleteProperty(globalThis, "location");
      if (previousSessionStorage) Object.defineProperty(globalThis, "sessionStorage", previousSessionStorage);
      else Reflect.deleteProperty(globalThis, "sessionStorage");
    }
  });

  test("browser WebSocket guest connects directly to a real local WebSocket server and syncs snapshots", async () => {
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const previousLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
    const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    const previousSessionStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
    const storage = new Map<string, string>();
    const room = new HostRoom("local-secret");
    const encoder = new TextEncoder();
    const decoder = new TextDecoder("utf-8", { fatal: true });

    const server = Bun.serve<{ connectionId: string }>({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request, bunServer) {
        if (new URL(request.url).pathname === "/ws") {
          const upgraded = bunServer.upgrade(request, { data: { connectionId: "ws-guest-1" } });
          if (upgraded) return undefined;
        }
        return new Response("Not Found", { status: 404 });
      },
      websocket: {
        message(socket, raw) {
          const bytes = typeof raw === "string" ? encoder.encode(raw) : raw;
          const message = decodeClientWireMessage(bytes);
          if (message.type === "join") {
            room.join(socket.data.connectionId, message);
            socket.send(decoder.decode(encodeWireMessage({ type: "snapshot", snapshot: room.snapshot(socket.data.connectionId) })));
            const credential = room.admit(socket.data.connectionId);
            socket.send(decoder.decode(encodeWireMessage({ type: "admitted", credential })));
            socket.send(decoder.decode(encodeWireMessage({ type: "snapshot", snapshot: room.snapshot(socket.data.connectionId) })));
          } else if (message.type === "resync") {
            socket.send(decoder.decode(encodeWireMessage({ type: "snapshot", snapshot: room.snapshot(socket.data.connectionId) })));
          }
        },
      },
    });

    Object.defineProperty(globalThis, "window", { configurable: true, value: { addEventListener: () => {}, removeEventListener: () => {} } });
    Object.defineProperty(globalThis, "location", { configurable: true, value: { protocol: "http:", origin: `http://127.0.0.1:${server.port}`, pathname: "/" } });
    Object.defineProperty(globalThis, "document", { configurable: true, value: { visibilityState: "visible", addEventListener: () => {}, removeEventListener: () => {} } });
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => { storage.set(key, value); },
        removeItem: (key: string) => { storage.delete(key); },
      },
    });

    try {
      const { joinSession } = await import("../../src/multiplayer/session");
      let view: SessionView | null = null;
      const guest = joinSession(
        { hostId: "host-ws", secret: "local-secret", localServer: `127.0.0.1:${server.port}` },
        "Ada",
        next => { view = next; },
      );
      await flushMicrotasks(20);

      expect(view!.status).toBe("connected");
      expect(view!.transport).toBe("local");
      expect(view!.snapshot?.playerId).toBe("player-1");
      expect(storage.get("catania:multiplayer:host-ws")).toBeTruthy();

      guest.close();
    } finally {
      server.stop(true);
      if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
      else Reflect.deleteProperty(globalThis, "window");
      if (previousLocation) Object.defineProperty(globalThis, "location", previousLocation);
      else Reflect.deleteProperty(globalThis, "location");
      if (previousDocument) Object.defineProperty(globalThis, "document", previousDocument);
      else Reflect.deleteProperty(globalThis, "document");
      if (previousSessionStorage) Object.defineProperty(globalThis, "sessionStorage", previousSessionStorage);
      else Reflect.deleteProperty(globalThis, "sessionStorage");
    }
  });
});
