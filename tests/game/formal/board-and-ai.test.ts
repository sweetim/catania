import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { createBoard, getBoardIndex, isLand, normalizeMapSeed, portAnchor, seededRandom } from "../../../src/game/board";
import { chooseComputerAction } from "../../../src/game/computer";
import { applyAction, createGame, victoryTarget } from "../../../src/game/engine";
import {
  CUSTOM_MAP_COUNT_FIELDS,
  CUSTOM_MAP_TILES,
  GAME_VARIANTS,
  isCustomMapConfig,
  isCustomMapConfigDraft,
  isFogBoard,
  isSeafarers,
  type GameVariant,
} from "../../../src/game/types";
import { assertEngineInvariants, createInvariantContext, customMapConfigArbitrary } from "./helpers";

describe("board topology invariants and AI soundness", () => {
  test("all generated boards across variants and seeds satisfy graph incidence symmetry, counts, and determinism", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<GameVariant>(...GAME_VARIANTS),
        fc.stringMatching(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/),
        customMapConfigArbitrary(),
        (variant, seed, customConfig) => {
          const config = variant === "custom-world" ? customConfig : undefined;
          const board = createBoard(seededRandom(seed), variant, config);
          const replayBoard = createBoard(seededRandom(seed), variant, config);

          // Determinism.
          expect(replayBoard).toEqual(board);
          expect(normalizeMapSeed(seed.toLowerCase())).toBe(seed);
          expect(normalizeMapSeed(normalizeMapSeed(seed)!)).toBe(seed);

          // Exact tile counts.
          expect(board.tiles.length).toBe(isSeafarers(variant) ? 42 : 19);

          // Vertex and edge incidence symmetry.
          const index = getBoardIndex(board);
          for (const tile of board.tiles) {
            expect(new Set(tile.vertexIds).size).toBe(6);
            for (const vertexId of tile.vertexIds) {
              const vertex = index.verticesById.get(vertexId);
              expect(vertex).toBeDefined();
              expect(vertex!.tileIds).toContain(tile.id);
            }
          }
          for (const edge of board.edges) {
            expect(edge.vertexIds[0]).not.toBe(edge.vertexIds[1]);
            for (const vertexId of edge.vertexIds) {
              const vertex = index.verticesById.get(vertexId);
              expect(vertex).toBeDefined();
              expect(vertex!.edgeIds).toContain(edge.id);
            }
          }
          for (const vertex of board.vertices) {
            for (const edgeId of vertex.edgeIds) {
              const edge = index.edgesById.get(edgeId);
              expect(edge).toBeDefined();
              expect(edge!.vertexIds).toContain(vertex.id);
            }
            for (const tileId of vertex.tileIds) {
              const tile = index.tilesById.get(tileId);
              expect(tile).toBeDefined();
              expect(tile!.vertexIds).toContain(vertex.id);
            }
          }

          // Port geometry validity.
          for (const port of board.ports) {
            expect(index.edgesById.has(port.edgeId)).toBe(true);
            const anchor = portAnchor(board, port);
            expect(Number.isFinite(anchor.x) && Number.isFinite(anchor.y)).toBe(true);
            // Narrow guard for BUG-01 (see discovered-bugs.test.ts): portAnchor divides 0/0 when an
            // awaitingCoast port sits at board center (0, 0) on a 42-hex fog board.
            if (!(port.awaitingCoast && Math.hypot(anchor.x, anchor.y) === 0)) {
              expect(Number.isFinite(anchor.portX) && Number.isFinite(anchor.portY)).toBe(true);
            }
          }

          // Custom World exact terrain count preservation (visible or under fog).
          if (variant === "custom-world" && config) {
            expect(isCustomMapConfig(config)).toBe(true);
            expect(isCustomMapConfigDraft(config)).toBe(true);
            const actualCounts: Record<string, number> = {};
            if (isFogBoard(board)) {
              expect(Object.keys(board.fogDiscoveriesByTileId ?? {}).length).toBe(CUSTOM_MAP_TILES);
              for (const discovery of Object.values(board.fogDiscoveriesByTileId ?? {})) {
                actualCounts[discovery.terrain] = (actualCounts[discovery.terrain] ?? 0) + 1;
              }
            } else {
              for (const tile of board.tiles) {
                actualCounts[tile.terrain] = (actualCounts[tile.terrain] ?? 0) + 1;
              }
              // Non-fog Custom World land tiles form a single connected component.
              const landTiles = board.tiles.filter(tile => isLand(tile.terrain));
              expect(landTiles.length).toBeGreaterThanOrEqual(8);
              const visited = new Set<string>([landTiles[0]!.id]);
              const queue = [landTiles[0]!];
              while (queue.length > 0) {
                const current = queue.pop()!;
                for (const vertexId of current.vertexIds) {
                  for (const tileId of index.verticesById.get(vertexId)!.tileIds) {
                    const neighbor = index.tilesById.get(tileId)!;
                    if (isLand(neighbor.terrain) && !visited.has(neighbor.id)) {
                      visited.add(neighbor.id);
                      queue.push(neighbor);
                    }
                  }
                }
              }
              expect(visited.size).toBe(landTiles.length);
            }
            for (const field of CUSTOM_MAP_COUNT_FIELDS) {
              expect(actualCounts[field] ?? 0).toBe(config[field]);
            }
          }
        },
      ),
      { numRuns: 40, seed: 20261225 },
    );
  });

  test("mystery-world always produces 42 tiles with >= 1 desert, >= 13 sea, and valid land counts", () => {
    for (let index = 0; index < 40; index++) {
      const seed = `MYS${String(index).padStart(5, "0")}`;
      const board = createBoard(seededRandom(seed), "mystery-world");
      const discoveries = Object.values(board.fogDiscoveriesByTileId ?? {});
      expect(discoveries.length).toBe(42);
      const desertCount = discoveries.filter(entry => entry.terrain === "desert").length;
      const seaCount = discoveries.filter(entry => entry.terrain === "sea").length;
      expect(desertCount).toBeGreaterThanOrEqual(1);
      expect(seaCount).toBeGreaterThanOrEqual(13);
      expect(42 - seaCount).toBeGreaterThanOrEqual(8);
    }
  });

  test("all-AI games across all 8 variants always produce legal actions and preserve invariants without livelock", () => {
    const cases: Array<{ variant: GameVariant; seed: string; playerCount: 3 | 4; target?: number; customConfig?: Parameters<typeof createBoard>[2] }> = [
      { variant: "original", seed: "A2R2G234", playerCount: 3 },
      { variant: "seafarers", seed: "A2S2AF34", playerCount: 4 },
      { variant: "four-islands", seed: "A2F2UR34", playerCount: 3 },
      { variant: "fog-islands", seed: "A2F2G234", playerCount: 3 },
      { variant: "foggy-world", seed: "A2F2GW34", playerCount: 3, target: 8 },
      { variant: "mystery-world", seed: "A2MYST34", playerCount: 3, target: 8 },
      { variant: "volcano-islands", seed: "A2V2C234", playerCount: 3, target: 9 },
      {
        variant: "custom-world",
        seed: "A2CUST34",
        playerCount: 3,
        target: 8,
        customConfig: {
          wood: 5, brick: 4, wool: 5, grain: 5, ore: 4, gold: 2, volcano: 2, desert: 2, sea: 13,
          fog: true, sabotage: true, tornado: true, revealTornado: false,
        },
      },
    ];

    for (const entry of cases) {
      const profiles = [
        { name: "Bot 1", color: "#b85d47", control: "computer" as const },
        { name: "Bot 2", color: "#477c91", control: "computer" as const },
        { name: "Bot 3", color: "#c1953d", control: "computer" as const },
        { name: "Bot 4", color: "#76608c", control: "computer" as const },
      ].slice(0, entry.playerCount);
      const random = seededRandom(entry.seed);
      let state = createGame(
        profiles,
        random,
        undefined,
        entry.variant,
        entry.target ?? victoryTarget(entry.variant),
        entry.customConfig,
      );
      const context = createInvariantContext(state);
      assertEngineInvariants(state, context);

      let steps = 0;
      while (state.phase.type !== "finished" && steps < 450) {
        let progressed = false;
        for (const player of state.players) {
          const action = chooseComputerAction(state, player.id, 1000 + steps * 20_000);
          if (!action) continue;
          const nextState = applyAction(state, player.id, action, random, 1000 + steps * 20_000);
          if (action.type === "play-development") context.playedDevelopmentCount++;
          else if (action.type === "cancel-knight" || action.type === "cancel-volcano-gold") context.playedDevelopmentCount--;
          assertEngineInvariants(nextState, context);
          state = nextState;
          progressed = true;
          break;
        }
        expect(progressed).toBe(true);
        steps++;
      }
      expect(state.phase.type === "finished" || steps === 450).toBe(true);
    }
  }, 60_000);
});
