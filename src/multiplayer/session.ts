import Peer from "peerjs";
import type { DataConnection } from "peerjs";
import type { GameAction } from "../game/types";
import { isCustomMapConfig } from "../game/types";
import { getComputerTurnScheduleDelay, planComputerTurn } from "../game/computer";
import { GameError, gameErrorMessage } from "../game/messages";
import type { GameMessage } from "../game/messages";
import {
  closeNativeLocalServerClient,
  connectNativeLocalClient,
  disconnectNativeLocalClient,
  refreshNativeLocalAddresses,
  sendNativeLocalClientMessage,
  sendNativeLocalServerMessage,
  startNativeLocalServer,
  stopNativeLocalServer,
  subscribeNativeEvents,
  supportsNativeLocalServer,
  type LocalNetworkAddress,
} from "../nativeBridge";
import { profileStats, recordGameResultForActive } from "../profile";
import {
  applyRoomSnapshotDelta,
  buildRoomSnapshotDelta,
  isEmptyRoomSnapshotDelta,
} from "./delta";
import { buildLocalInvitationUrl, parsePrivateIpv4Endpoint } from "./invitation";
import {
  decodeClientWireMessage,
  decodeServerWireMessage,
  encodeWireMessage,
  parseClientMessage,
  validatePhoneSnapshot,
} from "./protocol";
import type { ClientMessage, Command, CommandResult, ServerMessage, TradeIdentity } from "./protocol";
import { HostRoom } from "./state";
import type {
  BuildMode,
  HostConnectionMode,
  Invitation,
  LocalServerStatus,
  MultiplayerSession,
  RoomSnapshot,
  SessionView,
} from "./types";
import { generateIdentifier } from "../identity";

type Timer = ReturnType<typeof setTimeout>;
const RETRY_DELAY = 2000;
const MAXIMUM_RETRY_BACKOFF_EXPONENT = 4;
const CONNECTION_TIMEOUT = 15000;
const ICE_DISCONNECT_GRACE = 4000;
const SYNC_PROBE_TIMEOUT = 4000;
const SIGNALING_REATTACH_POLL_INTERVAL = 500;
const SIGNALING_REATTACH_SETTLE_DELAY = 1500;
const SIGNALING_REFRESH_THROTTLE = 5000;
const LOCAL_ADDRESS_POLL_INTERVAL = 2000;
const DEFAULT_LOCAL_SERVER_PORT = 8765;
const MAXIMUM_HOST_CONNECTIONS = 24;
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder("utf-8", { fatal: true });

type TransportConnection = {
  readonly open: boolean;
  readonly transport: "local" | "webrtc";
  sendBytes: (bytes: Uint8Array, failed: () => void) => void;
  close: () => void;
};

type PeerSocketShape = {
  _wsOpen?: () => boolean;
  _socket?: { readyState?: number } | null;
};

function inspectSignalingSocket(peer: Peer): { hasSocket: boolean; open: boolean } {
  const socket = (peer as unknown as { socket?: PeerSocketShape }).socket;
  if (socket && typeof socket._wsOpen === "function") {
    return { hasSocket: true, open: Boolean(socket._wsOpen()) };
  }
  if (socket && "_socket" in socket) {
    return { hasSocket: true, open: socket._socket?.readyState === 1 };
  }
  return { hasSocket: false, open: Boolean(peer.open) };
}

function isSignalingHealthy(peer: Peer, signalingReady: boolean): boolean {
  if (peer.destroyed || peer.disconnected) return false;
  const inspected = inspectSignalingSocket(peer);
  if (inspected.hasSocket) return inspected.open && (peer.open || signalingReady);
  return Boolean(peer.open || signalingReady);
}

function nextRetryDelay(attempt: number): number {
  return RETRY_DELAY * 2 ** Math.min(attempt, MAXIMUM_RETRY_BACKOFF_EXPONENT);
}

function isNavigatorOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

function isPageHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

function isPageOfflineOrHidden(): boolean {
  return isNavigatorOffline() || isPageHidden();
}

function subscribeActiveVisibility(
  onActive: () => void,
  onPause: () => void,
  ignoreOffline = false,
): () => void {
  const checkInactive = ignoreOffline ? isPageHidden : isPageOfflineOrHidden;
  const handleChange = () => {
    if (checkInactive()) onPause();
    else onActive();
  };
  const targetWindow = typeof window !== "undefined" && typeof window.addEventListener === "function" ? window : null;
  const targetDocument = typeof document !== "undefined" && typeof document.addEventListener === "function" ? document : null;
  if (!ignoreOffline) {
    targetWindow?.addEventListener("online", handleChange);
    targetWindow?.addEventListener("offline", handleChange);
  }
  targetDocument?.addEventListener("visibilitychange", handleChange);
  return () => {
    if (!ignoreOffline) {
      targetWindow?.removeEventListener("online", handleChange);
      targetWindow?.removeEventListener("offline", handleChange);
    }
    targetDocument?.removeEventListener("visibilitychange", handleChange);
  };
}

function sendBytes(connection: DataConnection, bytes: Uint8Array, failed: () => void): void {
  try {
    if (!connection.open) return failed();
    void Promise.resolve(connection.send(bytes)).catch(failed);
  } catch { failed(); }
}

function send(connection: TransportConnection, message: ClientMessage | ServerMessage, failed: () => void): void {
  connection.sendBytes(encodeWireMessage(message), failed);
}

function wrapPeerDataConnection(connection: DataConnection): TransportConnection {
  return {
    get open() {
      return connection.open;
    },
    transport: "webrtc",
    sendBytes: (bytes, failed) => sendBytes(connection, bytes, failed),
    close: () => {
      connection.removeAllListeners();
      connection.close();
    },
  };
}

function pickLocalAddress(addresses: LocalNetworkAddress[], current: string | null): string | null {
  if (current && addresses.some(entry => entry.address === current)) return current;
  return addresses[0]?.address ?? null;
}

function signaling(id: string, callbacks: {
  ready: () => void;
  failed: (message: GameMessage) => void;
  connection: (connection: DataConnection) => void;
  refreshOnResume?: boolean;
}) {
  // Reuse one stable PeerServer token so reconnecting or recreating the Peer reclaims the same ID instead of hitting ID-TAKEN.
  const token = generateIdentifier();
  let peer: Peer;
  let closed = false;
  let retry: Timer | undefined;
  let timeout: Timer | undefined;
  let reattachTimer: Timer | undefined;
  let retryAttempt = 0;
  let pendingRetry = false;
  let timeoutHandledDisconnect = false;
  let signalingReady = false;
  let reattachOpenDuration = 0;
  let suppressDisconnect = false;
  let lastRefreshAt = 0;
  let wasInactive = isPageOfflineOrHidden();
  function clearReattach() {
    clearTimeout(reattachTimer);
    reattachTimer = undefined;
    reattachOpenDuration = 0;
  }
  function markReady() {
    if (closed) return;
    clearTimeout(retry); retry = undefined;
    clearTimeout(timeout); timeout = undefined;
    clearReattach();
    retryAttempt = 0;
    pendingRetry = false;
    timeoutHandledDisconnect = false;
    signalingReady = true;
    callbacks.ready();
  }
  function schedule() {
    if (closed || retry) return;
    if (isPageOfflineOrHidden()) {
      pendingRetry = true;
      return;
    }
    pendingRetry = false;
    const delay = nextRetryDelay(retryAttempt++);
    retry = setTimeout(() => { retry = undefined; attemptReconnect(); }, delay);
  }
  function watch(expectSilentReattach = false) {
    clearTimeout(timeout);
    clearReattach();
    timeoutHandledDisconnect = false;
    timeout = setTimeout(() => {
      timeout = undefined;
      if (closed || isSignalingHealthy(peer, signalingReady)) return;
      timeoutHandledDisconnect = true;
      signalingReady = false;
      clearReattach();
      callbacks.failed({ key: "PeerJS signaling timed out. Check internet access; reconnecting automatically." });
      if (typeof peer.disconnect === "function") peer.disconnect();
      schedule();
    }, CONNECTION_TIMEOUT);
    // PeerServer omits the OPEN message when a client reattaches with the same ID and token; confirm the open WebSocket settles cleanly.
    if (expectSilentReattach && inspectSignalingSocket(peer).hasSocket) {
      const pollReattach = () => {
        reattachTimer = undefined;
        if (closed || signalingReady || peer.destroyed || peer.disconnected) {
          reattachOpenDuration = 0;
          return;
        }
        if (inspectSignalingSocket(peer).open) {
          reattachOpenDuration += SIGNALING_REATTACH_POLL_INTERVAL;
          if (reattachOpenDuration >= SIGNALING_REATTACH_SETTLE_DELAY) {
            markReady();
            return;
          }
        } else {
          reattachOpenDuration = 0;
        }
        reattachTimer = setTimeout(pollReattach, SIGNALING_REATTACH_POLL_INTERVAL);
      };
      reattachTimer = setTimeout(pollReattach, SIGNALING_REATTACH_POLL_INTERVAL);
    }
  }
  function create(expectSilentReattach = false) {
    peer?.removeAllListeners();
    clearReattach();
    signalingReady = false;
    timeoutHandledDisconnect = false;
    peer = new Peer(id, { token, config: { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] } });
    peer.on("open", () => {
      markReady();
    });
    peer.on("connection", callbacks.connection);
    peer.on("call", connection => connection.close());
    peer.on("disconnected", () => {
      if (closed) return;
      signalingReady = false;
      clearReattach();
      if (suppressDisconnect) return;
      if (timeoutHandledDisconnect) {
        timeoutHandledDisconnect = false;
        schedule();
        return;
      }
      callbacks.failed({ key: "PeerJS signaling disconnected. Existing local connections may continue; reconnecting automatically." });
      schedule();
    });
    peer.on("error", error => {
      if (closed) return;
      if (error.type !== "peer-unavailable") {
        signalingReady = false;
        clearReattach();
      }
      callbacks.failed(error.type === "peer-unavailable"
        ? { key: "The target device is unavailable through PeerJS signaling. Keep both pages open and use the host's latest invitation." }
        : { key: "PeerJS connection failed ({failureType}). Check internet access and keep both pages open.", parameters: { failureType: error.type } });
      if (!isSignalingHealthy(peer, signalingReady)) schedule();
    });
    peer.on("close", () => {
      if (closed) return;
      signalingReady = false;
      clearReattach();
      callbacks.failed({ key: "PeerJS signaling closed unexpectedly. Reconnecting automatically." });
      schedule();
    });
    watch(expectSilentReattach);
  }
  function attemptReconnect(forceRefresh = false) {
    if (closed) return;
    clearTimeout(retry); retry = undefined;
    pendingRetry = false;
    try {
      if (peer.destroyed) create(true);
      else if (peer.disconnected) {
        signalingReady = false;
        peer.reconnect();
        watch(true);
      } else if (!forceRefresh && isSignalingHealthy(peer, signalingReady)) {
        callbacks.ready();
      } else if (typeof peer.disconnect === "function" && typeof peer.reconnect === "function") {
        // Recycle only the signaling WebSocket so active WebRTC data channels remain undisturbed.
        clearTimeout(timeout); timeout = undefined;
        clearReattach();
        signalingReady = false;
        suppressDisconnect = true;
        try { peer.disconnect(); } finally { suppressDisconnect = false; }
        if (closed) return;
        if (peer.destroyed) create(true);
        else if (peer.disconnected) {
          peer.reconnect();
          watch(true);
        } else if (isSignalingHealthy(peer, signalingReady)) {
          callbacks.ready();
        }
      } else if (peer.open) {
        callbacks.ready();
      } else {
        peer.removeAllListeners();
        peer.destroy();
        create(true);
      }
    } catch {
      callbacks.failed({ key: "Unable to reconnect to PeerJS signaling. Check internet access." });
      schedule();
    }
  }
  const unsubscribeVisibility = subscribeActiveVisibility(
    () => {
      if (closed) return;
      const returningFromInactive = wasInactive;
      wasInactive = false;
      if (pendingRetry) {
        attemptReconnect(false);
      } else if (returningFromInactive && (callbacks.refreshOnResume || !isSignalingHealthy(peer, signalingReady))) {
        retryAttempt = 0;
        attemptReconnect(true);
      }
    },
    () => {
      if (closed) return;
      wasInactive = true;
      if (!retry) return;
      clearTimeout(retry);
      retry = undefined;
      pendingRetry = true;
    },
  );
  create();
  return {
    get peer() { return peer; },
    isHealthy: () => !closed && isSignalingHealthy(peer, signalingReady),
    reconnect: (resetBackoff = true, forceRefresh = false) => {
      if (closed) return;
      if (resetBackoff) retryAttempt = 0;
      attemptReconnect(forceRefresh);
    },
    refresh: () => {
      if (closed) return;
      const now = Date.now();
      const healthy = isSignalingHealthy(peer, signalingReady);
      if (!peer.destroyed && !peer.disconnected && now - lastRefreshAt < SIGNALING_REFRESH_THROTTLE && (healthy || timeout !== undefined)) {
        return;
      }
      lastRefreshAt = now;
      retryAttempt = 0;
      attemptReconnect(true);
    },
    close() {
      closed = true;
      unsubscribeVisibility();
      clearTimeout(retry); retry = undefined;
      clearTimeout(timeout); timeout = undefined;
      clearReattach();
      peer.removeAllListeners();
      peer.destroy();
    },
  };
}

export function hostSession(onChange: (view: SessionView) => void): MultiplayerSession {
  const hostId = generateIdentifier();
  const secret = generateIdentifier();
  const room = new HostRoom(secret);
  const localServerSupported = supportsNativeLocalServer();
  let closed = false;
  let signalingError: GameMessage | null = null;
  let onlineInvitationUrl: string | null = null;
  let connectionMode: HostConnectionMode = localServerSupported && isNavigatorOffline() ? "local" : "online";
  let userSelectedMode = false;
  let localServerStatus: LocalServerStatus = localServerSupported ? "starting" : "idle";
  let localServerPort: number | null = null;
  let localAddresses: LocalNetworkAddress[] = [];
  let selectedLocalAddress: string | null = null;
  let localError: GameMessage | null = null;
  let localAddressPollTimer: Timer | undefined;
  let computerTimer: Timer | undefined;
  type HostConnectionEntry = {
    connection: TransportConnection;
    joined: boolean;
    timeout: Timer;
    iceGraceTimeout?: Timer;
    lastSnapshot: RoomSnapshot | null;
    lastFullLog: readonly GameMessage[] | null;
  };
  let view: SessionView = { role: "host", status: "connecting", invitationUrl: null, snapshot: room.snapshot(), error: null, pending: false };
  const connections = new Map<string, HostConnectionEntry>();
  const nativeConnectionMap = new Map<string, string>();
  const openNativeConnections = new Set<string>();
  let publishing = false;
  let publishQueued = false;
  let requestedProfileGameId: string | null = null;
  const requestedProfileConnections = new Set<string>();
  const pendingReplies: { connectionId: string; connection: TransportConnection; result: CommandResult }[] = [];

  const buildLocalInvitation = (): string | null => {
    if (localServerStatus !== "running" || localServerPort === null || !selectedLocalAddress) return null;
    return buildLocalInvitationUrl(`${selectedLocalAddress}:${localServerPort}`, hostId, secret);
  };

  const syncLocalAddressPoll = () => {
    if (!localServerSupported || closed) {
      clearTimeout(localAddressPollTimer);
      localAddressPollTimer = undefined;
      return;
    }
    const shouldPoll = connectionMode === "local" && (localAddresses.length === 0 || !room.game);
    if (!shouldPoll) {
      clearTimeout(localAddressPollTimer);
      localAddressPollTimer = undefined;
      return;
    }
    if (localAddressPollTimer !== undefined) return;
    localAddressPollTimer = setTimeout(() => {
      localAddressPollTimer = undefined;
      if (closed || connectionMode !== "local") return;
      refreshNativeLocalAddresses();
      syncLocalAddressPoll();
    }, LOCAL_ADDRESS_POLL_INTERVAL);
  };

  const emitHostView = () => {
    if (closed) return;
    syncLocalAddressPoll();
    if (!localServerSupported) {
      onChange({
        ...view,
        error: view.error || signalingError,
        signalingDisconnected: Boolean(signalingError),
      });
      return;
    }
    const activeError = connectionMode === "local" ? localError : signalingError;
    const invitationUrl = connectionMode === "local" ? buildLocalInvitation() : onlineInvitationUrl;
    const status: SessionView["status"] = connectionMode === "local"
      ? (localServerStatus === "running" ? "connected" : localServerStatus === "error" ? "disconnected" : "connecting")
      : (onlineInvitationUrl ? "connected" : signalingError ? "disconnected" : "connecting");
    onChange({
      ...view,
      status,
      invitationUrl,
      error: view.error || activeError,
      signalingDisconnected: connectionMode === "online" ? Boolean(signalingError) : false,
      connectionMode,
      localServerSupported: true,
      localServerStatus,
      localServerPort,
      localAddresses,
      selectedLocalAddress,
      localError,
    });
  };

  const sendPeerUpdate = (
    connectionId: string,
    entry: HostConnectionEntry,
    peerSnapshot: RoomSnapshot,
    currentFullLog: readonly GameMessage[] | null,
  ) => {
    const delta = entry.lastSnapshot
      ? buildRoomSnapshotDelta(
          entry.lastSnapshot,
          peerSnapshot,
          entry.lastFullLog ?? undefined,
          currentFullLog ?? undefined,
        )
      : null;
    if (delta !== null) {
      if (isEmptyRoomSnapshotDelta(delta)) {
        return;
      }
      const deltaBytes = encodeWireMessage({ type: "delta", delta });
      const snapshotBytes = encodeWireMessage({ type: "snapshot", snapshot: peerSnapshot });
      const bytesToSend = deltaBytes.byteLength < snapshotBytes.byteLength ? deltaBytes : snapshotBytes;
      entry.lastSnapshot = structuredClone(peerSnapshot);
      entry.lastFullLog = currentFullLog ? [...currentFullLog] : null;
      entry.connection.sendBytes(bytesToSend, () => remove(connectionId));
      return;
    }
    entry.lastSnapshot = structuredClone(peerSnapshot);
    entry.lastFullLog = currentFullLog ? [...currentFullLog] : null;
    send(entry.connection, { type: "snapshot", snapshot: peerSnapshot }, () => remove(connectionId));
  };

  const scheduleComputerTimer = (expectedVersion: number, delay: number) => {
    clearTimeout(computerTimer);
    const timer = setTimeout(() => {
      if (closed || computerTimer !== timer || room.version !== expectedVersion) return;
      computerTimer = undefined;
      try {
        const plan = room.game ? planComputerTurn(room.game) : null;
        if (plan === null) return;
        if (!plan.playerId || !plan.action) {
          scheduleComputerTimer(expectedVersion, Math.max(1, plan.delay));
          return;
        }
        if (!room.performComputer(expectedVersion, plan)) return;
        view = { ...view, error: null };
        publish();
      } catch (error) {
        view = { ...view, error: gameErrorMessage(error, "The computer could not finish its move.") };
        emitHostView();
      }
    }, delay);
    computerTimer = timer;
  };

  const publish = (pendingReply?: { connectionId: string; connection: TransportConnection; result: CommandResult }) => {
    if (closed) return;
    if (pendingReply) pendingReplies.push(pendingReply);
    if (publishing) {
      publishQueued = true;
      return;
    }
    publishing = true;
    try {
      do {
        publishQueued = false;
        clearTimeout(computerTimer);
        computerTimer = undefined;
        const expectedVersion = room.version;
        const computerDelay = room.game ? getComputerTurnScheduleDelay(room.game) : null;
        if (computerDelay !== null) {
          scheduleComputerTimer(expectedVersion, computerDelay);
        }
        const joinedIds: string[] = [];
        for (const [connectionId, entry] of connections) {
          if (entry.joined) joinedIds.push(connectionId);
        }
        const { host, peers } = room.createBroadcastSnapshots(joinedIds, { clonePeers: false });
        const currentFullLog = room.game ? room.game.log : null;
        view = { ...view, snapshot: host };
        // Flush peer snapshots/deltas and command acknowledgements before triggering the shared-board React render.
        for (const connectionId of joinedIds) {
          const entry = connections.get(connectionId);
          const peerSnapshot = peers.get(connectionId);
          if (!entry?.joined || !peerSnapshot) continue;
          sendPeerUpdate(connectionId, entry, peerSnapshot, currentFullLog);
        }
        for (const reply of pendingReplies.splice(0)) {
          if (connections.get(reply.connectionId)?.connection === reply.connection) {
            send(reply.connection, reply.result, () => remove(reply.connectionId));
          }
        }
        emitHostView();
        // Ask phones without reported stats once per (gameId, connectionId) after the game finishes.
        const finishedGameId = host.game?.phase.type === "finished" ? host.game.gameId : null;
        if (finishedGameId) {
          if (requestedProfileGameId !== finishedGameId) {
            requestedProfileGameId = finishedGameId;
            requestedProfileConnections.clear();
          }
          for (const connectionId of room.profileRequestConnectionIds()) {
            if (requestedProfileConnections.has(connectionId)) continue;
            const entry = connections.get(connectionId);
            if (!entry?.joined) continue;
            requestedProfileConnections.add(connectionId);
            send(entry.connection, { type: "request-profile" }, () => remove(connectionId));
          }
        } else if (requestedProfileGameId !== null) {
          requestedProfileGameId = null;
          requestedProfileConnections.clear();
        }
      } while (!closed && publishQueued);
    } finally {
      publishing = false;
    }
  };

  function remove(connectionId: string) {
    const entry = connections.get(connectionId);
    if (!entry) return;
    const hadJoined = entry.joined;
    const transportKind = entry.connection.transport;
    connections.delete(connectionId);
    requestedProfileConnections.delete(connectionId);
    clearTimeout(entry.timeout);
    clearTimeout(entry.iceGraceTimeout);
    entry.connection.close();
    const previousVersion = room.version;
    room.disconnect(connectionId);
    if (!closed && (hadJoined || room.version !== previousVersion)) {
      publish();
    }
    if (!closed && hadJoined && transportKind === "webrtc" && (signalingError !== null || !link.isHealthy())) {
      link.reconnect(true, false);
    }
  }

  function deny(connectionId: string, error: GameMessage) {
    const entry = connections.get(connectionId);
    if (!entry) return;
    entry.joined = false;
    entry.lastSnapshot = null;
    entry.lastFullLog = null;
    room.disconnect(connectionId);
    send(entry.connection, { type: "error", error, terminal: true }, () => remove(connectionId));
    clearTimeout(entry.timeout);
    clearTimeout(entry.iceGraceTimeout);
    entry.iceGraceTimeout = undefined;
    // Give the reliable channel time to deliver the explanation before closing it.
    entry.timeout = setTimeout(() => remove(connectionId), 250);
  }

  function registerConnection(transportConnection: TransportConnection): string | null {
    if (closed || connections.size >= MAXIMUM_HOST_CONNECTIONS) {
      transportConnection.close();
      return null;
    }
    const connectionId = generateIdentifier();
    const entry: HostConnectionEntry = {
      connection: transportConnection,
      joined: false,
      timeout: setTimeout(() => remove(connectionId), CONNECTION_TIMEOUT),
      lastSnapshot: null,
      lastFullLog: null,
    };
    connections.set(connectionId, entry);
    return connectionId;
  }

  function handleConnectionMessage(connectionId: string, rawValue: unknown) {
    const entry = connections.get(connectionId);
    if (closed || !entry) return;
    try {
      const message = decodeClientWireMessage(rawValue);
      if (message.type === "join") {
        if (entry.joined) throw new GameError("This connection has already joined.");
        const joined = room.join(connectionId, message);
        clearTimeout(entry.timeout);
        entry.joined = true;
        if (joined.revokedConnectionId) deny(joined.revokedConnectionId, { key: "This seat reconnected on another connection. This old connection is no longer authorized." });
        if (joined.credential) send(entry.connection, { type: "admitted", credential: joined.credential }, () => remove(connectionId));
        publish();
      } else if (message.type === "profile-stats") {
        if (!entry.joined) throw new GameError("Join this room before sending commands.");
        room.submitProfile(connectionId, message.stats);
        publish();
      } else if (message.type === "resync") {
        if (!entry.joined) throw new GameError("Join this room before sending commands.");
        entry.lastSnapshot = null;
        entry.lastFullLog = null;
        const peerSnapshot = room.snapshot(connectionId);
        entry.lastSnapshot = peerSnapshot;
        entry.lastFullLog = room.game ? [...room.game.log] : null;
        send(entry.connection, { type: "snapshot", snapshot: peerSnapshot }, () => remove(connectionId));
      } else {
        if (!entry.joined) throw new GameError("Join this room before sending commands.");
        const result = room.command(connectionId, message);
        publish({ connectionId, connection: entry.connection, result });
      }
    } catch (error) {
      const message = gameErrorMessage(error, "Invalid network message.");
      if (!entry.joined) deny(connectionId, message);
      else send(entry.connection, { type: "error", error: message, terminal: false }, () => remove(connectionId));
    }
  }

  const startLocalServer = () => {
    if (!localServerSupported || closed) return;
    localServerStatus = "starting";
    localError = null;
    if (!startNativeLocalServer(DEFAULT_LOCAL_SERVER_PORT)) {
      localServerStatus = "error";
      localError = { key: "Could not start the local hotspot server." };
    }
  };

  const unsubscribeNativeEvents = localServerSupported
    ? subscribeNativeEvents(event => {
      if (closed) return;
      switch (event.type) {
        case "localServerStarted":
          localServerStatus = "running";
          localServerPort = event.port;
          localAddresses = event.addresses;
          selectedLocalAddress = pickLocalAddress(event.addresses, selectedLocalAddress);
          localError = null;
          emitHostView();
          break;
        case "localServerAddresses":
          localAddresses = event.addresses;
          selectedLocalAddress = pickLocalAddress(event.addresses, selectedLocalAddress);
          emitHostView();
          break;
        case "localServerError":
          localServerStatus = "error";
          localError = { key: "Could not start the local hotspot server." };
          emitHostView();
          break;
        case "localServerStopped":
          if (localServerStatus === "running") {
            localServerStatus = "error";
            localError = { key: "Local hotspot server stopped unexpectedly." };
            emitHostView();
          }
          break;
        case "localServerClientOpen": {
          openNativeConnections.add(event.connectionId);
          const transportConnection: TransportConnection = {
            get open() {
              return openNativeConnections.has(event.connectionId);
            },
            transport: "local",
            sendBytes: (bytes, failed) => {
              if (!openNativeConnections.has(event.connectionId)) return failed();
              try {
                if (!sendNativeLocalServerMessage(event.connectionId, TEXT_DECODER.decode(bytes))) failed();
              } catch {
                failed();
              }
            },
            close: () => {
              if (openNativeConnections.delete(event.connectionId)) {
                nativeConnectionMap.delete(event.connectionId);
                closeNativeLocalServerClient(event.connectionId);
              }
            },
          };
          const connectionId = registerConnection(transportConnection);
          if (connectionId) {
            nativeConnectionMap.set(event.connectionId, connectionId);
          }
          break;
        }
        case "localServerClientMessage": {
          const connectionId = nativeConnectionMap.get(event.connectionId);
          if (!connectionId) break;
          handleConnectionMessage(connectionId, TEXT_ENCODER.encode(event.payload));
          break;
        }
        case "localServerClientClose": {
          openNativeConnections.delete(event.connectionId);
          const connectionId = nativeConnectionMap.get(event.connectionId);
          nativeConnectionMap.delete(event.connectionId);
          if (connectionId) remove(connectionId);
          break;
        }
        default:
          break;
      }
    })
    : undefined;

  if (localServerSupported) {
    startLocalServer();
  }

  const link = signaling(hostId, {
    refreshOnResume: true,
    ready: () => {
      signalingError = null;
      onlineInvitationUrl = `${location.origin}${location.pathname}?multiplayer=1#host=${hostId}&secret=${secret}`;
      view = { ...view, status: "connected", error: null, invitationUrl: onlineInvitationUrl };
      emitHostView();
    },
    failed: error => {
      signalingError = error;
      if (localServerSupported && !userSelectedMode && connectionMode === "online" && !onlineInvitationUrl && localServerStatus !== "error") {
        connectionMode = "local";
      }
      view = { ...view, status: onlineInvitationUrl ? "connected" : "disconnected" };
      emitHostView();
    },
    connection: connection => {
      if (closed || connections.size >= MAXIMUM_HOST_CONNECTIONS || connection.serialization !== "raw") {
        connection.close();
        return;
      }
      const connectionId = registerConnection(wrapPeerDataConnection(connection));
      if (!connectionId) return;
      const entry = connections.get(connectionId)!;
      connection.on("close", () => remove(connectionId));
      connection.on("error", () => remove(connectionId));
      connection.on("iceStateChanged", state => {
        if (state === "failed" || state === "closed") {
          clearTimeout(entry.iceGraceTimeout);
          entry.iceGraceTimeout = undefined;
          remove(connectionId);
        } else if (state === "disconnected") {
          if (entry.iceGraceTimeout === undefined) {
            entry.iceGraceTimeout = setTimeout(() => {
              entry.iceGraceTimeout = undefined;
              if (!closed && connections.get(connectionId) === entry) {
                remove(connectionId);
              }
            }, ICE_DISCONNECT_GRACE);
          }
        } else if (state === "connected" || state === "completed" || state === "checking") {
          clearTimeout(entry.iceGraceTimeout);
          entry.iceGraceTimeout = undefined;
        }
      });
      connection.on("data", value => handleConnectionMessage(connectionId, value));
    },
  });

  function perform(operation: () => void, options?: { broadcastPeers?: boolean }) {
    if (closed) return;
    const previousVersion = room.version;
    try { operation(); view = { ...view, error: null }; }
    catch (error) {
      view = { ...view, error: gameErrorMessage(error) };
      emitHostView();
      return;
    }
    if (room.version !== previousVersion) {
      if (options?.broadcastPeers === false) {
        view = { ...view, snapshot: room.snapshot() };
        emitHostView();
      } else {
        publish();
      }
    } else emitHostView();
  }

  emitHostView();
  return {
    setVariant: variant => perform(() => room.setVariant(variant)),
    setVictoryPointsToWin: points => perform(() => room.setVictoryPointsToWin(points)),
    setBoardTheme: theme => perform(() => room.setBoardTheme(theme)),
    setCustomMapConfig: config => perform(() => room.setCustomMapConfig(config)),
    shuffleBoard: () => perform(() => room.shuffleBoard(), { broadcastPeers: false }),
    useMapSeed: seed => perform(() => room.useMapSeed(seed), { broadcastPeers: false }),
    startGame: () => perform(() => {
      const waiting = room.snapshot().pendingPlayers ?? [];
      room.start();
      for (const pending of waiting) deny(pending.connectionId, { key: "The game started before you were admitted." });
    }),
    endGame: () => perform(() => room.endGame()),
    resetGame: () => perform(() => room.resetGame()),
    admit: connectionId => perform(() => {
      const entry = connections.get(connectionId);
      if (!entry?.joined || !entry.connection.open) throw new GameError("That exact join request is no longer connected.");
      const credential = room.admit(connectionId);
      send(entry.connection, { type: "admitted", credential }, () => remove(connectionId));
    }),
    reject: connectionId => perform(() => { room.reject(connectionId); deny(connectionId, { key: "The host declined your join request." }); }),
    addComputer: language => perform(() => room.addComputer(language)),
    removePlayer: playerId => perform(() => {
      const connectionId = room.removePlayer(playerId);
      if (connectionId) deny(connectionId, { key: "The host removed you from the lobby. Use Reconnect to request a new seat." });
    }),
    renameComputer: (playerId, name) => perform(() => room.renameComputer(playerId, name)),
    perform: (action, expectedVersion) => perform(() => room.performBoard(action, expectedVersion)),
    selectBuild: (piece, expectedVersion) => perform(() => room.selectBuild(piece, undefined, expectedVersion)),
    reconnect: () => {
      if (closed) return;
      if (localServerSupported && connectionMode === "local") {
        if (localServerStatus === "error" || localServerStatus === "idle") startLocalServer();
        else refreshNativeLocalAddresses();
        emitHostView();
        return;
      }
      link.reconnect(true, true);
    },
    ...(localServerSupported ? {
      setConnectionMode: (mode: HostConnectionMode) => {
        if (closed || connectionMode === mode) return;
        userSelectedMode = true;
        connectionMode = mode;
        if (mode === "local") {
          if (localServerStatus === "error" || localServerStatus === "idle") startLocalServer();
          else refreshNativeLocalAddresses();
        } else if (!link.isHealthy()) {
          link.reconnect(true, true);
        }
        emitHostView();
      },
      selectLocalAddress: (address: string) => {
        if (closed || !localAddresses.some(entry => entry.address === address)) return;
        selectedLocalAddress = address;
        emitHostView();
      },
      refreshLocalNetwork: () => {
        if (closed) return;
        if (localServerStatus === "error" || localServerStatus === "idle") startLocalServer();
        else refreshNativeLocalAddresses();
        emitHostView();
      },
    } : {}),
    refreshSignaling: () => {
      if (closed) return;
      if (localServerSupported && connectionMode === "local") {
        if (localServerStatus === "error" || localServerStatus === "idle") startLocalServer();
        else refreshNativeLocalAddresses();
        return;
      }
      link.refresh();
    },
    announceClose: () => {
      if (closed) return;
      for (const entry of connections.values()) {
        if (entry.connection.open) {
          send(entry.connection, { type: "error", error: { key: "The host closed this room." }, terminal: true }, () => {});
        }
      }
    },
    close: () => {
      if (closed) return;
      closed = true;
      clearTimeout(computerTimer);
      clearTimeout(localAddressPollTimer);
      localAddressPollTimer = undefined;
      unsubscribeNativeEvents?.();
      for (const connectionId of [...connections.keys()]) remove(connectionId);
      openNativeConnections.clear();
      nativeConnectionMap.clear();
      if (localServerSupported) stopNativeLocalServer();
      link.close();
      view = { ...view, status: "closed", pending: false, snapshot: null, invitationUrl: null };
      onChange(view);
    },
  };
}

type LocalGuestTransport = TransportConnection & {
  connect: () => void;
};

function createLocalGuestTransport(
  endpoint: string,
  callbacks: {
    onOpen: () => void;
    onData: (rawValue: unknown) => void;
    onFailure: () => void;
  },
): LocalGuestTransport {
  const parsed = parsePrivateIpv4Endpoint(endpoint);
  if (!parsed) {
    return {
      open: false,
      transport: "local",
      sendBytes: (_bytes, failed) => failed(),
      connect: () => callbacks.onFailure(),
      close: () => {},
    };
  }
  if (supportsNativeLocalServer()) {
    const clientId = generateIdentifier();
    let isOpen = false;
    let disposed = false;
    const unsubscribe = subscribeNativeEvents(event => {
      if (disposed || !("clientId" in event) || event.clientId !== clientId) return;
      switch (event.type) {
        case "localClientOpen":
          isOpen = true;
          callbacks.onOpen();
          break;
        case "localClientMessage":
          callbacks.onData(TEXT_ENCODER.encode(event.payload));
          break;
        case "localClientError":
        case "localClientClose":
          isOpen = false;
          disposed = true;
          unsubscribe();
          callbacks.onFailure();
          break;
      }
    });
    return {
      get open() {
        return isOpen && !disposed;
      },
      transport: "local",
      sendBytes: (bytes, failed) => {
        if (!isOpen || disposed) return failed();
        try {
          if (!sendNativeLocalClientMessage(clientId, TEXT_DECODER.decode(bytes))) failed();
        } catch {
          failed();
        }
      },
      connect: () => {
        if (!connectNativeLocalClient(clientId, parsed.host, parsed.port)) {
          disposed = true;
          unsubscribe();
          callbacks.onFailure();
        }
      },
      close: () => {
        if (disposed) return;
        disposed = true;
        isOpen = false;
        unsubscribe();
        disconnectNativeLocalClient(clientId);
      },
    };
  }

  let socket: WebSocket | null = null;
  let disposed = false;
  return {
    get open() {
      return !disposed && socket !== null && socket.readyState === WebSocket.OPEN;
    },
    transport: "local",
    sendBytes: (bytes, failed) => {
      if (disposed || !socket || socket.readyState !== WebSocket.OPEN) return failed();
      try {
        socket.send(TEXT_DECODER.decode(bytes));
      } catch {
        failed();
      }
    },
    connect: () => {
      try {
        const created = new WebSocket(`ws://${parsed.endpoint}/ws`);
        created.binaryType = "arraybuffer";
        socket = created;
        created.addEventListener("open", () => {
          if (disposed || socket !== created) return;
          callbacks.onOpen();
        });
        created.addEventListener("message", event => {
          if (disposed || socket !== created) return;
          if (typeof event.data === "string") {
            callbacks.onData(TEXT_ENCODER.encode(event.data));
          } else {
            callbacks.onData(event.data);
          }
        });
        created.addEventListener("error", () => {
          if (disposed || socket !== created) return;
          callbacks.onFailure();
        });
        created.addEventListener("close", () => {
          if (disposed || socket !== created) return;
          callbacks.onFailure();
        });
      } catch {
        callbacks.onFailure();
      }
    },
    close: () => {
      disposed = true;
      const previous = socket;
      socket = null;
      if (previous && (previous.readyState === WebSocket.OPEN || previous.readyState === WebSocket.CONNECTING)) {
        previous.close();
      }
    },
  };
}

function createGuestSessionCore(options: {
  invitation: Invitation;
  name: string;
  userId: string | null;
  onChange: (view: SessionView) => void;
  isLocal: boolean;
}) {
  const { invitation, name, userId, onChange, isLocal } = options;
  const storageKey = `catania:multiplayer:${invitation.hostId}`;
  let credential: string | null = null;
  let storageError: GameMessage | null = null;
  let signalingError: GameMessage | null = null;
  try { credential = sessionStorage.getItem(storageKey); }
  catch { storageError = { key: "Session storage is blocked. Refreshing this page will lose your seat credential." }; }
  let closed = false;
  let stopped = false;
  let connection: TransportConnection | null = null;
  let retry: Timer | undefined;
  let timeout: Timer | undefined;
  let iceGraceTimeout: Timer | undefined;
  let syncProbeTimeout: Timer | undefined;
  let retryAttempt = 0;
  let pendingRetry = false;
  let requestId: string | null = null;
  let resyncRequestedVersion: number | null = null;
  let scheduleReconnect: (() => void) | null = null;
  let view: SessionView = {
    role: "player",
    status: "connecting",
    invitationUrl: null,
    snapshot: null,
    error: null,
    pending: false,
    ...(isLocal ? { transport: "local" as const } : {}),
  };

  function publish() {
    onChange({ ...view, error: view.error || signalingError || storageError });
  }
  function clearIceGrace() {
    if (iceGraceTimeout !== undefined) {
      clearTimeout(iceGraceTimeout);
      iceGraceTimeout = undefined;
    }
  }
  function clearSyncProbe() {
    if (syncProbeTimeout !== undefined) {
      clearTimeout(syncProbeTimeout);
      syncProbeTimeout = undefined;
    }
  }
  function scheduleRetry() {
    if (closed || stopped || retry || !scheduleReconnect) return;
    if (isLocal ? isPageHidden() : isPageOfflineOrHidden()) {
      pendingRetry = true;
      return;
    }
    pendingRetry = false;
    const delay = nextRetryDelay(retryAttempt++);
    retry = setTimeout(() => { retry = undefined; scheduleReconnect?.(); }, delay);
  }
  function clearPending() {
    requestId = null;
    clearTimeout(timeout); timeout = undefined;
    view = { ...view, pending: false };
  }
  function disconnect(error: GameMessage, retryConnection = true) {
    if (closed) return;
    clearIceGrace();
    clearSyncProbe();
    resyncRequestedVersion = null;
    const previous = connection;
    connection = null;
    previous?.close();
    clearPending();
    view = { ...view, status: "disconnected", error };
    publish();
    if (retryConnection) scheduleRetry();
  }
  function probeConnection() {
    const activeConnection = connection;
    if (closed || stopped || !activeConnection?.open || !view.snapshot || requestId || syncProbeTimeout !== undefined) return;
    const handleProbeFailure = () => {
      if (closed || connection !== activeConnection) return;
      disconnect({ key: "Connection to the host was lost. Keep both pages open. Reconnecting automatically." });
    };
    syncProbeTimeout = setTimeout(() => {
      syncProbeTimeout = undefined;
      handleProbeFailure();
    }, SYNC_PROBE_TIMEOUT);
    send(activeConnection, { type: "resync" }, handleProbeFailure);
  }
  function handleServerMessage(
    current: TransportConnection,
    value: unknown,
    failed: () => void,
  ) {
    if (closed || connection !== current) return;
    let message: ServerMessage;
    try { message = decodeServerWireMessage(value); }
    catch { stopped = true; disconnect({ key: "The host sent an invalid network message. Reconnect only to a trusted host." }, false); return; }
    clearSyncProbe();
    switch (message.type) {
      case "admitted":
        credential = message.credential;
        try { sessionStorage.setItem(storageKey, credential); }
        catch { storageError = { key: "Session storage is blocked. Refreshing this page will lose your seat credential." }; }
        publish();
        break;
      case "request-profile": {
        // Record this finished game into the selected profile, then share the totals with the shared board.
        const snapshot = view.snapshot;
        const game = snapshot?.game ?? null;
        const finished = game?.phase.type === "finished" ? game : null;
        const own = snapshot?.playerId && finished ? finished.players.find(player => player.id === snapshot.playerId) : undefined;
        if (!finished || !own) break;
        if (!snapshot?.mapSeed) {
          view = { ...view, error: { key: "The host did not provide a map code for this game." } };
          publish();
          break;
        }
        try {
          const profile = recordGameResultForActive({
            gameId: finished.gameId,
            mapCode: snapshot.mapSeed,
            variant: finished.variant,
            ...(finished.variant === "custom-world" && isCustomMapConfig(snapshot.customMapConfig) ? { customMapConfig: snapshot.customMapConfig } : {}),
            won: finished.winnerId === own.id,
            points: own.score,
            turnCount: finished.turnNumber,
          });
          if (profile) send(current, { type: "profile-stats", stats: profileStats(profile) }, failed);
        } catch (error) {
          view = { ...view, error: gameErrorMessage(error, "Your game history could not be saved on this device.") };
          publish();
        }
        break;
      }
      case "snapshot":
        if (view.snapshot && message.snapshot.version < view.snapshot.version) return;
        resyncRequestedVersion = null;
        retryAttempt = 0;
        pendingRetry = false;
        if (message.snapshot.game?.gameId !== view.snapshot?.game?.gameId) clearPending();
        if (!requestId) { clearTimeout(timeout); timeout = undefined; }
        view = { ...view, status: "connected", snapshot: message.snapshot, error: null };
        publish();
        break;
      case "delta": {
        const currentSnapshot = view.snapshot;
        if (currentSnapshot && message.delta.version <= currentSnapshot.version) return;
        if (!currentSnapshot || message.delta.baseVersion !== currentSnapshot.version) {
          if (resyncRequestedVersion !== message.delta.version) {
            resyncRequestedVersion = message.delta.version;
            send(current, { type: "resync" }, failed);
          }
          return;
        }
        const nextSnapshot = applyRoomSnapshotDelta(currentSnapshot, message.delta);
        if (!nextSnapshot || !validatePhoneSnapshot(nextSnapshot)) {
          stopped = true;
          disconnect({ key: "The host sent an invalid network message. Reconnect only to a trusted host." }, false);
          return;
        }
        resyncRequestedVersion = null;
        retryAttempt = 0;
        pendingRetry = false;
        if (!requestId) { clearTimeout(timeout); timeout = undefined; }
        view = { ...view, status: "connected", snapshot: nextSnapshot, error: null };
        publish();
        break;
      }
      case "result":
        if (message.requestId !== requestId) return;
        clearPending();
        view = { ...view, error: message.error };
        publish();
        break;
      case "error":
        clearPending();
        view = { ...view, error: message.error };
        if (message.terminal) {
          credential = null;
          try { sessionStorage.removeItem(storageKey); }
          catch { storageError = { key: "Session storage is blocked. The old seat credential could not be cleared." }; }
          stopped = true;
          clearIceGrace();
          clearTimeout(retry); retry = undefined;
          if (message.error.key === "The host closed this room.") {
            const previous = connection;
            connection = null;
            previous?.close();
            clearPending();
            view = { ...view, status: "closed", error: message.error };
            publish();
          } else {
            view = { ...view, snapshot: null };
            disconnect(message.error, false);
          }
        }
        else publish();
        break;
    }
  }
  function command(intent: { type: "action"; action: GameAction; trade?: TradeIdentity } | { type: "select-build"; piece: BuildMode }, expectedVersion?: number) {
    if (closed) return;
    if (!connection?.open || view.status !== "connected" || !view.snapshot?.playerId) {
      view = { ...view, error: { key: "Wait until the host admits your connected phone." } }; publish(); return;
    }
    if (requestId) return;
    requestId = generateIdentifier();
    let message: Command;
    try { message = parseClientMessage({ ...intent, requestId, version: expectedVersion ?? view.snapshot.version }) as Command; }
    catch (error) { clearPending(); view = { ...view, error: gameErrorMessage(error, "Invalid action.") }; publish(); return; }
    view = { ...view, pending: true, error: null };
    publish();
    timeout = setTimeout(() => disconnect({ key: "The host did not confirm the command. Reconnecting to obtain the authoritative state; the command will not be replayed." }), CONNECTION_TIMEOUT);
    send(connection, message, () => disconnect({ key: "The command could not reach the host. Reconnecting automatically." }));
  }

  return {
    get closed() { return closed; },
    get stopped() { return stopped; },
    set stopped(value: boolean) { stopped = value; },
    get connection() { return connection; },
    set connection(value: TransportConnection | null) { connection = value; },
    get retry() { return retry; },
    get pendingRetry() { return pendingRetry; },
    set pendingRetry(value: boolean) { pendingRetry = value; },
    set retryAttempt(value: number) { retryAttempt = value; },
    set signalingError(value: GameMessage | null) { signalingError = value; },
    set timeout(value: Timer | undefined) { timeout = value; },
    get timeout() { return timeout; },
    set iceGraceTimeout(value: Timer | undefined) { iceGraceTimeout = value; },
    get iceGraceTimeout() { return iceGraceTimeout; },
    get view() { return view; },
    set view(value: SessionView) { view = value; },
    setScheduleReconnect(handler: () => void) { scheduleReconnect = handler; },
    clearRetry() { clearTimeout(retry); retry = undefined; },
    clearIceGrace,
    clearSyncProbe,
    publish,
    disconnect,
    probeConnection,
    handleServerMessage,
    sendJoin(current: TransportConnection, failed: () => void) {
      // Secrets and credentials travel only over the encrypted/local channel, never signaling metadata.
      send(current, { type: "join", secret: invitation.secret, name, ...(credential ? { credential } : {}), ...(userId ? { userId } : {}) }, failed);
    },
    buildSession(onReconnect: () => void, onClose: () => void): MultiplayerSession {
      const hostOnly = () => { if (!closed) { view = { ...view, error: { key: "Only the shared host can manage the lobby or start the game." } }; publish(); } };
      return {
        setVariant: hostOnly, setVictoryPointsToWin: hostOnly, setBoardTheme: hostOnly, setCustomMapConfig: hostOnly, startGame: hostOnly, resetGame: hostOnly, shuffleBoard: hostOnly, useMapSeed: hostOnly, admit: hostOnly, reject: hostOnly, addComputer: hostOnly, removePlayer: hostOnly, renameComputer: hostOnly, endGame: hostOnly,
        perform: (action, expectedVersion, trade) => command({ type: "action", action, ...(trade ? { trade } : {}) }, expectedVersion),
        selectBuild: (piece, expectedVersion) => command({ type: "select-build", piece }, expectedVersion),
        reconnect: () => {
          if (closed) return;
          stopped = false;
          retryAttempt = 0;
          pendingRetry = false;
          clearIceGrace();
          clearSyncProbe();
          clearTimeout(retry); retry = undefined;
          onReconnect();
        },
        close: () => {
          if (closed) return;
          closed = true;
          clearIceGrace();
          clearSyncProbe();
          clearTimeout(retry); retry = undefined;
          clearPending();
          connection?.close();
          connection = null;
          onClose();
          signalingError = null;
          view = { ...view, status: "closed", snapshot: null, error: null, pending: false };
          publish();
        },
      };
    },
  };
}

function joinLocalSession(
  invitation: Invitation,
  name: string,
  onChange: (view: SessionView) => void,
  userId: string | null,
): MultiplayerSession {
  const core = createGuestSessionCore({ invitation, name, userId, onChange, isLocal: true });
  const endpoint = invitation.localServer!;
  const parsed = parsePrivateIpv4Endpoint(endpoint);
  if (!parsed) {
    core.stopped = true;
    core.disconnect({ key: "Local hotspot invitation is invalid." }, false);
    return core.buildSession(() => {}, () => {});
  }
  if (typeof location !== "undefined" && location.protocol === "https:" && !supportsNativeLocalServer()) {
    core.stopped = true;
    core.disconnect({ key: "Open the host's http:// invitation link in your browser or scan it in the Catania app to join a local hotspot game." }, false);
    return core.buildSession(() => {}, () => {});
  }

  let guestWasInactive = isPageHidden();
  function connect() {
    if (core.closed || core.stopped || core.connection) return;
    core.clearRetry();
    core.pendingRetry = false;
    core.clearIceGrace();
    core.clearSyncProbe();
    core.view = { ...core.view, status: "connecting", error: null };
    core.publish();
    let current: LocalGuestTransport;
    const failed = () => {
      if (core.connection !== current) return;
      core.disconnect({ key: "Unable to connect to the local hotspot host. Make sure both devices are on the same hotspot or Wi-Fi network." });
    };
    current = createLocalGuestTransport(endpoint, {
      onOpen: () => {
        if (core.closed || core.connection !== current) return;
        core.sendJoin(current, failed);
      },
      onData: value => core.handleServerMessage(current, value, failed),
      onFailure: failed,
    });
    core.connection = current;
    core.timeout = setTimeout(failed, CONNECTION_TIMEOUT);
    current.connect();
  }

  core.setScheduleReconnect(connect);
  const unsubscribeVisibility = subscribeActiveVisibility(
    () => {
      if (core.closed) return;
      const returningFromInactive = guestWasInactive;
      guestWasInactive = false;
      if (core.stopped) return;
      if (core.connection?.open) {
        if (returningFromInactive) core.probeConnection();
        return;
      }
      if (core.pendingRetry) {
        core.pendingRetry = false;
        connect();
      } else if (returningFromInactive && !core.retry) {
        connect();
      }
    },
    () => {
      if (core.closed) return;
      guestWasInactive = true;
      core.clearSyncProbe();
      if (!core.retry) return;
      core.clearRetry();
      core.pendingRetry = true;
    },
    true,
  );

  core.publish();
  connect();
  return core.buildSession(
    () => {
      if (!core.connection?.open) {
        core.disconnect({ key: "Reconnecting to the host." }, false);
      }
      connect();
    },
    () => {
      unsubscribeVisibility();
    },
  );
}

export function joinSession(invitation: Invitation, name: string, onChange: (view: SessionView) => void, userId: string | null = null): MultiplayerSession {
  if (invitation.localServer) {
    return joinLocalSession(invitation, name, onChange, userId);
  }
  const core = createGuestSessionCore({ invitation, name, userId, onChange, isLocal: false });
  let guestWasInactive = isPageOfflineOrHidden();
  let link: ReturnType<typeof signaling>;

  function connect() {
    if (core.closed || core.stopped || core.connection) return;
    if (link.peer.destroyed || link.peer.disconnected) {
      link.reconnect(false);
      return;
    }
    core.clearRetry();
    core.pendingRetry = false;
    core.clearIceGrace();
    core.clearSyncProbe();
    core.view = { ...core.view, status: "connecting", error: null };
    core.publish();
    const current = link.peer.connect(invitation.hostId, { reliable: true, serialization: "raw" });
    if (!current) {
      core.disconnect({ key: "PeerJS signaling disconnected. Existing local connections may continue; reconnecting automatically." });
      return;
    }
    const wrapped = wrapPeerDataConnection(current);
    core.connection = wrapped;
    const failed = (reason:
      | "Connection to the host was lost. Keep both pages open."
      | "Timed out waiting for the host's connection answer. Keep the host page open and use its latest invitation."
      | "Connected to the host, but timed out waiting for the initial game state. Keep the host page active."
      | "The host answered, but the direct WebRTC connection timed out. Check device firewalls, VPNs, and router device isolation. No relay fallback is configured."
      | "The direct WebRTC connection failed or was interrupted. Check device firewalls, VPNs, and router device isolation. No relay fallback is configured."
      = "Connection to the host was lost. Keep both pages open.") => {
      if (core.connection !== wrapped) return;
      core.clearIceGrace();
      const peerConnection = current.peerConnection;
      core.disconnect(peerConnection ? {
        key: `${reason} Connection details: ICE {iceState}; gathering {gatheringState}. Reconnecting automatically.`,
        parameters: { iceState: peerConnection.iceConnectionState, gatheringState: peerConnection.iceGatheringState },
      } : { key: `${reason} Reconnecting automatically.` });
    };
    core.timeout = setTimeout(() => {
      let message: Parameters<typeof failed>[0] = "Timed out waiting for the host's connection answer. Keep the host page open and use its latest invitation.";
      if (current.open) message = "Connected to the host, but timed out waiting for the initial game state. Keep the host page active.";
      else if (current.peerConnection?.remoteDescription) message = "The host answered, but the direct WebRTC connection timed out. Check device firewalls, VPNs, and router device isolation. No relay fallback is configured.";
      failed(message);
    }, CONNECTION_TIMEOUT);
    current.on("close", () => failed());
    current.on("error", () => failed());
    current.on("iceStateChanged", state => {
      if (core.connection !== wrapped) return;
      if (state === "failed" || state === "closed") {
        failed("The direct WebRTC connection failed or was interrupted. Check device firewalls, VPNs, and router device isolation. No relay fallback is configured.");
      } else if (state === "disconnected") {
        if (core.iceGraceTimeout === undefined) {
          core.iceGraceTimeout = setTimeout(() => {
            core.iceGraceTimeout = undefined;
            if (!core.closed && core.connection === wrapped) {
              failed("The direct WebRTC connection failed or was interrupted. Check device firewalls, VPNs, and router device isolation. No relay fallback is configured.");
            }
          }, ICE_DISCONNECT_GRACE);
        }
      } else if (state === "connected" || state === "completed" || state === "checking") {
        core.clearIceGrace();
      }
    });
    current.on("open", () => {
      core.sendJoin(wrapped, failed);
    });
    current.on("data", value => core.handleServerMessage(wrapped, value, failed));
  }

  link = signaling(generateIdentifier(), {
    ready: () => {
      core.signalingError = null;
      if (core.connection?.open) { core.view = { ...core.view, error: null }; core.publish(); }
      else connect();
    },
    failed: error => {
      core.signalingError = error;
      if (core.connection?.open) core.publish();
      else core.disconnect(error, link.isHealthy());
    },
    connection: incoming => incoming.close(),
  });
  core.setScheduleReconnect(() => link.reconnect(false));

  const unsubscribeGuestVisibility = subscribeActiveVisibility(
    () => {
      if (core.closed) return;
      const returningFromInactive = guestWasInactive;
      guestWasInactive = false;
      if (core.stopped) return;
      if (core.connection?.open) {
        if (returningFromInactive) core.probeConnection();
        return;
      }
      if (core.pendingRetry) {
        core.pendingRetry = false;
        link.reconnect(false, !link.isHealthy());
      } else if (returningFromInactive && !core.retry) {
        link.reconnect(false, !link.isHealthy());
      }
    },
    () => {
      if (core.closed) return;
      guestWasInactive = true;
      core.clearSyncProbe();
      if (!core.retry) return;
      core.clearRetry();
      core.pendingRetry = true;
    },
  );

  core.publish();
  return core.buildSession(
    () => {
      if (!core.connection?.open) core.disconnect({ key: "Reconnecting to the host." }, false);
      link.reconnect(true, !link.isHealthy());
    },
    () => {
      unsubscribeGuestVisibility();
      link.close();
    },
  );
}
