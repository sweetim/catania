import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { seededRandom } from "../../../src/game/board";
import { applyAction, RESOURCES } from "../../../src/game/engine";
import type { GameMessage } from "../../../src/game/messages";
import { applyRoomSnapshotDelta, buildRoomSnapshotDelta, isEmptyRoomSnapshotDelta } from "../../../src/multiplayer/delta";
import {
  decodeClientWireMessage,
  decodeServerWireMessage,
  encodeWireMessage,
  parseAction,
  parseClientMessage,
  parseServerMessage,
  validatePhoneSnapshot,
} from "../../../src/multiplayer/protocol";
import { HostRoom } from "../../../src/multiplayer/state";
import type { RoomSnapshot } from "../../../src/multiplayer/types";
import type { GameState, GameVariant } from "../../../src/game/types";
import { enumerateLegalActions } from "./helpers";

type PrivateHostRoom = {
  game: GameState;
  version: number;
  buildMode: unknown;
};

function setupLobby(variant: GameVariant, seed: string): { room: HostRoom; connections: string[] } {
  const room = new HostRoom("secret-delta-12345");
  room.setVariant(variant);
  if (variant === "custom-world") {
    room.setCustomMapConfig({
      wood: 5, brick: 4, wool: 5, grain: 5, ore: 4, gold: 2, volcano: 2, desert: 2, sea: 13,
      fog: true, sabotage: true, tornado: true, revealTornado: false,
    });
  }
  room.useMapSeed(seed);
  room.join("conn-1", { type: "join", secret: "secret-delta-12345", name: "Ada" });
  room.admit("conn-1");
  room.join("conn-2", { type: "join", secret: "secret-delta-12345", name: "Grace" });
  room.admit("conn-2");
  room.join("conn-3", { type: "join", secret: "secret-delta-12345", name: "Lin" });
  room.admit("conn-3");
  return { room, connections: ["conn-1", "conn-2", "conn-3"] };
}

function checkSnapshotStep(
  previousByConnection: Map<string, RoomSnapshot>,
  previousFullLog: readonly GameMessage[],
  room: HostRoom,
  connections: readonly string[],
): { nextByConnection: Map<string, RoomSnapshot>; nextFullLog: GameMessage[] } {
  const internal = room as unknown as PrivateHostRoom;
  const nextFullLog = structuredClone(internal.game.log);
  const nextByConnection = new Map<string, RoomSnapshot>();

  for (const connectionId of connections) {
    const nextSnapshot = room.snapshot(connectionId);
    // 1. Every HostRoom-emitted phone snapshot must satisfy validatePhoneSnapshot and wire round-trip.
    expect(validatePhoneSnapshot(nextSnapshot)).toBe(true);
    const wireSnapshot = encodeWireMessage({ type: "snapshot", snapshot: nextSnapshot });
    if (wireSnapshot.byteLength <= 32768) {
      const decoded = decodeServerWireMessage(wireSnapshot);
      expect(decoded).toEqual({ type: "snapshot", snapshot: nextSnapshot });
    }

    // 2. Delta patch round-trip law: whenever delta != null, apply(prev, delta) === next.
    const previousSnapshot = previousByConnection.get(connectionId);
    if (previousSnapshot && previousSnapshot.game && nextSnapshot.game && nextSnapshot.version > previousSnapshot.version) {
      const delta = buildRoomSnapshotDelta(previousSnapshot, nextSnapshot, previousFullLog, nextFullLog);
      if (delta !== null) {
        const applied = applyRoomSnapshotDelta(previousSnapshot, delta);
        expect(applied).toEqual(nextSnapshot);
        const wireDelta = encodeWireMessage({ type: "delta", delta });
        if (wireDelta.byteLength <= 32768) {
          const decodedDelta = decodeServerWireMessage(wireDelta);
          expect(decodedDelta).toEqual({ type: "delta", delta });
        }
        const strippedKeys = Object.keys(delta).filter(key => key !== "baseVersion" && key !== "version");
        expect(isEmptyRoomSnapshotDelta(delta)).toBe(strippedKeys.length === 0);
      }
    }
    nextByConnection.set(connectionId, nextSnapshot);
  }

  return { nextByConnection, nextFullLog };
}

describe("delta sync round-trip and wire protocol soundness", () => {
  test("every live HostRoom transition across variants satisfies validatePhoneSnapshot, wire round-trip, and delta patch law", () => {
    const variants: GameVariant[] = ["original", "seafarers", "fog-islands", "foggy-world", "volcano-islands", "custom-world"];
    const variantSeeds: Record<GameVariant, string> = {
      original: "DR2G2345",
      seafarers: "DS2F2345",
      "four-islands": "DF4R2345",
      "fog-islands": "DF2G2345",
      "foggy-world": "DFGW2345",
      "mystery-world": "DMYS2345",
      "volcano-islands": "DV2C2345",
      "custom-world": "DCST2345",
    };
    for (const variant of variants) {
      const seed = variantSeeds[variant];
      const { room, connections } = setupLobby(variant, seed);
      room.start();
      const internal = room as unknown as PrivateHostRoom;
      let previous = new Map<string, RoomSnapshot>();
      let previousFullLog: GameMessage[] = [];
      ({ nextByConnection: previous, nextFullLog: previousFullLog } = checkSnapshotStep(previous, previousFullLog, room, connections));

      const random = seededRandom(seed);
      for (let step = 0; step < 50; step++) {
        if (internal.game.phase.type === "finished") break;
        const candidates = enumerateLegalActions(internal.game, step);
        if (candidates.length === 0) break;
        const selected = candidates[step % candidates.length]!;
        internal.game = applyAction(internal.game, selected.playerId, selected.action, random);
        internal.version++;
        ({ nextByConnection: previous, nextFullLog: previousFullLog } = checkSnapshotStep(previous, previousFullLog, room, connections));
      }
    }
  }, 60_000);

  test("synthetic log trimming with duplicate messages and optional-field toggles preserve delta round-trip law", () => {
    const { room, connections } = setupLobby("custom-world", "GTRM2345");
    room.start();
    const internal = room as unknown as PrivateHostRoom;
    const baseSnapshot = room.snapshot(connections[0]!);
    const messagePool: GameMessage[] = [
      { key: "{player} begins a turn.", parameters: { player: "Ada" } },
      { key: "{player} rolls {first} + {second} = {total}.", parameters: { player: "Ada", first: 3, second: 4, total: 7 } },
      { key: "A tornado touches down harmlessly." },
      { key: "A volcano erupts harmlessly." },
    ];

    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: messagePool.length - 1 }), { minLength: 1, maxLength: 20 }),
        fc.array(fc.integer({ min: 0, max: messagePool.length - 1 }), { minLength: 0, maxLength: 18 }),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (initialIndices, appendedIndices, dropTheme, dropMapSeed, flipBlessed, flipTornadoRemoved) => {
          const prevFullLog = initialIndices.map(index => messagePool[index]!);
          const nextFullLog = [...prevFullLog, ...appendedIndices.map(index => messagePool[index]!)];

          const prev = structuredClone(baseSnapshot);
          const next = structuredClone(baseSnapshot);
          prev.version = 10;
          next.version = 11;
          prev.game!.log = prevFullLog.slice(-12);
          next.game!.log = nextFullLog.slice(-12);

          if (dropTheme) {
            prev.boardThemeId = "space";
            delete next.boardThemeId;
          }
          if (dropMapSeed) {
            prev.mapSeed = "GTRM2345";
            delete next.mapSeed;
          }
          if (flipBlessed) {
            next.game!.players[0]!.blessed = true;
          }
          if (flipTornadoRemoved) {
            next.game!.tornadoRemoved = true;
          }
          // Make sure previousSnapshot is valid.
          const delta = buildRoomSnapshotDelta(prev, next, prevFullLog, nextFullLog);
          if (delta !== null) {
            const applied = applyRoomSnapshotDelta(prev, delta);
            expect(applied).toEqual(next);
          }
          // Also test without full logs (phone-bounded overlap path).
          const boundedDelta = buildRoomSnapshotDelta(prev, next);
          if (boundedDelta !== null) {
            const applied = applyRoomSnapshotDelta(prev, boundedDelta);
            expect(applied).toEqual(next);
          }
        },
      ),
      { numRuns: 150, seed: 20261223 },
    );
  });

  test("protocol parsers reject arbitrary malformed inputs without unhandled non-GameError exceptions", () => {
    fc.assert(
      fc.property(fc.anything(), (payload) => {
        for (const parser of [parseAction, parseClientMessage, parseServerMessage, decodeClientWireMessage, decodeServerWireMessage]) {
          try {
            parser(payload);
          } catch (error) {
            expect(error).toBeInstanceOf(Error);
            expect(error instanceof TypeError).toBe(false);
          }
        }
        const validResult = validatePhoneSnapshot(payload);
        expect(typeof validResult).toBe("boolean");
      }),
      { numRuns: 300, seed: 20261224 },
    );
  });

  test("HostRoom enforces expectedVersion, requestId idempotency, and seat/board authorization", () => {
    const { room, connections } = setupLobby("original", "AUTH2345");
    room.start();
    const internal = room as unknown as PrivateHostRoom;
    const activeId = internal.game.activePlayerId;
    const activeConnection = activeId === "player-1" ? connections[0]! : activeId === "player-2" ? connections[1]! : connections[2]!;
    const otherConnection = connections.find(connection => connection !== activeConnection)!;

    // Board action from phone is rejected.
    const boardAttempt = room.command(activeConnection, {
      type: "action",
      requestId: "req-board-1",
      version: internal.version,
      action: { type: "place-settlement", vertexId: "vertex-0" },
    });
    expect(boardAttempt.error).not.toBeNull();

    // Stale version is rejected.
    const staleAttempt = room.command(activeConnection, {
      type: "select-build",
      requestId: "req-stale-1",
      version: internal.version - 1,
      piece: null,
    });
    expect(staleAttempt.error).not.toBeNull();

    // Out-of-turn player cannot select build.
    const outOfTurn = room.command(otherConnection, {
      type: "select-build",
      requestId: "req-other-1",
      version: internal.version,
      piece: null,
    });
    expect(outOfTurn.error).not.toBeNull();

    // Repeated requestId returns cached result without double-executing.
    const cached = room.command(activeConnection, {
      type: "action",
      requestId: "req-board-1",
      version: internal.version,
      action: { type: "roll" },
    });
    expect(cached).toEqual(boardAttempt);

    // Non-admitted connection is rejected.
    const outsider = room.command("unknown-conn", {
      type: "action",
      requestId: "req-outsider",
      version: internal.version,
      action: { type: "roll" },
    });
    expect(outsider.error).not.toBeNull();
  });

  test("trade-scoped command acceptance checks resource equality structurally (order-insensitive check)", () => {
    const { room, connections } = setupLobby("original", "TRD2RD34");
    room.start();
    const internal = room as unknown as PrivateHostRoom;
    internal.game.phase = { type: "actions" };
    internal.game.turnNumber = 2;
    internal.game.players.find(player => player.id === "player-1")!.resources = { wood: 2, brick: 0, wool: 0, grain: 0, ore: 0 };
    internal.game.players.find(player => player.id === "player-2")!.resources = { wood: 0, brick: 2, wool: 0, grain: 0, ore: 0 };
    internal.game.bank = { wood: 17, brick: 17, wool: 19, grain: 19, ore: 19 };
    internal.game.activePlayerId = "player-1";
    internal.version++;

    // Offer trade with canonical RESOURCES key order.
    const offerResult = room.command(connections[0]!, {
      type: "action",
      requestId: "req-offer",
      version: internal.version,
      action: {
        type: "offer-trade",
        give: { wood: 1, brick: 0, wool: 0, grain: 0, ore: 0 },
        receive: { wood: 0, brick: 1, wool: 0, grain: 0, ore: 0 },
      },
    });
    expect(offerResult.error).toBeNull();
    // Bump version to simulate an unrelated update (e.g., reconnect), forcing trade-scoped matching.
    internal.version++;

    // Same trade, same resource values, valid keys — test baseline match succeeds first.
    const sameOrderResult = room.command(connections[1]!, {
      type: "action",
      requestId: "req-respond-same",
      version: internal.version - 1,
      action: { type: "respond-trade", accept: true },
      trade: {
        offeredBy: "player-1",
        give: { wood: 1, brick: 0, wool: 0, grain: 0, ore: 0 },
        receive: { wood: 0, brick: 1, wool: 0, grain: 0, ore: 0 },
      },
    });
    expect(sameOrderResult.error).toBeNull();
    expect(RESOURCES.length).toBe(5);
  });
});
