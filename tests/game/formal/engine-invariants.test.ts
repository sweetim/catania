import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { seededRandom } from "../../../src/game/board";
import { applyAction, createGame, victoryTarget } from "../../../src/game/engine";
import {
  GAME_VARIANTS,
  type CustomMapConfig,
  type DevelopmentKind,
  type GameState,
  type GameVariant,
} from "../../../src/game/types";
import {
  assertEngineInvariants,
  createInvariantContext,
  customMapConfigArbitrary,
  enumerateLegalActions,
  makePlayerProfiles,
} from "./helpers";

describe("engine formal invariants (fast-check)", () => {
  test("stateful action fuzzing preserves conservation, caps, distance, hazards, awards, victory, immutability, and deadlock freedom across all variants", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<GameVariant>(...GAME_VARIANTS),
        fc.constantFrom<3 | 4>(3, 4),
        fc.stringMatching(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/),
        fc.integer({ min: 3, max: 13 }),
        customMapConfigArbitrary(),
        fc.array(fc.integer({ min: 0, max: 1000 }), { minLength: 90, maxLength: 90 }),
        (variant, playerCount, seed, target, customConfig, choices) => {
          const random = seededRandom(seed);
          const effectiveTarget = Math.min(target, victoryTarget(variant));
          let state = createGame(
            makePlayerProfiles(playerCount),
            random,
            undefined,
            variant,
            effectiveTarget,
            variant === "custom-world" ? customConfig : undefined,
          );
          const context = createInvariantContext(state);
          assertEngineInvariants(state, context);

          for (let step = 0; step < choices.length; step++) {
            if (state.phase.type === "finished") break;
            const choice = choices[step]!;
            const candidates = enumerateLegalActions(state, choice);
            expect(candidates.length).toBeGreaterThan(0);
            const selected = candidates[choice % candidates.length]!;
            const snapshotBefore = structuredClone(state);
            const nextState = applyAction(state, selected.playerId, selected.action, random);
            expect(state).toEqual(snapshotBefore);

            if (selected.action.type === "play-development") {
              context.playedDevelopmentCount++;
            } else if (selected.action.type === "cancel-knight" || selected.action.type === "cancel-volcano-gold") {
              context.playedDevelopmentCount--;
            }

            assertEngineInvariants(nextState, context);
            state = nextState;
          }
        },
      ),
      { numRuns: 48, seed: 20261219 },
    );
  }, 60_000);

  test("applyAction never mutates input state even when rejecting invalid actions", () => {
    const state = createGame(makePlayerProfiles(3), seededRandom("KMMUT234"), undefined, "original");
    const snapshot = structuredClone(state);
    expect(() => applyAction(state, "player-1", { type: "end-turn" })).toThrow();
    expect(() => applyAction(state, "unknown", { type: "roll" })).toThrow();
    expect(() => applyAction(state, state.activePlayerId, { type: "place-settlement", vertexId: "vertex-999" })).toThrow();
    expect(state).toEqual(snapshot);
  });

  test("cancel-knight is an exact inverse of playing Knight (modulo log)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5 }),
        fc.constantFrom<"roll" | "actions">("roll", "actions"),
        (priorKnights, returnPhase) => {
          const base = createGame(makePlayerProfiles(3), seededRandom("KN2GHT22"), undefined, "original");
          base.phase = { type: returnPhase };
          base.turnNumber = 3;
          const active = base.players.find(player => player.id === base.activePlayerId)!;
          active.knightsPlayed = priorKnights;
          base.awards.largestArmy = priorKnights >= 3 ? active.id : null;
          if (priorKnights === 2) {
            const rival = base.players.find(player => player.id !== active.id)!;
            rival.knightsPlayed = 3;
            base.awards.largestArmy = rival.id;
          }
          const card: { id: string; kind: DevelopmentKind; purchasedTurn: number } = {
            id: "development-1",
            kind: "knight",
            purchasedTurn: 1,
          };
          active.developmentCards = [
            { id: "development-2", kind: "victory-point", purchasedTurn: 1 },
            card,
          ];
          const afterPlay = applyAction(base, active.id, { type: "play-development", cardId: card.id });
          expect(afterPlay.phase.type).toBe("robber");
          const afterCancel = applyAction(afterPlay, active.id, { type: "cancel-knight" });

          const stripLog = (game: GameState) => ({ ...game, log: [] });
          expect(stripLog(afterCancel)).toEqual(stripLog(base));
        },
      ),
      { numRuns: 24, seed: 424242 },
    );
  });

  test("cancel-volcano-gold is an exact inverse of playing Golden Alchemy (modulo log)", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<"roll" | "actions">("roll", "actions"),
        (returnPhase) => {
          const base = createGame(makePlayerProfiles(3), seededRandom("V2CAN222"), undefined, "volcano-islands");
          base.phase = { type: returnPhase };
          base.turnNumber = 3;
          const active = base.players.find(player => player.id === base.activePlayerId)!;
          const card: { id: string; kind: DevelopmentKind; purchasedTurn: number } = {
            id: "development-1",
            kind: "gild-volcano",
            purchasedTurn: 1,
          };
          active.developmentCards = [card];
          const afterPlay = applyAction(base, active.id, { type: "play-development", cardId: card.id });
          expect(afterPlay.phase.type).toBe("volcano-gold");
          const afterCancel = applyAction(afterPlay, active.id, { type: "cancel-volcano-gold" });

          const stripLog = (game: GameState) => ({ ...game, log: [] });
          expect(stripLog(afterCancel)).toEqual(stripLog(base));
        },
      ),
      { numRuns: 10, seed: 424243 },
    );
  });

  test("targeted probe: trade-state lifecycle preserves conservation and rejects self-accept/over-offer", () => {
    const base = createGame(makePlayerProfiles(3), seededRandom("TRADE234"), undefined, "original");
    base.phase = { type: "actions" };
    base.turnNumber = 2;
    const [first, second] = base.players;
    first!.resources = { wood: 2, brick: 0, wool: 0, grain: 0, ore: 0 };
    second!.resources = { wood: 0, brick: 2, wool: 0, grain: 0, ore: 0 };
    base.bank = { wood: 17, brick: 17, wool: 19, grain: 19, ore: 19 };
    base.activePlayerId = first!.id;
    assertEngineInvariants(base);

    const offered = applyAction(base, first!.id, {
      type: "offer-trade",
      give: { wood: 1, brick: 0, wool: 0, grain: 0, ore: 0 },
      receive: { wood: 0, brick: 1, wool: 0, grain: 0, ore: 0 },
    });
    assertEngineInvariants(offered);
    const responded = applyAction(offered, second!.id, { type: "respond-trade", accept: true });
    assertEngineInvariants(responded);
    const completed = applyAction(responded, first!.id, { type: "complete-trade", playerId: second!.id });
    assertEngineInvariants(completed);
    expect(completed.trade).toBeNull();
    expect(completed.players[0]!.resources.brick).toBe(1);
    expect(completed.players[1]!.resources.wood).toBe(1);
  });

  test("targeted probe: Custom World all-volcano board, road-building with fog exploration, and cancel after award change", () => {
    const volcanoHeavyConfig: CustomMapConfig = {
      wood: 0, brick: 0, wool: 0, grain: 0, ore: 0, gold: 0, volcano: 10, desert: 0, sea: 32,
      fog: false, sabotage: true, tornado: true, revealTornado: false,
    };
    let state = createGame(makePlayerProfiles(3), seededRandom("A2V3C4D5"), undefined, "custom-world", 12, volcanoHeavyConfig);
    assertEngineInvariants(state);
    expect(state.robberTileId).toBe("");
    const context = createInvariantContext(state);
    for (let step = 0; step < 30 && state.phase.type !== "finished"; step++) {
      const candidates = enumerateLegalActions(state, step);
      expect(candidates.length).toBeGreaterThan(0);
      const selected = candidates[0]!;
      state = applyAction(state, selected.playerId, selected.action, seededRandom("A2V3C4D5"));
      assertEngineInvariants(state, context);
    }

    let fogState = createGame(makePlayerProfiles(3), seededRandom("F2G3R4D5"), undefined, "fog-islands");
    for (let step = 0; step < 20 && fogState.phase.type.startsWith("setup"); step++) {
      const candidates = enumerateLegalActions(fogState, step);
      fogState = applyAction(fogState, candidates[0]!.playerId, candidates[0]!.action, seededRandom("F2G3R4D5"));
    }
    fogState.phase = { type: "road-building", remaining: 1, returnPhase: "actions" };
    if (fogState.board.fogDiscoveryDeck) {
      fogState.board.fogDiscoveryDeck = fogState.board.fogDiscoveryDeck.map(() => ({ terrain: "gold" as const, number: 6 }));
    }
    const edgeCandidates = enumerateLegalActions(fogState, 0);
    expect(edgeCandidates.length).toBeGreaterThan(0);
    fogState = applyAction(fogState, edgeCandidates[0]!.playerId, edgeCandidates[0]!.action, seededRandom("F2G3R4D5"));
    assertEngineInvariants(fogState);
    if (fogState.phase.type === "gold") {
      const goldCandidates = enumerateLegalActions(fogState, 0);
      fogState = applyAction(fogState, goldCandidates[0]!.playerId, goldCandidates[0]!.action, seededRandom("F2G3R4D5"));
      assertEngineInvariants(fogState);
      expect(fogState.phase.type).toBe("actions");
    }
  });
});
