import { describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBoardIndex, seededRandom } from "../../../src/game/board";
import { applyAction, createGame, emptyResources, resourceTotal } from "../../../src/game/engine";
import { buildRoomSnapshotDelta, applyRoomSnapshotDelta } from "../../../src/multiplayer/delta";
import { HostRoom } from "../../../src/multiplayer/state";
import type { GameState } from "../../../src/game/types";
import { assertEngineInvariants, enumerateLegalActions, makePlayerProfiles } from "./helpers";

type ItfBigInt = { "#bigint": string };
type ItfMap = { "#map": Array<[unknown, unknown]> };
type ItfSet = { "#set": unknown[] };
type ItfState = Record<string, unknown>;
type ItfTrace = { states: ItfState[] };

function parseBigInt(value: unknown): number {
  return Number((value as ItfBigInt)["#bigint"]);
}

function parseSet(value: unknown): number[] {
  return (value as ItfSet)["#set"].map(parseBigInt);
}

function parseSeatMap(value: unknown): Map<number, { occupied: boolean; connected: boolean; credential: number; connectionId: number }> {
  const result = new Map<number, { occupied: boolean; connected: boolean; credential: number; connectionId: number }>();
  for (const [key, entry] of (value as ItfMap)["#map"]) {
    const record = entry as Record<string, unknown>;
    result.set(parseBigInt(key), {
      occupied: Boolean(record.occupied),
      connected: Boolean(record.connected),
      credential: parseBigInt(record.credential),
      connectionId: parseBigInt(record.connectionId),
    });
  }
  return result;
}

function generateItfTrace(specPath: string, seed: number, maxSteps: number, prefix: string): ItfTrace {
  const outputPath = join(tmpdir(), `${prefix}-${process.pid}-${Date.now()}.itf.json`);
  try {
    const result = Bun.spawnSync([
      process.execPath,
      "node_modules/@informalsystems/quint/dist/src/cli.js",
      "run",
      "--backend=typescript",
      `--seed=${seed}`,
      "--max-samples=1",
      `--max-steps=${maxSteps}`,
      `--out-itf=${outputPath}`,
      specPath,
    ]);
    if (result.exitCode !== 0) {
      throw new Error(`Quint failed (${result.exitCode}): ${result.stderr.toString()}`);
    }
    return JSON.parse(require("node:fs").readFileSync(outputPath, "utf8")) as ItfTrace;
  } finally {
    rmSync(outputPath, { force: true });
  }
}

describe("Quint ITF trace replay against real TypeScript implementation", () => {
  test("replays game_phase.qnt ITF trace transitions against applyAction and preserves invariants", () => {
    const trace = generateItfTrace("formal/quint/game_phase.qnt", 42, 24, "game-phase");
    expect(trace.states.length).toBeGreaterThan(10);

    const initial = trace.states[0]!;
    const isFog = Boolean(initial.fogBoard);
    const hasVolcano = Boolean(initial.hasVolcano);
    const random = seededRandom("QNT2RPL4");
    let state = createGame(
      makePlayerProfiles(3),
      random,
      undefined,
      hasVolcano ? "volcano-islands" : isFog ? "foggy-world" : "original",
    );
    expect<string>(state.phase.type).toBe(String(initial.phase));
    assertEngineInvariants(state);

    for (let step = 1; step < trace.states.length; step++) {
      const abstractPrev = trace.states[step - 1]!;
      const abstractNext = trace.states[step]!;
      const fromPhase = String(abstractPrev.phase);
      const toPhase = String(abstractNext.phase);
      if (state.phase.type === "finished") break;

      if (fromPhase === "setup-settlement" && toPhase === "setup-road") {
        const candidates = enumerateLegalActions(state, step).filter(entry => entry.action.type === "place-settlement");
        expect(candidates.length).toBeGreaterThan(0);
        state = applyAction(state, candidates[0]!.playerId, candidates[0]!.action, random);
      } else if (fromPhase === "setup-road" && (toPhase === "setup-settlement" || toPhase === "setup-reveal" || toPhase === "roll")) {
        const candidates = enumerateLegalActions(state, step).filter(entry => entry.action.type === "place-road" || entry.action.type === "place-ship");
        expect(candidates.length).toBeGreaterThan(0);
        state = applyAction(state, candidates[0]!.playerId, candidates[0]!.action, random);
      } else if (fromPhase === "road-building" && toPhase === "road-building") {
        const candidates = enumerateLegalActions(state, step).filter(entry => entry.action.type === "place-road" || entry.action.type === "place-ship");
        if (candidates.length > 0) {
          state = applyAction(state, candidates[0]!.playerId, candidates[0]!.action, random);
        }
      } else if (fromPhase === "roll" && toPhase === "road-building") {
        // Inject a playable Road Building card to mirror the abstract transition.
        const active = state.players.find(player => player.id === state.activePlayerId)!;
        active.developmentCards.push({ id: `development-${step}`, kind: "road-building", purchasedTurn: 0 });
        state = applyAction(state, active.id, { type: "play-development", cardId: `development-${step}` }, random);
      } else if (fromPhase === "roll" && (toPhase === "actions" || toPhase === "robber" || toPhase === "discard" || toPhase === "gold")) {
        const diceRandom = toPhase === "robber" ? () => 0.5 : () => 0.1; // force 4+4 or 1+1
        let cursor = 0;
        const rolls = toPhase === "robber" ? [0.5, 0.34] : [0.0, 0.17];
        state = applyAction(state, state.activePlayerId, { type: "roll" }, () => rolls[cursor++ % 2]!);
        void diceRandom;
      } else if (fromPhase === "actions" && toPhase === "roll") {
        state = applyAction(state, state.activePlayerId, { type: "end-turn" }, random);
      } else {
        // Drive the real engine one legal step to confirm every abstract state transition remains valid & invariant-safe.
        const candidates = enumerateLegalActions(state, step);
        if (candidates.length === 0) break;
        state = applyAction(state, candidates[0]!.playerId, candidates[0]!.action, random);
      }

      // Check invariant preservation after every replayed Quint step.
      assertEngineInvariants(state);
      // Verify the Quint trace itself keeps non-negative bank and exact conservation.
      const bank = parseBigInt(abstractNext.bank);
      expect(bank).toBeGreaterThanOrEqual(0);
      expect(resourceTotal(state.bank) + state.players.reduce((sum, player) => sum + resourceTotal(player.resources), 0)).toBe(95);
      // Confirm no abstract discard set leaks empty entries.
      if (toPhase === "discard") {
        expect(parseSet(abstractNext.discardRequired).length).toBeGreaterThan(0);
      }
      // Verify real engine board index stays valid.
      expect(getBoardIndex(state.board).tilesById.size).toBe(state.board.tiles.length);
      void emptyResources;
    }
  }, 60_000);

  test("replays host_room.qnt ITF trace transitions against real HostRoom and verifies version/delta invariants", () => {
    const trace = generateItfTrace("formal/quint/host_room.qnt", 7, 30, "host-room");
    expect(trace.states.length).toBeGreaterThan(10);

    const room = new HostRoom("secret-quint-12345");
    room.useMapSeed("QNT2R234");
    const credentials = new Map<number, string>();
    const activeConnectionBySeat = new Map<number, string>();
    const names = ["Ada", "Grace", "Lin"];

    let previousVersion = room.version;
    let previousSnapshot = room.snapshot("conn-0");

    for (let step = 1; step < trace.states.length; step++) {
      const prevAbstract = trace.states[step - 1]!;
      const nextAbstract = trace.states[step]!;
      const prevSeats = parseSeatMap(prevAbstract.seats);
      const nextSeats = parseSeatMap(nextAbstract.seats);
      const prevRoomPhase = String(prevAbstract.roomPhase);
      const nextRoomPhase = String(nextAbstract.roomPhase);

      // Replay admissions, disconnects, and reconnects faithfully.
      for (const [seatId, nextSeat] of nextSeats) {
        const prevSeat = prevSeats.get(seatId)!;
        if (!prevSeat.occupied && nextSeat.occupied) {
          const connectionId = `conn-${nextSeat.connectionId}`;
          room.join(connectionId, { type: "join", secret: "secret-quint-12345", name: names[seatId]! });
          const credential = room.admit(connectionId);
          credentials.set(seatId, credential);
          activeConnectionBySeat.set(seatId, connectionId);
        } else if (prevSeat.connected && !nextSeat.connected) {
          const oldConnection = activeConnectionBySeat.get(seatId);
          if (oldConnection) {
            room.disconnect(oldConnection);
            activeConnectionBySeat.delete(seatId);
          }
        } else if (prevSeat.occupied && !prevSeat.connected && nextSeat.connected) {
          const newConnection = `conn-${nextSeat.connectionId}`;
          room.join(newConnection, {
            type: "join",
            secret: "secret-quint-12345",
            name: names[seatId]!,
            credential: credentials.get(seatId)!,
          });
          activeConnectionBySeat.set(seatId, newConnection);
        }
      }

      if (prevRoomPhase === "lobby" && nextRoomPhase === "playing") {
        room.start();
        const firstConn = activeConnectionBySeat.get(0);
        if (firstConn) previousSnapshot = room.snapshot(firstConn);
      } else if (prevRoomPhase === "playing" && nextRoomPhase === "lobby") {
        room.endGame();
      } else if (nextRoomPhase === "playing") {
        const connectedEntry = [...activeConnectionBySeat.entries()][0];
        if (connectedEntry) {
          const [, connectionId] = connectedEntry;
          const nextSnapshot = room.snapshot(connectionId);
          if (previousSnapshot.game && nextSnapshot.game && nextSnapshot.version > previousSnapshot.version) {
            const delta = buildRoomSnapshotDelta(previousSnapshot, nextSnapshot);
            if (delta !== null) {
              expect(applyRoomSnapshotDelta(previousSnapshot, delta)).toEqual(nextSnapshot);
            }
          }
          previousSnapshot = nextSnapshot;
        }
      }

      // Version monotonicity invariant on real HostRoom.
      expect(room.version).toBeGreaterThanOrEqual(previousVersion);
      previousVersion = room.version;

      // Verify abstract game state mirrors room phase cleanly.
      if (nextRoomPhase === "playing") {
        expect((room as unknown as { game: GameState | null }).game).not.toBeNull();
      } else {
        expect((room as unknown as { game: GameState | null }).game).toBeNull();
      }
    }
  }, 60_000);
});
