import { describe, expect, test } from "bun:test";
import { adjacentTiles, createBoard, isResource, seededRandom, underlyingTerrain } from "../../src/game/board";
import { chooseComputerAction } from "../../src/game/computer";
import {
  applyAction, COSTS, createGame, emptyResources, getLongestRoadLength, getScore, hasLegalSabotageTarget, legalCityVertices, legalRoadEdges, legalRobberOrPirateTiles,
  legalSabotageEdges, legalSabotageVertices, legalSettlementVertices, legalSetupRevealTiles, legalShipDestinations, legalShipEdges, movableShipEdges, RESOURCES,
} from "../../src/game/engine";
import {
  CUSTOM_MAP_COUNT_FIELDS, DEFAULT_CUSTOM_MAP_CONFIG, customMapConfigLandCount, isCustomMapConfig,
  isCustomMapConfigDraft, isCustomRevealTornadoEnabled, normalizeCustomMapConfig, type CustomMapConfig, type Player,
} from "../../src/game/types";
import type { GameState, Resource, Tile } from "../../src/game/types";
import { HostRoom, publicGame } from "../../src/multiplayer/state";
import { detectPlayerSabotages } from "../../src/multiplayer/presentation";
import { parseServerMessage } from "../../src/multiplayer/protocol";
import { getRollOutcome } from "../../src/rollPresentation";
import { planTornadoBurst, planTornadoTouchdown, planTornadoTravelWeave, TORNADO_FUNNEL_GROUND_HORIZONTAL_OFFSET, TORNADO_FUNNEL_GROUND_OFFSET, tornadoTokenOrigin } from "../../src/components/tornadoDestruction";

function randomFromSeed(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
}

const profiles: Pick<Player, "name" | "color" | "control">[] = [
  { name: "Alex", color: "#b85d47", control: "human" },
  { name: "Sam", color: "#477c91", control: "human" },
  { name: "Jordan", color: "#c1953d", control: "human" },
];

const visibleConfig: CustomMapConfig = {
  wood: 5, brick: 3, wool: 5, grain: 5, ore: 3, gold: 1, volcano: 0, desert: 1, sea: 19, fog: false,
};

function configWith(overrides: Partial<CustomMapConfig>): CustomMapConfig {
  return { ...DEFAULT_CUSTOM_MAP_CONFIG, ...overrides };
}

function terrainCounts(tiles: { terrain: string }[]): Record<string, number> {
  return tiles.reduce<Record<string, number>>((counts, tile) => {
    counts[tile.terrain] = (counts[tile.terrain] ?? 0) + 1;
    return counts;
  }, {});
}

function landIsConnected(board: ReturnType<typeof createBoard>): boolean {
  const land = board.tiles.filter(tile => tile.terrain !== "sea");
  const visited = new Set([land[0]!.id]);
  const pending = [land[0]!];
  while (pending.length > 0) {
    const tile = pending.pop()!;
    for (const other of land) {
      if (visited.has(other.id)) continue;
      if (tile.vertexIds.filter(id => other.vertexIds.includes(id)).length === 2) {
        visited.add(other.id);
        pending.push(other);
      }
    }
  }
  return visited.size === land.length;
}

describe("Custom World configuration validation", () => {
  test("accepts the default mix and rejects drafts, overflows, and land-poor setups", () => {
    expect(isCustomMapConfig(DEFAULT_CUSTOM_MAP_CONFIG)).toBe(true);
    expect(isCustomMapConfigDraft(DEFAULT_CUSTOM_MAP_CONFIG)).toBe(true);
    expect(isCustomMapConfig(configWith({ wood: 5 }))).toBe(false);
    expect(isCustomMapConfigDraft(configWith({ wood: 5 }))).toBe(true);
    expect(isCustomMapConfigDraft(configWith({ wood: 7 }))).toBe(false);
    expect(isCustomMapConfig(configWith({ sea: 42, wood: 0, brick: 0, wool: 0, grain: 0, ore: 0, gold: 0, desert: 0 }))).toBe(false);
    expect(isCustomMapConfig({ ...visibleConfig, fog: "yes" as unknown as boolean })).toBe(false);
    expect(isCustomMapConfig({ ...visibleConfig, sabotage: true })).toBe(true);
    expect(isCustomMapConfig({ ...visibleConfig, sabotage: false })).toBe(true);
    expect(isCustomMapConfig({ ...visibleConfig, sabotage: "yes" as unknown as boolean })).toBe(false);
    expect(isCustomMapConfig({ ...visibleConfig, sabotage: 2 as unknown as boolean })).toBe(false);
    expect(isCustomMapConfig({ ...visibleConfig, tornado: true })).toBe(true);
    expect(isCustomMapConfig({ ...visibleConfig, tornado: false })).toBe(true);
    expect(isCustomMapConfig({ ...visibleConfig, tornado: "yes" as unknown as boolean })).toBe(false);
    expect(DEFAULT_CUSTOM_MAP_CONFIG.tornado).toBe(false);
    expect(isCustomMapConfig({ wood: 1 } as unknown as CustomMapConfig)).toBe(false);
  });

  test("createBoard and createGame require a playable configuration", () => {
    expect(() => createBoard(randomFromSeed(1), "custom-world")).toThrow("Set up the Custom World map before starting the game.");
    expect(() => createBoard(randomFromSeed(1), "custom-world", configWith({ wood: 5 })))
      .toThrow("Set up the Custom World map before starting the game.");
    expect(() => createGame(profiles, randomFromSeed(1), undefined, "custom-world"))
      .toThrow("Set up the Custom World map before starting the game.");
    expect(() => createGame(profiles, randomFromSeed(1), undefined, "custom-world", 12, configWith({ wood: 5 })))
      .toThrow("Set up the Custom World map before starting the game.");
  });
  test("normalizes legacy configurations missing volcano for visible, fog, and lobby flows", () => {
    const legacyVisible = {
      wood: 6, brick: 4, wool: 6, grain: 6, ore: 4, gold: 2, desert: 1, sea: 13, fog: false, sabotage: true,
    } as unknown as CustomMapConfig;
    const legacyFog = { ...legacyVisible, fog: true } as unknown as CustomMapConfig;
    expect(isCustomMapConfig(legacyVisible)).toBe(true);
    expect(customMapConfigLandCount(legacyVisible)).toBe(29);
    expect(normalizeCustomMapConfig(legacyVisible).volcano).toBe(0);

    const visibleBoard = createBoard(randomFromSeed(15), "custom-world", legacyVisible);
    expect(visibleBoard.tiles).toHaveLength(42);
    expect(visibleBoard.tiles.filter(tile => tile.terrain !== "sea")).toHaveLength(29);
    expect(terrainCounts(visibleBoard.tiles)).toEqual({
      wood: 6, brick: 4, wool: 6, grain: 6, ore: 4, gold: 2, desert: 1, sea: 13,
    });

    const fogBoard = createBoard(randomFromSeed(16), "custom-world", legacyFog);
    expect(Object.keys(fogBoard.fogDiscoveriesByTileId!)).toHaveLength(42);
    const discoveries = Object.values(fogBoard.fogDiscoveriesByTileId!);
    expect(discoveries.filter(discovery => discovery.terrain !== "sea" && discovery.terrain !== "desert")
      .every(discovery => discovery.number !== null)).toBe(true);

    const room = new HostRoom("legacy-secret");
    room.setVariant("custom-world");
    room.setCustomMapConfig(legacyVisible);
    expect(room.snapshot().customMapConfig?.volcano).toBe(0);
  });

  test("assigns high-probability distinct dice numbers to Custom World volcanoes in visible and fog layouts", () => {
    for (let seed = 1; seed <= 8; seed++) {
      const oneVisible = createBoard(randomFromSeed(seed), "custom-world", configWith({ wood: 5, volcano: 1 }));
      const singleVolcano = oneVisible.tiles.filter(tile => tile.terrain === "volcano");
      expect(singleVolcano).toHaveLength(1);
      expect([6, 8]).toContain(singleVolcano[0]!.number!);

      const threeFog = createBoard(randomFromSeed(seed), "custom-world", configWith({ wood: 3, volcano: 3, fog: true }));
      const fogThreeNumbers = Object.values(threeFog.fogDiscoveriesByTileId!)
        .filter(discovery => discovery.terrain === "volcano")
        .map(discovery => discovery.number!);
      expect(new Set(fogThreeNumbers).size).toBe(3);
      expect(fogThreeNumbers).toContain(6);
      expect(fogThreeNumbers).toContain(8);
      expect(fogThreeNumbers.some(number => number === 5 || number === 9)).toBe(true);
    }

    const tenFog = createBoard(randomFromSeed(21), "custom-world", configWith({
      wood: 0, brick: 0, wool: 0, grain: 0, ore: 0, gold: 0, desert: 0, volcano: 10, sea: 32, fog: true,
    }));
    const tenFogNumbers = Object.values(tenFog.fogDiscoveriesByTileId!)
      .filter(discovery => discovery.terrain === "volcano")
      .map(discovery => discovery.number!);
    expect(new Set(tenFogNumbers).size).toBe(10);

    const visibleThree = createBoard(randomFromSeed(22), "custom-world", configWith({ wood: 3, volcano: 3 }));
    const visibleVolcanoes = visibleThree.tiles.filter(tile => tile.terrain === "volcano");
    const visibleNumbers = visibleVolcanoes.map(tile => tile.number!);
    expect(new Set(visibleNumbers).size).toBe(3);
    expect(visibleNumbers.every(number => [6, 8, 5, 9].includes(number))).toBe(true);
    const redTiles = visibleThree.tiles.filter(tile => tile.number === 6 || tile.number === 8);
    expect(redTiles.every(tile => redTiles.every(other => other === tile ||
      tile.vertexIds.filter(id => other.vertexIds.includes(id)).length !== 2))).toBe(true);
  });

  test("randomly selects only one matching volcano to erupt when multiple volcanoes share a rolled number", () => {
    const state = createGame(profiles, randomFromSeed(31), undefined, "custom-world", 12, configWith({
      wood: 4, volcano: 2,
    }));
    const volcanoes = state.board.tiles.filter(tile => tile.terrain === "volcano");
    expect(volcanoes).toHaveLength(2);
    const [firstVolcano, secondVolcano] = volcanoes as [Tile, Tile];
    firstVolcano.number = 6;
    secondVolcano.number = 6;
    for (const tile of state.board.tiles) {
      if (tile.id !== firstVolcano.id && tile.id !== secondVolcano.id && tile.number === 6) tile.number = 12;
    }
    for (const vertex of state.board.vertices) vertex.building = null;
    for (const edge of state.board.edges) {
      edge.playerId = null;
      delete edge.kind;
    }
    const [playerOne, playerTwo] = state.players;
    const firstCorner = state.board.vertices.find(vertex => vertex.id === firstVolcano.vertexIds[0]!)!;
    const secondCorner = state.board.vertices.find(vertex => vertex.id === secondVolcano.vertexIds[0]!)!;
    const secondSurvivor = state.board.vertices.find(vertex =>
      vertex.id === secondVolcano.vertexIds[2]! && !firstVolcano.vertexIds.includes(vertex.id))!;
    firstCorner.building = { playerId: playerOne!.id, kind: "city" };
    secondCorner.building = { playerId: playerTwo!.id, kind: "city" };
    secondSurvivor.building = { playerId: playerTwo!.id, kind: "settlement" };
    state.activePlayerId = playerOne!.id;
    state.phase = { type: "roll" };

    // Roll 3 + 3 = 6; choose index 0 (firstVolcano), 1 strike, corner 0 -> secondVolcano stays calm and produces 2x gold (4 + 2 = 6).
    const chooseFirstDraws = [2 / 6, 2 / 6, 0 / 2, 0 / 3, 0 / 6];
    let index = 0;
    const afterFirst = applyAction(structuredClone(state), playerOne!.id, { type: "roll" }, () => chooseFirstDraws[index++]!);
    expect(afterFirst.lastEruption?.tileId).toBe(firstVolcano.id);
    expect(afterFirst.board.vertices.find(vertex => vertex.id === firstCorner.id)!.building?.kind).toBe("settlement");
    expect(afterFirst.board.vertices.find(vertex => vertex.id === secondCorner.id)!.building?.kind).toBe("city");
    expect(afterFirst.phase).toEqual({ type: "gold", required: { [playerTwo!.id]: 6 } });

    // Roll 3 + 3 = 6; choose index 1 (secondVolcano), 1 strike, corner 0 -> firstVolcano produces 4 for playerOne and secondVolcano's survivor produces 2 for playerTwo.
    const chooseSecondDraws = [2 / 6, 2 / 6, 1 / 2, 0 / 3, 0 / 6];
    index = 0;
    const afterSecond = applyAction(structuredClone(state), playerOne!.id, { type: "roll" }, () => chooseSecondDraws[index++]!);
    expect(afterSecond.lastEruption?.tileId).toBe(secondVolcano.id);
    expect(afterSecond.board.vertices.find(vertex => vertex.id === firstCorner.id)!.building?.kind).toBe("city");
    expect(afterSecond.board.vertices.find(vertex => vertex.id === secondCorner.id)!.building?.kind).toBe("settlement");
    expect(afterSecond.phase).toEqual({ type: "gold", required: { [playerOne!.id]: 4, [playerTwo!.id]: 2 } });
  });
});

describe("Custom World visible board", () => {
  test("grows one connected island with exactly the configured terrain", () => {
    const board = createBoard(randomFromSeed(7), "custom-world", visibleConfig);
    expect(board.variant).toBe("custom-world");
    expect(board.fogWorld).toBeUndefined();
    expect(board.tiles).toHaveLength(42);
    expect(terrainCounts(board.tiles)).toEqual({
      wood: 5, brick: 3, wool: 5, grain: 5, ore: 3, gold: 1, desert: 1, sea: 19,
    });
    expect(landIsConnected(board)).toBe(true);
    expect(board.tiles.filter(tile => tile.terrain !== "sea").every(tile => tile.islandId === "main")).toBe(true);
    expect(board.tiles.some(tile => tile.terrain === "fog")).toBe(false);
    const producing = board.tiles.filter(tile => tile.terrain !== "sea" && tile.terrain !== "desert");
    expect(producing.every(tile => tile.number !== null)).toBe(true);
    const red = producing.filter(tile => tile.number === 6 || tile.number === 8);
    expect(red.length).toBeLessThanOrEqual(4);
    expect(red.every(tile => red.every(other => other === tile ||
      tile.vertexIds.filter(id => other.vertexIds.includes(id)).length !== 2))).toBe(true);
    expect(board.ports).toHaveLength(9);
  });

  test("supports edge mixes: minimum land, no desert, and a full-land frame", () => {
    const minimumLand = createBoard(randomFromSeed(2), "custom-world", configWith({
      wood: 0, brick: 0, wool: 0, grain: 0, ore: 0, gold: 8, desert: 0, sea: 34,
    }));
    expect(minimumLand.tiles.filter(tile => tile.terrain === "gold")).toHaveLength(8);
    const noDesert = createBoard(randomFromSeed(3), "custom-world", configWith({ desert: 0, wood: 7 }));
    expect(noDesert.tiles.some(tile => tile.terrain === "desert")).toBe(false);
    const fullLand = createBoard(randomFromSeed(4), "custom-world", configWith({
      wood: 8, brick: 6, wool: 8, grain: 8, ore: 6, gold: 2, desert: 4, sea: 0,
    }));
    expect(fullLand.tiles.filter(tile => tile.terrain === "sea")).toHaveLength(0);
    expect(landIsConnected(fullLand)).toBe(true);
  });

  test("cycles number tokens when the map has more producing hexes than the standard pool", () => {
    const dense = createBoard(randomFromSeed(5), "custom-world", configWith({
      wood: 10, brick: 8, wool: 10, grain: 6, ore: 4, gold: 2, desert: 2, sea: 0,
    }));
    const producing = dense.tiles.filter(tile => tile.terrain !== "sea" && tile.terrain !== "desert");
    expect(producing).toHaveLength(40);
    expect(producing.every(tile => tile.number !== null)).toBe(true);
  });

  test("the same map code and configuration rebuild the identical island", () => {
    const first = createBoard(seededRandom("23456789"), "custom-world", visibleConfig);
    const second = createBoard(seededRandom("23456789"), "custom-world", visibleConfig);
    expect(first).toEqual(second);
    const otherConfig = createBoard(seededRandom("23456789"), "custom-world", configWith({ wood: 4, brick: 6 }));
    expect(otherConfig.tiles.map(tile => tile.terrain)).not.toEqual(first.tiles.map(tile => tile.terrain));
  });

  test("games start with visible-land setup and a desert robber when present", () => {
    const state = createGame(profiles, randomFromSeed(6), undefined, "custom-world", 12, visibleConfig);
    expect(state.phase.type).toBe("setup-settlement");
    expect(state.board.tiles.find(tile => tile.id === state.robberTileId)?.terrain).toBe("desert");
    expect(legalSettlementVertices(state, state.activePlayerId).length).toBeGreaterThan(0);
  });

  test("desertless maps start with an off-board robber", () => {
    const state = createGame(profiles, randomFromSeed(6), undefined, "custom-world", 12, configWith({ desert: 0, wood: 7 }));
    expect(state.robberTileId).toBe("");
    expect(state.phase.type).toBe("setup-settlement");
  });
});

describe("Custom World fog board", () => {
  test("hides all 42 cells under fixed per-cell discoveries matching the configuration", () => {
    const config = configWith({ fog: true });
    const board = createBoard(randomFromSeed(8), "custom-world", config);
    expect(board.fogWorld).toBe(true);
    expect(board.tiles.every(tile => tile.terrain === "fog")).toBe(true);
    expect(board.tiles.filter(tile => tile.islandId === "main")).toHaveLength(19);
    expect(board.ports).toHaveLength(9);
    expect(board.ports.every(port => port.awaitingCoast === true)).toBe(true);
    expect(board.fogDiscoveryDeck).toBeUndefined();
    expect(Object.keys(board.fogDiscoveriesByTileId!)).toHaveLength(42);
    const deck = Object.values(board.fogDiscoveriesByTileId!);
    const counts = deck.reduce<Record<string, number>>((totals, discovery) => {
      totals[discovery.terrain] = (totals[discovery.terrain] ?? 0) + 1;
      return totals;
    }, {});
    for (const field of CUSTOM_MAP_COUNT_FIELDS) expect(counts[field] ?? 0).toBe(config[field]);
    expect(deck.filter(discovery => discovery.terrain === "sea" || discovery.terrain === "desert")
      .every(discovery => discovery.number === null)).toBe(true);
    const producing = deck.filter(discovery => discovery.number !== null);
    expect(producing).toHaveLength(config.wood + config.brick + config.wool + config.grain + config.ore + config.gold);
    expect(createBoard(seededRandom("23456789"), "custom-world", config))
      .toEqual(createBoard(seededRandom("23456789"), "custom-world", config));
  });

  test("runs the fog setup flow with per-cell reveal rewards", () => {
    const config = configWith({ fog: true });
    let state = createGame(profiles, randomFromSeed(9), undefined, "custom-world", 12, config);
    expect(state.phase.type).toBe("setup-reveal");
    const playerId = state.activePlayerId;
    const tileId = legalSetupRevealTiles(state, playerId)[0]!;
    expect(tileId).toBeDefined();
    state = applyAction(state, playerId, { type: "reveal-tile", tileId });
    const discoveryTerrains: readonly string[] = ["wood", "brick", "wool", "grain", "ore", "gold", "desert", "sea"];
    const revealed = state.board.tiles.find(tile => tile.id === tileId)!;
    expect(discoveryTerrains).toContain(revealed.terrain);
    if (revealed.terrain === "sea") {
      expect(state.phase.type).toBe("setup-reveal");
    } else {
      expect(state.phase.type === "setup-settlement" || state.phase.type === "gold").toBe(true);
    }
  });
});

describe("Custom World computer games", () => {
  const playFullGame = (config: CustomMapConfig, seed: number, onStep?: (state: GameState) => void): GameState => {
    const random = randomFromSeed(seed);
    let state = createGame(profiles.map(profile => ({ ...profile, control: "computer" })), random, undefined, "custom-world", 12, config);
    onStep?.(state);
    let actions = 0;
    while (!state.winnerId && actions < 10000) {
      const decision = state.players.map(player => ({ playerId: player.id, action: chooseComputerAction(state, player.id) }))
        .find(decision => decision.action);
      expect(decision).toBeDefined();
      if (!decision?.action) break;
      state = applyAction(state, decision.playerId, decision.action, random);
      onStep?.(state);
      actions++;
    }
    return state;
  };

  test("four computers finish a visible custom game", () => {
    const state = playFullGame(visibleConfig, 11);
    expect(state.winnerId).not.toBeNull();
    expect(getScore(state, state.winnerId!).total).toBeGreaterThanOrEqual(12);
    for (const resource of RESOURCES) {
      expect(state.bank[resource]).toBeGreaterThanOrEqual(0);
    }
  }, 90000);

  test("four computers finish a foggy custom game", () => {
    const state = playFullGame(configWith({ fog: true }), 12);
    expect(state.winnerId).not.toBeNull();
    expect(getScore(state, state.winnerId!).total).toBeGreaterThanOrEqual(12);
    expect(state.board.tiles.some(tile => tile.terrain !== "fog")).toBe(true);
    expect(state.board.tiles.some(tile => tile.terrain === "fog")).toBe(false);
    expect(state.board.fogDiscoveriesByTileId).toEqual({});
    expect(state.board.fogDiscoveryDeck).toEqual([]);
  }, 90000);

  test("four computers finish a custom game with the tornado walking past volcanoes", () => {
    let sawTornadoEvent = false;
    const state = playFullGame(configWith({ tornado: true, wood: 4, volcano: 2 }), 23, stepState => {
      if (stepState.tornadoTileId !== null && stepState.tornadoTileId !== undefined) {
        expect(stepState.board.tiles.find(tile => tile.id === stepState.tornadoTileId)!.terrain).not.toBe("volcano");
        expect(stepState.tornadoTileId).not.toBe(stepState.robberTileId);
      }
      if (stepState.log.some(entry => entry.key.startsWith("The tornado") || entry.key === "A tornado touches down harmlessly.")) {
        sawTornadoEvent = true;
      }
    });
    expect(state.winnerId).not.toBeNull();
    expect(sawTornadoEvent).toBe(true);
    if (state.tornadoRemoved) {
      expect(state.tornadoTileId).toBeNull();
    } else {
      expect(state.tornadoTileId).not.toBeNull();
    }
  }, 90000);
});

describe("Custom World lobby", () => {
  test("the host customizes the map, and drafts wait for all 42 tiles before starting", () => {
    const room = new HostRoom("custom-secret");
    room.setVariant("custom-world");
    expect(room.snapshot().variant).toBe("custom-world");
    expect(room.snapshot().victoryPointsToWin).toBe(12);
    expect(room.snapshot().customMapConfig).toEqual(DEFAULT_CUSTOM_MAP_CONFIG);
    room.setCustomMapConfig(visibleConfig);
    const snapshot = room.snapshot();
    expect(snapshot.customMapConfig).toEqual(visibleConfig);
    room.join("phone-1", { type: "join", secret: "custom-secret", name: "Robin" });
    room.admit("phone-1");
    const phoneSnapshot = room.snapshot("phone-1");
    expect(phoneSnapshot.customMapConfig).toEqual(visibleConfig);
    expect(parseServerMessage({ type: "snapshot", snapshot: phoneSnapshot })).toEqual({ type: "snapshot", snapshot: phoneSnapshot });
    room.addComputer();
    room.addComputer();
    room.addComputer();
    room.setCustomMapConfig(configWith({ wood: 5 }));
    expect(() => room.start()).toThrow("Set up the Custom World map before starting the game.");
    room.setCustomMapConfig(visibleConfig);
    room.start();
    expect(room.game!.variant).toBe("custom-world");
    expect(room.game!.board.tiles.filter(tile => tile.terrain === "wood")).toHaveLength(5);
    expect(() => room.setCustomMapConfig(configWith({ wood: 4 }))).toThrow("The map can only be customized in the lobby.");
  });

  test("switching away and back keeps the last playable configuration", () => {
    const room = new HostRoom("custom-secret");
    room.setVariant("custom-world");
    room.setCustomMapConfig(visibleConfig);
    room.setVariant("original");
    expect(room.snapshot().customMapConfig).toBeUndefined();
    room.setVariant("custom-world");
    const snapshot = room.snapshot();
    expect(snapshot.customMapConfig).toEqual(visibleConfig);
    expect(snapshot.previewBoard!.tiles.filter(tile => tile.terrain === "wool")).toHaveLength(5);
  });
});

describe("Custom World Sabotage build action", () => {
  function finishSetup(config: CustomMapConfig = configWith({ sabotage: true }), seed = 21): GameState {
    const random = randomFromSeed(seed);
    let state = createGame(profiles, random, undefined, "custom-world", 12, config);
    while (state.phase.type.startsWith("setup")) {
      const playerId = state.activePlayerId;
      if (state.phase.type === "setup-settlement") {
        state = applyAction(state, playerId, { type: "place-settlement", vertexId: legalSettlementVertices(state, playerId)[0]! }, random);
      } else if (state.phase.type === "setup-road") {
        const edgeId = state.board.edges.find(edge => !edge.playerId && edge.vertexIds.includes((state.phase as { type: "setup-road"; vertexId: string }).vertexId))!.id;
        state = applyAction(state, playerId, { type: "place-road", edgeId }, random);
      }
    }
    return state;
  }

  test("enables Sabotage in Custom World when configured and keeps the standard 25-card deck", () => {
    const defaultGame = createGame(profiles, randomFromSeed(1), undefined, "custom-world", 12, DEFAULT_CUSTOM_MAP_CONFIG);
    expect(defaultGame.sabotageEnabled).toBe(true);
    expect(defaultGame.developmentDeck).toHaveLength(25);

    const disabledGame = createGame(profiles, randomFromSeed(1), undefined, "custom-world", 12, configWith({ sabotage: false }));
    expect(disabledGame.sabotageEnabled).toBeUndefined();
    expect(disabledGame.developmentDeck).toHaveLength(25);

    const originalGame = createGame(profiles, randomFromSeed(1), undefined, "original");
    expect(originalGame.sabotageEnabled).toBeUndefined();
    expect(originalGame.developmentDeck).toHaveLength(25);
  });

  test("costs 1 of each resource during actions and destroys one opponent road or ship", () => {
    let state = finishSetup();
    const activeId = state.activePlayerId;
    const opponent = state.players.find(player => player.id !== activeId)!;
    const activePlayer = state.players.find(player => player.id === activeId)!;
    const opponentEdges = state.board.edges.filter(edge => edge.playerId === opponent.id);
    expect(opponentEdges.length).toBeGreaterThanOrEqual(2);
    opponentEdges[1]!.kind = "ship";
    const ownEdge = state.board.edges.find(edge => edge.playerId === activeId)!;

    // Cannot sabotage before rolling.
    activePlayer.resources = { ...COSTS.sabotage };
    expect(legalSabotageEdges(state, activeId)).toEqual([]);
    expect(() => applyAction(state, activeId, { type: "sabotage-route", edgeId: opponentEdges[0]!.id }))
      .toThrow("Choose an opponent's road or ship to destroy.");

    // Cannot sabotage without 1 of each resource.
    state.phase = { type: "actions" };
    activePlayer.resources = { wood: 1, brick: 1, wool: 1, grain: 1, ore: 0 };
    expect(() => applyAction(state, activeId, { type: "sabotage-route", edgeId: opponentEdges[0]!.id }))
      .toThrow("You do not have the resources required for this purchase.");

    // With 1 of each resource, cannot target own road.
    activePlayer.resources = { ...COSTS.sabotage };
    expect(legalSabotageEdges(state, activeId)).not.toContain(ownEdge.id);
    expect(() => applyAction(state, activeId, { type: "sabotage-route", edgeId: ownEdge.id }))
      .toThrow("Choose an opponent's road or ship to destroy.");

    // Destroying an opponent's road spends 1 of each resource and stays in actions (no second free road).
    state = applyAction(state, activeId, { type: "sabotage-route", edgeId: opponentEdges[0]!.id });
    expect(state.players.find(player => player.id === activeId)!.resources).toEqual({ wood: 0, brick: 0, wool: 0, grain: 0, ore: 0 });
    expect(state.board.edges.find(edge => edge.id === opponentEdges[0]!.id)!.playerId).toBeNull();
    expect(state.phase).toEqual({ type: "actions" });
    expect(() => applyAction(state, activeId, { type: "sabotage-route", edgeId: opponentEdges[1]!.id }))
      .toThrow("You do not have the resources required for this purchase.");

    // Paying another 1 of each resource can destroy an opponent's ship.
    state.players.find(player => player.id === activeId)!.resources = { ...COSTS.sabotage };
    state = applyAction(state, activeId, { type: "sabotage-route", edgeId: opponentEdges[1]!.id });
    expect(state.board.edges.find(edge => edge.id === opponentEdges[1]!.id)!.playerId).toBeNull();
    expect(state.board.edges.find(edge => edge.id === opponentEdges[1]!.id)!.kind).toBeUndefined();
    expect(state.phase).toEqual({ type: "actions" });
  });

  test("destroys a non-final settlement, protects an opponent's last building, and reduces a city even if last", () => {
    let state = finishSetup();
    const activeId = state.activePlayerId;
    const [firstOpponent, secondOpponent] = state.players.filter(player => player.id !== activeId) as [Player, Player];

    // Reduce firstOpponent to 1 settlement (protected) and secondOpponent to 1 city (targetable).
    const firstBuildings = state.board.vertices.filter(vertex => vertex.building?.playerId === firstOpponent.id);
    firstBuildings[1]!.building = null;
    const secondBuildings = state.board.vertices.filter(vertex => vertex.building?.playerId === secondOpponent.id);
    secondBuildings[1]!.building = null;
    secondBuildings[0]!.building = { playerId: secondOpponent.id, kind: "city" };

    state.phase = { type: "actions" };
    state.players.find(player => player.id === activeId)!.resources = { ...COSTS.sabotage };
    const legalBuildings = legalSabotageVertices(state, activeId);
    expect(legalBuildings).not.toContain(firstBuildings[0]!.id);
    expect(legalBuildings).toContain(secondBuildings[0]!.id);
    expect(() => applyAction(state, activeId, { type: "sabotage-building", vertexId: firstBuildings[0]!.id }))
      .toThrow("Choose an opponent's city or non-final settlement to sabotage.");

    // Reducing secondOpponent's city to a settlement spends 1 of each resource and lowers score by 1.
    const scoreBefore = getScore(state, secondOpponent.id).public;
    state = applyAction(state, activeId, { type: "sabotage-building", vertexId: secondBuildings[0]!.id });
    expect(state.players.find(player => player.id === activeId)!.resources).toEqual({ wood: 0, brick: 0, wool: 0, grain: 0, ore: 0 });
    expect(state.board.vertices.find(vertex => vertex.id === secondBuildings[0]!.id)!.building)
      .toEqual({ playerId: secondOpponent.id, kind: "settlement" });
    expect(getScore(state, secondOpponent.id).public).toBe(scoreBefore - 1);
    expect(state.phase).toEqual({ type: "actions" });

    // Destroying a non-final settlement removes it completely and stays in actions.
    let settlementState = finishSetup();
    const actor = settlementState.activePlayerId;
    const victim = settlementState.players.find(player => player.id !== actor)!;
    const victimSettlement = settlementState.board.vertices.find(vertex => vertex.building?.playerId === victim.id)!;
    settlementState.phase = { type: "actions" };
    settlementState.players.find(player => player.id === actor)!.resources = { ...COSTS.sabotage };
    expect(legalSabotageVertices(settlementState, actor)).toContain(victimSettlement.id);
    settlementState = applyAction(settlementState, actor, { type: "sabotage-building", vertexId: victimSettlement.id });
    expect(settlementState.board.vertices.find(vertex => vertex.id === victimSettlement.id)!.building).toBeNull();
    expect(settlementState.phase).toEqual({ type: "actions" });
  });

  test("rejects Sabotage when disabled or with no targets, and finishes immediately after the last opponent route", () => {
    const disabledState = finishSetup(configWith({ sabotage: false }));
    disabledState.phase = { type: "actions" };
    const disabledActor = disabledState.activePlayerId;
    disabledState.players.find(player => player.id === disabledActor)!.resources = { ...COSTS.sabotage };
    expect(legalSabotageEdges(disabledState, disabledActor)).toEqual([]);
    expect(legalSabotageVertices(disabledState, disabledActor)).toEqual([]);

    const state = finishSetup();
    state.phase = { type: "actions" };
    const activeId = state.activePlayerId;
    for (const edge of state.board.edges) {
      if (edge.playerId && edge.playerId !== activeId) edge.playerId = null;
    }
    // Leave each opponent with only 1 settlement (protected) and 0 routes.
    for (const opponent of state.players.filter(player => player.id !== activeId)) {
      const buildings = state.board.vertices.filter(vertex => vertex.building?.playerId === opponent.id);
      for (const extra of buildings.slice(1)) extra.building = null;
    }
    expect(hasLegalSabotageTarget(state, activeId)).toBe(false);

    // Give one opponent a single road: destroying it finishes immediately without entering sabotage follow-up phase.
    const opponent = state.players.find(player => player.id !== activeId)!;
    const singleEdge = state.board.edges.find(edge => !edge.playerId)!;
    singleEdge.playerId = opponent.id;
    state.players.find(player => player.id === activeId)!.resources = { ...COSTS.sabotage };
    const oneRouteState = applyAction(state, activeId, { type: "sabotage-route", edgeId: singleEdge.id });
    expect(oneRouteState.phase).toEqual({ type: "actions" });
  });

  test("recalculates Longest Route when Sabotage breaks the holder's road", () => {
    let state = finishSetup();
    const activeId = state.activePlayerId;
    const opponent = state.players.find(player => player.id !== activeId)!;
    // Build a continuous 5-edge chain for opponent so they hold Longest Route.
    const startEdge = state.board.edges.find(edge => edge.playerId === opponent.id)!;
    const chain = [startEdge];
    let currentVertexId = startEdge.vertexIds[1];
    while (chain.length < 5) {
      const next = state.board.edges.find(edge =>
        !chain.includes(edge) && !edge.playerId && edge.vertexIds.includes(currentVertexId));
      if (!next) break;
      next.playerId = opponent.id;
      chain.push(next);
      currentVertexId = next.vertexIds[0] === currentVertexId ? next.vertexIds[1] : next.vertexIds[0];
    }
    expect(getLongestRoadLength(state, opponent.id)).toBeGreaterThanOrEqual(5);
    state.awards.longestRoad = opponent.id;
    state.phase = { type: "actions" };
    state.players.find(player => player.id === activeId)!.resources = { ...COSTS.sabotage };
    state = applyAction(state, activeId, { type: "sabotage-route", edgeId: chain[2]!.id });
    expect(getLongestRoadLength(state, opponent.id)).toBeLessThan(5);
    expect(state.awards.longestRoad).toBeNull();
  });

  test("computers play and finish a Custom World game with Sabotage enabled", () => {
    const random = randomFromSeed(19);
    let state = createGame(
      profiles.map(profile => ({ ...profile, control: "computer" })),
      random,
      undefined,
      "custom-world",
      12,
      configWith({ sabotage: true }),
    );
    let actions = 0;
    while (!state.winnerId && actions < 10000) {
      const decision = state.players.map(player => ({ playerId: player.id, action: chooseComputerAction(state, player.id) }))
        .find(decision => decision.action);
      expect(decision).toBeDefined();
      if (!decision?.action) break;
      state = applyAction(state, decision.playerId, decision.action, random);
      actions++;
    }
    expect(state.winnerId).not.toBeNull();
    expect(getScore(state, state.winnerId!).total).toBeGreaterThanOrEqual(12);
  }, 90000);

  test("multiplayer host validates and resolves Sabotage build mode on the shared board", () => {
    const room = new HostRoom("sabotage-secret");
    room.setVariant("custom-world");
    room.setCustomMapConfig(configWith({ sabotage: true }));
    room.join("phone-1", { type: "join", secret: "sabotage-secret", name: "Alex" });
    room.admit("phone-1");
    room.addComputer();
    room.addComputer();
    room.start();
    // Advance past setup using scripted placements.
    while (room.game!.phase.type.startsWith("setup")) {
      const current = room.game!.players.find(player => player.id === room.game!.activePlayerId)!;
      if (current.control === "computer") {
        room.performComputer();
      } else if (room.game!.phase.type === "setup-settlement") {
        room.performBoard({ type: "place-settlement", vertexId: room.snapshot().boardTargets!.vertices[0]! });
      } else if (room.game!.phase.type === "setup-road") {
        room.performBoard({ type: "place-road", edgeId: room.snapshot().boardTargets!.edges[0]! });
      }
    }
    const humanId = room.snapshot("phone-1").playerId!;
    room.game!.activePlayerId = humanId;
    room.game!.phase = { type: "actions" };
    room.game!.turnNumber = 2;
    room.game!.players.find(player => player.id === humanId)!.resources = { ...COSTS.sabotage };
    room.game!.bank = { wood: 18, brick: 18, wool: 18, grain: 18, ore: 18 };
    room.version++;

    // Phone selects Sabotage build mode.
    const selectResult = room.command("phone-1", {
      type: "select-build", requestId: "req-select", version: room.version, piece: "sabotage",
    });
    expect(selectResult.error).toBeNull();
    const hostSabotageSnapshot = room.snapshot();
    const sabotageSnapshot = room.snapshot("phone-1");
    expect(sabotageSnapshot.buildMode).toBe("sabotage");
    expect(sabotageSnapshot.game!.sabotageEnabled).toBe(true);
    expect(sabotageSnapshot.game!.capabilities!.canPlace.sabotage).toBe(true);
    expect(hostSabotageSnapshot.boardTargets!.edges.length).toBeGreaterThan(0);
    expect(hostSabotageSnapshot.boardTargets!.vertices.length).toBeGreaterThan(0);
    expect(parseServerMessage({ type: "snapshot", snapshot: sabotageSnapshot })).toEqual({ type: "snapshot", snapshot: sabotageSnapshot });

    // Phone cannot execute board sabotage directly.
    const phoneSabotage = room.command("phone-1", {
      type: "action", requestId: "req-illegal", version: room.version,
      action: { type: "sabotage-building", vertexId: hostSabotageSnapshot.boardTargets!.vertices[0]! },
    });
    expect(phoneSabotage.error).not.toBeNull();

    // Shared board resolves Sabotage building destruction and spends 1 of each resource.
    const targetVertexId = hostSabotageSnapshot.boardTargets!.vertices[0]!;
    room.performBoard({ type: "sabotage-building", vertexId: targetVertexId });
    expect(room.game!.board.vertices.find(vertex => vertex.id === targetVertexId)!.building).toBeNull();
    expect(room.game!.players.find(player => player.id === humanId)!.resources).toEqual({ wood: 0, brick: 0, wool: 0, grain: 0, ore: 0 });
    expect(room.game!.players.find(player => player.id === humanId)!.sabotagesPlayed).toBe(1);
    expect(room.game!.phase).toEqual({ type: "actions" });
    expect(room.buildMode).toBeNull();

    const afterSabotageSnapshot = room.snapshot("phone-1");
    expect(afterSabotageSnapshot.game!.players.find(player => player.id === humanId)!.sabotagesPlayed).toBe(1);
    expect(afterSabotageSnapshot.privatePlayer!.sabotagesPlayed).toBe(1);
    expect(afterSabotageSnapshot.game!.awards.masterSaboteur).toBeNull();
    expect(parseServerMessage({ type: "snapshot", snapshot: afterSabotageSnapshot })).toEqual({ type: "snapshot", snapshot: afterSabotageSnapshot });
  });

  test("tracks sabotagesPlayed and awards Master Saboteur (+2 VP) at 3 sabotages with tie and transfer rules", () => {
    let state = finishSetup();
    const firstId = state.activePlayerId;
    const secondId = state.players.find(player => player.id !== firstId)!.id;
    const firstPlayer = () => state.players.find(player => player.id === firstId)!;
    const secondPlayer = () => state.players.find(player => player.id === secondId)!;

    expect(firstPlayer().sabotagesPlayed).toBe(0);
    expect(state.awards.masterSaboteur).toBeNull();
    expect(getScore(state, firstId).masterSaboteur).toBe(0);

    // Ensure plenty of opponent targets exist for 7 sabotages total.
    const thirdId = state.players.find(player => player.id !== firstId && player.id !== secondId)!.id;
    for (const edge of state.board.edges.filter(edge => !edge.playerId).slice(0, 8)) {
      edge.playerId = thirdId;
    }

    state.phase = { type: "actions" };
    const scoreBefore = getScore(state, firstId).public;

    // 1st and 2nd sabotages increment count without awarding Master Saboteur.
    for (let step = 1; step <= 2; step++) {
      firstPlayer().resources = { ...COSTS.sabotage };
      const targetEdgeId = legalSabotageEdges(state, firstId)[0]!;
      state = applyAction(state, firstId, { type: "sabotage-route", edgeId: targetEdgeId });
      expect(firstPlayer().sabotagesPlayed).toBe(step);
      expect(state.awards.masterSaboteur).toBeNull();
      expect(getScore(state, firstId).public).toBe(scoreBefore);
    }

    // 3rd sabotage claims Master Saboteur (+2 VP).
    firstPlayer().resources = { ...COSTS.sabotage };
    state = applyAction(state, firstId, { type: "sabotage-route", edgeId: legalSabotageEdges(state, firstId)[0]! });
    expect(firstPlayer().sabotagesPlayed).toBe(3);
    expect(state.awards.masterSaboteur).toBe(firstId);
    expect(getScore(state, firstId).masterSaboteur).toBe(2);
    expect(getScore(state, firstId).public).toBe(scoreBefore + 2);
    expect(state.log.some(entry => entry.key === "{player} takes {award}." && entry.parameters?.award === "Master Saboteur")).toBe(true);

    // Second player reaching 3 sabotages ties and does NOT take the award.
    state.activePlayerId = secondId;
    secondPlayer().sabotagesPlayed = 2;
    secondPlayer().resources = { ...COSTS.sabotage };
    state = applyAction(state, secondId, { type: "sabotage-route", edgeId: legalSabotageEdges(state, secondId)[0]! });
    expect(secondPlayer().sabotagesPlayed).toBe(3);
    expect(state.awards.masterSaboteur).toBe(firstId);
    expect(getScore(state, secondId).masterSaboteur).toBe(0);

    // Second player reaching 4 sabotages surpasses and steals Master Saboteur (+2 VP).
    const secondScoreBefore = getScore(state, secondId).public;
    secondPlayer().resources = { ...COSTS.sabotage };
    state = applyAction(state, secondId, { type: "sabotage-route", edgeId: legalSabotageEdges(state, secondId)[0]! });
    expect(secondPlayer().sabotagesPlayed).toBe(4);
    expect(state.awards.masterSaboteur).toBe(secondId);
    expect(getScore(state, firstId).masterSaboteur).toBe(0);
    expect(getScore(state, secondId).masterSaboteur).toBe(2);
    expect(getScore(state, secondId).public).toBe(secondScoreBefore + 2);
  });

  test("claiming Master Saboteur on the 3rd sabotage can immediately win the game", () => {
    let state = finishSetup();
    const activeId = state.activePlayerId;
    const activePlayer = state.players.find(player => player.id === activeId)!;
    state.victoryPointsToWin = 4; // Player has 2 settlements (2 VP) -> +2 VP from Master Saboteur wins.
    state.phase = { type: "actions" };
    activePlayer.sabotagesPlayed = 2;
    activePlayer.resources = { ...COSTS.sabotage };
    state = applyAction(state, activeId, { type: "sabotage-route", edgeId: legalSabotageEdges(state, activeId)[0]! });
    expect(state.awards.masterSaboteur).toBe(activeId);
    expect(getScore(state, activeId).total).toBe(4);
    expect(state.winnerId).toBe(activeId);
    expect(state.phase).toEqual({ type: "finished" });
  });
});

describe("Custom World Tornado", () => {
  const tornadoConfig = configWith({ tornado: true });
  const producingTerrains = ["wood", "brick", "wool", "grain", "ore", "gold"];

  function tornadoCandidates(state: GameState, tile: Tile): Tile[] {
    return adjacentTiles(state.board, tile).filter(tile => {
      const terrain = underlyingTerrain(state.board, tile);
      return terrain !== undefined && terrain !== "volcano" && tile.id !== state.robberTileId && tile.id !== state.pirateTileId;
    });
  }

  function scriptedRandom(values: number[]): () => number {
    let index = 0;
    return () => index < values.length ? values[index++]! : 0.5;
  }

  function rollRandom(total: number, destinationFraction?: number): () => number {
    const first = Math.max(1, Math.min(6, Math.floor(total / 2)));
    return scriptedRandom([(first - 0.5) / 6, (total - first - 0.5) / 6, ...(destinationFraction === undefined ? [] : [destinationFraction])]);
  }

  function finishTornadoSetup(seed = 31): GameState {
    const random = randomFromSeed(seed);
    let state = createGame(profiles, random, undefined, "custom-world", 12, tornadoConfig);
    while (state.phase.type.startsWith("setup")) {
      const playerId = state.activePlayerId;
      if (state.phase.type === "setup-settlement") {
        state = applyAction(state, playerId, { type: "place-settlement", vertexId: legalSettlementVertices(state, playerId)[0]! }, random);
      } else if (state.phase.type === "setup-road") {
        const edgeId = state.board.edges.find(edge => !edge.playerId && edge.vertexIds.includes((state.phase as { type: "setup-road"; vertexId: string }).vertexId))!.id;
        state = applyAction(state, playerId, { type: "place-road", edgeId }, random);
      }
    }
    return state;
  }

  function resolveGoldChoices(state: GameState): GameState {
    while (state.phase.type === "gold") {
      const playerId = Object.keys(state.phase.required)[0]!;
      const resources = emptyResources();
      let remaining = Math.min(state.phase.required[playerId]!, RESOURCES.reduce((total, resource) => total + state.bank[resource], 0));
      for (const resource of RESOURCES) {
        resources[resource] = Math.min(remaining, state.bank[resource]);
        remaining -= resources[resource];
      }
      state = applyAction(state, playerId, { type: "choose-gold", resources });
    }
    return state;
  }

  function moveRobberAside(state: GameState): GameState {
    if (state.phase.type !== "robber") return state;
    const playerId = state.activePlayerId;
    const landTileId = legalRobberOrPirateTiles(state).find(id => state.board.tiles.find(tile => tile.id === id)!.terrain !== "sea")!;
    state = applyAction(state, playerId, { type: "move-robber", tileId: landTileId });
    if (state.phase.type === "steal") state = applyAction(state, playerId, { type: "steal", playerId: state.phase.victimIds[0]! });
    return state;
  }

  function clearPieces(state: GameState): void {
    for (const vertex of state.board.vertices) vertex.building = null;
    for (const edge of state.board.edges) {
      edge.playerId = null;
      delete edge.kind;
    }
  }

  function tileOf(state: GameState, tileId: string | null | undefined): Tile {
    return state.board.tiles.find(tile => tile.id === tileId)!;
  }

  test("starts on a random resource or gold hex when enabled and is absent otherwise", () => {
    const enabled = createGame(profiles, randomFromSeed(1), undefined, "custom-world", 12, tornadoConfig);
    expect(enabled.tornadoEnabled).toBe(true);
    const startTile = tileOf(enabled, enabled.tornadoTileId);
    expect(producingTerrains).toContain(startTile.terrain);
    expect(startTile.id).not.toBe(enabled.robberTileId);

    const disabled = createGame(profiles, randomFromSeed(1), undefined, "custom-world", 12, configWith({ tornado: false }));
    expect(disabled.tornadoEnabled).toBeUndefined();
    expect(disabled.tornadoTileId).toBeUndefined();
    let state = disabled;
    state.phase = { type: "roll" };
    state.turnNumber = 1;
    state = applyAction(state, state.activePlayerId, { type: "roll" }, rollRandom(7));
    expect(state.dice).toEqual([3, 4]);
    expect(state.tornadoTileId).toBeUndefined();
  });

  test("walks to one random adjacent hex on a seven, never onto a volcano or a hex holding the robber or pirate, and stays put otherwise", () => {
    let state = finishTornadoSetup();
    const startTile = tileOf(state, state.tornadoTileId);
    const pirateTile = adjacentTiles(state.board, startTile).find(tile => tile.terrain === "sea");
    if (pirateTile) state.pirateTileId = pirateTile.id;
    const candidates = tornadoCandidates(state, startTile);
    expect(candidates.length).toBeGreaterThan(1);
    expect(candidates.map(tile => tile.id)).not.toContain(state.pirateTileId);

    const mover = state.activePlayerId;
    state = applyAction(state, mover, { type: "roll" }, rollRandom(7, (candidates.length - 1 + 0.5) / candidates.length));
    expect(state.dice).toEqual([3, 4]);
    const landedId = state.tornadoTileId!;
    expect(landedId).toBe(candidates.at(-1)!.id);
    expect(adjacentTiles(state.board, startTile).map(tile => tile.id)).toContain(landedId);
    expect(landedId).not.toBe(startTile.id);
    expect(landedId).not.toBe(state.robberTileId);
    expect(landedId).not.toBe(state.pirateTileId);
    expect(tileOf(state, landedId).terrain).not.toBe("volcano");
    expect(state.log.some(entry => entry.key === "A tornado touches down harmlessly.")).toBe(true);

    // The roller must still move the robber, but never onto the tornado.
    expect(state.phase.type).toBe("robber");
    expect(legalRobberOrPirateTiles(state)).not.toContain(landedId);
    expect(() => applyAction(state, mover, { type: "move-robber", tileId: landedId })).toThrow("Move the robber to a different land hex, including the desert.");
    expect(() => applyAction(state, mover, { type: "move-pirate", tileId: landedId })).toThrow("Move the pirate to a different sea hex.");
    state = moveRobberAside(state);
    expect(state.robberTileId).not.toBe(landedId);

    // An ordinary roll leaves the tornado where it is.
    state = applyAction(state, state.activePlayerId, { type: "end-turn" });
    state = resolveGoldChoices(applyAction(state, state.activePlayerId, { type: "roll" }, rollRandom(4)));
    expect(state.dice).toEqual([2, 2]);
    expect(state.tornadoTileId).toBe(landedId);

    // A Knight moves the robber only.
    state = applyAction(state, state.activePlayerId, { type: "end-turn" });
    const knightPlayer = state.players.find(player => player.id === state.activePlayerId)!;
    knightPlayer.developmentCards.push({ id: "development-knight-test", kind: "knight", purchasedTurn: state.turnNumber - 1 });
    state = applyAction(state, knightPlayer.id, { type: "play-development", cardId: "development-knight-test" });
    expect(state.phase.type).toBe("robber");
    expect(state.tornadoTileId).toBe(landedId);
  });

  test("where it lands every city becomes a settlement, settlements and routes are destroyed, and a player's last building is spared", () => {
    let state = finishTornadoSetup();
    const [first, second, third] = state.players as [Player, Player, Player];
    const startTile = tileOf(state, state.tornadoTileId);
    const candidates = tornadoCandidates(state, startTile);
    const destination = candidates.find(tile => isResource(tile.terrain) || tile.terrain === "gold")!;
    clearPieces(state);
    const corners = destination.vertexIds.map(id => state.board.vertices.find(vertex => vertex.id === id)!);
    corners[0]!.building = { playerId: first.id, kind: "city" };
    corners[1]!.building = { playerId: first.id, kind: "settlement" };
    corners[2]!.building = { playerId: second.id, kind: "settlement" };
    corners[3]!.building = { playerId: third.id, kind: "settlement" };
    corners[4]!.building = { playerId: third.id, kind: "settlement" };
    const routes = state.board.edges.filter(edge => edge.vertexIds.every(id => destination.vertexIds.includes(id)));
    routes[0]!.playerId = first.id;
    routes[1]!.playerId = second.id;
    routes[1]!.kind = "ship";
    state.shipsBuiltThisTurn = [routes[1]!.id];

    state = applyAction(state, state.activePlayerId, { type: "roll" }, rollRandom(7, (candidates.indexOf(destination) + 0.5) / candidates.length));
    expect(state.tornadoTileId).toBe(destination.id);
    const landedCorners = destination.vertexIds.map(id => state.board.vertices.find(vertex => vertex.id === id)!);
    expect(landedCorners[0]!.building).toEqual({ playerId: first.id, kind: "settlement" });
    expect(landedCorners[1]!.building).toBeNull();
    expect(landedCorners[2]!.building).toEqual({ playerId: second.id, kind: "settlement" });
    expect(landedCorners[3]!.building).toBeNull();
    expect(landedCorners[4]!.building).toEqual({ playerId: third.id, kind: "settlement" });
    const landedRoutes = routes.map(route => state.board.edges.find(edge => edge.id === route.id)!);
    expect(landedRoutes.slice(0, 2).map(route => route.playerId)).toEqual([null, null]);
    expect(landedRoutes[1]!.kind).toBeUndefined();
    expect(state.shipsBuiltThisTurn).toEqual([]);
    const tornadoLog = state.log.filter(entry => entry.key.includes("tornado"));
    expect(tornadoLog.map(entry => [entry.key, entry.parameters?.victim])).toEqual([
      ["The tornado reduces {victim}'s city to a settlement.", first.name],
      ["The tornado destroys {victim}'s settlement.", first.name],
      ["The tornado spares {victim}'s last settlement.", second.name],
      ["The tornado destroys {victim}'s settlement.", third.name],
      ["The tornado spares {victim}'s last settlement.", third.name],
      ["The tornado destroys {victim}'s road.", first.name],
      ["The tornado destroys {victim}'s ship.", second.name],
    ]);
  });

  test("a sea landing destroys coastal buildings and routes on that hex", () => {
    let state = finishTornadoSetup();
    const startTile = tileOf(state, state.tornadoTileId);
    const candidates = tornadoCandidates(state, startTile);
    const sea = candidates.find(tile => tile.terrain === "sea");
    if (!sea) return;
    clearPieces(state);
    const coastal = state.board.vertices.find(vertex => sea.vertexIds.includes(vertex.id))!;
    const [first, second] = state.players as [Player, Player];
    coastal.building = { playerId: first.id, kind: "city" };
    const extra = state.board.vertices.find(vertex => !sea.vertexIds.includes(vertex.id))!;
    extra.building = { playerId: first.id, kind: "settlement" };
    const route = state.board.edges.find(edge => edge.vertexIds.every(id => sea.vertexIds.includes(id)))!;
    route.playerId = second.id;
    route.kind = "ship";
    state = applyAction(state, state.activePlayerId, { type: "roll" }, rollRandom(7, (candidates.indexOf(sea) + 0.5) / candidates.length));
    expect(state.tornadoTileId).toBe(sea.id);
    expect(state.board.vertices.find(vertex => vertex.id === coastal.id)!.building).toEqual({ playerId: first.id, kind: "settlement" });
    expect(state.board.edges.find(edge => edge.id === route.id)!.playerId).toBeNull();
    expect(state.log.some(entry => entry.key === "The tornado destroys {victim}'s ship.")).toBe(true);
  });

  test("stops production on its hex until it moves on", () => {
    let state = finishTornadoSetup();
    const owner = state.players[0]!;
    clearPieces(state);
    const blocked = state.board.tiles.find(tile => isResource(tile.terrain) && tile.number !== null && tile.id !== state.robberTileId)!;
    const resource = blocked.terrain as Resource;
    state.tornadoTileId = blocked.id;
    state.phase = { type: "roll" };
    state.turnNumber = 1;
    state.board.vertices.find(vertex => vertex.id === blocked.vertexIds[0])!.building = { playerId: owner.id, kind: "settlement" };
    const number = blocked.number!;

    const beforeBlockedRoll = state;
    state = resolveGoldChoices(applyAction(state, state.activePlayerId, { type: "roll" }, rollRandom(number)));
    expect(getRollOutcome(beforeBlockedRoll, state).tornadoBlockedTileIds).toEqual([blocked.id]);
    expect(state.players.find(player => player.id === owner.id)!.resources[resource]).toBe(0);

    state.tornadoTileId = state.board.tiles.find(tile => isResource(tile.terrain) && tile.id !== blocked.id)!.id;
    state = applyAction(state, state.activePlayerId, { type: "end-turn" });
    const beforeOpenRoll = state;
    state = resolveGoldChoices(applyAction(state, state.activePlayerId, { type: "roll" }, rollRandom(number)));
    expect(getRollOutcome(beforeOpenRoll, state).tornadoBlockedTileIds).toBeUndefined();
    expect(state.players.find(player => player.id === owner.id)!.resources[resource]).toBe(1);
  });

  test("in fog the tornado starts hidden, moves silently, and only strikes once it steps onto a revealed hex", () => {
    let state = createGame(profiles, randomFromSeed(41), undefined, "custom-world", 12, configWith({ tornado: true, fog: true }));
    expect(state.phase.type).toBe("setup-reveal");
    const seats = state.players.map(player => ({ id: player.id, name: player.name, color: player.color, control: player.control, connected: true }));
    const startTile = tileOf(state, state.tornadoTileId);
    expect(startTile.terrain).toBe("fog");
    expect(producingTerrains).toContain(underlyingTerrain(state.board, startTile)!);
    expect(publicGame(state, seats, "game-1").tornadoTileId).toBeNull();

    // Hidden in fog: it still walks one hex per seven, without damage or log entries.
    state.phase = { type: "roll" };
    state.turnNumber = 1;
    const hiddenCandidates = tornadoCandidates(state, startTile);
    const hiddenDestination = hiddenCandidates[0]!;
    expect(hiddenDestination.terrain).toBe("fog");
    state = applyAction(state, state.activePlayerId, { type: "roll" }, rollRandom(7, 0.5 / hiddenCandidates.length));
    expect(state.tornadoTileId).toBe(hiddenDestination.id);
    expect(state.log.some(entry => entry.key.includes("tornado"))).toBe(false);
    expect(publicGame(state, seats, "game-1").tornadoTileId).toBeNull();

    // Exploring the tornado's cell uncovers it without destruction.
    const hiddenDiscovery = state.board.fogDiscoveriesByTileId![hiddenDestination.id]!;
    state.board.tiles.find(tile => tile.id === hiddenDestination.id)!.terrain = hiddenDiscovery.terrain;
    expect(publicGame(state, seats, "game-1").tornadoTileId).toBe(hiddenDestination.id);
    state.board.tiles.find(tile => tile.id === hiddenDestination.id)!.terrain = "fog";
    expect(publicGame(state, seats, "game-1").tornadoTileId).toBeNull();

    // Stepping out of the fog onto a revealed hex strikes that hex and shows the tornado.
    state = applyAction(state, state.activePlayerId, { type: "end-turn" });
    const from = tileOf(state, state.tornadoTileId);
    const candidates = tornadoCandidates(state, from);
    const revealed = candidates.find(tile => {
      const terrain = underlyingTerrain(state.board, tile);
      return terrain !== "gold" && terrain !== "desert" && terrain !== "sea" && terrain !== "volcano";
    })!;
    const discovery = state.board.fogDiscoveriesByTileId![revealed.id]!;
    revealed.terrain = discovery.terrain;
    revealed.number = discovery.number;
    delete state.board.fogDiscoveriesByTileId![revealed.id];
    const [first, second] = state.players as [Player, Player, Player];
    const corner = state.board.vertices.find(vertex => vertex.id === revealed.vertexIds[0])!;
    corner.building = { playerId: first.id, kind: "settlement" };
    state.board.vertices.find(vertex => vertex.id === revealed.vertexIds[1])!.building = { playerId: first.id, kind: "city" };
    state.board.vertices.find(vertex => !revealed.vertexIds.includes(vertex.id))!.building = { playerId: second.id, kind: "settlement" };
    state = applyAction(state, state.activePlayerId, { type: "roll" }, rollRandom(7, (candidates.indexOf(revealed) + 0.5) / candidates.length));
    expect(state.tornadoTileId).toBe(revealed.id);
    expect(state.board.vertices.find(vertex => vertex.id === corner.id)!.building).toBeNull();
    expect(state.board.vertices.find(vertex => vertex.id === revealed.vertexIds[1])!.building).toEqual({ playerId: first.id, kind: "settlement" });
    expect(publicGame(state, seats, "game-1").tornadoTileId).toBe(revealed.id);
    expect(state.log.some(entry => entry.key === "The tornado destroys {victim}'s settlement.")).toBe(true);
  });

  test("the host publishes the tornado, phones validate it, and tornado damage is never reported as sabotage", () => {
    const room = new HostRoom("tornado-secret");
    room.setVariant("custom-world");
    room.setCustomMapConfig(tornadoConfig);
    room.join("phone-1", { type: "join", secret: "tornado-secret", name: "Alex" });
    room.admit("phone-1");
    room.addComputer();
    room.addComputer();
    room.start();
    const game = room.game!;
    expect(game.tornadoEnabled).toBe(true);
    const snapshot = room.snapshot("phone-1");
    expect(snapshot.game!.tornadoEnabled).toBe(true);
    expect(snapshot.game!.tornadoTileId).toBe(game.tornadoTileId);
    expect(parseServerMessage({ type: "snapshot", snapshot })).toEqual({ type: "snapshot", snapshot });
    expect(() => parseServerMessage({ type: "snapshot", snapshot: { ...snapshot, game: { ...snapshot.game!, tornadoTileId: "not a tile" } } }))
      .toThrow("The host sent an invalid network message.");

    const humanId = snapshot.playerId!;
    const computer = game.players.find(player => player.control === "computer")!;
    const destination = tornadoCandidates(game, tileOf(game, game.tornadoTileId))[0]!;
    clearPieces(game);
    for (const vertexId of destination.vertexIds.slice(0, 2)) {
      game.board.vertices.find(vertex => vertex.id === vertexId)!.building = { playerId: humanId, kind: "settlement" };
    }
    game.activePlayerId = computer.id;
    game.phase = { type: "roll" };
    game.turnNumber = 1;
    const previous = room.snapshot("phone-1").game!;
    room.game = applyAction(game, computer.id, { type: "roll" }, rollRandom(7, 0.5 / tornadoCandidates(game, tileOf(game, game.tornadoTileId)).length));
    room.version++;
    const next = room.snapshot("phone-1").game!;
    expect(next.tornadoTileId).toBe(destination.id);
    expect(next.capabilities!.pieceCounts.settlements).toBe(1);
    expect(room.snapshot().game!.board!.vertices.filter(vertex => vertex.building?.playerId === humanId)).toHaveLength(1);
    expect(detectPlayerSabotages(previous, next, humanId, () => 1)).toEqual([]);
    expect(parseServerMessage({ type: "snapshot", snapshot: room.snapshot("phone-1") })).toEqual({ type: "snapshot", snapshot: room.snapshot("phone-1") });
  });

  test("disallows building, upgrading, and moving ships on the visible tornado hex during setup and normal play", () => {
    const state = createGame(profiles, randomFromSeed(1), undefined, "custom-world", 12, tornadoConfig);
    const tornadoTile = tileOf(state, state.tornadoTileId);
    const tornadoBorderEdges = state.board.edges.filter(edge => edge.vertexIds.every(id => tornadoTile.vertexIds.includes(id)));
    expect(tornadoBorderEdges).toHaveLength(6);

    const legalVertices = legalSettlementVertices(state, state.activePlayerId);
    for (const cornerId of tornadoTile.vertexIds) {
      expect(legalVertices).not.toContain(cornerId);
    }
    expect(() => applyAction(state, state.activePlayerId, { type: "place-settlement", vertexId: tornadoTile.vertexIds[0]! }))
      .toThrow("Choose an empty legal intersection");

    // Pick a setup corner whose outer edge shares one vertex with the tornado hex; only border edges of the tornado hex are blocked.
    const adjacentOutsideVertex = state.board.vertices.find(vertex =>
      legalVertices.includes(vertex.id) &&
      vertex.edgeIds.some(edgeId => {
        const edge = state.board.edges.find(candidate => candidate.id === edgeId)!;
        return edge.vertexIds.some(otherId => tornadoTile.vertexIds.includes(otherId));
      }),
    )!;
    const afterSettlement = applyAction(state, state.activePlayerId, { type: "place-settlement", vertexId: adjacentOutsideVertex.id });
    const setupRoads = legalRoadEdges(afterSettlement, afterSettlement.activePlayerId);
    expect(setupRoads.length).toBeGreaterThan(0);
    for (const borderEdge of tornadoBorderEdges) {
      expect(setupRoads).not.toContain(borderEdge.id);
    }

    // Even if a vertex on the tornado hex were placed in setup-road state, only the 6 border edges of the tornado hex are excluded.
    const syntheticSetupRoad = structuredClone(state);
    syntheticSetupRoad.phase = { type: "setup-road", vertexId: tornadoTile.vertexIds[0]! };
    const roadOptionsFromCorner = legalRoadEdges(syntheticSetupRoad, syntheticSetupRoad.activePlayerId);
    for (const borderEdge of tornadoBorderEdges) {
      expect(roadOptionsFromCorner).not.toContain(borderEdge.id);
    }
    expect(roadOptionsFromCorner.length).toBeGreaterThan(0);

    // Post-setup builds (roads, road-building, settlements, city upgrades) are also blocked on the tornado hex.
    const postSetup = finishTornadoSetup();
    clearPieces(postSetup);
    postSetup.phase = { type: "actions" };
    const actor = postSetup.activePlayerId;
    const activePlayer = postSetup.players.find(player => player.id === actor)!;
    activePlayer.resources = { wood: 4, brick: 4, wool: 4, grain: 4, ore: 4 };
    const activeTornadoTile = tileOf(postSetup, postSetup.tornadoTileId);
    const reachableVertex = postSetup.board.vertices.find(vertex =>
      activeTornadoTile.vertexIds.includes(vertex.id))!;
    const borderEdge = postSetup.board.edges.find(edge =>
      edge.vertexIds.includes(reachableVertex.id) &&
      edge.vertexIds.every(id => activeTornadoTile.vertexIds.includes(id)))!;
    const neighborVertexId = borderEdge.vertexIds.find(id => id !== reachableVertex.id)!;
    const feederEdge = postSetup.board.edges.find(edge =>
      edge.vertexIds.includes(neighborVertexId) &&
      !edge.vertexIds.every(id => activeTornadoTile.vertexIds.includes(id)))!;
    feederEdge.playerId = actor;
    delete feederEdge.kind;

    expect(legalRoadEdges(postSetup, actor)).not.toContain(borderEdge.id);
    expect(() => applyAction(postSetup, actor, { type: "place-road", edgeId: borderEdge.id }))
      .toThrow("Choose an empty edge connected to your own network");

    const roadBuildingState = structuredClone(postSetup);
    roadBuildingState.phase = { type: "road-building", remaining: 2, returnPhase: "actions" };
    expect(legalRoadEdges(roadBuildingState, actor)).not.toContain(borderEdge.id);

    expect(legalSettlementVertices(postSetup, actor)).not.toContain(neighborVertexId);
    expect(() => applyAction(postSetup, actor, { type: "place-settlement", vertexId: neighborVertexId }))
      .toThrow("Choose an empty legal intersection");

    // A surviving settlement on the tornado hex (not adjacent to neighborVertexId) cannot be upgraded to a city while the tornado remains there.
    const survivingCorner = postSetup.board.vertices.find(vertex =>
      activeTornadoTile.vertexIds.includes(vertex.id) &&
      vertex.id !== neighborVertexId &&
      vertex.id !== reachableVertex.id &&
      !postSetup.board.edges.some(edge => edge.vertexIds.includes(neighborVertexId) && edge.vertexIds.includes(vertex.id)))!;
    survivingCorner.building = { playerId: actor, kind: "settlement" };
    expect(legalCityVertices(postSetup, actor)).not.toContain(survivingCorner.id);
    expect(() => applyAction(postSetup, actor, { type: "place-city", vertexId: survivingCorner.id }))
      .toThrow("Upgrade one of your settlements after rolling");

    // Ships cannot be built on, moved onto, or moved off border edges of a visible tornado hex.
    const seaTornadoState = structuredClone(postSetup);
    clearPieces(seaTornadoState);
    const isSeaEdge = (edge: (typeof seaTornadoState.board.edges)[number]) =>
      seaTornadoState.board.tiles.some(tile => tile.terrain === "sea" && edge.vertexIds.every(id => tile.vertexIds.includes(id)));
    const seaGeometry = seaTornadoState.board.tiles
      .filter(tile => tile.terrain === "sea")
      .flatMap(tile =>
        seaTornadoState.board.edges
          .filter(edge => edge.vertexIds.every(id => tile.vertexIds.includes(id)))
          .flatMap(seaBorderEdge =>
            seaBorderEdge.vertexIds.flatMap(sharedCornerId =>
              seaTornadoState.board.edges
                .filter(edge =>
                  edge.id !== seaBorderEdge.id && edge.vertexIds.includes(sharedCornerId) &&
                  !edge.vertexIds.every(id => tile.vertexIds.includes(id)) && isSeaEdge(edge))
                .flatMap(adjacentSeaEdge => {
                  const farCornerId = adjacentSeaEdge.vertexIds.find(id => id !== sharedCornerId)!;
                  return seaTornadoState.board.edges
                    .filter(edge =>
                      edge.id !== adjacentSeaEdge.id && edge.vertexIds.includes(farCornerId) &&
                      !edge.vertexIds.every(id => tile.vertexIds.includes(id)) && isSeaEdge(edge))
                    .map(outerSeaEdge => ({ coastalTile: tile, seaBorderEdge, adjacentSeaEdge, outerSeaEdge }));
                }),
            ),
          ),
      )[0]!;
    const { coastalTile, seaBorderEdge, adjacentSeaEdge, outerSeaEdge } = seaGeometry;
    seaTornadoState.tornadoTileId = coastalTile.id;
    seaTornadoState.pirateTileId = null;
    adjacentSeaEdge.playerId = actor;
    adjacentSeaEdge.kind = "ship";
    expect(legalShipEdges(seaTornadoState, actor)).not.toContain(seaBorderEdge.id);
    expect(() => applyAction(seaTornadoState, actor, { type: "place-ship", edgeId: seaBorderEdge.id }))
      .toThrow("Choose an empty sea or coastal edge");

    outerSeaEdge.playerId = actor;
    outerSeaEdge.kind = "ship";
    expect(legalShipDestinations(seaTornadoState, actor, outerSeaEdge.id)).not.toContain(seaBorderEdge.id);

    seaBorderEdge.playerId = actor;
    seaBorderEdge.kind = "ship";
    expect(movableShipEdges(seaTornadoState, actor)).not.toContain(seaBorderEdge.id);

    // Once the tornado moves away to another hex, building and upgrading resume normally.
    const otherTile = postSetup.board.tiles.find(tile =>
      tile.id !== activeTornadoTile.id &&
      !tile.vertexIds.includes(neighborVertexId) &&
      !tile.vertexIds.includes(reachableVertex.id) &&
      !tile.vertexIds.includes(survivingCorner.id))!;
    postSetup.tornadoTileId = otherTile.id;
    expect(legalRoadEdges(postSetup, actor)).toContain(borderEdge.id);
    expect(legalSettlementVertices(postSetup, actor)).toContain(neighborVertexId);
    expect(legalCityVertices(postSetup, actor)).toContain(survivingCorner.id);

    // Computer players also respect the tornado block and do not choose illegal builds on the tornado hex.
    const aiState = structuredClone(postSetup);
    aiState.tornadoTileId = activeTornadoTile.id;
    aiState.players.find(player => player.id === actor)!.control = "computer";
    const aiAction = chooseComputerAction(aiState, actor);
    expect(aiAction).not.toEqual({ type: "place-city", vertexId: survivingCorner.id });
    expect(aiAction).not.toEqual({ type: "place-settlement", vertexId: neighborVertexId });
    expect(aiAction).not.toEqual({ type: "place-road", edgeId: borderEdge.id });
  });

  test("revealing the hidden tornado cell during fog setup keeps setup-reveal active and excludes tiles left with no legal corners", () => {
    const state = createGame(profiles, randomFromSeed(41), undefined, "custom-world", 12, configWith({ tornado: true, fog: true }));
    const tornadoId = state.tornadoTileId!;
    const actor = state.activePlayerId;
    expect(legalSetupRevealTiles(state, actor)).toContain(tornadoId);

    // While the tornado is still hidden under fog, its hex does not leak by blocking normal builds.
    const hiddenPlay = structuredClone(state);
    hiddenPlay.phase = { type: "actions" };
    const hiddenTornadoTile = tileOf(hiddenPlay, tornadoId);
    const hiddenCorner = hiddenPlay.board.vertices.find(vertex => hiddenTornadoTile.vertexIds.includes(vertex.id))!;
    hiddenCorner.building = { playerId: actor, kind: "settlement" };
    expect(legalCityVertices(hiddenPlay, actor)).toContain(hiddenCorner.id);

    let afterReveal = applyAction(state, actor, { type: "reveal-tile", tileId: tornadoId });
    expect(afterReveal.log.some(entry => entry.key === "{player} finds the tornado. Choose another starting cell.")).toBe(true);
    if (afterReveal.phase.type === "gold") {
      afterReveal = applyAction(afterReveal, actor, { type: "choose-gold", resources: { wood: 1, brick: 0, wool: 0, grain: 0, ore: 0 } });
    }
    expect(afterReveal.phase).toEqual({ type: "setup-reveal" });
    expect(legalSetupRevealTiles(afterReveal, actor)).not.toContain(tornadoId);
    const tornadoTile = tileOf(afterReveal, tornadoId);
    for (const cornerId of tornadoTile.vertexIds) {
      expect(legalSettlementVertices(afterReveal, actor)).not.toContain(cornerId);
    }

    // If an adjacent fog tile's only non-distance-blocked corners are shared with the revealed tornado hex, it must not be selectable.
    const adjacentFog = adjacentTiles(afterReveal.board, tornadoTile).find(tile => tile.terrain === "fog")!;
    const crowdedReveal = structuredClone(afterReveal);
    for (const cornerId of adjacentFog.vertexIds) {
      if (tornadoTile.vertexIds.includes(cornerId)) continue;
      crowdedReveal.board.vertices.find(vertex => vertex.id === cornerId)!.building = { playerId: actor, kind: "settlement" };
    }
    expect(legalSetupRevealTiles(crowdedReveal, actor)).not.toContain(adjacentFog.id);
  });

  test("plans distinct city and ship fragments, six-stop high spiral lift, and balanced travel weave", () => {
    const base = { playerColor: "#b85d47", position: { x: 100, y: 120 }, funnel: { x: 140, y: 150 }, impactDelay: 800, order: 0, seed: 42 };
    const settlement = planTornadoBurst({ ...base, kind: "settlement" });
    const city = planTornadoBurst({ ...base, kind: "city" });
    const road = planTornadoBurst({ ...base, kind: "road", rotation: 30, route: { start: { x: 80, y: 110 }, end: { x: 120, y: 130 } } });
    const ship = planTornadoBurst({ ...base, kind: "ship", rotation: 30, route: { start: { x: 80, y: 110 }, end: { x: 120, y: 130 } } });

    expect(city.fragments.map(fragment => fragment.points)).not.toEqual(settlement.fragments.map(fragment => fragment.points));
    expect(ship.fragments.map(fragment => fragment.points)).not.toEqual(road.fragments.map(fragment => fragment.points));

    const firstStyle = city.fragments[0]!.style as Record<string, string>;
    expect(firstStyle["--p6x"]).toMatch(/px$/);
    expect(firstStyle["--p6y"]).toMatch(/px$/);
    expect(parseFloat(firstStyle["--p6y"]!)).toBeLessThan((base.funnel.y - base.position.y) - 50);
    expect(firstStyle["--fragment-delay"]).toMatch(/^\d+ms$/);

    const movingRight = planTornadoTravelWeave(-90, 0);
    const movingLeft = planTornadoTravelWeave(90, 0);
    expect(movingRight.leanAngle).toBeLessThan(0);
    expect(movingLeft.leanAngle).toBeGreaterThan(0);
    expect(Math.abs(movingLeft.leanAngle)).toBeGreaterThan(Math.abs(movingRight.leanAngle));
    expect(movingRight.puffs).toHaveLength(5);
    expect(movingRight.windArcs).toHaveLength(2);
    expect(movingRight.midFirst.y).not.toBe(0);
    expect(Math.sign(movingRight.midSecond.y)).toBe(-Math.sign(movingRight.midFirst.y));

    const touchdowns = Array.from({ length: 24 }, (_, index) => planTornadoTouchdown(100 + index * 97, true));
    expect(touchdowns.some(spot => spot.mirrored)).toBe(true);
    expect(touchdowns.some(spot => !spot.mirrored)).toBe(true);
    for (const spot of touchdowns) {
      expect(Math.abs(spot.horizontal)).toBeGreaterThanOrEqual(13);
      expect(Math.abs(spot.horizontal)).toBeLessThanOrEqual(27);
      expect(spot.vertical).toBeGreaterThanOrEqual(6);
      expect(spot.vertical).toBeLessThanOrEqual(32);
      expect(spot.mirrored).toBe(spot.horizontal < 0);
      const origin = tornadoTokenOrigin({ x: 200, y: 300 }, spot);
      const tipX = origin.x + (spot.mirrored ? -TORNADO_FUNNEL_GROUND_HORIZONTAL_OFFSET : TORNADO_FUNNEL_GROUND_HORIZONTAL_OFFSET);
      const tipY = origin.y + TORNADO_FUNNEL_GROUND_OFFSET;
      expect(tipX).toBeCloseTo(200 + spot.horizontal, 1);
      expect(tipY).toBeCloseTo(300 + spot.vertical, 1);
    }

    const weaveSeeds = Array.from({ length: 12 }, (_, index) => planTornadoTravelWeave(-90, 0, index * 31 + 1, false));
    expect(weaveSeeds.some(weave => weave.midFirst.y > 0)).toBe(true);
    expect(weaveSeeds.some(weave => weave.midFirst.y < 0)).toBe(true);
  });

  test("adds 2 Blessing cards when tornado or volcanoes are enabled and grants permanent immunity", () => {
    const standardGame = createGame(profiles, randomFromSeed(1), undefined, "custom-world", 12, configWith({ tornado: false, volcano: 0 }));
    expect(standardGame.developmentDeck).toHaveLength(25);
    expect(standardGame.developmentDeck.filter(kind => kind === "blessing")).toHaveLength(0);
    expect(standardGame.developmentDeck.filter(kind => kind === "calm-storm")).toHaveLength(0);
    expect(standardGame.developmentDeck.filter(kind => kind === "gild-volcano")).toHaveLength(0);

    const tornadoGame = createGame(profiles, randomFromSeed(1), undefined, "custom-world", 12, tornadoConfig);
    expect(tornadoGame.developmentDeck).toHaveLength(28);
    expect(tornadoGame.developmentDeck.filter(kind => kind === "blessing")).toHaveLength(2);
    expect(tornadoGame.developmentDeck.filter(kind => kind === "calm-storm")).toHaveLength(1);
    expect(tornadoGame.developmentDeck.filter(kind => kind === "gild-volcano")).toHaveLength(0);

    const combinedConfig = configWith({ tornado: true, volcano: 2, wood: 4 });
    const combinedGame = createGame(profiles, randomFromSeed(1), undefined, "custom-world", 12, combinedConfig);
    expect(combinedGame.developmentDeck).toHaveLength(30);
    expect(combinedGame.developmentDeck.filter(kind => kind === "blessing")).toHaveLength(2);
    expect(combinedGame.developmentDeck.filter(kind => kind === "calm-storm")).toHaveLength(1);
    expect(combinedGame.developmentDeck.filter(kind => kind === "gild-volcano")).toHaveLength(2);
    expect(combinedGame.startingVolcanoCount).toBe(2);

    const foggyCombined = createGame(profiles, randomFromSeed(1), undefined, "custom-world", 12, { ...combinedConfig, fog: true });
    expect(foggyCombined.developmentDeck).toHaveLength(30);
    expect(foggyCombined.developmentDeck.filter(kind => kind === "gild-volcano")).toHaveLength(2);
    expect(foggyCombined.startingVolcanoCount).toBe(2);

    let state = finishTornadoSetup(31);
    const activeId = state.activePlayerId;
    const otherId = state.players.find(player => player.id !== activeId)!.id;
    const activePlayer = () => state.players.find(player => player.id === activeId)!;
    const otherPlayer = () => state.players.find(player => player.id === otherId)!;

    // Newly bought Blessing card cannot be played on the same turn.
    activePlayer().developmentCards.push({ id: "development-blessing-1", kind: "blessing", purchasedTurn: state.turnNumber });
    state.phase = { type: "actions" };
    expect(() => applyAction(state, activeId, { type: "play-development", cardId: "development-blessing-1" }))
      .toThrow("You cannot play a development card bought this turn.");

    // Advance a turn and play Blessing.
    state = applyAction(state, activeId, { type: "end-turn" });
    state.activePlayerId = activeId;
    state.phase = { type: "roll" };
    state = applyAction(state, activeId, { type: "play-development", cardId: "development-blessing-1" });
    expect(activePlayer().blessed).toBe(true);
    expect(state.developmentPlayed).toBe(true);

    // Second Blessing card cannot be played while already blessed.
    activePlayer().developmentCards.push({ id: "development-blessing-2", kind: "blessing", purchasedTurn: 0 });
    state.developmentPlayed = false;
    expect(() => applyAction(state, activeId, { type: "play-development", cardId: "development-blessing-2" }))
      .toThrow("You are already blessed against volcanoes and tornadoes.");

    // Place blessed and unblessed pieces on the next tornado destination hex.
    clearPieces(state);
    const current = tileOf(state, state.tornadoTileId);
    const candidates = tornadoCandidates(state, current);
    const destination = candidates.find(tile => tile.terrain !== "sea") ?? candidates[0]!;
    const destinationFraction = (candidates.indexOf(destination) + 0.1) / candidates.length;

    const blessedCityVertex = state.board.vertices.find(vertex => vertex.id === destination.vertexIds[0]!)!;
    const blessedSettlementVertex = state.board.vertices.find(vertex => vertex.id === destination.vertexIds[2]!)!;
    const unblessedSettlementVertex = state.board.vertices.find(vertex => vertex.id === destination.vertexIds[4]!)!;
    const extraOtherVertex = state.board.vertices.find(vertex => !destination.vertexIds.includes(vertex.id))!;
    blessedCityVertex.building = { playerId: activeId, kind: "city" };
    blessedSettlementVertex.building = { playerId: activeId, kind: "settlement" };
    unblessedSettlementVertex.building = { playerId: otherId, kind: "settlement" };
    extraOtherVertex.building = { playerId: otherId, kind: "settlement" };

    const blessedShipEdge = state.board.edges.find(edge => edge.vertexIds.every(id => destination.vertexIds.includes(id)))!;
    const unblessedRoadEdge = state.board.edges.find(edge => edge.id !== blessedShipEdge.id && edge.vertexIds.every(id => destination.vertexIds.includes(id)))!;
    blessedShipEdge.playerId = activeId;
    blessedShipEdge.kind = "ship";
    unblessedRoadEdge.playerId = otherId;

    state = applyAction(state, activeId, { type: "roll" }, rollRandom(7, destinationFraction));
    state = moveRobberAside(state);
    expect(state.tornadoTileId).toBe(destination.id);
    // Blessed pieces stay intact with zero disaster losses.
    expect(state.board.vertices.find(vertex => vertex.id === blessedCityVertex.id)!.building).toEqual({ playerId: activeId, kind: "city" });
    expect(state.board.vertices.find(vertex => vertex.id === blessedSettlementVertex.id)!.building).toEqual({ playerId: activeId, kind: "settlement" });
    expect(state.board.edges.find(edge => edge.id === blessedShipEdge.id)!).toMatchObject({ playerId: activeId, kind: "ship" });
    expect(activePlayer().disasterLosses).toBe(0);
    // Unblessed opponent loses settlement and road (2 disaster losses).
    expect(state.board.vertices.find(vertex => vertex.id === unblessedSettlementVertex.id)!.building).toBeNull();
    expect(state.board.edges.find(edge => edge.id === unblessedRoadEdge.id)!.playerId).toBeNull();
    expect(otherPlayer().disasterLosses).toBe(2);
    expect(state.log.some(entry => entry.key === "Blessing protects {victim}'s city from the tornado.")).toBe(true);
    expect(state.log.some(entry => entry.key === "Blessing protects {victim}'s ship from the tornado.")).toBe(true);

    // Opponent Sabotage still affects a blessed player.
    state.activePlayerId = otherId;
    state.phase = { type: "actions" };
    otherPlayer().resources = { ...COSTS.sabotage };
    state = applyAction(state, otherId, { type: "sabotage-building", vertexId: blessedCityVertex.id });
    expect(state.board.vertices.find(vertex => vertex.id === blessedCityVertex.id)!.building).toEqual({ playerId: activeId, kind: "settlement" });
    expect(activePlayer().disasterLosses).toBe(0);
  });

  test("tracks disasterLosses from tornado hits and awards Disaster Survivor (+3 VP) at 3+ with tie, transfer, and victory rules", () => {
    let state = finishTornadoSetup(31);
    const firstId = state.activePlayerId;
    const secondId = state.players.find(player => player.id !== firstId)!.id;
    const firstPlayer = () => state.players.find(player => player.id === firstId)!;
    const secondPlayer = () => state.players.find(player => player.id === secondId)!;
    expect(state.awards.disasterSurvivor).toBeNull();
    expect(getScore(state, firstId).disasterSurvivor).toBe(0);

    // Set up tornado landing hitting 1 spared last settlement (does NOT count), 1 downgraded city (+1), and 2 roads (+2) -> total 3!
    clearPieces(state);
    const current = tileOf(state, state.tornadoTileId);
    const candidates = tornadoCandidates(state, current);
    const destination = candidates[0]!;
    const destinationFraction = 0.05 / candidates.length;

    const cityVertex = state.board.vertices.find(vertex => vertex.id === destination.vertexIds[0]!)!;
    const settlementVertex = state.board.vertices.find(vertex => vertex.id === destination.vertexIds[2]!)!;
    const [roadOne, roadTwo] = state.board.edges.filter(edge => edge.vertexIds.every(id => destination.vertexIds.includes(id)));

    // First test spared last settlement alone does not count.
    settlementVertex.building = { playerId: firstId, kind: "settlement" };
    state = applyAction(state, firstId, { type: "roll" }, rollRandom(7, destinationFraction));
    state = moveRobberAside(state);
    expect(firstPlayer().disasterLosses).toBe(0);
    expect(state.awards.disasterSurvivor).toBeNull();

    // Now place city (so 2 buildings exist: city downgrades +1) and 2 roads (+2) on next adjacent tornado landing.
    const nextCandidates = tornadoCandidates(state, destination);
    const nextDestination = nextCandidates[0]!;
    const nextFraction = 0.05 / nextCandidates.length;
    clearPieces(state);
    const firstExtraVertex = state.board.vertices.find(vertex => !nextDestination.vertexIds.includes(vertex.id))!;
    firstExtraVertex.building = { playerId: firstId, kind: "settlement" };
    state.board.vertices.find(vertex => vertex.id === nextDestination.vertexIds[0]!)!.building = { playerId: firstId, kind: "city" };
    const [r1, r2] = state.board.edges.filter(edge => edge.vertexIds.every(id => nextDestination.vertexIds.includes(id)));
    r1!.playerId = firstId;
    r2!.playerId = firstId;

    state.phase = { type: "roll" };
    const scoreBefore = getScore(state, firstId).public;
    state = applyAction(state, firstId, { type: "roll" }, rollRandom(7, nextFraction));
    state = moveRobberAside(state);
    expect(firstPlayer().disasterLosses).toBe(3);
    expect(state.awards.disasterSurvivor).toBe(firstId);
    expect(getScore(state, firstId).disasterSurvivor).toBe(3);
    expect(getScore(state, firstId).public).toBe(scoreBefore - 1 + 3);
    expect(state.log.some(entry => entry.key === "{player} takes {award}." && entry.parameters?.award === "Disaster Survivor")).toBe(true);

    // Second player tying at 3 disasterLosses does NOT steal Disaster Survivor.
    clearPieces(state);
    const thirdCandidates = tornadoCandidates(state, nextDestination);
    const thirdDestination = thirdCandidates[0]!;
    const thirdFraction = 0.05 / thirdCandidates.length;
    secondPlayer().disasterLosses = 2;
    const secondEdge = state.board.edges.find(edge => edge.vertexIds.every(id => thirdDestination.vertexIds.includes(id)))!;
    secondEdge.playerId = secondId;
    state.activePlayerId = secondId;
    state.phase = { type: "roll" };
    state = applyAction(state, secondId, { type: "roll" }, rollRandom(7, thirdFraction));
    state = moveRobberAside(state);
    expect(secondPlayer().disasterLosses).toBe(3);
    expect(state.awards.disasterSurvivor).toBe(firstId);
    expect(getScore(state, secondId).disasterSurvivor).toBe(0);

    // Second player reaching 4 disasterLosses steals Disaster Survivor (+3 VP) and wins when hitting target.
    clearPieces(state);
    const fourthCandidates = tornadoCandidates(state, thirdDestination);
    const fourthDestination = fourthCandidates[0]!;
    const fourthFraction = 0.05 / fourthCandidates.length;
    const fourthEdge = state.board.edges.find(edge => edge.vertexIds.every(id => fourthDestination.vertexIds.includes(id)))!;
    const fourthExtraVertex = state.board.vertices.find(vertex => !fourthDestination.vertexIds.includes(vertex.id))!;
    fourthExtraVertex.building = { playerId: secondId, kind: "settlement" };
    fourthEdge.playerId = secondId;
    const secondPointsFromBuildings = state.board.vertices.reduce((sum, vertex) =>
      sum + (vertex.building?.playerId === secondId ? (vertex.building.kind === "city" ? 2 : 1) : 0), 0);
    state.victoryPointsToWin = Math.max(3, secondPointsFromBuildings + 3);
    state.activePlayerId = secondId;
    state.phase = { type: "roll" };
    state = applyAction(state, secondId, { type: "roll" }, rollRandom(7, fourthFraction));
    expect(secondPlayer().disasterLosses).toBe(4);
    expect(state.awards.disasterSurvivor).toBe(secondId);
    expect(getScore(state, secondId).disasterSurvivor).toBe(3);
    expect(state.winnerId).toBe(secondId);
    expect(state.phase).toEqual({ type: "finished" });
    expect(roadOne).toBeDefined();
    expect(roadTwo).toBeDefined();
    expect(cityVertex).toBeDefined();
  });

  test("revealTornadoLocation exposes fog tornado hex in engine and multiplayer snapshots without leaking fog terrain", () => {
    const revealConfig = configWith({ fog: true, tornado: true, revealTornado: true });
    expect(isCustomRevealTornadoEnabled(revealConfig)).toBe(true);
    expect(isCustomRevealTornadoEnabled(configWith({ fog: false, tornado: true, revealTornado: true }))).toBe(false);
    expect(isCustomRevealTornadoEnabled(configWith({ fog: true, tornado: false, revealTornado: true }))).toBe(false);

    const state = createGame(profiles, randomFromSeed(13), undefined, "custom-world", 12, revealConfig);
    expect(state.revealTornadoLocation).toBe(true);
    const tornadoTile = tileOf(state, state.tornadoTileId);
    expect(tornadoTile.terrain).toBe("fog");

    const actor = state.activePlayerId;
    // Setup reveal cannot target the already-visible tornado hex or any vertex touching it.
    expect(legalSetupRevealTiles(state, actor)).not.toContain(tornadoTile.id);

    const room = new HostRoom("reveal-tornado-secret");
    room.setVariant("custom-world");
    room.setCustomMapConfig(revealConfig);
    for (const [index, name] of ["Alex", "Sam", "Jordan"].entries()) {
      room.join(`connection-${index + 1}`, { type: "join", name, secret: "reveal-tornado-secret" });
      room.admit(`connection-${index + 1}`);
    }
    room.start();
    const hostSnapshot = room.snapshot();
    const snapshot = room.snapshot("connection-1");
    expect(snapshot.game?.revealTornadoLocation).toBe(true);
    expect(snapshot.game?.tornadoTileId).toBe(room.game!.tornadoTileId);
    expect(hostSnapshot.game?.board!.tiles.find(tile => tile.id === hostSnapshot.game?.tornadoTileId)?.terrain).toBe("fog");
    expect("fogDiscoveriesByTileId" in hostSnapshot.game!.board!).toBe(false);
    expect(snapshot.game?.board).toBeUndefined();
    expect(parseServerMessage({ type: "snapshot", snapshot })).toEqual({ type: "snapshot", snapshot });
  });

  test("Calm the Storm permanently removes the tornado while keeping Disaster Survivor active", () => {
    let state = finishTornadoSetup(31);
    const actor = state.activePlayerId;
    const otherId = state.players.find(player => player.id !== actor)!.id;
    state.players.find(player => player.id === otherId)!.disasterLosses = 3;
    state.players.find(player => player.id === actor)!.developmentCards.push({
      id: "development-calm-1",
      kind: "calm-storm",
      purchasedTurn: 0,
    });
    state.phase = { type: "roll" };

    state = applyAction(state, actor, { type: "play-development", cardId: "development-calm-1" });
    expect(state.tornadoTileId).toBeNull();
    expect(state.tornadoRemoved).toBe(true);
    expect(state.tornadoEnabled).toBe(true);
    expect(state.awards.disasterSurvivor).toBe(otherId);
    expect(state.log.some(entry => entry.key === "{player} calms the storm, permanently removing the tornado.")).toBe(true);

    // Subsequent 7 rolls never respawn or move the tornado.
    state = applyAction(state, actor, { type: "roll" }, rollRandom(7, 0.25));
    expect(state.tornadoTileId).toBeNull();
    expect(state.tornadoRemoved).toBe(true);

    // Playing another Calm the Storm fails once removed.
    state.players.find(player => player.id === actor)!.developmentCards.push({
      id: "development-calm-2",
      kind: "calm-storm",
      purchasedTurn: 0,
    });
    state.developmentPlayed = false;
    state.phase = { type: "actions" };
    expect(() => applyAction(state, actor, { type: "play-development", cardId: "development-calm-2" }))
      .toThrow("The tornado has already been removed.");

    // Computer also plays Calm the Storm when mature.
    const aiState = finishTornadoSetup(31);
    const aiId = aiState.activePlayerId;
    aiState.players.find(player => player.id === aiId)!.control = "computer";
    aiState.players.find(player => player.id === aiId)!.developmentCards.push({
      id: "development-calm-ai",
      kind: "calm-storm",
      purchasedTurn: 0,
    });
    aiState.phase = { type: "roll" };
    const aiAction = chooseComputerAction(aiState, aiId);
    expect(aiAction).toEqual({ type: "play-development", cardId: "development-calm-ai" });
  });

  test("explores unvisited hexes without backtracking, navigates out of visited pockets, and resets only after the entire board is explored", () => {
    let state = finishTornadoSetup(31);
    clearPieces(state);
    const startTileId = state.tornadoTileId!;
    expect(state.tornadoVisitedTileIds).toEqual([startTileId]);

    // Visited history stays internal on authority state and never leaks into public snapshots.
    const seats = state.players.map(player => ({ id: player.id, name: player.name, color: player.color, control: player.control, connected: true }));
    expect("tornadoVisitedTileIds" in publicGame(state, seats, "game-tornado-privacy")).toBe(false);
    const room = new HostRoom("tornado-visited-secret");
    room.setVariant("custom-world");
    room.setCustomMapConfig(tornadoConfig);
    room.join("phone-1", { type: "join", secret: "tornado-visited-secret", name: "Alex" });
    room.admit("phone-1");
    room.addComputer();
    room.addComputer();
    room.start();
    expect("tornadoVisitedTileIds" in room.snapshot("phone-1").game!).toBe(false);

    // Adjacent walk avoids already-visited tiles (never immediately backtracks).
    const startCandidates = tornadoCandidates(state, tileOf(state, startTileId));
    expect(startCandidates.length).toBeGreaterThan(1);
    state.phase = { type: "roll" };
    state = applyAction(state, state.activePlayerId, { type: "roll" }, rollRandom(7, 0));
    state = moveRobberAside(state);
    const secondTileId = state.tornadoTileId!;
    expect(secondTileId).not.toBe(startTileId);
    expect(state.tornadoVisitedTileIds).toEqual([startTileId, secondTileId]);
    state.phase = { type: "roll" };
    state = applyAction(state, state.activePlayerId, { type: "roll" }, rollRandom(7, 0));
    state = moveRobberAside(state);
    const thirdTileId = state.tornadoTileId!;
    expect(thirdTileId).not.toBe(startTileId);
    expect(thirdTileId).not.toBe(secondTileId);
    expect(state.tornadoVisitedTileIds).toEqual([startTileId, secondTileId, thirdTileId]);

    // When surrounded by already-visited neighbors while another reachable hex on the board is still unexplored,
    // it walks toward the unexplored hex instead of resetting early.
    const allNonVolcanoTileIds = state.board.tiles
      .filter(tile => underlyingTerrain(state.board, tile) !== "volcano")
      .map(tile => tile.id);
    const currentTile = tileOf(state, state.tornadoTileId);
    const neighborIds = new Set(tornadoCandidates(state, currentTile).map(tile => tile.id));
    const distantTarget = state.board.tiles.find(tile =>
      tile.id !== currentTile.id &&
      !neighborIds.has(tile.id) &&
      underlyingTerrain(state.board, tile) !== "volcano" &&
      tile.id !== state.robberTileId &&
      tile.id !== state.pirateTileId &&
      tornadoCandidates(state, tile).some(neighbor => neighborIds.has(neighbor.id)),
    )!;
    expect(distantTarget).toBeDefined();
    state.tornadoVisitedTileIds = allNonVolcanoTileIds.filter(id => id !== distantTarget.id);
    const countBeforeEscape = state.tornadoVisitedTileIds.length;

    state.phase = { type: "roll" };
    state = applyAction(state, state.activePlayerId, { type: "roll" }, rollRandom(7, 0));
    state = moveRobberAside(state);
    expect(state.tornadoVisitedTileIds).toHaveLength(countBeforeEscape);
    expect(neighborIds.has(state.tornadoTileId!)).toBe(true);
    expect(tornadoCandidates(state, tileOf(state, state.tornadoTileId)).some(tile => tile.id === distantTarget.id)).toBe(true);

    // Next step reaches and explores the distant unexplored hex.
    state.phase = { type: "roll" };
    state = applyAction(state, state.activePlayerId, { type: "roll" }, rollRandom(7, 0));
    state = moveRobberAside(state);
    expect(state.tornadoTileId).toBe(distantTarget.id);
    expect(state.tornadoVisitedTileIds).toContain(distantTarget.id);
    expect(state.tornadoVisitedTileIds).toHaveLength(countBeforeEscape + 1);

    // Once every reachable legal hex across the entire board is explored, the next 7 resets the visited cycle.
    const exhaustedNeighbors = tornadoCandidates(state, tileOf(state, state.tornadoTileId));
    expect(exhaustedNeighbors.length).toBeGreaterThan(1);
    state.tornadoVisitedTileIds = allNonVolcanoTileIds;
    const tileBeforeReset = state.tornadoTileId!;
    state.phase = { type: "roll" };
    state = applyAction(state, state.activePlayerId, { type: "roll" }, rollRandom(7, 0));
    state = moveRobberAside(state);
    const firstResetDestination = state.tornadoTileId!;
    expect(exhaustedNeighbors.map(tile => tile.id)).toContain(firstResetDestination);
    expect(state.tornadoVisitedTileIds).toEqual([tileBeforeReset, firstResetDestination]);

    // In the fresh cycle, the tornado continues exploring rather than immediately bouncing back to tileBeforeReset.
    state.phase = { type: "roll" };
    state = applyAction(state, state.activePlayerId, { type: "roll" }, rollRandom(7, 0));
    expect(state.tornadoTileId).not.toBe(tileBeforeReset);
    expect(state.tornadoTileId).not.toBe(firstResetDestination);
    expect(state.tornadoVisitedTileIds).toEqual([tileBeforeReset, firstResetDestination, state.tornadoTileId!]);
  });
});
