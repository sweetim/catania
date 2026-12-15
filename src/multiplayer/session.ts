import Peer from "peerjs";
import type { DataConnection } from "peerjs";
import type { GameAction } from "../game/types";
import { isCustomMapConfig } from "../game/types";
import { getComputerTurnScheduleDelay, planComputerTurn } from "../game/computer";
import { GameError, gameErrorMessage } from "../game/messages";
import type { GameMessage } from "../game/messages";
import { profileStats, recordGameResultForActive } from "../profile";
import {
  applyRoomSnapshotDelta,
  buildRoomSnapshotDelta,
  isEmptyRoomSnapshotDelta,
} from "./delta";
import {
  decodeClientWireMessage,
  decodeServerWireMessage,
  encodeWireMessage,
  parseClientMessage,
  validatePhoneSnapshot,
} from "./protocol";
import type { ClientMessage, Command, CommandResult, ServerMessage, TradeIdentity } from "./protocol";
import { HostRoom } from "./state";
import type { BuildMode, Invitation, MultiplayerSession, RoomSnapshot, SessionView } from "./types";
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

function isPageOfflineOrHidden(): boolean {
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
  return offline || hidden;
}

function subscribeActiveVisibility(onActive: () => void, onPause: () => void): () => void {
  const handleChange = () => {
    if (isPageOfflineOrHidden()) onPause();
    else onActive();
  };
  const targetWindow = typeof window !== "undefined" && typeof window.addEventListener === "function" ? window : null;
  const targetDocument = typeof document !== "undefined" && typeof document.addEventListener === "function" ? document : null;
  targetWindow?.addEventListener("online", handleChange);
  targetWindow?.addEventListener("offline", handleChange);
  targetDocument?.addEventListener("visibilitychange", handleChange);
  return () => {
    targetWindow?.removeEventListener("online", handleChange);
    targetWindow?.removeEventListener("offline", handleChange);
    targetDocument?.removeEventListener("visibilitychange", handleChange);
  };
}

function sendBytes(connection: DataConnection, bytes: Uint8Array, failed: () => void): void {
  try {
    if (!connection.open) return failed();
    void Promise.resolve(connection.send(bytes)).catch(failed);
  } catch { failed(); }
}

function send(connection: DataConnection, message: ClientMessage | ServerMessage, failed: () => void): void {
  sendBytes(connection, encodeWireMessage(message), failed);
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
  let closed = false;
  let signalingError: GameMessage | null = null;
  let computerTimer: Timer | undefined;
  type HostConnectionEntry = {
    connection: DataConnection;
    joined: boolean;
    timeout: Timer;
    iceGraceTimeout?: Timer;
    lastSnapshot: RoomSnapshot | null;
    lastFullLog: readonly GameMessage[] | null;
  };
  let view: SessionView = { role: "host", status: "connecting", invitationUrl: null, snapshot: room.snapshot(), error: null, pending: false };
  const connections = new Map<string, HostConnectionEntry>();
  let publishing = false;
  let publishQueued = false;
  let requestedProfileGameId: string | null = null;
  const requestedProfileConnections = new Set<string>();
  const pendingReplies: { connectionId: string; connection: DataConnection; result: CommandResult }[] = [];
  const emitHostView = () => {
    if (closed) return;
    onChange({
      ...view,
      error: view.error || signalingError,
      signalingDisconnected: Boolean(signalingError),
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
      sendBytes(entry.connection, bytesToSend, () => remove(connectionId));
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
  const publish = (pendingReply?: { connectionId: string; connection: DataConnection; result: CommandResult }) => {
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
    connections.delete(connectionId);
    requestedProfileConnections.delete(connectionId);
    clearTimeout(entry.timeout);
    clearTimeout(entry.iceGraceTimeout);
    entry.connection.removeAllListeners();
    entry.connection.close();
    const previousVersion = room.version;
    room.disconnect(connectionId);
    if (!closed && (hadJoined || room.version !== previousVersion)) {
      publish();
    }
    if (!closed && hadJoined && (signalingError !== null || !link.isHealthy())) {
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
  const link = signaling(hostId, {
    refreshOnResume: true,
    ready: () => {
      signalingError = null;
      view = { ...view, status: "connected", error: null, invitationUrl: `${location.origin}${location.pathname}?multiplayer=1#host=${hostId}&secret=${secret}` };
      emitHostView();
    },
    failed: error => {
      signalingError = error;
      view = { ...view, status: view.invitationUrl ? "connected" : "disconnected" };
      emitHostView();
    },
    connection: connection => {
      if (closed || connections.size >= 24 || connection.serialization !== "raw") { connection.close(); return; }
      const connectionId = generateIdentifier();
      const entry: HostConnectionEntry = {
        connection,
        joined: false,
        timeout: setTimeout(() => remove(connectionId), CONNECTION_TIMEOUT),
        lastSnapshot: null,
        lastFullLog: null,
      };
      connections.set(connectionId, entry);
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
      connection.on("data", value => {
        if (closed || connections.get(connectionId) !== entry) return;
        try {
          const message = decodeClientWireMessage(value);
          if (message.type === "join") {
            if (entry.joined) throw new GameError("This connection has already joined.");
            const joined = room.join(connectionId, message);
            clearTimeout(entry.timeout);
            entry.joined = true;
            if (joined.revokedConnectionId) deny(joined.revokedConnectionId, { key: "This seat reconnected on another connection. This old connection is no longer authorized." });
            if (joined.credential) send(connection, { type: "admitted", credential: joined.credential }, () => remove(connectionId));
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
            send(connection, { type: "snapshot", snapshot: peerSnapshot }, () => remove(connectionId));
          } else {
            if (!entry.joined) throw new GameError("Join this room before sending commands.");
            const result = room.command(connectionId, message);
            publish({ connectionId, connection, result });
          }
        } catch (error) {
          const message = gameErrorMessage(error, "Invalid network message.");
          if (!entry.joined) deny(connectionId, message);
          else send(connection, { type: "error", error: message, terminal: false }, () => remove(connectionId));
        }
      });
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
  onChange(view);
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
    reconnect: () => { if (!closed) link.reconnect(true, true); },
    refreshSignaling: () => { if (!closed) link.refresh(); },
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
      for (const connectionId of [...connections.keys()]) remove(connectionId);
      link.close();
      view = { ...view, status: "closed", pending: false, snapshot: null, invitationUrl: null };
      onChange(view);
    },
  };
}

export function joinSession(invitation: Invitation, name: string, onChange: (view: SessionView) => void, userId: string | null = null): MultiplayerSession {
  const storageKey = `catania:multiplayer:${invitation.hostId}`;
  let credential: string | null = null;
  let storageError: GameMessage | null = null;
  let signalingError: GameMessage | null = null;
  try { credential = sessionStorage.getItem(storageKey); }
  catch { storageError = { key: "Session storage is blocked. Refreshing this page will lose your seat credential." }; }
  let closed = false;
  let stopped = false;
  let connection: DataConnection | null = null;
  let retry: Timer | undefined;
  let timeout: Timer | undefined;
  let iceGraceTimeout: Timer | undefined;
  let syncProbeTimeout: Timer | undefined;
  let retryAttempt = 0;
  let pendingRetry = false;
  let requestId: string | null = null;
  let resyncRequestedVersion: number | null = null;
  let guestWasInactive = isPageOfflineOrHidden();
  let view: SessionView = { role: "player", status: "connecting", invitationUrl: null, snapshot: null, error: null, pending: false };
  function publish() { onChange({ ...view, error: view.error || signalingError || storageError }); }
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
    if (closed || stopped || retry) return;
    if (isPageOfflineOrHidden()) {
      pendingRetry = true;
      return;
    }
    pendingRetry = false;
    const delay = nextRetryDelay(retryAttempt++);
    retry = setTimeout(() => { retry = undefined; link.reconnect(false); }, delay);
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
    previous?.removeAllListeners();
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
  function connect() {
    if (closed || stopped || connection) return;
    if (link.peer.destroyed || link.peer.disconnected) {
      link.reconnect(false);
      return;
    }
    clearTimeout(retry); retry = undefined;
    pendingRetry = false;
    clearIceGrace();
    clearSyncProbe();
    view = { ...view, status: "connecting", error: null };
    publish();
    const current = link.peer.connect(invitation.hostId, { reliable: true, serialization: "raw" });
    if (!current) {
      disconnect({ key: "PeerJS signaling disconnected. Existing local connections may continue; reconnecting automatically." });
      return;
    }
    connection = current;
    const failed = (reason:
      | "Connection to the host was lost. Keep both pages open."
      | "Timed out waiting for the host's connection answer. Keep the host page open and use its latest invitation."
      | "Connected to the host, but timed out waiting for the initial game state. Keep the host page active."
      | "The host answered, but the direct WebRTC connection timed out. Check device firewalls, VPNs, and router device isolation. No relay fallback is configured."
      | "The direct WebRTC connection failed or was interrupted. Check device firewalls, VPNs, and router device isolation. No relay fallback is configured."
      = "Connection to the host was lost. Keep both pages open.") => {
      if (connection !== current) return;
      clearIceGrace();
      const peerConnection = current.peerConnection;
      disconnect(peerConnection ? {
        key: `${reason} Connection details: ICE {iceState}; gathering {gatheringState}. Reconnecting automatically.`,
        parameters: { iceState: peerConnection.iceConnectionState, gatheringState: peerConnection.iceGatheringState },
      } : { key: `${reason} Reconnecting automatically.` });
    };
    timeout = setTimeout(() => {
      let message: Parameters<typeof failed>[0] = "Timed out waiting for the host's connection answer. Keep the host page open and use its latest invitation.";
      if (current.open) message = "Connected to the host, but timed out waiting for the initial game state. Keep the host page active.";
      else if (current.peerConnection?.remoteDescription) message = "The host answered, but the direct WebRTC connection timed out. Check device firewalls, VPNs, and router device isolation. No relay fallback is configured.";
      failed(message);
    }, CONNECTION_TIMEOUT);
    current.on("close", () => failed());
    current.on("error", () => failed());
    current.on("iceStateChanged", state => {
      if (connection !== current) return;
      if (state === "failed" || state === "closed") {
        failed("The direct WebRTC connection failed or was interrupted. Check device firewalls, VPNs, and router device isolation. No relay fallback is configured.");
      } else if (state === "disconnected") {
        if (iceGraceTimeout === undefined) {
          iceGraceTimeout = setTimeout(() => {
            iceGraceTimeout = undefined;
            if (!closed && connection === current) {
              failed("The direct WebRTC connection failed or was interrupted. Check device firewalls, VPNs, and router device isolation. No relay fallback is configured.");
            }
          }, ICE_DISCONNECT_GRACE);
        }
      } else if (state === "connected" || state === "completed" || state === "checking") {
        clearIceGrace();
      }
    });
    current.on("open", () => {
      // Secrets and credentials travel only over the encrypted data channel, never signaling metadata.
      send(current, { type: "join", secret: invitation.secret, name, ...(credential ? { credential } : {}), ...(userId ? { userId } : {}) }, failed);
    });
    current.on("data", value => {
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
              previous?.removeAllListeners();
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
    });
  }
  const link = signaling(generateIdentifier(), {
    ready: () => { signalingError = null; if (connection?.open) { view = { ...view, error: null }; publish(); } else connect(); },
    failed: error => {
      signalingError = error;
      if (connection?.open) publish();
      else disconnect(error, link.isHealthy());
    },
    connection: connection => connection.close(),
  });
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
  const unsubscribeGuestVisibility = subscribeActiveVisibility(
    () => {
      if (closed) return;
      const returningFromInactive = guestWasInactive;
      guestWasInactive = false;
      if (stopped) return;
      if (connection?.open) {
        if (returningFromInactive) probeConnection();
        return;
      }
      if (pendingRetry) {
        pendingRetry = false;
        link.reconnect(false, !link.isHealthy());
      } else if (returningFromInactive && !retry) {
        link.reconnect(false, !link.isHealthy());
      }
    },
    () => {
      if (closed) return;
      guestWasInactive = true;
      clearSyncProbe();
      if (!retry) return;
      clearTimeout(retry);
      retry = undefined;
      pendingRetry = true;
    },
  );
  const hostOnly = () => { if (!closed) { view = { ...view, error: { key: "Only the shared host can manage the lobby or start the game." } }; publish(); } };
  publish();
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
      if (!connection?.open) disconnect({ key: "Reconnecting to the host." }, false);
      link.reconnect(true, !link.isHealthy());
    },
    close: () => {
      if (closed) return;
      closed = true;
      unsubscribeGuestVisibility();
      clearIceGrace();
      clearSyncProbe();
      clearTimeout(retry); retry = undefined;
      clearPending();
      connection?.removeAllListeners(); connection?.close(); connection = null;
      link.close();
      signalingError = null;
      view = { ...view, status: "closed", snapshot: null, error: null, pending: false };
      publish();
    },
  };
}
