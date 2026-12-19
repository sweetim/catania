import { expect } from "bun:test";
import * as fc from "fast-check";
import { getBoardIndex, isLand, underlyingTerrain } from "../../../src/game/board";
import {
  COSTS,
  emptyResources,
  getLongestRoadLength,
  getPublicScore,
  getScore,
  getTradeRatio,
  legalCityVertices,
  legalRoadEdges,
  legalRobberOrPirateTiles,
  legalSabotageEdges,
  legalSabotageVertices,
  legalSettlementVertices,
  legalSetupRevealTiles,
  legalShipDestinations,
  legalShipEdges,
  legalVolcanoGoldTiles,
  movableShipEdges,
  RESOURCES,
  resourceTotal,
} from "../../../src/game/engine";
import {
  CUSTOM_LAND_MINIMUM,
  CUSTOM_MAP_TILES,
  hasDisasterHazards,
  isSeafarers,
  type CustomMapConfig,
  type GameAction,
  type GameState,
  type Player,
  type Resource,
  type Resources,
} from "../../../src/game/types";

export const EXPECTED_RESOURCE_SUPPLY = 19;

export type InvariantContext = {
  initialDevelopmentCount: number;
  playedDevelopmentCount: number;
};

export type CandidateAction = {
  playerId: string;
  action: GameAction;
};

export function createInvariantContext(state: GameState): InvariantContext {
  const inHands = state.players.reduce((total, player) => total + player.developmentCards.length, 0);
  return {
    initialDevelopmentCount: state.developmentDeck.length + inHands,
    playedDevelopmentCount: 0,
  };
}

function countPieces(state: GameState, playerId: string, kind: "road" | "ship" | "settlement" | "city"): number {
  let count = 0;
  if (kind === "road" || kind === "ship") {
    for (const edge of state.board.edges) {
      if (edge.playerId === playerId && (edge.kind ?? "road") === kind) count++;
    }
  } else {
    for (const vertex of state.board.vertices) {
      if (vertex.building?.playerId === playerId && vertex.building.kind === kind) count++;
    }
  }
  return count;
}

export function assertEngineInvariants(state: GameState, context?: InvariantContext): void {
  const index = getBoardIndex(state.board);

  // 1. Resource conservation: bank + all players === 19, all safe non-negative integers.
  for (const resource of RESOURCES) {
    const bankAmount = state.bank[resource];
    expect(Number.isSafeInteger(bankAmount) && bankAmount >= 0).toBe(true);
    let total = bankAmount;
    for (const player of state.players) {
      const playerAmount = player.resources[resource];
      expect(Number.isSafeInteger(playerAmount) && playerAmount >= 0).toBe(true);
      total += playerAmount;
    }
    expect(total).toBe(EXPECTED_RESOURCE_SUPPLY);
  }

  // 2. Development deck conservation.
  if (context) {
    const inHands = state.players.reduce((total, player) => total + player.developmentCards.length, 0);
    expect(state.developmentDeck.length + inHands + context.playedDevelopmentCount).toBe(context.initialDevelopmentCount);
  }

  // 3. Piece caps and distance rule.
  for (const player of state.players) {
    expect(countPieces(state, player.id, "settlement")).toBeLessThanOrEqual(5);
    expect(countPieces(state, player.id, "city")).toBeLessThanOrEqual(4);
    expect(countPieces(state, player.id, "road")).toBeLessThanOrEqual(15);
    expect(countPieces(state, player.id, "ship")).toBeLessThanOrEqual(15);
    expect(player.knightsPlayed).toBeGreaterThanOrEqual(0);
    expect(player.sabotagesPlayed).toBeGreaterThanOrEqual(0);
    expect(player.disasterLosses).toBeGreaterThanOrEqual(0);
  }
  for (const vertex of state.board.vertices) {
    if (!vertex.building) continue;
    for (const edgeId of vertex.edgeIds) {
      const edge = index.edgesById.get(edgeId)!;
      const neighborId = edge.vertexIds[0] === vertex.id ? edge.vertexIds[1] : edge.vertexIds[0];
      const neighbor = index.verticesById.get(neighborId)!;
      expect(neighbor.building).toBeNull();
    }
  }

  // 4. Hazard invariants.
  if (state.robberTileId !== "") {
    const robberTile = index.tilesById.get(state.robberTileId);
    expect(robberTile).toBeDefined();
    expect(isLand(robberTile!.terrain)).toBe(true);
    expect(robberTile!.terrain).not.toBe("volcano");
    expect(robberTile!.id).not.toBe(state.tornadoTileId ?? "");
  }
  if (state.pirateTileId !== null) {
    const pirateTile = index.tilesById.get(state.pirateTileId);
    expect(pirateTile).toBeDefined();
    expect(pirateTile!.terrain).toBe("sea");
    expect(pirateTile!.id).not.toBe(state.tornadoTileId ?? "");
  }
  if (state.tornadoTileId !== undefined && state.tornadoTileId !== null) {
    const tornadoTile = index.tilesById.get(state.tornadoTileId);
    expect(tornadoTile).toBeDefined();
    expect(underlyingTerrain(state.board, tornadoTile!)).not.toBe("volcano");
  }

  // 5. Victory biconditional & score decomposition consistency.
  expect(state.winnerId !== null).toBe(state.phase.type === "finished");
  for (const player of state.players) {
    const publicScore = getPublicScore(state, player.id);
    const fullScore = getScore(state, player.id);
    const hiddenVictoryPoints = player.developmentCards.filter(card => card.kind === "victory-point").length;
    const expectedPublic =
      publicScore.settlements +
      publicScore.cities +
      publicScore.longestRoad +
      publicScore.largestArmy +
      (publicScore.masterSaboteur ?? 0) +
      (publicScore.disasterSurvivor ?? 0) +
      (publicScore.islands ?? 0);
    expect(publicScore.public).toBe(expectedPublic);
    expect(fullScore.hidden).toBe(hiddenVictoryPoints);
    expect(fullScore.total).toBe(publicScore.public + hiddenVictoryPoints);
  }
  if (state.winnerId !== null) {
    expect(getScore(state, state.winnerId).total).toBeGreaterThanOrEqual(state.victoryPointsToWin);
  }

  // 6. Award consistency: holders always meet minimum and tie the maximum.
  const awardChecks: Array<{
    holder: string | null;
    minimum: number;
    metric: (player: Player) => number;
  }> = [
    { holder: state.awards.longestRoad, minimum: 5, metric: player => getLongestRoadLength(state, player.id) },
    { holder: state.awards.largestArmy, minimum: 3, metric: player => player.knightsPlayed },
  ];
  if (state.sabotageEnabled) {
    awardChecks.push({ holder: state.awards.masterSaboteur ?? null, minimum: 3, metric: player => player.sabotagesPlayed });
  }
  if (hasDisasterHazards(state)) {
    awardChecks.push({ holder: state.awards.disasterSurvivor ?? null, minimum: 3, metric: player => player.disasterLosses });
  }
  for (const check of awardChecks) {
    const scores = state.players.map(player => ({ id: player.id, value: check.metric(player) }));
    const maximum = Math.max(...scores.map(entry => entry.value));
    if (check.holder !== null) {
      const holderScore = scores.find(entry => entry.id === check.holder)?.value;
      expect(holderScore).toBeDefined();
      expect(holderScore!).toBeGreaterThanOrEqual(check.minimum);
      expect(holderScore!).toBe(maximum);
    } else if (maximum >= check.minimum) {
      const leaders = scores.filter(entry => entry.value === maximum);
      expect(leaders.length).toBeGreaterThanOrEqual(2);
    }
  }
}

function canAfford(resources: Resources, cost: Resources): boolean {
  return RESOURCES.every(resource => resources[resource] >= cost[resource]);
}

function chooseExactResources(pool: Resources, count: number, pickIndex: number): Resources {
  const chosen = emptyResources();
  const available: Resource[] = [];
  for (const resource of RESOURCES) {
    for (let index = 0; index < pool[resource]; index++) {
      available.push(resource);
    }
  }
  const start = available.length === 0 ? 0 : pickIndex % available.length;
  for (let offset = 0; offset < Math.min(count, available.length); offset++) {
    const resource = available[(start + offset) % available.length]!;
    chosen[resource]++;
  }
  return chosen;
}

function pushPlayableDevelopmentActions(
  state: GameState,
  player: Player,
  candidates: CandidateAction[],
  seedOffset: number,
): void {
  if (state.developmentPlayed) return;
  for (const card of player.developmentCards) {
    if (card.purchasedTurn >= state.turnNumber || card.kind === "victory-point") continue;
    switch (card.kind) {
      case "knight":
        candidates.push({ playerId: player.id, action: { type: "play-development", cardId: card.id } });
        break;
      case "road-building": {
        const roadPieces = 15 - countPieces(state, player.id, "road");
        const shipPieces = isSeafarers(state.variant) ? 15 - countPieces(state, player.id, "ship") : 0;
        if (roadPieces + shipPieces > 0) {
          candidates.push({ playerId: player.id, action: { type: "play-development", cardId: card.id } });
        }
        break;
      }
      case "year-of-plenty": {
        const count = Math.min(2, resourceTotal(state.bank));
        if (count > 0) {
          candidates.push({
            playerId: player.id,
            action: { type: "play-development", cardId: card.id, resources: chooseExactResources(state.bank, count, seedOffset) },
          });
        }
        break;
      }
      case "monopoly": {
        const resource = RESOURCES[seedOffset % RESOURCES.length]!;
        candidates.push({ playerId: player.id, action: { type: "play-development", cardId: card.id, resource } });
        break;
      }
      case "blessing": {
        if (!player.blessed) {
          candidates.push({ playerId: player.id, action: { type: "play-development", cardId: card.id } });
        }
        break;
      }
      case "calm-storm": {
        if (state.tornadoEnabled && !state.tornadoRemoved && state.tornadoTileId !== null) {
          candidates.push({ playerId: player.id, action: { type: "play-development", cardId: card.id } });
        }
        break;
      }
      case "gild-volcano": {
        if (legalVolcanoGoldTiles(state).length > 0) {
          candidates.push({ playerId: player.id, action: { type: "play-development", cardId: card.id } });
        }
        break;
      }
    }
  }
}

export function enumerateLegalActions(state: GameState, seedOffset = 0): CandidateAction[] {
  const candidates: CandidateAction[] = [];
  const activePlayerId = state.activePlayerId;
  const activePlayer = state.players.find(player => player.id === activePlayerId)!;

  switch (state.phase.type) {
    case "finished":
      return [];
    case "setup-reveal": {
      for (const tileId of legalSetupRevealTiles(state, activePlayerId)) {
        candidates.push({ playerId: activePlayerId, action: { type: "reveal-tile", tileId } });
      }
      for (const vertexId of legalSettlementVertices(state, activePlayerId)) {
        candidates.push({ playerId: activePlayerId, action: { type: "place-settlement", vertexId } });
      }
      return candidates;
    }
    case "setup-settlement": {
      for (const vertexId of legalSettlementVertices(state, activePlayerId)) {
        candidates.push({ playerId: activePlayerId, action: { type: "place-settlement", vertexId } });
      }
      return candidates;
    }
    case "setup-road": {
      for (const edgeId of legalRoadEdges(state, activePlayerId)) {
        candidates.push({ playerId: activePlayerId, action: { type: "place-road", edgeId } });
      }
      if (isSeafarers(state.variant)) {
        for (const edgeId of legalShipEdges(state, activePlayerId)) {
          candidates.push({ playerId: activePlayerId, action: { type: "place-ship", edgeId } });
        }
      }
      return candidates;
    }
    case "discard": {
      const nextPlayerId = Object.keys(state.phase.required)[0];
      if (!nextPlayerId) return [];
      const player = state.players.find(candidate => candidate.id === nextPlayerId)!;
      const required = state.phase.required[nextPlayerId]!;
      candidates.push({
        playerId: nextPlayerId,
        action: { type: "discard", resources: chooseExactResources(player.resources, required, seedOffset) },
      });
      return candidates;
    }
    case "gold": {
      const nextPlayerId = Object.keys(state.phase.required)[0];
      if (!nextPlayerId) return [];
      const required = Math.min(state.phase.required[nextPlayerId]!, resourceTotal(state.bank));
      candidates.push({
        playerId: nextPlayerId,
        action: { type: "choose-gold", resources: chooseExactResources(state.bank, required, seedOffset) },
      });
      return candidates;
    }
    case "robber": {
      for (const tileId of legalRobberOrPirateTiles(state)) {
        const tile = state.board.tiles.find(candidate => candidate.id === tileId)!;
        if (tile.terrain === "sea") {
          candidates.push({ playerId: activePlayerId, action: { type: "move-pirate", tileId } });
        } else {
          candidates.push({ playerId: activePlayerId, action: { type: "move-robber", tileId } });
        }
      }
      if (isSeafarers(state.variant) && state.pirateTileId !== null) {
        candidates.push({ playerId: activePlayerId, action: { type: "move-pirate", tileId: null } });
      }
      if (state.phase.pendingKnight) {
        candidates.push({ playerId: activePlayerId, action: { type: "cancel-knight" } });
      }
      return candidates;
    }
    case "steal": {
      for (const victimId of state.phase.victimIds) {
        candidates.push({ playerId: activePlayerId, action: { type: "steal", playerId: victimId } });
      }
      return candidates;
    }
    case "road-building": {
      const roadEdges = legalRoadEdges(state, activePlayerId);
      const shipEdges = isSeafarers(state.variant) ? legalShipEdges(state, activePlayerId) : [];
      for (const edgeId of roadEdges) {
        candidates.push({ playerId: activePlayerId, action: { type: "place-road", edgeId } });
      }
      for (const edgeId of shipEdges) {
        candidates.push({ playerId: activePlayerId, action: { type: "place-ship", edgeId } });
      }
      if (roadEdges.length === 0 && shipEdges.length === 0) {
        candidates.push({ playerId: activePlayerId, action: { type: "skip-roads" } });
      }
      return candidates;
    }
    case "volcano-gold": {
      for (const tileId of legalVolcanoGoldTiles(state)) {
        candidates.push({ playerId: activePlayerId, action: { type: "gild-volcano", tileId } });
      }
      if (state.phase.pendingVolcanoGold) {
        candidates.push({ playerId: activePlayerId, action: { type: "cancel-volcano-gold" } });
      }
      return candidates;
    }
    case "roll": {
      candidates.push({ playerId: activePlayerId, action: { type: "roll" } });
      pushPlayableDevelopmentActions(state, activePlayer, candidates, seedOffset);
      return candidates;
    }
    case "actions": {
      candidates.push({ playerId: activePlayerId, action: { type: "end-turn" } });
      if (canAfford(activePlayer.resources, COSTS.road)) {
        for (const edgeId of legalRoadEdges(state, activePlayerId).slice(0, 4)) {
          candidates.push({ playerId: activePlayerId, action: { type: "place-road", edgeId } });
        }
      }
      if (isSeafarers(state.variant) && canAfford(activePlayer.resources, COSTS.ship)) {
        for (const edgeId of legalShipEdges(state, activePlayerId).slice(0, 4)) {
          candidates.push({ playerId: activePlayerId, action: { type: "place-ship", edgeId } });
        }
      }
      if (canAfford(activePlayer.resources, COSTS.settlement)) {
        for (const vertexId of legalSettlementVertices(state, activePlayerId).slice(0, 4)) {
          candidates.push({ playerId: activePlayerId, action: { type: "place-settlement", vertexId } });
        }
      }
      if (canAfford(activePlayer.resources, COSTS.city)) {
        for (const vertexId of legalCityVertices(state, activePlayerId).slice(0, 4)) {
          candidates.push({ playerId: activePlayerId, action: { type: "place-city", vertexId } });
        }
      }
      if (isSeafarers(state.variant)) {
        for (const edgeId of movableShipEdges(state, activePlayerId).slice(0, 2)) {
          const destinations = legalShipDestinations(state, activePlayerId, edgeId);
          if (destinations.length > 0) {
            candidates.push({
              playerId: activePlayerId,
              action: { type: "move-ship", edgeId, destinationEdgeId: destinations[seedOffset % destinations.length]! },
            });
          }
        }
      }
      if (canAfford(activePlayer.resources, COSTS.development) && state.developmentDeck.length > 0) {
        candidates.push({ playerId: activePlayerId, action: { type: "buy-development" } });
      }
      if (state.sabotageEnabled && canAfford(activePlayer.resources, COSTS.sabotage)) {
        for (const edgeId of legalSabotageEdges(state, activePlayerId).slice(0, 2)) {
          candidates.push({ playerId: activePlayerId, action: { type: "sabotage-route", edgeId } });
        }
        for (const vertexId of legalSabotageVertices(state, activePlayerId).slice(0, 2)) {
          candidates.push({ playerId: activePlayerId, action: { type: "sabotage-building", vertexId } });
        }
      }
      for (const give of RESOURCES) {
        const ratio = getTradeRatio(state, activePlayerId, give);
        if (activePlayer.resources[give] < ratio) continue;
        for (const receive of RESOURCES) {
          if (receive !== give && state.bank[receive] > 0) {
            candidates.push({ playerId: activePlayerId, action: { type: "bank-trade", give, receive } });
          }
        }
      }
      pushPlayableDevelopmentActions(state, activePlayer, candidates, seedOffset);
      if (state.trade) {
        candidates.push({ playerId: activePlayerId, action: { type: "cancel-trade" } });
        for (const other of state.players) {
          if (other.id === activePlayerId) continue;
          const response = state.trade.responses[other.id];
          if (response && canAfford(activePlayer.resources, response) && canAfford(other.resources, state.trade.receive)) {
            candidates.push({ playerId: activePlayerId, action: { type: "complete-trade", playerId: other.id } });
          }
        }
      }
      return candidates;
    }
  }
}

export function customMapConfigArbitrary(): fc.Arbitrary<CustomMapConfig> {
  return fc.record({
    landCount: fc.integer({ min: CUSTOM_LAND_MINIMUM, max: CUSTOM_MAP_TILES }),
    volcano: fc.integer({ min: 0, max: 6 }),
    gold: fc.integer({ min: 0, max: 6 }),
    desert: fc.integer({ min: 0, max: 4 }),
    weights: fc.array(fc.integer({ min: 0, max: 10 }), { minLength: 5, maxLength: 5 }),
    fog: fc.boolean(),
    sabotage: fc.boolean(),
    tornado: fc.boolean(),
    revealTornado: fc.boolean(),
  }).map(({ landCount, volcano, gold, desert, weights, fog, sabotage, tornado, revealTornado }) => {
    const sea = CUSTOM_MAP_TILES - landCount;
    const clampedVolcano = Math.min(volcano, Math.max(0, landCount - 1));
    const remainingAfterVolcano = landCount - clampedVolcano;
    const clampedGold = Math.min(gold, Math.max(0, remainingAfterVolcano - 1));
    const remainingAfterGold = remainingAfterVolcano - clampedGold;
    const clampedDesert = Math.min(desert, Math.max(0, remainingAfterGold - 1));
    const resourceBudget = remainingAfterGold - clampedDesert;
    const resourceCounts: [number, number, number, number, number] = [0, 0, 0, 0, 0];
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || 1;
    let assigned = 0;
    for (let index = 0; index < 5; index++) {
      const share = index === 4
        ? resourceBudget - assigned
        : Math.floor((resourceBudget * (weights[index] || 0)) / totalWeight);
      resourceCounts[index] = share;
      assigned += share;
    }
    return {
      wood: resourceCounts[0],
      brick: resourceCounts[1],
      wool: resourceCounts[2],
      grain: resourceCounts[3],
      ore: resourceCounts[4],
      gold: clampedGold,
      volcano: clampedVolcano,
      desert: clampedDesert,
      sea,
      fog,
      sabotage,
      tornado,
      revealTornado,
    };
  });
}

export function makePlayerProfiles(playerCount: 3 | 4) {
  const base = [
    { name: "Ada", color: "#b85d47", control: "human" as const },
    { name: "Grace", color: "#477c91", control: "human" as const },
    { name: "Lin", color: "#c1953d", control: "human" as const },
    { name: "Alan", color: "#76608c", control: "human" as const },
  ];
  return base.slice(0, playerCount);
}
