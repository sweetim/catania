import { match } from "ts-pattern";
import { adjacentTiles, createBoard, edgeTiles, getBoardIndex, getVerticesById, isLand, isPortRevealed, isResource, pirateStartTileId, randomInteger, relocateFoggyWorldPorts, secureRandom, shuffle, tornadoStartTileId, underlyingTerrain } from "./board";
import { hasDisasterHazards, isCustomMapConfig, isCustomRevealTornadoEnabled, isCustomSabotageEnabled, isCustomTornadoEnabled, isFogBoard, isGameVariant, isSeafarers, isVictoryPointsToWin, normalizeCustomMapConfig } from "./types";
import { GameError } from "./messages";
import type { GameMessage } from "./messages";
import type { Board, CustomMapConfig, DevelopmentKind, Edge, ExplorationResumePhase, FogDiscovery, GameAction, GamePhase, GameState, GameVariant, Player, Resource, Resources, Tile, Vertex } from "./types";

export const RESOURCES: Resource[] = ["wood", "brick", "wool", "grain", "ore"];
export const COMPUTER_TRADE_RESPONSE_MILLISECONDS = 15_000;
export function emptyResources(): Resources {
  return { wood: 0, brick: 0, wool: 0, grain: 0, ore: 0 };
}
export const COSTS: Record<"road" | "ship" | "settlement" | "city" | "development" | "sabotage", Resources> = {
  road: { wood: 1, brick: 1, wool: 0, grain: 0, ore: 0 },
  ship: { wood: 1, brick: 0, wool: 1, grain: 0, ore: 0 },
  settlement: { wood: 1, brick: 1, wool: 1, grain: 1, ore: 0 },
  city: { wood: 0, brick: 0, wool: 0, grain: 2, ore: 3 },
  development: { wood: 0, brick: 0, wool: 1, grain: 1, ore: 1 },
  sabotage: { wood: 1, brick: 1, wool: 1, grain: 1, ore: 1 },
};
export function resourceTotal(resources: Resources): number {
  return RESOURCES.reduce((total, resource) => total + resources[resource], 0);
}

export function diceRollCounts(log: readonly GameMessage[]): number[] {
  const counts = Array.from({ length: 11 }, () => 0);
  for (const message of log) {
    const total = message.key === "{player} rolls {first} + {second} = {total}." ? message.parameters?.total : undefined;
    if (typeof total === "number" && total >= 2 && total <= 12) counts[total - 2]!++;
  }
  return counts;
}

function requireRule(condition: unknown, key: GameMessage["key"], parameters?: GameMessage["parameters"]): asserts condition {
  if (!condition) throw new GameError(key, parameters);
}

function validateResources(resources: Resources): void {
  requireRule(resources && typeof resources === "object" && Object.keys(resources).length === RESOURCES.length &&
    RESOURCES.every(resource => Number.isSafeInteger(resources[resource]) && resources[resource] >= 0),
  "Specify a nonnegative whole number for each of the five resources.");
}

function playerFor(state: GameState, playerId: string): Player {
  const player = state.players.find(player => player.id === playerId);
  requireRule(player, "This player is not seated in the game.");
  return player;
}

function canPay(resources: Resources, cost: Resources): boolean {
  return RESOURCES.every(resource => resources[resource] >= cost[resource]);
}

function transfer(from: Resources, to: Resources, resources: Resources): void {
  for (const resource of RESOURCES) {
    from[resource] -= resources[resource];
    to[resource] += resources[resource];
  }
}

function pay(state: GameState, player: Player, cost: Resources): void {
  requireRule(canPay(player.resources, cost), "You do not have the resources required for this purchase.");
  transfer(player.resources, state.bank, cost);
}

export function cloneBoard(board: Board): Board {
  const tiles: Tile[] = board.tiles.map(tile => ({
    ...tile,
    vertexIds: [...tile.vertexIds],
  }));
  const vertices: Vertex[] = board.vertices.map(vertex => ({
    ...vertex,
    tileIds: [...vertex.tileIds],
    edgeIds: [...vertex.edgeIds],
    building: vertex.building ? { ...vertex.building } : null,
  }));
  const edges: Edge[] = board.edges.map(edge => ({
    ...edge,
    vertexIds: [edge.vertexIds[0], edge.vertexIds[1]],
  }));
  const ports = board.ports.map(port => ({ ...port }));
  let fogDiscoveriesByTileId: Record<string, FogDiscovery> | undefined;
  if (board.fogDiscoveriesByTileId) {
    fogDiscoveriesByTileId = {};
    for (const [tileId, discovery] of Object.entries(board.fogDiscoveriesByTileId)) {
      fogDiscoveriesByTileId[tileId] = { ...discovery };
    }
  }
  return {
    tiles,
    vertices,
    edges,
    ports,
    ...(board.variant !== undefined ? { variant: board.variant } : {}),
    ...(board.fogWorld !== undefined ? { fogWorld: board.fogWorld } : {}),
    ...(board.fogDiscoveryDeck !== undefined ? { fogDiscoveryDeck: board.fogDiscoveryDeck.map(entry => ({ ...entry })) } : {}),
    ...(fogDiscoveriesByTileId !== undefined ? { fogDiscoveriesByTileId } : {}),
  };
}

function cloneResumePhase(phase: ExplorationResumePhase): ExplorationResumePhase {
  return match(phase)
    .with({ type: "setup-settlement" }, (settlementPhase): ExplorationResumePhase =>
      settlementPhase.tileId !== undefined
        ? { type: "setup-settlement", tileId: settlementPhase.tileId }
        : { type: "setup-settlement" })
    .with({ type: "setup-reveal" }, () => ({ type: "setup-reveal" as const }))
    .with({ type: "setup-road" }, roadPhase => ({ type: "setup-road" as const, vertexId: roadPhase.vertexId }))
    .with({ type: "roll" }, () => ({ type: "roll" as const }))
    .with({ type: "actions" }, () => ({ type: "actions" as const }))
    .with({ type: "road-building" }, roadBuildingPhase => ({
      type: "road-building" as const,
      remaining: roadBuildingPhase.remaining,
      returnPhase: roadBuildingPhase.returnPhase,
    }))
    .exhaustive();
}

function clonePhase(phase: GamePhase): GamePhase {
  return match(phase)
    .with({ type: "setup-settlement" }, (settlementPhase): GamePhase =>
      settlementPhase.tileId !== undefined
        ? { type: "setup-settlement", tileId: settlementPhase.tileId }
        : { type: "setup-settlement" })
    .with({ type: "setup-reveal" }, () => ({ type: "setup-reveal" as const }))
    .with({ type: "setup-road" }, roadPhase => ({ type: "setup-road" as const, vertexId: roadPhase.vertexId }))
    .with({ type: "roll" }, () => ({ type: "roll" as const }))
    .with({ type: "actions" }, () => ({ type: "actions" as const }))
    .with({ type: "discard" }, discardPhase => ({ type: "discard" as const, required: { ...discardPhase.required } }))
    .with({ type: "gold" }, goldPhase => ({
      type: "gold" as const,
      required: { ...goldPhase.required },
      ...(goldPhase.resumePhase ? { resumePhase: cloneResumePhase(goldPhase.resumePhase) } : {}),
      ...(goldPhase.resumePlayerId !== undefined ? { resumePlayerId: goldPhase.resumePlayerId } : {}),
    }))
    .with({ type: "robber" }, robberPhase => ({
      type: "robber" as const,
      returnPhase: robberPhase.returnPhase,
      ...(robberPhase.pendingKnight
        ? {
          pendingKnight: {
            card: { ...robberPhase.pendingKnight.card },
            cardIndex: robberPhase.pendingKnight.cardIndex,
            previousLargestArmy: robberPhase.pendingKnight.previousLargestArmy,
          },
        }
        : {}),
    }))
    .with({ type: "steal" }, stealPhase => ({
      type: "steal" as const,
      victimIds: [...stealPhase.victimIds],
      returnPhase: stealPhase.returnPhase,
    }))
    .with({ type: "road-building" }, roadBuildingPhase => ({
      type: "road-building" as const,
      remaining: roadBuildingPhase.remaining,
      returnPhase: roadBuildingPhase.returnPhase,
    }))
    .with({ type: "volcano-gold" }, volcanoGoldPhase => ({
      type: "volcano-gold" as const,
      returnPhase: volcanoGoldPhase.returnPhase,
      ...(volcanoGoldPhase.pendingVolcanoGold
        ? {
          pendingVolcanoGold: {
            card: { ...volcanoGoldPhase.pendingVolcanoGold.card },
            cardIndex: volcanoGoldPhase.pendingVolcanoGold.cardIndex,
          },
        }
        : {}),
    }))
    .with({ type: "finished" }, () => ({ type: "finished" as const }))
    .exhaustive();
}

function cloneGameState(original: GameState): GameState {
  let startingIslandIds: Record<string, string[]> | undefined;
  if (original.startingIslandIds) {
    startingIslandIds = {};
    for (const [playerId, islands] of Object.entries(original.startingIslandIds)) {
      startingIslandIds[playerId] = [...islands];
    }
  }
  let trade: GameState["trade"] = null;
  if (original.trade) {
    const responses: Record<string, Resources | false> = {};
    for (const [responderId, response] of Object.entries(original.trade.responses)) {
      responses[responderId] = response === false ? false : { ...response };
    }
    trade = {
      offeredBy: original.trade.offeredBy,
      give: original.trade.give ? { ...original.trade.give } : null,
      receive: { ...original.trade.receive },
      responses,
      ...(original.trade.expiresAt !== undefined ? { expiresAt: original.trade.expiresAt } : {}),
    };
  }
  return {
    variant: original.variant,
    victoryPointsToWin: original.victoryPointsToWin,
    ...(original.sabotageEnabled !== undefined ? { sabotageEnabled: original.sabotageEnabled } : {}),
    ...(original.tornadoEnabled !== undefined ? { tornadoEnabled: original.tornadoEnabled } : {}),
    ...(original.tornadoRemoved !== undefined ? { tornadoRemoved: original.tornadoRemoved } : {}),
    ...(original.startingVolcanoCount !== undefined ? { startingVolcanoCount: original.startingVolcanoCount } : {}),
    ...(original.revealTornadoLocation !== undefined ? { revealTornadoLocation: original.revealTornadoLocation } : {}),
    ...(original.tornadoTileId !== undefined ? { tornadoTileId: original.tornadoTileId } : {}),
    ...(original.tornadoVisitedTileIds !== undefined ? { tornadoVisitedTileIds: [...original.tornadoVisitedTileIds] } : {}),
    board: cloneBoard(original.board),
    players: original.players.map(player => ({
      ...player,
      resources: { ...player.resources },
      developmentCards: player.developmentCards.map(card => ({ ...card })),
    })),
    bank: { ...original.bank },
    developmentDeck: [...original.developmentDeck],
    activePlayerId: original.activePlayerId,
    phase: clonePhase(original.phase),
    setupIndex: original.setupIndex,
    setupOrder: [...original.setupOrder],
    ...(startingIslandIds !== undefined ? { startingIslandIds } : {}),
    turnNumber: original.turnNumber,
    dice: original.dice ? [original.dice[0], original.dice[1]] : null,
    diceRollTotals: [...original.diceRollTotals],
    robberTileId: original.robberTileId,
    pirateTileId: original.pirateTileId,
    shipMoved: original.shipMoved,
    shipsBuiltThisTurn: [...original.shipsBuiltThisTurn],
    awards: { ...original.awards },
    winnerId: original.winnerId,
    log: original.log.map(entry =>
      entry.parameters ? { ...entry, parameters: { ...entry.parameters } } : { ...entry },
    ),
    thefts: original.thefts.map(theft => ({ ...theft })),
    monopolies: original.monopolies.map(monopoly => ({ ...monopoly, losses: { ...monopoly.losses } })),
    ...(original.lastEruption !== undefined
      ? {
        lastEruption: original.lastEruption === null
          ? null
          : {
            ...original.lastEruption,
            strikes: original.lastEruption.strikes.map(strike => ({ ...strike })),
            destroyedRoads: original.lastEruption.destroyedRoads.map(road => ({ ...road })),
          },
      }
      : {}),
    trade,
    computerTradeRequested: original.computerTradeRequested,
    developmentPlayed: original.developmentPlayed,
  };
}

export function createGame(profiles: Pick<Player, "name" | "color" | "control">[], random: () => number = secureRandom, selectedBoard?: Board, variant: GameVariant = selectedBoard?.variant ?? "original", victoryPointsToWin = victoryTarget(variant), customMapConfig?: CustomMapConfig): GameState {
  requireRule(isGameVariant(variant), "Choose a supported game version.");
  requireRule(isVictoryPointsToWin(victoryPointsToWin), "Choose a whole number from 3 to 13 victory points.");
  requireRule(variant !== "custom-world" || isCustomMapConfig(customMapConfig), "Set up the Custom World map before starting the game.");
  const normalizedCustomMapConfig = variant === "custom-world" && customMapConfig
    ? normalizeCustomMapConfig(customMapConfig)
    : undefined;
  requireRule(!selectedBoard || (selectedBoard.variant ?? "original") === variant, "The board must match the selected game version.");
  requireRule(profiles.length === 3 || profiles.length === 4, "A standard game needs three or four players.");
  requireRule(profiles.every(profile => profile.name.trim() && profile.color.trim()), "Each player needs a name and color.");
  requireRule(profiles.every(profile => profile.control === "human" || profile.control === "computer"), "Each player needs human or computer control.");
  requireRule(new Set(profiles.map(profile => profile.color)).size === profiles.length, "Choose a different color for each player.");
  const players = shuffle(profiles.map((profile, index): Player => ({
    id: `player-${index + 1}`, name: profile.name.trim(), color: profile.color, control: profile.control,
    resources: emptyResources(), developmentCards: [], knightsPlayed: 0, sabotagesPlayed: 0, blessed: false, disasterLosses: 0,
  })), random);

  const board = selectedBoard ? cloneBoard(selectedBoard) : createBoard(random, variant, normalizedCustomMapConfig);
  const sabotageEnabled = variant === "custom-world" && isCustomSabotageEnabled(normalizedCustomMapConfig);
  const tornadoEnabled = variant === "custom-world" && isCustomTornadoEnabled(normalizedCustomMapConfig);
  const revealTornadoLocation = tornadoEnabled && isFogBoard(board) && isCustomRevealTornadoEnabled(normalizedCustomMapConfig);
  const volcanoCount = board.tiles.filter(tile => tile.terrain === "volcano").length +
    Object.values(board.fogDiscoveriesByTileId ?? {}).filter(discovery => discovery.terrain === "volcano").length;
  const hasVolcanoes = variant === "volcano-islands" || volcanoCount > 0;
  const disastersEnabled = hasVolcanoes || tornadoEnabled;
  const developmentDeck = shuffle<DevelopmentKind>([
    ...Array<DevelopmentKind>(14).fill("knight"), ...Array<DevelopmentKind>(5).fill("victory-point"),
    "road-building", "road-building", "year-of-plenty", "year-of-plenty", "monopoly", "monopoly",
    ...(disastersEnabled ? ["blessing" as const, "blessing" as const] : []),
    ...(tornadoEnabled ? ["calm-storm" as const] : []),
    ...Array<DevelopmentKind>(volcanoCount).fill("gild-volcano"),
  ], random);
  const pirateStartingTileId = pirateStartTileId(board, random);
  const tornadoStartingTileId = tornadoEnabled ? tornadoStartTileId(board, random) : null;
  return {
    variant, victoryPointsToWin, ...(sabotageEnabled ? { sabotageEnabled: true } : {}), board, players, bank: { wood: 19, brick: 19, wool: 19, grain: 19, ore: 19 }, developmentDeck,
    activePlayerId: players[0]!.id, phase: isFogBoard(board) ? { type: "setup-reveal" } : { type: "setup-settlement" }, setupIndex: 0,
    setupOrder: [...players.map(player => player.id), ...players.map(player => player.id).reverse()],
    ...(variant === "four-islands" ? { startingIslandIds: Object.fromEntries(players.map(player => [player.id, []])) } : {}),
    turnNumber: 0, dice: null, diceRollTotals: Array.from({ length: 11 }, () => 0), robberTileId: board.tiles.find(tile => tile.terrain === "desert")?.id ?? "",
    pirateTileId: pirateStartingTileId,
    ...(tornadoEnabled ? {
      tornadoEnabled: true,
      tornadoTileId: tornadoStartingTileId,
      ...(tornadoStartingTileId ? { tornadoVisitedTileIds: [tornadoStartingTileId] } : {}),
      ...(revealTornadoLocation ? { revealTornadoLocation: true } : {}),
    } : {}),
    ...(volcanoCount > 0 ? { startingVolcanoCount: volcanoCount } : {}),
    shipMoved: false, shipsBuiltThisTurn: [],
    awards: { longestRoad: null, largestArmy: null, ...(sabotageEnabled ? { masterSaboteur: null } : {}), ...(disastersEnabled ? { disasterSurvivor: null } : {}) }, winnerId: null,
    log: [{ key: "{player} begins the first settlement placement.", parameters: { player: players[0]!.name } }], thefts: [], monopolies: [],
    ...(hasVolcanoes ? { lastEruption: null } : {}),
    trade: null, computerTradeRequested: false, developmentPlayed: false,
  };
}

type PlacementState = Pick<GameState, "board" | "activePlayerId" | "phase"> & {
  players: Pick<Player, "id">[];
  pirateTileId?: string | null;
  tornadoTileId?: string | null;
  revealTornadoLocation?: boolean;
};

function visibleTornadoTileId(state: Pick<PlacementState, "board" | "tornadoTileId" | "revealTornadoLocation">): string | null {
  if (!state.tornadoTileId) return null;
  const tile = getBoardIndex(state.board).tilesById.get(state.tornadoTileId);
  return tile && (state.revealTornadoLocation || tile.terrain !== "fog") ? tile.id : null;
}

function pieceCount(state: Pick<GameState, "board">, playerId: string, kind: "road" | "ship" | "settlement" | "city"): number {
  let total = 0;
  if (kind === "road" || kind === "ship") {
    for (const edge of state.board.edges) {
      if (edge.playerId === playerId && (edge.kind ?? "road") === kind) total++;
    }
  } else {
    for (const vertex of state.board.vertices) {
      if (vertex.building?.playerId === playerId && vertex.building.kind === kind) total++;
    }
  }
  return total;
}

export function blockedSettlementVertices(board: Board): string[] {
  const index = getBoardIndex(board);
  const blocked = new Set<string>();
  for (const vertex of board.vertices) {
    if (!vertex.building) continue;
    for (const neighborId of index.adjacentVerticesByVertexId.get(vertex.id) ?? []) {
      const neighbor = index.verticesById.get(neighborId);
      if (neighbor && !neighbor.building) blocked.add(neighborId);
    }
  }
  if (blocked.size === 0) return [];
  return board.vertices.filter(vertex => blocked.has(vertex.id)).map(vertex => vertex.id);
}

export function legalSettlementVertices(state: PlacementState, playerId: string): string[] {
  const revealedSetup = isFogBoard(state.board) && state.phase.type === "setup-reveal" &&
    pieceCount(state, playerId, "settlement") > 0;
  if (state.activePlayerId !== playerId || !state.players.some(player => player.id === playerId) ||
    (!revealedSetup && !["setup-settlement", "actions"].includes(state.phase.type)) || pieceCount(state, playerId, "settlement") >= 5) return [];
  const index = getBoardIndex(state.board);
  const blockedVertices = new Set(blockedSettlementVertices(state.board));
  const selectedTileId = state.phase.type === "setup-settlement" ? state.phase.tileId : undefined;
  const blockedTornadoTileId = visibleTornadoTileId(state);
  const fogBoard = isFogBoard(state.board);
  const seafarers = isSeafarers(state.board.variant);
  const isSetupSettlement = state.phase.type === "setup-settlement";
  const result: string[] = [];
  for (const vertex of state.board.vertices) {
    if (vertex.building || blockedVertices.has(vertex.id)) continue;
    if (blockedTornadoTileId !== null && vertex.tileIds.includes(blockedTornadoTileId)) continue;
    let landCount = 0;
    let hasSelectedTile = false;
    let hasMainIsland = false;
    for (const tileId of vertex.tileIds) {
      const tile = index.tilesById.get(tileId);
      if (!tile || !isLand(tile.terrain)) continue;
      landCount++;
      if (tile.id === selectedTileId) hasSelectedTile = true;
      if (tile.islandId === "main") hasMainIsland = true;
    }
    if (fogBoard && isSetupSettlement) {
      if (hasSelectedTile) result.push(vertex.id);
      continue;
    }
    if (revealedSetup) {
      if (landCount > 0) result.push(vertex.id);
      continue;
    }
    if (seafarers && (landCount === 0 || (isSetupSettlement && state.board.variant !== "four-islands" && !fogBoard && !hasMainIsland))) continue;
    if (isSetupSettlement) {
      result.push(vertex.id);
      continue;
    }
    const adjacentEdges = index.incidentEdgesByVertexId.get(vertex.id) ?? [];
    if (adjacentEdges.some(edge => edge.playerId === playerId)) result.push(vertex.id);
  }
  return result;
}

export function legalSetupRevealTiles(state: PlacementState, playerId: string): string[] {
  if (!isFogBoard(state.board) || state.phase.type !== "setup-reveal" ||
    state.activePlayerId !== playerId || !state.players.some(player => player.id === playerId) ||
    pieceCount(state, playerId, "settlement") >= 5) return [];
  const blockedVertices = new Set(blockedSettlementVertices(state.board));
  const blockedTornadoTileId = visibleTornadoTileId(state);
  const availableVertices = new Set<string>();
  for (const vertex of state.board.vertices) {
    if (!vertex.building && !blockedVertices.has(vertex.id) &&
      (blockedTornadoTileId === null || !vertex.tileIds.includes(blockedTornadoTileId))) {
      availableVertices.add(vertex.id);
    }
  }
  const tiles = state.board.tiles.filter(tile => tile.vertexIds.some(id => availableVertices.has(id)));
  const fog = tiles.filter(tile => tile.terrain === "fog");
  return (fog.length || pieceCount(state, playerId, "settlement") > 0
    ? fog : tiles.filter(tile => isLand(tile.terrain) && tile.id !== blockedTornadoTileId)).map(tile => tile.id);
}

export function legalCityVertices(state: PlacementState, playerId: string): string[] {
  if (state.phase.type !== "actions" || state.activePlayerId !== playerId || pieceCount(state, playerId, "city") >= 4) return [];
  const blockedTornadoTileId = visibleTornadoTileId(state);
  return state.board.vertices
    .filter(vertex => vertex.building?.playerId === playerId && vertex.building.kind === "settlement" &&
      (blockedTornadoTileId === null || !vertex.tileIds.includes(blockedTornadoTileId)))
    .map(vertex => vertex.id);
}

export function legalRoadEdges(state: PlacementState, playerId: string): string[] {
  return legalRouteEdges(state, playerId, "road");
}

export function legalShipEdges(state: PlacementState, playerId: string): string[] {
  if (!isSeafarers(state.board.variant)) return [];
  return legalRouteEdges(state, playerId, "ship");
}

function legalRouteEdges(state: PlacementState, playerId: string, kind: "road" | "ship"): string[] {
  if (state.activePlayerId !== playerId || !state.players.some(player => player.id === playerId) ||
    !["setup-road", "actions", "road-building"].includes(state.phase.type) || pieceCount(state, playerId, kind) >= 15) return [];
  const index = getBoardIndex(state.board);
  const blockedTornadoTileId = visibleTornadoTileId(state);
  const seafarers = isSeafarers(state.board.variant);
  const fogBoard = isFogBoard(state.board);
  const setupVertexId = state.phase.type === "setup-road" ? state.phase.vertexId : undefined;
  const result: string[] = [];
  for (const edge of state.board.edges) {
    if (edge.playerId) continue;
    const tiles = edgeTiles(state.board, edge);
    if (blockedTornadoTileId !== null && tiles.some(tile => tile.id === blockedTornadoTileId)) continue;
    if (kind === "road") {
      if (seafarers && !tiles.some(tile => isLand(tile.terrain))) continue;
    } else {
      if (!tiles.some(tile => tile.terrain === "sea" || tile.terrain === "fog") || tiles.some(tile => tile.id === state.pirateTileId)) continue;
    }
    if (setupVertexId !== undefined) {
      if (edge.vertexIds.includes(setupVertexId) && (!fogBoard || tiles.some(tile => isLand(tile.terrain)))) {
        result.push(edge.id);
      }
      continue;
    }
    let connected = false;
    for (const vertexId of edge.vertexIds) {
      const vertex = index.verticesById.get(vertexId)!;
      if (vertex.building) {
        if (vertex.building.playerId === playerId) {
          connected = true;
          break;
        }
        continue;
      }
      const incident = index.incidentEdgesByVertexId.get(vertexId) ?? [];
      if (incident.some(road => road.playerId === playerId && (road.kind ?? "road") === kind)) {
        connected = true;
        break;
      }
    }
    if (connected) result.push(edge.id);
  }
  return result;
}

function isEdgeMovableShip(
  state: Pick<GameState, "board" | "pirateTileId" | "shipsBuiltThisTurn">,
  playerId: string,
  edge: Edge,
  blockedTornadoTileId: string | null,
): boolean {
  if (edge.playerId !== playerId || edge.kind !== "ship" || state.shipsBuiltThisTurn.includes(edge.id)) return false;
  const tiles = edgeTiles(state.board, edge);
  if (tiles.some(tile => tile.id === state.pirateTileId || tile.id === blockedTornadoTileId)) return false;
  const index = getBoardIndex(state.board);
  return edge.vertexIds.some(vertexId => {
    const vertex = index.verticesById.get(vertexId)!;
    if (vertex.building?.playerId === playerId) return false;
    const incident = index.incidentEdgesByVertexId.get(vertexId) ?? [];
    return !incident.some(other => other.id !== edge.id && other.kind === "ship" && other.playerId === playerId);
  });
}

export function movableShipEdges(state: Pick<GameState, "board" | "activePlayerId" | "phase" | "pirateTileId" | "shipMoved" | "shipsBuiltThisTurn"> & { tornadoTileId?: string | null; revealTornadoLocation?: boolean }, playerId: string): string[] {
  if (state.phase.type !== "actions" || state.activePlayerId !== playerId || state.shipMoved) return [];
  const blockedTornadoTileId = visibleTornadoTileId(state);
  const result: string[] = [];
  for (const edge of state.board.edges) {
    if (isEdgeMovableShip(state, playerId, edge, blockedTornadoTileId)) result.push(edge.id);
  }
  return result;
}

export function legalShipDestinations(state: GameState | (PlacementState & Pick<GameState, "shipMoved" | "shipsBuiltThisTurn">), playerId: string, edgeId: string): string[] {
  if (state.phase.type !== "actions" || state.activePlayerId !== playerId || state.shipMoved) return [];
  const index = getBoardIndex(state.board);
  const sourceEdge = index.edgesById.get(edgeId);
  const blockedTornadoTileId = visibleTornadoTileId(state);
  const normalizedState = { ...state, pirateTileId: state.pirateTileId ?? null };
  if (!sourceEdge || !isEdgeMovableShip(normalizedState, playerId, sourceEdge, blockedTornadoTileId)) return [];
  const board = { ...state.board, edges: state.board.edges.map(edge => edge.id === edgeId ? { ...edge, playerId: null } : edge) };
  return legalShipEdges({ ...state, board }, playerId).filter(id => id !== edgeId);
}

function sabotageableEdges(board: Board, playerId: string): string[] {
  return board.edges
    .filter(edge => edge.playerId !== null && edge.playerId !== playerId)
    .map(edge => edge.id);
}

function sabotageableVertices(board: Board, playerId: string): string[] {
  const buildingCounts = new Map<string, number>();
  for (const vertex of board.vertices) {
    if (vertex.building) {
      buildingCounts.set(vertex.building.playerId, (buildingCounts.get(vertex.building.playerId) ?? 0) + 1);
    }
  }
  return board.vertices
    .filter(vertex => {
      if (!vertex.building || vertex.building.playerId === playerId) return false;
      return vertex.building.kind === "city" || (buildingCounts.get(vertex.building.playerId) ?? 0) >= 2;
    })
    .map(vertex => vertex.id);
}

export function hasLegalSabotageTarget(state: Pick<GameState, "board">, playerId: string): boolean {
  return sabotageableEdges(state.board, playerId).length > 0 || sabotageableVertices(state.board, playerId).length > 0;
}

export function legalSabotageEdges(state: PlacementState & Pick<GameState, "sabotageEnabled">, playerId: string): string[] {
  if (state.activePlayerId !== playerId || state.phase.type !== "actions" || !state.sabotageEnabled) return [];
  return sabotageableEdges(state.board, playerId);
}

export function legalSabotageVertices(state: PlacementState & Pick<GameState, "sabotageEnabled">, playerId: string): string[] {
  if (state.activePlayerId !== playerId || state.phase.type !== "actions" || !state.sabotageEnabled) return [];
  return sabotageableVertices(state.board, playerId);
}

export function legalRobberOrPirateTiles(state: Pick<GameState, "board" | "variant" | "robberTileId" | "pirateTileId" | "tornadoTileId">): string[] {
  return state.board.tiles
    .filter(tile => tile.id !== state.tornadoTileId && tile.terrain !== "fog" && (tile.terrain === "sea"
      ? isSeafarers(state.variant) && tile.id !== state.pirateTileId
      : tile.terrain !== "volcano" && tile.id !== state.robberTileId))
    .map(tile => tile.id);
}

export function legalVolcanoGoldTiles(state: Pick<GameState, "board">): string[] {
  return state.board.tiles
    .filter(tile => tile.terrain === "volcano")
    .map(tile => tile.id);
}

export function victoryTarget(variant: GameVariant): number {
  return variant === "original" ? 10 : variant === "seafarers" ? 13 : 12;
}

export function getTradeRatio(state: { board: Board; players: Pick<Player, "id">[] }, playerId: string, resource: Resource): number {
  requireRule(state.players.some(player => player.id === playerId), "This player is not seated in the game.");
  requireRule(RESOURCES.includes(resource), "Choose a valid resource to trade.");
  const index = getBoardIndex(state.board);
  let ratio = 4;
  for (const port of state.board.ports) {
    if (!isPortRevealed(state.board, port)) continue;
    const edge = index.edgesById.get(port.edgeId)!;
    if (!edge.vertexIds.some(id => index.verticesById.get(id)!.building?.playerId === playerId)) continue;
    if (port.resource === resource) ratio = 2;
    else if (port.resource === "any") ratio = Math.min(ratio, 3);
  }
  return ratio;
}

type ContractedEdge = {
  firstEndpoint: number;
  secondEndpoint: number;
  firstIsShip: number;
  secondIsShip: number;
  weight: number;
  alive: boolean;
};

export function getLongestRoadLength(state: Pick<GameState, "board">, playerId: string): number {
  const playerEdges: Edge[] = [];
  for (const edge of state.board.edges) {
    if (edge.playerId === playerId) playerEdges.push(edge);
  }
  const edgeCount = playerEdges.length;
  if (edgeCount <= 1) return edgeCount;

  const verticesById = getVerticesById(state.board.vertices);
  const vertexIdToIndex = new Map<string, number>();
  const vertexBlocksThrough: number[] = [];
  const vertexAllowsSwitch: number[] = [];
  const incidentAtVertex: number[][] = [];

  function internVertex(vertexId: string): number {
    const existing = vertexIdToIndex.get(vertexId);
    if (existing !== undefined) return existing;
    const vertexIndex = vertexBlocksThrough.length;
    vertexIdToIndex.set(vertexId, vertexIndex);
    const building = verticesById.get(vertexId)!.building;
    vertexBlocksThrough.push(building !== null && building.playerId !== playerId ? 1 : 0);
    vertexAllowsSwitch.push(building !== null && building.playerId === playerId ? 1 : 0);
    incidentAtVertex.push([]);
    return vertexIndex;
  }

  const rawFirstEndpoint = new Int32Array(edgeCount);
  const rawSecondEndpoint = new Int32Array(edgeCount);
  const rawIsShip = new Uint8Array(edgeCount);
  for (let edgeIndex = 0; edgeIndex < edgeCount; edgeIndex++) {
    const edge = playerEdges[edgeIndex]!;
    const firstIndex = internVertex(edge.vertexIds[0]);
    const secondIndex = internVertex(edge.vertexIds[1]);
    rawFirstEndpoint[edgeIndex] = firstIndex;
    rawSecondEndpoint[edgeIndex] = secondIndex;
    rawIsShip[edgeIndex] = edge.kind === "ship" ? 1 : 0;
    incidentAtVertex[firstIndex]!.push(edgeIndex);
    incidentAtVertex[secondIndex]!.push(edgeIndex);
  }

  const parent = new Int32Array(edgeCount);
  for (let edgeIndex = 0; edgeIndex < edgeCount; edgeIndex++) parent[edgeIndex] = edgeIndex;
  function findRoot(target: number): number {
    let node = target;
    while (parent[node] !== node) node = parent[node]!;
    while (parent[target] !== node) {
      const next = parent[target]!;
      parent[target] = node;
      target = next;
    }
    return node;
  }
  function unionEdges(first: number, second: number): void {
    const rootFirst = findRoot(first);
    const rootSecond = findRoot(second);
    if (rootFirst !== rootSecond) parent[rootSecond] = rootFirst;
  }

  const vertexCount = vertexBlocksThrough.length;
  for (let vertexIndex = 0; vertexIndex < vertexCount; vertexIndex++) {
    if (vertexBlocksThrough[vertexIndex]) continue;
    const incident = incidentAtVertex[vertexIndex]!;
    if (incident.length < 2) continue;
    let firstRoad = -1;
    let firstShip = -1;
    for (const edgeIndex of incident) {
      if (rawIsShip[edgeIndex]) {
        if (firstShip === -1) firstShip = edgeIndex;
        else unionEdges(firstShip, edgeIndex);
      } else {
        if (firstRoad === -1) firstRoad = edgeIndex;
        else unionEdges(firstRoad, edgeIndex);
      }
    }
    if (vertexAllowsSwitch[vertexIndex] && firstRoad !== -1 && firstShip !== -1) {
      unionEdges(firstRoad, firstShip);
    }
  }

  const componentsByRoot = new Map<number, number[]>();
  for (let edgeIndex = 0; edgeIndex < edgeCount; edgeIndex++) {
    const root = findRoot(edgeIndex);
    let list = componentsByRoot.get(root);
    if (!list) {
      list = [];
      componentsByRoot.set(root, list);
    }
    list.push(edgeIndex);
  }
  const components = [...componentsByRoot.values()].sort((first, second) => second.length - first.length);

  let best = 0;
  for (const componentEdgeIndices of components) {
    const componentTotalWeight = componentEdgeIndices.length;
    if (componentTotalWeight <= best) break;
    if (componentTotalWeight <= 2) {
      best = Math.max(best, componentTotalWeight);
      continue;
    }

    // Contract non-blocking degree-2 chains inside this component to shrink branching factor.
    const superEdges: ContractedEdge[] = componentEdgeIndices.map(rawIndex => ({
      firstEndpoint: rawFirstEndpoint[rawIndex]!,
      secondEndpoint: rawSecondEndpoint[rawIndex]!,
      firstIsShip: rawIsShip[rawIndex]!,
      secondIsShip: rawIsShip[rawIndex]!,
      weight: 1,
      alive: true,
    }));
    const localIncident = new Map<number, number[]>();
    for (let superIndex = 0; superIndex < superEdges.length; superIndex++) {
      const edge = superEdges[superIndex]!;
      let firstIncidentList = localIncident.get(edge.firstEndpoint);
      if (!firstIncidentList) {
        firstIncidentList = [];
        localIncident.set(edge.firstEndpoint, firstIncidentList);
      }
      firstIncidentList.push(superIndex);
      let secondIncidentList = localIncident.get(edge.secondEndpoint);
      if (!secondIncidentList) {
        secondIncidentList = [];
        localIncident.set(edge.secondEndpoint, secondIncidentList);
      }
      secondIncidentList.push(superIndex);
    }

    for (const [vertexIndex, incident] of localIncident) {
      if (vertexBlocksThrough[vertexIndex] || incident.length !== 2) continue;
      const firstIndex = incident[0]!;
      const secondIndex = incident[1]!;
      if (firstIndex === secondIndex) continue;
      const firstEdge = superEdges[firstIndex]!;
      const secondEdge = superEdges[secondIndex]!;
      if (!firstEdge.alive || !secondEdge.alive) continue;
      const firstOther = firstEdge.firstEndpoint === vertexIndex ? firstEdge.secondEndpoint : firstEdge.firstEndpoint;
      const secondOther = secondEdge.firstEndpoint === vertexIndex ? secondEdge.secondEndpoint : secondEdge.firstEndpoint;
      if (firstOther === secondOther) continue;
      const shipAtVertexFirst = firstEdge.firstEndpoint === vertexIndex ? firstEdge.firstIsShip : firstEdge.secondIsShip;
      const shipAtVertexSecond = secondEdge.firstEndpoint === vertexIndex ? secondEdge.firstIsShip : secondEdge.secondIsShip;
      if (shipAtVertexFirst !== shipAtVertexSecond && !vertexAllowsSwitch[vertexIndex]) continue;
      const shipAtFirstOther = firstEdge.firstEndpoint === vertexIndex ? firstEdge.secondIsShip : firstEdge.firstIsShip;
      const shipAtSecondOther = secondEdge.firstEndpoint === vertexIndex ? secondEdge.secondIsShip : secondEdge.firstIsShip;

      firstEdge.firstEndpoint = firstOther;
      firstEdge.firstIsShip = shipAtFirstOther;
      firstEdge.secondEndpoint = secondOther;
      firstEdge.secondIsShip = shipAtSecondOther;
      firstEdge.weight += secondEdge.weight;
      secondEdge.alive = false;
      incident.length = 0;

      const secondOtherList = localIncident.get(secondOther)!;
      const replacePosition = secondOtherList.indexOf(secondIndex);
      if (replacePosition !== -1) secondOtherList[replacePosition] = firstIndex;
    }

    const activeEdges: ContractedEdge[] = [];
    const activeVertexIds: number[] = [];
    const activeVertexMap = new Map<number, number>();
    function mapLocalVertex(globalVertex: number): number {
      const existing = activeVertexMap.get(globalVertex);
      if (existing !== undefined) return existing;
      const localIndex = activeVertexIds.length;
      activeVertexMap.set(globalVertex, localIndex);
      activeVertexIds.push(globalVertex);
      return localIndex;
    }

    const activeAdjacency: number[][] = [];
    for (const edge of superEdges) {
      if (!edge.alive) continue;
      const localIndex = activeEdges.length;
      const firstLocalVertex = mapLocalVertex(edge.firstEndpoint);
      const secondLocalVertex = mapLocalVertex(edge.secondEndpoint);
      while (activeAdjacency.length < activeVertexIds.length) activeAdjacency.push([]);
      activeEdges.push({
        firstEndpoint: firstLocalVertex,
        secondEndpoint: secondLocalVertex,
        firstIsShip: edge.firstIsShip,
        secondIsShip: edge.secondIsShip,
        weight: edge.weight,
        alive: true,
      });
      activeAdjacency[firstLocalVertex]!.push(localIndex);
      activeAdjacency[secondLocalVertex]!.push(localIndex);
    }

    if (activeEdges.length === 1) {
      best = Math.max(best, activeEdges[0]!.weight);
      continue;
    }

    const localVertexCount = activeVertexIds.length;
    const localBlocksThrough = new Uint8Array(localVertexCount);
    const localAllowsSwitch = new Uint8Array(localVertexCount);
    for (let localVertex = 0; localVertex < localVertexCount; localVertex++) {
      const globalVertex = activeVertexIds[localVertex]!;
      localBlocksThrough[localVertex] = vertexBlocksThrough[globalVertex]!;
      localAllowsSwitch[localVertex] = vertexAllowsSwitch[globalVertex]!;
    }

    const activeCount = activeEdges.length;
    const localFirstEndpoint = new Int32Array(activeCount);
    const localSecondEndpoint = new Int32Array(activeCount);
    const localFirstIsShip = new Uint8Array(activeCount);
    const localSecondIsShip = new Uint8Array(activeCount);
    const localWeight = new Int32Array(activeCount);
    for (let edgeIndex = 0; edgeIndex < activeCount; edgeIndex++) {
      const edge = activeEdges[edgeIndex]!;
      localFirstEndpoint[edgeIndex] = edge.firstEndpoint;
      localSecondEndpoint[edgeIndex] = edge.secondEndpoint;
      localFirstIsShip[edgeIndex] = edge.firstIsShip;
      localSecondIsShip[edgeIndex] = edge.secondIsShip;
      localWeight[edgeIndex] = edge.weight;
    }

    // Visit blocked endpoints and degree-1 leaves first so `best` rises immediately for upper-bound pruning.
    const startOrder = Array.from({ length: localVertexCount }, (_, index) => index).sort((first, second) => {
      const firstPriority = localBlocksThrough[first] ? 0 : activeAdjacency[first]!.length === 1 ? 1 : 2;
      const secondPriority = localBlocksThrough[second] ? 0 : activeAdjacency[second]!.length === 1 ? 1 : 2;
      return firstPriority - secondPriority;
    });

    if (activeCount <= 30) {
      const walkMask = (
        vertexIndex: number,
        hasPrevious: boolean,
        previousShip: number,
        usedMask: number,
        depth: number,
        remainingWeight: number,
      ): void => {
        if (depth + remainingWeight <= best || best === componentTotalWeight) return;
        const incident = activeAdjacency[vertexIndex]!;
        for (let position = 0; position < incident.length; position++) {
          const edgeIndex = incident[position]!;
          const bit = 1 << edgeIndex;
          if ((usedMask & bit) !== 0) continue;
          const isFirstEndpoint = localFirstEndpoint[edgeIndex] === vertexIndex;
          const enterShip = isFirstEndpoint ? localFirstIsShip[edgeIndex]! : localSecondIsShip[edgeIndex]!;
          if (hasPrevious && enterShip !== previousShip && !localAllowsSwitch[vertexIndex]) continue;
          const nextVertex = isFirstEndpoint ? localSecondEndpoint[edgeIndex]! : localFirstEndpoint[edgeIndex]!;
          const exitShip = isFirstEndpoint ? localSecondIsShip[edgeIndex]! : localFirstIsShip[edgeIndex]!;
          const edgeWeight = localWeight[edgeIndex]!;
          const nextDepth = depth + edgeWeight;
          if (nextDepth > best) best = nextDepth;
          if (best === componentTotalWeight) return;
          const nextRemaining = remainingWeight - edgeWeight;
          if (!localBlocksThrough[nextVertex] && nextDepth + nextRemaining > best) {
            walkMask(nextVertex, true, exitShip, usedMask | bit, nextDepth, nextRemaining);
          }
        }
      };

      for (const startVertex of startOrder) {
        if (best === componentTotalWeight) break;
        walkMask(startVertex, false, 0, 0, 0, componentTotalWeight);
      }
    } else {
      const usedFlags = new Uint8Array(activeCount);
      const walkArray = (
        vertexIndex: number,
        hasPrevious: boolean,
        previousShip: number,
        depth: number,
        remainingWeight: number,
      ): void => {
        if (depth + remainingWeight <= best || best === componentTotalWeight) return;
        const incident = activeAdjacency[vertexIndex]!;
        for (let position = 0; position < incident.length; position++) {
          const edgeIndex = incident[position]!;
          if (usedFlags[edgeIndex]) continue;
          const isFirstEndpoint = localFirstEndpoint[edgeIndex] === vertexIndex;
          const enterShip = isFirstEndpoint ? localFirstIsShip[edgeIndex]! : localSecondIsShip[edgeIndex]!;
          if (hasPrevious && enterShip !== previousShip && !localAllowsSwitch[vertexIndex]) continue;
          const nextVertex = isFirstEndpoint ? localSecondEndpoint[edgeIndex]! : localFirstEndpoint[edgeIndex]!;
          const exitShip = isFirstEndpoint ? localSecondIsShip[edgeIndex]! : localFirstIsShip[edgeIndex]!;
          const edgeWeight = localWeight[edgeIndex]!;
          const nextDepth = depth + edgeWeight;
          if (nextDepth > best) best = nextDepth;
          if (best === componentTotalWeight) return;
          const nextRemaining = remainingWeight - edgeWeight;
          if (!localBlocksThrough[nextVertex] && nextDepth + nextRemaining > best) {
            usedFlags[edgeIndex] = 1;
            walkArray(nextVertex, true, exitShip, nextDepth, nextRemaining);
            usedFlags[edgeIndex] = 0;
          }
        }
      };

      for (const startVertex of startOrder) {
        if (best === componentTotalWeight) break;
        walkArray(startVertex, false, 0, 0, componentTotalWeight);
      }
    }
  }
  return best;
}

export function getPublicScore(state: GameState, playerId: string): {
  public: number; settlements: number; cities: number; longestRoad: number; largestArmy: number; masterSaboteur?: number; disasterSurvivor?: number; islands?: number;
} {
  playerFor(state, playerId);
  const index = getBoardIndex(state.board);
  const settlements = pieceCount(state, playerId, "settlement");
  const cities = pieceCount(state, playerId, "city") * 2;
  const longestRoad = state.awards.longestRoad === playerId ? 2 : 0;
  const largestArmy = state.awards.largestArmy === playerId ? 2 : 0;
  const masterSaboteur = state.awards.masterSaboteur === playerId ? 2 : 0;
  const disasterSurvivor = state.awards.disasterSurvivor === playerId ? 3 : 0;
  let islands = 0;
  if (state.variant === "seafarers" || state.variant === "four-islands") {
    const settledIslands = new Set<string>();
    const startingIslands = state.startingIslandIds?.[playerId];
    for (const tile of state.board.tiles) {
      if (!tile.islandId) continue;
      if (state.variant === "four-islands" ? startingIslands?.includes(tile.islandId) : tile.islandId === "main") continue;
      if (settledIslands.has(tile.islandId)) continue;
      if (tile.vertexIds.some(id => index.verticesById.get(id)!.building?.playerId === playerId)) {
        settledIslands.add(tile.islandId);
      }
    }
    islands = settledIslands.size * 2;
  }
  const publicPoints = settlements + cities + longestRoad + largestArmy + masterSaboteur + disasterSurvivor + islands;
  return { public: publicPoints, settlements, cities, longestRoad, largestArmy,
    ...(state.sabotageEnabled ? { masterSaboteur } : {}),
    ...(hasDisasterHazards(state) ? { disasterSurvivor } : {}),
    ...(isSeafarers(state.variant) ? { islands } : {}) };
}

export function getScore(state: GameState, playerId: string): ReturnType<typeof getPublicScore> & { total: number; hidden: number } {
  const score = getPublicScore(state, playerId);
  const hidden = playerFor(state, playerId).developmentCards.filter(card => card.kind === "victory-point").length;
  return { ...score, total: score.public + hidden, hidden };
}

function updateAwards(state: GameState, recomputeLongestRoad = true): void {
  const awards: ("longestRoad" | "largestArmy" | "masterSaboteur" | "disasterSurvivor")[] = [
    ...(recomputeLongestRoad ? ["longestRoad" as const] : []),
    "largestArmy",
    ...(state.sabotageEnabled ? ["masterSaboteur" as const] : []),
    ...(hasDisasterHazards(state) ? ["disasterSurvivor" as const] : []),
  ];
  for (const award of awards) {
    const values = state.players.map(player => ({
      id: player.id,
      value: match(award)
        .with("longestRoad", () => getLongestRoadLength(state, player.id))
        .with("largestArmy", () => player.knightsPlayed)
        .with("masterSaboteur", () => player.sabotagesPlayed)
        .with("disasterSurvivor", () => player.disasterLosses)
        .exhaustive(),
    }));
    const maximum = Math.max(...values.map(player => player.value));
    const minimum = award === "longestRoad" ? 5 : 3;
    const leaders = values.filter(player => player.value === maximum && player.value >= minimum);
    const previous = state.awards[award] ?? null;
    state.awards[award] = leaders.some(player => player.id === previous) ? previous : leaders.length === 1 ? leaders[0]!.id : null;
    if (state.awards[award] !== previous) {
      const label = match(award)
        .with("longestRoad", () => isSeafarers(state.variant) ? "Longest Route" : "Longest Road")
        .with("largestArmy", () => "Largest Army")
        .with("masterSaboteur", () => "Master Saboteur")
        .with("disasterSurvivor", () => "Disaster Survivor")
        .exhaustive();
      state.log.push(state.awards[award]
        ? { key: "{player} takes {award}.", parameters: { player: playerFor(state, state.awards[award]!).name, award: label } }
        : { key: "{award} is unclaimed.", parameters: { award: label } });
    }
  }
}

/** The game is over: uncover every remaining fog cell from its hidden source, without discovery rewards. */
function revealRemainingFog(state: GameState): void {
  const fogBoard = state.board.fogDiscoveryDeck !== undefined || state.board.fogDiscoveriesByTileId !== undefined ||
    state.board.tiles.some(tile => tile.terrain === "fog");
  if (!fogBoard) return;
  for (const tile of state.board.tiles) {
    if (tile.terrain !== "fog") continue;
    const discovery = state.board.fogDiscoveriesByTileId?.[tile.id] ?? state.board.fogDiscoveryDeck?.shift();
    if (state.board.fogDiscoveriesByTileId) delete state.board.fogDiscoveriesByTileId[tile.id];
    if (!discovery) continue;
    tile.terrain = discovery.terrain;
    tile.number = discovery.number;
  }
  if (state.board.fogDiscoveriesByTileId) state.board.fogDiscoveriesByTileId = {};
  state.board.fogDiscoveryDeck = [];
  relocateFoggyWorldPorts(state.board);
}

function checkVictory(state: GameState): void {
  if (state.phase.type.startsWith("setup") || (state.phase.type === "gold" && state.phase.resumePhase) || state.winnerId) return;
  if (getScore(state, state.activePlayerId).total >= state.victoryPointsToWin) {
    state.winnerId = state.activePlayerId;
    state.phase = { type: "finished" };
    state.trade = null;
    revealRemainingFog(state);
    state.log.push({ key: "{player} wins with {points} points.", parameters: { player: playerFor(state, state.activePlayerId).name, points: getScore(state, state.activePlayerId).total } });
  }
}

function produce(state: GameState, number: number, random: () => number): Record<string, number> {
  const index = getBoardIndex(state.board);
  const claims = Object.fromEntries(state.players.map(player => [player.id, emptyResources()]));
  const gold: Record<string, number> = {};
  const collectVolcanoGold = (vertexIds: readonly string[], excludedVertexIds?: ReadonlySet<string>): void => {
    for (const vertexId of vertexIds) {
      if (excludedVertexIds?.has(vertexId)) continue;
      const building = index.verticesById.get(vertexId)!.building;
      if (building) {
        gold[building.playerId] = (gold[building.playerId] ?? 0) + (building.kind === "city" ? 4 : 2);
      }
    }
  };
  const matchingVolcanoes = state.board.tiles.filter(tile =>
    tile.terrain === "volcano" &&
    tile.id !== state.robberTileId &&
    tile.id !== state.tornadoTileId &&
    tile.number === number,
  );
  const activeVolcanoId = matchingVolcanoes.length === 0
    ? null
    : matchingVolcanoes.length === 1
      ? matchingVolcanoes[0]!.id
      : matchingVolcanoes[randomInteger(matchingVolcanoes.length, random)]!.id;
  for (const tile of state.board.tiles) {
    if (tile.id === state.robberTileId || tile.id === state.tornadoTileId || tile.number !== number) continue;
    if (tile.terrain === "volcano") {
      if (tile.id !== activeVolcanoId) {
        collectVolcanoGold(tile.vertexIds);
        continue;
      }
      const maximumStrikes = Math.max(1, Math.floor(tile.vertexIds.length / 2));
      const strikeCount = 1 + randomInteger(maximumStrikes, random);
      const remainingVertexIds = [...tile.vertexIds];
      const struckVertexIds: string[] = [];
      for (let countIndex = 0; countIndex < strikeCount; countIndex++) {
        const chosenIndex = randomInteger(remainingVertexIds.length, random);
        struckVertexIds.push(remainingVertexIds.splice(chosenIndex, 1)[0]!);
      }
      const struckVertexSet = new Set(struckVertexIds);
      const strikes: NonNullable<GameState["lastEruption"]>["strikes"] = [];
      const destroyedRoads: NonNullable<GameState["lastEruption"]>["destroyedRoads"] = [];
      const protectedRoadEdgeIds = new Set<string>();
      for (const struckVertexId of struckVertexIds) {
        const struckVertex = index.verticesById.get(struckVertexId)!;
        let affectedPlayerId: string | null = null;
        let effect: "none" | "downgraded" | "destroyed" | "spared" = "none";
        if (struckVertex.building) {
          affectedPlayerId = struckVertex.building.playerId;
          const victim = playerFor(state, affectedPlayerId);
          if (victim.blessed) {
            effect = "spared";
            state.log.push({
              key: struckVertex.building.kind === "city"
                ? "Blessing protects {victim}'s city from the volcano eruption."
                : "Blessing protects {victim}'s settlement from the volcano eruption.",
              parameters: { victim: victim.name },
            });
          } else if (struckVertex.building.kind === "city") {
            struckVertex.building = { playerId: affectedPlayerId, kind: "settlement" };
            effect = "downgraded";
            victim.disasterLosses++;
            state.log.push({ key: "Volcano eruption reduces {victim}'s city to a settlement.", parameters: { victim: victim.name } });
          } else {
            const totalBuildings = pieceCount(state, affectedPlayerId, "settlement") + pieceCount(state, affectedPlayerId, "city");
            if (totalBuildings >= 2) {
              struckVertex.building = null;
              effect = "destroyed";
              victim.disasterLosses++;
              state.log.push({ key: "Volcano eruption destroys {victim}'s settlement.", parameters: { victim: victim.name } });
            } else {
              effect = "spared";
              state.log.push({ key: "Volcano eruption spares {victim}'s last settlement.", parameters: { victim: victim.name } });
            }
          }
        }
        strikes.push({ vertexId: struckVertexId, affectedPlayerId, effect });
        for (const edgeId of struckVertex.edgeIds) {
          const edge = index.edgesById.get(edgeId);
          if (!edge || edge.playerId === null || edge.kind === "ship") continue;
          const victim = playerFor(state, edge.playerId);
          if (victim.blessed) {
            if (!protectedRoadEdgeIds.has(edge.id)) {
              protectedRoadEdgeIds.add(edge.id);
              state.log.push({ key: "Blessing protects {victim}'s road from the volcano eruption.", parameters: { victim: victim.name } });
            }
            continue;
          }
          destroyedRoads.push({ edgeId: edge.id, playerId: edge.playerId });
          edge.playerId = null;
          delete edge.kind;
          victim.disasterLosses++;
          state.log.push({ key: "Volcano eruption destroys {victim}'s road.", parameters: { victim: victim.name } });
        }
      }
      if (strikes.every(strike => strike.effect === "none") && destroyedRoads.length === 0 && protectedRoadEdgeIds.size === 0) {
        state.log.push({ key: "A volcano erupts harmlessly." });
      }
      state.lastEruption = {
        id: (state.lastEruption?.id ?? 0) + 1,
        tileId: tile.id,
        turnNumber: state.turnNumber,
        strikes,
        destroyedRoads,
      };
      collectVolcanoGold(tile.vertexIds, struckVertexSet);
      continue;
    }
    if (!isResource(tile.terrain) && tile.terrain !== "gold") continue;
    for (const vertexId of tile.vertexIds) {
      const building = index.verticesById.get(vertexId)!.building;
      if (building) {
        const amount = building.kind === "city" ? 2 : 1;
        if (tile.terrain === "gold") gold[building.playerId] = (gold[building.playerId] ?? 0) + amount;
        else claims[building.playerId]![tile.terrain] += amount;
      }
    }
  }
  for (const resource of RESOURCES) {
    const recipients = state.players.filter(player => claims[player.id]![resource] > 0);
    const demand = recipients.reduce((total, player) => total + claims[player.id]![resource], 0);
    if (demand > state.bank[resource] && recipients.length > 1) {
      state.log.push({ key: "The bank cannot supply {resource}; nobody receives that resource this roll.", parameters: { resource } });
      continue;
    }
    if (demand > state.bank[resource]) {
      state.log.push({ key: "The bank has only {count} {resource} left; {player} receives less than earned this roll.", parameters: { count: state.bank[resource], resource, player: recipients[0]!.name } });
    }
    for (const player of recipients) {
      const amount = Math.min(state.bank[resource], claims[player.id]![resource]);
      state.bank[resource] -= amount;
      player.resources[resource] += amount;
    }
  }
  const activeIndex = state.players.findIndex(player => player.id === state.activePlayerId);
  return Object.fromEntries([...state.players.slice(activeIndex), ...state.players.slice(0, activeIndex)]
    .filter(player => gold[player.id]).map(player => [player.id, gold[player.id]!]));
}

/** Reveals a hex's fixed terrain in fog world variants, or the next discovery elsewhere, and grants its reward. */
function discoverFromFog(state: GameState, player: Player, tile: Tile): FogDiscovery["terrain"] {
  const fixed = isFogBoard(state.board);
  const discovery = fixed
    ? state.board.fogDiscoveriesByTileId?.[tile.id] : state.board.fogDiscoveryDeck?.shift();
  requireRule(discovery, fixed ? "The fog cell has no hidden terrain." : "The fog discovery deck is empty.");
  if (state.board.fogDiscoveriesByTileId) delete state.board.fogDiscoveriesByTileId[tile.id];
  tile.terrain = discovery.terrain;
  tile.number = discovery.number;
  relocateFoggyWorldPorts(state.board);
  if (isResource(tile.terrain) && state.bank[tile.terrain] > 0) {
    state.bank[tile.terrain]--;
    player.resources[tile.terrain]++;
  }
  return discovery.terrain;
}

function discoverFogTiles(state: GameState, player: Player, tiles: Tile[]): number {
  let gold = 0;
  for (const tile of tiles) {
    const discovered = discoverFromFog(state, player, tile);
    if (discovered === "gold") gold += 1;
    else if (discovered === "volcano") gold += 2;
    state.log.push({ key: "{player} explores a fog hex.", parameters: { player: player.name } });
  }
  return gold;
}

function resolveExplorationGold(state: GameState, playerId: string, gold: number): void {
  if (gold > 0 && resourceTotal(state.bank) > 0) {
    const resumePhase = state.phase;
    requireRule(resumePhase.type === "actions" || resumePhase.type === "roll" || resumePhase.type === "road-building" ||
      resumePhase.type === "setup-settlement" || resumePhase.type === "setup-reveal" || resumePhase.type === "setup-road",
      "Finish exploration before continuing.");
    state.phase = { type: "gold", required: { [playerId]: gold }, resumePhase, resumePlayerId: state.activePlayerId };
    state.activePlayerId = playerId;
  }
}

function discoverFogAtEdge(state: GameState, playerId: string, edgeId: string): number {
  if (!state.board.fogDiscoveryDeck && !isFogBoard(state.board)) return 0;
  const index = getBoardIndex(state.board);
  const edge = index.edgesById.get(edgeId)!;
  const tiles: Tile[] = [];
  const seenTileIds = new Set<string>();
  for (const vertexId of edge.vertexIds) {
    for (const tileId of index.verticesById.get(vertexId)!.tileIds) {
      if (seenTileIds.has(tileId)) continue;
      seenTileIds.add(tileId);
      const tile = index.tilesById.get(tileId)!;
      if (tile.terrain === "fog") tiles.push(tile);
    }
  }
  if (tiles.length > 1) {
    tiles.sort((first, second) => index.tileOrderById.get(first.id)! - index.tileOrderById.get(second.id)!);
  }
  return discoverFogTiles(state, playerFor(state, playerId), tiles);
}

function exploreFog(state: GameState, playerId: string, edgeId: string): void {
  resolveExplorationGold(state, playerId, discoverFogAtEdge(state, playerId, edgeId));
}

function isLegalTornadoDestination(state: GameState, tile: Tile): boolean {
  const terrain = underlyingTerrain(state.board, tile);
  return terrain !== undefined && terrain !== "volcano" && tile.id !== state.robberTileId && tile.id !== state.pirateTileId;
}

function chooseTornadoDestination(state: GameState, current: Tile, candidates: Tile[], random: () => number): Tile {
  const visitedList = state.tornadoVisitedTileIds ? [...state.tornadoVisitedTileIds] : [];
  if (!visitedList.includes(current.id)) visitedList.push(current.id);
  const visitedSet = new Set(visitedList);

  const unvisitedAdjacent = candidates.filter(tile => !visitedSet.has(tile.id));
  if (unvisitedAdjacent.length > 0) {
    const destination = unvisitedAdjacent[randomInteger(unvisitedAdjacent.length, random)]!;
    visitedList.push(destination.id);
    state.tornadoVisitedTileIds = visitedList;
    return destination;
  }

  // Walk along a shortest legal path toward any unexplored hex before resetting history.
  const distanceByTileId = new Map<string, number>([[current.id, 0]]);
  const firstStepIdsByTileId = new Map<string, Set<string>>();
  const breadthFirstQueue: Tile[] = [];
  for (const candidate of candidates) {
    distanceByTileId.set(candidate.id, 1);
    firstStepIdsByTileId.set(candidate.id, new Set([candidate.id]));
    breadthFirstQueue.push(candidate);
  }

  let nearestUnvisitedDistance = Infinity;
  const nearestFirstStepIds = new Set<string>();
  for (let queueIndex = 0; queueIndex < breadthFirstQueue.length; queueIndex++) {
    const tile = breadthFirstQueue[queueIndex]!;
    const distance = distanceByTileId.get(tile.id)!;
    if (distance > nearestUnvisitedDistance) break;
    const firstStepIds = firstStepIdsByTileId.get(tile.id)!;
    if (!visitedSet.has(tile.id)) {
      nearestUnvisitedDistance = distance;
      for (const stepId of firstStepIds) nearestFirstStepIds.add(stepId);
      continue;
    }
    if (distance === nearestUnvisitedDistance) continue;
    for (const neighbor of adjacentTiles(state.board, tile)) {
      if (!isLegalTornadoDestination(state, neighbor)) continue;
      const existingDistance = distanceByTileId.get(neighbor.id);
      if (existingDistance === undefined) {
        distanceByTileId.set(neighbor.id, distance + 1);
        firstStepIdsByTileId.set(neighbor.id, new Set(firstStepIds));
        breadthFirstQueue.push(neighbor);
      } else if (existingDistance === distance + 1) {
        const neighborFirstSteps = firstStepIdsByTileId.get(neighbor.id)!;
        for (const stepId of firstStepIds) neighborFirstSteps.add(stepId);
      }
    }
  }

  if (nearestFirstStepIds.size > 0) {
    const escapeCandidates = candidates.filter(tile => nearestFirstStepIds.has(tile.id));
    const destination = escapeCandidates[randomInteger(escapeCandidates.length, random)]!;
    state.tornadoVisitedTileIds = visitedList;
    return destination;
  }

  // Every reachable legal hex on the entire board has been explored; reset and start anew.
  const destination = candidates[randomInteger(candidates.length, random)]!;
  state.tornadoVisitedTileIds = [current.id, destination.id];
  return destination;
}

function moveTornado(state: GameState, random: () => number): void {
  if (state.tornadoRemoved || !state.tornadoTileId) return;
  const index = getBoardIndex(state.board);
  const current = index.tilesById.get(state.tornadoTileId);
  if (!current) return;
  const candidates = adjacentTiles(state.board, current).filter(tile => isLegalTornadoDestination(state, tile));
  if (candidates.length === 0) return;
  const destination = chooseTornadoDestination(state, current, candidates, random);
  state.tornadoTileId = destination.id;
  if (destination.terrain === "fog") return;
  let affected = false;
  for (const vertexId of destination.vertexIds) {
    const vertex = index.verticesById.get(vertexId)!;
    const building = vertex.building;
    if (!building) continue;
    affected = true;
    const victim = playerFor(state, building.playerId);
    if (victim.blessed) {
      state.log.push({
        key: building.kind === "city"
          ? "Blessing protects {victim}'s city from the tornado."
          : "Blessing protects {victim}'s settlement from the tornado.",
        parameters: { victim: victim.name },
      });
    } else if (building.kind === "city") {
      vertex.building = { playerId: victim.id, kind: "settlement" };
      victim.disasterLosses++;
      state.log.push({ key: "The tornado reduces {victim}'s city to a settlement.", parameters: { victim: victim.name } });
    } else if (pieceCount(state, victim.id, "settlement") + pieceCount(state, victim.id, "city") >= 2) {
      vertex.building = null;
      victim.disasterLosses++;
      state.log.push({ key: "The tornado destroys {victim}'s settlement.", parameters: { victim: victim.name } });
    } else {
      state.log.push({ key: "The tornado spares {victim}'s last settlement.", parameters: { victim: victim.name } });
    }
  }
  const destroyedEdgeIds: string[] = [];
  const seenEdges = new Set<string>();
  for (const vertexId of destination.vertexIds) {
    for (const edge of index.incidentEdgesByVertexId.get(vertexId) ?? []) {
      if (seenEdges.has(edge.id)) continue;
      seenEdges.add(edge.id);
      if (edge.playerId === null || !edge.vertexIds.every(id => destination.vertexIds.includes(id))) continue;
      const victim = playerFor(state, edge.playerId);
      const ship = edge.kind === "ship";
      if (victim.blessed) {
        affected = true;
        state.log.push({
          key: ship ? "Blessing protects {victim}'s ship from the tornado." : "Blessing protects {victim}'s road from the tornado.",
          parameters: { victim: victim.name },
        });
        continue;
      }
      state.log.push({
        key: ship ? "The tornado destroys {victim}'s ship." : "The tornado destroys {victim}'s road.",
        parameters: { victim: victim.name },
      });
      destroyedEdgeIds.push(edge.id);
      edge.playerId = null;
      delete edge.kind;
      victim.disasterLosses++;
    }
  }
  if (destroyedEdgeIds.length > 0) state.shipsBuiltThisTurn = state.shipsBuiltThisTurn.filter(id => !destroyedEdgeIds.includes(id));
  if (!affected && destroyedEdgeIds.length === 0) state.log.push({ key: "A tornado touches down harmlessly." });
}

function placeSettlement(state: GameState, player: Player, vertex: Vertex, setup: boolean): void {
  vertex.building = { playerId: player.id, kind: "settlement" };
  if (setup) {
    const index = getBoardIndex(state.board);
    if (state.variant === "four-islands") {
      state.startingIslandIds ??= {};
      const islands = state.startingIslandIds[player.id] ??= [];
      for (const tileId of vertex.tileIds) {
        const tile = index.tilesById.get(tileId)!;
        if (tile.islandId && !islands.includes(tile.islandId)) islands.push(tile.islandId);
      }
    }
    if (state.setupIndex >= state.players.length) {
      for (const tileId of vertex.tileIds) {
        const tile = index.tilesById.get(tileId)!;
        if (!isResource(tile.terrain) || state.bank[tile.terrain] === 0) continue;
        state.bank[tile.terrain]--;
        player.resources[tile.terrain]++;
      }
    }
    state.phase = { type: "setup-road", vertexId: vertex.id };
  }
  state.log.push({ key: "{player} builds a settlement.", parameters: { player: player.name } });
}

export function applyAction(
  original: GameState, playerId: string, action: GameAction, random: () => number = secureRandom, now = Date.now(),
): GameState {
  playerFor(original, playerId);
  requireRule(original.phase.type !== "finished", "The game is finished. Start a new game to play again.");
  requireRule(action && typeof action.type === "string", "Choose a valid game action.");
  if (action.type !== "discard" && action.type !== "choose-gold" && action.type !== "respond-trade" && action.type !== "propose-trade") {
    requireRule(original.activePlayerId === playerId, "Wait for your turn to perform this action.");
  }
  // Every mutation, including multi-step effects and failed random draws, is confined to this copy.
  const state = cloneGameState(original);
  const index = getBoardIndex(state.board);
  const player = playerFor(state, playerId);
  const requireActions = () => requireRule(state.phase.type === "actions", "Roll the dice and finish mandatory choices before this action.");

  match(action)
    .with({ type: "place-settlement" }, action => {
      requireRule(legalSettlementVertices(state, playerId).includes(action.vertexId),
        "Choose an empty legal intersection, at least two edges from other buildings, connected to your road after setup; you have at most five settlements.");
      const setup = state.phase.type === "setup-settlement" || state.phase.type === "setup-reveal";
      if (!setup) pay(state, player, COSTS.settlement);
      const vertex = index.verticesById.get(action.vertexId)!;
      placeSettlement(state, player, vertex, setup);
    })
    .with({ type: "reveal-tile" }, action => {
      requireRule(state.phase.type === "setup-reveal" && legalSetupRevealTiles(state, playerId).includes(action.tileId),
        "Choose an available starting cell.");
      const tile = index.tilesById.get(action.tileId)!;
      const gold = tile.terrain === "fog" ? discoverFogTiles(state, player, [tile]) : 0;
      if (tile.terrain === "sea") {
        state.log.push({ key: "{player} finds sea. Choose another starting cell.", parameters: { player: player.name } });
        return;
      }
      if (tile.id === state.tornadoTileId) {
        state.log.push({ key: "{player} finds the tornado. Choose another starting cell.", parameters: { player: player.name } });
        resolveExplorationGold(state, playerId, gold);
        return;
      }
      state.phase = { type: "setup-settlement", tileId: tile.id };
      resolveExplorationGold(state, playerId, gold);
    })
    .with({ type: "place-city" }, action => {
      requireRule(legalCityVertices(state, playerId).includes(action.vertexId), "Upgrade one of your settlements after rolling; you have at most four cities.");
      pay(state, player, COSTS.city);
      index.verticesById.get(action.vertexId)!.building = { playerId, kind: "city" };
      state.log.push({ key: "{player} upgrades a settlement to a city.", parameters: { player: player.name } });
    })
    .with({ type: "place-road" }, { type: "place-ship" }, action => {
      const ship = action.type === "place-ship";
      requireRule((ship ? legalShipEdges(state, playerId) : legalRoadEdges(state, playerId)).includes(action.edgeId), ship
        ? "Choose an empty sea or coastal edge connected to your ships or buildings, away from the pirate; you have at most fifteen ships."
        : "Choose an empty edge connected to your own network without passing an opponent's building; setup roads must touch the new settlement, and you have at most fifteen roads.");
      if (state.phase.type === "actions") pay(state, player, COSTS[ship ? "ship" : "road"]);
      const edge = index.edgesById.get(action.edgeId)!;
      edge.playerId = playerId;
      if (ship) {
        edge.kind = "ship";
        state.shipsBuiltThisTurn.push(edge.id);
      } else {
        delete edge.kind;
      }
      state.log.push({ key: ship ? "{player} builds a ship." : "{player} builds a road.", parameters: { player: player.name } });
      const explorationGold = discoverFogAtEdge(state, playerId, edge.id);
      if (state.phase.type === "setup-road") {
        state.setupIndex++;
        if (state.setupIndex === state.setupOrder.length) {
          state.activePlayerId = state.players[0]!.id;
          state.phase = { type: "roll" };
          state.turnNumber = 1;
          state.shipsBuiltThisTurn = [];
        } else {
          state.activePlayerId = state.setupOrder[state.setupIndex]!;
          state.phase = isFogBoard(state.board) ? { type: "setup-reveal" } : { type: "setup-settlement" };
        }
      } else if (state.phase.type === "road-building") {
        state.phase.remaining--;
        if (state.phase.remaining === 0 || (legalRoadEdges(state, playerId).length === 0 && legalShipEdges(state, playerId).length === 0)) {
          state.phase = { type: state.phase.returnPhase };
        }
      }
      resolveExplorationGold(state, playerId, explorationGold);
    })
    .with({ type: "move-ship" }, action => {
      requireActions();
      requireRule(legalShipDestinations(state, playerId, action.edgeId).includes(action.destinationEdgeId),
        "Move one open-ended ship per turn, not built this turn, to a connected sea edge away from the pirate.");
      const source = index.edgesById.get(action.edgeId)!;
      const destination = index.edgesById.get(action.destinationEdgeId)!;
      source.playerId = null;
      delete source.kind;
      destination.playerId = playerId;
      destination.kind = "ship";
      state.shipMoved = true;
      state.log.push({ key: "{player} moves a ship.", parameters: { player: player.name } });
      exploreFog(state, playerId, destination.id);
    })
    .with({ type: "roll" }, () => {
      requireRule(state.phase.type === "roll", "You may roll once per turn, after completing any pre-roll card effect.");
      state.dice = [randomInteger(6, random) + 1, randomInteger(6, random) + 1];
      const total = state.dice[0] + state.dice[1];
      state.diceRollTotals[total - 2]!++;
      state.log.push({ key: "{player} rolls {first} + {second} = {total}.", parameters: { player: player.name, first: state.dice[0], second: state.dice[1], total } });
      if (total === 7) {
        if (state.tornadoEnabled) moveTornado(state, random);
        const required = Object.fromEntries(state.players.filter(player => resourceTotal(player.resources) > 7)
          .map(player => [player.id, Math.floor(resourceTotal(player.resources) / 2)]));
        const canMoveRobberOrPirate = legalRobberOrPirateTiles(state).length > 0 || (isSeafarers(state.variant) && state.pirateTileId !== null);
        state.phase = Object.keys(required).length > 0
          ? { type: "discard", required }
          : canMoveRobberOrPirate ? { type: "robber", returnPhase: "actions" } : { type: "actions" };
      } else {
        const required = produce(state, total, random);
        state.phase = Object.keys(required).length > 0 && resourceTotal(state.bank) > 0
          ? { type: "gold", required }
          : { type: "actions" };
      }
    })
    .with({ type: "choose-gold" }, action => {
      requireRule(state.phase.type === "gold" && Object.keys(state.phase.required)[0] === playerId,
        "Wait for your gold production choice.");
      validateResources(action.resources);
      const count = Math.min(state.phase.required[playerId]!, resourceTotal(state.bank));
      requireRule(resourceTotal(action.resources) === count && canPay(state.bank, action.resources),
        "Choose exactly {count} available resources for gold production.", { count });
      transfer(state.bank, player.resources, action.resources);
      delete state.phase.required[playerId];
      if (Object.keys(state.phase.required).length === 0 || resourceTotal(state.bank) === 0) {
        const { resumePhase, resumePlayerId } = state.phase;
        state.phase = resumePhase ?? { type: "actions" };
        if (resumePlayerId) state.activePlayerId = resumePlayerId;
      }
      state.log.push({ key: "{player} collects gold production.", parameters: { player: player.name } });
    })
    .with({ type: "discard" }, action => {
      requireRule(state.phase.type === "discard", "There is no discard to resolve.");
      const required = state.phase.required[playerId];
      requireRule(required !== undefined, "You have no remaining discard obligation.");
      validateResources(action.resources);
      requireRule(resourceTotal(action.resources) === required, "Select exactly {count} resource cards to discard.", { count: required });
      requireRule(canPay(player.resources, action.resources), "You cannot discard resources you do not own.");
      transfer(player.resources, state.bank, action.resources);
      delete state.phase.required[playerId];
      state.log.push({ key: "{player} discards {count} resource cards.", parameters: { player: player.name, count: required } });
      if (Object.keys(state.phase.required).length === 0) {
        const canMoveRobberOrPirate = legalRobberOrPirateTiles(state).length > 0 || (isSeafarers(state.variant) && state.pirateTileId !== null);
        state.phase = canMoveRobberOrPirate ? { type: "robber", returnPhase: "actions" } : { type: "actions" };
      }
    })
    .with({ type: "cancel-knight" }, () => {
      requireRule(state.phase.type === "robber" && state.phase.pendingKnight, "There is no Knight to cancel before moving the robber.");
      const { pendingKnight, returnPhase } = state.phase;
      player.developmentCards.splice(pendingKnight.cardIndex, 0, pendingKnight.card);
      player.knightsPlayed--;
      state.developmentPlayed = false;
      // Recomputing a tie alone would let the cancelled Knight retain Largest Army.
      state.awards.largestArmy = pendingKnight.previousLargestArmy;
      state.phase = { type: returnPhase };
      state.log.push({ key: "{player} cancels Knight.", parameters: { player: player.name } });
    })
    .with({ type: "move-robber" }, { type: "move-pirate" }, action => {
      requireRule(state.phase.type === "robber", "Move the robber only after a seven or a Knight card.");
      const pirate = action.type === "move-pirate";
      if (pirate && action.tileId === null) {
        requireRule(isSeafarers(state.variant) && state.pirateTileId !== null, "Move the pirate to a different sea hex.");
        state.pirateTileId = null;
        state.phase = { type: state.phase.returnPhase };
        state.log.push({ key: "{player} moves the pirate.", parameters: { player: player.name } });
        return;
      }
      const tile = action.tileId ? index.tilesById.get(action.tileId) : undefined;
      if (!pirate && tile?.terrain === "volcano") {
        throw new GameError("The robber cannot be placed on a volcano.");
      }
      requireRule(tile && tile.id !== state.tornadoTileId && (pirate
        ? isSeafarers(state.variant) && tile.terrain === "sea" && tile.id !== state.pirateTileId
        : isLand(tile.terrain) && tile.terrain !== "volcano" && tile.id !== state.robberTileId), pirate
          ? "Move the pirate to a different sea hex."
          : "Move the robber to a different land hex, including the desert.");
      if (pirate) state.pirateTileId = tile.id;
      else state.robberTileId = tile.id;
      const victims = new Set<string>();
      if (pirate) {
        const tileVertexSet = new Set(tile.vertexIds);
        for (const vertexId of tile.vertexIds) {
          for (const edge of index.incidentEdgesByVertexId.get(vertexId) ?? []) {
            if (edge.kind === "ship" && edge.playerId && edge.vertexIds.every(id => tileVertexSet.has(id))) {
              victims.add(edge.playerId);
            }
          }
        }
      } else {
        for (const vertexId of tile.vertexIds) {
          const ownerId = index.verticesById.get(vertexId)!.building?.playerId;
          if (ownerId) victims.add(ownerId);
        }
      }
      const victimIds = state.players.filter(other => other.id !== playerId && victims.has(other.id))
        .map(other => other.id);
      state.phase = victimIds.length > 0 ? { type: "steal", victimIds, returnPhase: state.phase.returnPhase } : { type: state.phase.returnPhase };
      state.log.push({ key: pirate ? "{player} moves the pirate." : "{player} moves the robber.", parameters: { player: player.name } });
    })
    .with({ type: "steal" }, action => {
      requireRule(state.phase.type === "steal", "Move the robber before choosing a victim.");
      requireRule(state.phase.victimIds.includes(action.playerId), isSeafarers(state.variant)
        ? "Choose an eligible opponent beside the robber or pirate." : "Choose an opponent with a building adjacent to the robber.");
      const victim = playerFor(state, action.playerId);
      const total = resourceTotal(victim.resources);
      if (total > 0) {
        let selected = randomInteger(total, random);
        for (const resource of RESOURCES) {
          if (selected < victim.resources[resource]) {
            victim.resources[resource]--;
            player.resources[resource]++;
            state.thefts.push({ id: (state.thefts.at(-1)?.id ?? 0) + 1, thiefId: playerId, victimId: victim.id, resource });
            state.thefts = state.thefts.slice(-100);
            break;
          }
          selected -= victim.resources[resource];
        }
      }
      state.phase = { type: state.phase.returnPhase };
      state.log.push({ key: total > 0 ? "{player} steals one resource card from {victim}."
        : "{player} cannot steal a resource from {victim}'s empty hand.", parameters: { player: player.name, victim: victim.name } });
    })
    .with({ type: "bank-trade" }, action => {
      requireActions();
      requireRule(RESOURCES.includes(action.give) && RESOURCES.includes(action.receive) && action.give !== action.receive,
        "Choose two different resource types for a maritime trade.");
      const ratio = getTradeRatio(state, playerId, action.give);
      requireRule(player.resources[action.give] >= ratio, "You need {ratio} {resource} for this trade.", { ratio, resource: action.give });
      requireRule(state.bank[action.receive] > 0, "The bank has no {resource} available.", { resource: action.receive });
      player.resources[action.give] -= ratio;
      state.bank[action.give] += ratio;
      state.bank[action.receive]--;
      player.resources[action.receive]++;
      state.log.push({ key: "{player} trades {ratio} {give} for one {receive} with the bank.", parameters: { player: player.name, ratio, give: action.give, receive: action.receive } });
    })
    .with({ type: "offer-trade" }, action => {
      requireActions();
      validateResources(action.give);
      validateResources(action.receive);
      requireRule(resourceTotal(action.give) > 0 && resourceTotal(action.receive) > 0, "A trade must give and receive resources; gifts are not allowed.");
      requireRule(RESOURCES.every(resource => action.give[resource] === 0 || action.receive[resource] === 0),
        "Do not offer and request the same resource in a trade.");
      requireRule(canPay(player.resources, action.give), "You cannot offer resources you do not own.");
      state.trade = { offeredBy: playerId, give: { ...action.give }, receive: { ...action.receive }, responses: {} };
      state.log.push({ key: "{player} offers a trade.", parameters: { player: player.name } });
    })
    .with({ type: "request-trade" }, action => {
      requireActions();
      validateResources(action.receive);
      requireRule(resourceTotal(action.receive) > 0, "Request at least one resource.");
      state.trade = { offeredBy: playerId, give: null, receive: { ...action.receive }, responses: {} };
      if (player.control === "computer") {
        state.computerTradeRequested = true;
        state.trade.expiresAt = now + COMPUTER_TRADE_RESPONSE_MILLISECONDS;
      }
      state.log.push({ key: "{player} requests resources and invites prices.", parameters: { player: player.name } });
    })
    .with({ type: "propose-trade" }, action => {
      requireActions();
      requireRule(state.trade && state.trade.offeredBy !== playerId && state.trade.give === null,
        "Only other players may propose a price for an open resource request.");
      validateResources(action.price);
      requireRule(resourceTotal(action.price) > 0, "A trade must give and receive resources; gifts are not allowed.");
      requireRule(RESOURCES.every(resource => action.price[resource] === 0 || state.trade!.receive[resource] === 0),
        "Do not offer and request the same resource in a trade.");
      requireRule(canPay(player.resources, state.trade.receive), "You do not have the resources requested in this trade.");
      state.trade.responses[playerId] = { ...action.price };
    })
    .with({ type: "respond-trade" }, action => {
      requireActions();
      requireRule(state.trade && state.trade.offeredBy !== playerId, "Only other players may respond to the active player's trade offer.");
      requireRule(typeof action.accept === "boolean", "Choose accept or decline for this trade.");
      if (action.accept) {
        requireRule(state.trade.give !== null, "Propose a price before confirming this request.");
        requireRule(canPay(player.resources, state.trade.receive), "You do not have the resources requested in this trade.");
        state.trade.responses[playerId] = { ...state.trade.give };
      } else {
        state.trade.responses[playerId] = false;
      }
    })
    .with({ type: "complete-trade" }, action => {
      requireActions();
      requireRule(state.trade && state.trade.offeredBy === playerId, "You have no open trade offer to complete.");
      const price = state.trade.responses[action.playerId];
      requireRule(action.playerId !== playerId && price, "Choose an opponent who accepted this offer or proposed a price.");
      const other = playerFor(state, action.playerId);
      requireRule(canPay(player.resources, price) && canPay(other.resources, state.trade.receive),
        "Both players must still hold the offered resources. Make a new offer.");
      transfer(player.resources, other.resources, price);
      transfer(other.resources, player.resources, state.trade.receive);
      state.log.push({ key: "{player} trades with {other}.", parameters: { player: player.name, other: other.name } });
      state.trade = null;
    })
    .with({ type: "cancel-trade" }, () => {
      requireActions();
      requireRule(state.trade && state.trade.offeredBy === playerId, "You have no open trade offer to cancel.");
      state.trade = null;
      state.log.push({ key: "{player} withdraws the trade offer.", parameters: { player: player.name } });
    })
    .with({ type: "buy-development" }, () => {
      requireActions();
      requireRule(state.developmentDeck.length > 0, "The development-card deck is empty.");
      pay(state, player, COSTS.development);
      const kind = state.developmentDeck.pop()!;
      player.developmentCards.push({ id: `development-${state.developmentDeck.length + 1}`, kind, purchasedTurn: state.turnNumber });
      state.log.push({ key: "{player} buys a development card.", parameters: { player: player.name } });
    })
    .with({ type: "play-development" }, action => {
      requireRule(state.phase.type === "roll" || state.phase.type === "actions", "Finish mandatory choices before playing a development card.");
      const card = player.developmentCards.find(card => card.id === action.cardId);
      requireRule(card, "Choose a development card from your own hand.");
      requireRule(card.kind !== "victory-point", "Victory-point cards count automatically and are revealed only when you win.");
      requireRule(card.purchasedTurn < state.turnNumber, "You cannot play a development card bought this turn.");
      requireRule(!state.developmentPlayed, "You may play only one development card per turn.");
      const returnPhase = state.phase.type;
      match(card.kind)
        .with("knight", () => {
          player.knightsPlayed++;
          const canMoveRobberOrPirate = legalRobberOrPirateTiles(state).length > 0 || (isSeafarers(state.variant) && state.pirateTileId !== null);
          if (canMoveRobberOrPirate) {
            state.phase = {
              type: "robber", returnPhase,
              pendingKnight: {
                card, cardIndex: player.developmentCards.indexOf(card), previousLargestArmy: state.awards.largestArmy,
              },
            };
          }
        })
        .with("road-building", () => {
          const remaining = 15 - pieceCount(state, playerId, "road") + (isSeafarers(state.variant) ? 15 - pieceCount(state, playerId, "ship") : 0);
          requireRule(remaining > 0, "You need at least one road piece remaining to play Road Building.");
          state.phase = { type: "road-building", remaining: Math.min(2, remaining), returnPhase };
          if (legalRoadEdges(state, playerId).length === 0 && legalShipEdges(state, playerId).length === 0) state.phase = { type: returnPhase };
        })
        .with("year-of-plenty", () => {
          validateResources(action.resources!);
          const count = Math.min(2, resourceTotal(state.bank));
          requireRule(count > 0, "The bank has no resources available for Year of Plenty.");
          requireRule(resourceTotal(action.resources!) === count, "Choose exactly {count} available resource cards for Year of Plenty.", { count });
          requireRule(canPay(state.bank, action.resources!), "Choose resources that are available in the bank.");
          transfer(state.bank, player.resources, action.resources!);
        })
        .with("monopoly", () => {
          requireRule(action.resource && RESOURCES.includes(action.resource), "Choose the resource to collect with Monopoly.");
          const losses: Record<string, number> = {};
          for (const other of state.players) {
            if (other.id === playerId) continue;
            if (other.resources[action.resource] > 0) losses[other.id] = other.resources[action.resource];
            player.resources[action.resource] += other.resources[action.resource];
            other.resources[action.resource] = 0;
          }
          if (Object.keys(losses).length > 0) {
            state.monopolies.push({ id: (state.monopolies.at(-1)?.id ?? 0) + 1, playerId, resource: action.resource, losses });
            state.monopolies = state.monopolies.slice(-100);
          }
        })
        .with("blessing", () => {
          requireRule(!player.blessed, "You are already blessed against volcanoes and tornadoes.");
          player.blessed = true;
        })
        .with("calm-storm", () => {
          requireRule(state.tornadoEnabled && !state.tornadoRemoved && state.tornadoTileId !== null, "The tornado has already been removed.");
          state.tornadoTileId = null;
          state.tornadoRemoved = true;
        })
        .with("gild-volcano", () => {
          requireRule(legalVolcanoGoldTiles(state).length > 0, "No revealed volcano hex is on the board.");
          state.phase = {
            type: "volcano-gold",
            returnPhase,
            pendingVolcanoGold: {
              card,
              cardIndex: player.developmentCards.indexOf(card),
            },
          };
        })
        .exhaustive();
      player.developmentCards = player.developmentCards.filter(other => other.id !== card.id);
      state.developmentPlayed = true;
      state.log.push({ key: "{player} plays {kind}.", parameters: { player: player.name, kind: card.kind } });
      if (card.kind === "calm-storm") {
        state.log.push({ key: "{player} calms the storm, permanently removing the tornado.", parameters: { player: player.name } });
      }
    })
    .with({ type: "cancel-volcano-gold" }, () => {
      requireRule(state.phase.type === "volcano-gold" && state.phase.pendingVolcanoGold,
        "There is no Golden Alchemy to cancel before choosing a volcano.");
      const { pendingVolcanoGold, returnPhase } = state.phase;
      player.developmentCards.splice(pendingVolcanoGold.cardIndex, 0, pendingVolcanoGold.card);
      state.developmentPlayed = false;
      state.phase = { type: returnPhase };
      state.log.push({ key: "{player} cancels Golden Alchemy.", parameters: { player: player.name } });
    })
    .with({ type: "gild-volcano" }, action => {
      requireRule(state.phase.type === "volcano-gold", "Turn a volcano into gold only after playing Golden Alchemy.");
      const tile = index.tilesById.get(action.tileId);
      requireRule(tile && tile.terrain === "volcano", "Choose a revealed volcano hex to turn into gold.");
      tile.terrain = "gold";
      if (state.lastEruption?.tileId === tile.id) {
        state.lastEruption = null;
      }
      state.phase = { type: state.phase.returnPhase };
      state.log.push({ key: "{player} turns a volcano into gold.", parameters: { player: player.name } });
    })
    .with({ type: "skip-roads" }, () => {
      requireRule(state.phase.type === "road-building", "There are no free roads to finish placing.");
      requireRule(legalRoadEdges(state, playerId).length === 0 && legalShipEdges(state, playerId).length === 0, "Place the remaining free roads while legal locations and road pieces are available.");
      state.phase = { type: state.phase.returnPhase };
      state.log.push({ key: "{player} finishes Road Building.", parameters: { player: player.name } });
    })
    .with({ type: "sabotage-route" }, action => {
      requireRule(state.phase.type === "actions" && legalSabotageEdges(state, playerId).includes(action.edgeId),
        "Choose an opponent's road or ship to destroy.");
      pay(state, player, COSTS.sabotage);
      const edge = index.edgesById.get(action.edgeId)!;
      const victim = playerFor(state, edge.playerId!);
      const ship = edge.kind === "ship";
      edge.playerId = null;
      delete edge.kind;
      state.shipsBuiltThisTurn = state.shipsBuiltThisTurn.filter(id => id !== edge.id);
      player.sabotagesPlayed++;
      state.log.push({
        key: ship ? "{player} destroys {victim}'s ship." : "{player} destroys {victim}'s road.",
        parameters: { player: player.name, victim: victim.name },
      });
    })
    .with({ type: "sabotage-building" }, action => {
      requireRule(state.phase.type === "actions" && legalSabotageVertices(state, playerId).includes(action.vertexId),
        "Choose an opponent's city or non-final settlement to sabotage.");
      pay(state, player, COSTS.sabotage);
      const vertex = index.verticesById.get(action.vertexId)!;
      const building = vertex.building!;
      const victim = playerFor(state, building.playerId);
      if (building.kind === "city") {
        vertex.building = { playerId: victim.id, kind: "settlement" };
        state.log.push({
          key: "{player} reduces {victim}'s city to a settlement.",
          parameters: { player: player.name, victim: victim.name },
        });
      } else {
        vertex.building = null;
        state.log.push({
          key: "{player} destroys {victim}'s settlement.",
          parameters: { player: player.name, victim: victim.name },
        });
      }
      player.sabotagesPlayed++;
    })
    .with({ type: "end-turn" }, () => {
      requireActions();
      checkVictory(state);
      if (state.winnerId) return;
      const index = state.players.findIndex(player => player.id === playerId);
      state.activePlayerId = state.players[(index + 1) % state.players.length]!.id;
      state.turnNumber++;
      state.computerTradeRequested = false;
      state.developmentPlayed = false;
      state.shipMoved = false;
      state.shipsBuiltThisTurn = [];
      state.dice = null;
      state.phase = { type: "roll" };
      state.log.push({ key: "{player} begins a turn.", parameters: { player: playerFor(state, state.activePlayerId).name } });
    })
    .exhaustive();

  if (!["offer-trade", "request-trade", "propose-trade", "respond-trade", "complete-trade", "cancel-trade"].includes(action.type)) state.trade = null;
  const recomputeLongestRoad =
    action.type === "place-road" ||
    action.type === "place-ship" ||
    action.type === "move-ship" ||
    action.type === "place-settlement" ||
    action.type === "sabotage-route" ||
    action.type === "sabotage-building" ||
    action.type === "roll" ||
    action.type === "end-turn";
  updateAwards(state, recomputeLongestRoad);
  checkVictory(state);
  if (state.log.length > 100) state.log = state.log.slice(-100);
  return state;
}
