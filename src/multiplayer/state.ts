import { match } from "ts-pattern";
import { createBoard, generateMapSeed, normalizeMapSeed, seededRandom } from "../game/board";
import { chooseComputerAction } from "../game/computer";
import {
  applyAction, COSTS, createGame, getLongestRoadLength, getScore, getTradeRatio, hasLegalSabotageTarget, legalCityVertices,
  legalRoadEdges, legalRobberOrPirateTiles, legalSabotageEdges, legalSabotageVertices, legalSettlementVertices, legalSetupRevealTiles, legalShipEdges, legalShipDestinations, legalVolcanoGoldTiles, movableShipEdges, RESOURCES, resourceTotal, victoryTarget,
} from "../game/engine";
import {
  DEFAULT_CUSTOM_MAP_CONFIG, hasDisasterHazards, isCustomMapConfig, isCustomMapConfigDraft, isGameVariant, isSeafarers, isVictoryPointsToWin,
  normalizeCustomMapConfig, sameCustomMapBoardShape, type Board, type CustomMapConfig, type GameAction, type GameState, type GameVariant, type Resource, type Resources,
} from "../game/types";
import { GameError, gameErrorMessage } from "../game/messages";
import type { GameMessage } from "../game/messages";
import { defaultComputerName, type Language } from "../i18n";
import type { ProfileStats } from "../profile";
import { isBoardThemeId, type BoardThemeId } from "../themes";
import { generateIdentifier } from "../identity";
import { parseAction, validName } from "./protocol";
import type { Command, CommandResult, JoinMessage } from "./protocol";
import type { BuildMode, PhoneCapabilities, PublicGame, RoomPlayer, RoomSnapshot } from "./types";

export const PLAYER_COLORS = ["#b85d47", "#477c91", "#c1953d", "#76608c"];
const BOARD_ACTIONS = new Set(["place-settlement", "reveal-tile", "place-road", "place-ship", "move-ship", "place-city", "move-robber", "move-pirate", "gild-volcano", "sabotage-route", "sabotage-building"]);
const PHONE_LOG_LIMIT = 12;

type BoardTargets = NonNullable<RoomSnapshot["boardTargets"]>;
type PhonePublicGameBase = Omit<PublicGame, "board" | "robberTileId" | "pirateTileId" | "shipsBuiltThisTurn" | "capabilities">;

function requireRoom(condition: unknown, message: GameMessage["key"]): asserts condition {
  if (!condition) throw new GameError(message);
}

function sameResources(first: Resources | null, second: Resources | null): boolean {
  if (first === null || second === null) return first === second;
  return RESOURCES.every(resource => first[resource] === second[resource]);
}

function publicBoard(board: Board): NonNullable<PublicGame["board"]> {
  const { fogDiscoveryDeck, fogDiscoveriesByTileId, ...visibleBoard } = board;
  return visibleBoard;
}

function buildPhonePublicGameBase(sharedGame: PublicGame): PhonePublicGameBase {
  const {
    board: _board,
    robberTileId: _robberTileId,
    pirateTileId: _pirateTileId,
    shipsBuiltThisTurn: _shipsBuiltThisTurn,
    capabilities: _capabilities,
    ...phonePublicGame
  } = sharedGame;
  return {
    ...phonePublicGame,
    log: sharedGame.log.slice(-PHONE_LOG_LIMIT),
  };
}

function computePhoneCapabilities(
  game: GameState,
  playerId: string,
  boardTargets: BoardTargets,
): PhoneCapabilities {
  let settlements = 0;
  let cities = 0;
  let totalBuildings = 0;
  for (const vertex of game.board.vertices) {
    if (!vertex.building) continue;
    totalBuildings++;
    if (vertex.building.playerId !== playerId) continue;
    if (vertex.building.kind === "settlement") settlements++;
    else if (vertex.building.kind === "city") cities++;
  }
  let roads = 0;
  let ships = 0;
  for (const edge of game.board.edges) {
    if (edge.playerId !== playerId) continue;
    if (edge.kind === "ship") ships++;
    else roads++;
  }
  const tradeRatios = Object.fromEntries(
    RESOURCES.map(resource => [resource, getTradeRatio(game, playerId, resource)]),
  ) as Record<Resource, number>;
  const canMoveShip = isSeafarers(game.variant)
    && movableShipEdges(game, playerId).some(edgeId => legalShipDestinations(game, playerId, edgeId).length > 0);
  const canSabotage = game.sabotageEnabled === true && hasLegalSabotageTarget(game, playerId);
  return {
    tradeRatios,
    pieceCounts: { settlements, cities, roads, ships },
    canPlace: {
      road: legalRoadEdges(game, playerId).length > 0,
      ship: isSeafarers(game.variant) && legalShipEdges(game, playerId).length > 0,
      settlement: legalSettlementVertices(game, playerId).length > 0,
      city: legalCityVertices(game, playerId).length > 0,
      moveShip: canMoveShip,
      sabotage: canSabotage,
    },
    fogWorld: game.board.fogWorld === true,
    hasVolcanoes: game.lastEruption !== undefined,
    hasRevealedVolcano: game.board.tiles.some(tile => tile.terrain === "volcano"),
    secondSettlement: totalBuildings >= game.players.length,
    canSkipRoads: game.phase.type === "road-building" && game.activePlayerId === playerId && boardTargets.edges.length === 0,
  };
}

function revealedTornadoTileId(game: GameState): string | null {
  if (game.revealTornadoLocation) return game.tornadoTileId ?? null;
  return game.board.tiles.find(tile => tile.id === game.tornadoTileId)?.terrain === "fog" ? null : game.tornadoTileId ?? null;
}

function buildPublicGamePayload(game: GameState, players: RoomPlayer[], gameId: string): PublicGame {
  const phase = match(game.phase)
    .with({ type: "setup-settlement" }, phase => ({ type: "setup-settlement", ...(phase.tileId ? { tileId: phase.tileId } : {}) } as const))
    .with({ type: "setup-reveal" }, () => ({ type: "setup-reveal" } as const))
    .with({ type: "setup-road" }, phase => ({ type: "setup-road", vertexId: phase.vertexId } as const))
    .with({ type: "roll" }, () => ({ type: "roll" } as const))
    .with({ type: "actions" }, () => ({ type: "actions" } as const))
    .with({ type: "discard" }, phase => ({ type: "discard", required: { ...phase.required } } as const))
    .with({ type: "gold" }, phase => ({ type: "gold", required: { ...phase.required } } as const))
    .with({ type: "robber" }, phase => ({ type: "robber", returnPhase: phase.returnPhase } as const))
    .with({ type: "steal" }, phase => ({ type: "steal" as const, victimIds: [...phase.victimIds], returnPhase: phase.returnPhase }))
    .with({ type: "road-building" }, phase => ({ type: "road-building", remaining: phase.remaining, returnPhase: phase.returnPhase } as const))
    .with({ type: "volcano-gold" }, phase => ({ type: "volcano-gold", returnPhase: phase.returnPhase } as const))
    .with({ type: "finished" }, () => ({ type: "finished" } as const))
    .exhaustive();
  return {
    variant: game.variant, victoryPointsToWin: game.victoryPointsToWin, ...(game.sabotageEnabled ? { sabotageEnabled: true } : {}),
    ...(game.tornadoEnabled ? { tornadoEnabled: true, ...(game.tornadoRemoved ? { tornadoRemoved: true } : {}), ...(game.revealTornadoLocation ? { revealTornadoLocation: true } : {}), tornadoTileId: revealedTornadoTileId(game) } : {}),
    ...(game.startingVolcanoCount !== undefined ? { startingVolcanoCount: game.startingVolcanoCount } : {}),
    gameId, pirateTileId: game.pirateTileId, shipMoved: game.shipMoved, shipsBuiltThisTurn: game.shipsBuiltThisTurn,
    board: publicBoard(game.board), bank: game.bank, activePlayerId: game.activePlayerId,
    turnNumber: game.turnNumber, dice: game.dice, diceRollTotals: game.diceRollTotals, robberTileId: game.robberTileId,
    awards: game.awards, winnerId: game.winnerId, trade: game.trade,
    ...(game.lastEruption !== undefined ? { lastEruption: game.lastEruption } : {}),
    // Engine logs describe public events, never drawn cards, discarded kinds, or stolen resources.
    log: game.log, developmentPlayed: game.developmentPlayed,
    players: game.players.map(player => {
      const score = getScore(game, player.id);
      return {
        id: player.id, name: player.name, color: player.color, control: player.control,
        connected: players.some(seat => seat.id === player.id && seat.connected),
        resourceCount: resourceTotal(player.resources), developmentCount: player.developmentCards.length,
        knightsPlayed: player.knightsPlayed,
        ...(game.sabotageEnabled ? { sabotagesPlayed: player.sabotagesPlayed } : {}),
        ...(player.blessed ? { blessed: true } : {}),
        ...(hasDisasterHazards(game) ? { disasterLosses: player.disasterLosses } : {}),
        longestRoad: getLongestRoadLength(game, player.id),
        score: game.phase.type === "finished" ? score.total : score.public,
        // Publish bonus points, not the host's starting-island bookkeeping.
        ...(game.variant === "seafarers" || game.variant === "four-islands" ? { islands: score.islands } : {}),
        // The game is over: revealed victory points are public and each screen shows the full breakdown.
        ...(game.phase.type === "finished" ? { scoreBreakdown: score } : {}),
      };
    }),
    phase, canCancelKnight: game.phase.type === "robber" && !!game.phase.pendingKnight,
    canCancelVolcanoGold: game.phase.type === "volcano-gold" && !!game.phase.pendingVolcanoGold,
    developmentRemaining: game.developmentDeck.length,
  };
}

export function publicGame(game: GameState, players: RoomPlayer[], gameId: string): PublicGame {
  return structuredClone(buildPublicGamePayload(game, players, gameId));
}

type Seat = {
  player: Omit<RoomPlayer, "connected">;
  credential: string | null;
  userId: string | null;
  connectionId: string | null;
  requests: Map<string, CommandResult>;
  profile: ProfileStats | null;
};

export class HostRoom {
  variant: GameVariant = "original";
  victoryPointsToWin = victoryTarget(this.variant);
  boardThemeId: BoardThemeId = "illustrated";
  customMapConfig: CustomMapConfig = { ...DEFAULT_CUSTOM_MAP_CONFIG };
  version = 0;
  game: GameState | null = null;
  buildMode: BuildMode = null;
  private mapSeed = generateMapSeed();
  private gameId: string | null = null;
  private initialGame: GameState | null = null;
  private readonly seats: Seat[] = [];
  private readonly waiting = new Map<string, { name: string; userId: string | null }>();
  private lastValidCustomMapConfig: CustomMapConfig = { ...DEFAULT_CUSTOM_MAP_CONFIG };
  private previewBoard = createBoard(seededRandom(this.mapSeed));

  constructor(private readonly secret: string) {}

  private playableCustomMapConfig(): CustomMapConfig {
    return isCustomMapConfig(this.customMapConfig) ? this.customMapConfig : this.lastValidCustomMapConfig;
  }

  setVariant(variant: GameVariant): void {
    requireRoom(!this.game, "The game version can only be changed in the lobby.");
    requireRoom(isGameVariant(variant), "Choose a supported game version.");
    if (variant === this.variant) return;
    this.mapSeed = generateMapSeed();
    this.previewBoard = createBoard(seededRandom(this.mapSeed), variant,
      variant === "custom-world" ? this.playableCustomMapConfig() : undefined);
    this.variant = variant;
    this.victoryPointsToWin = victoryTarget(variant);
    this.version++;
  }

  setCustomMapConfig(config: CustomMapConfig): void {
    requireRoom(!this.game, "The map can only be customized in the lobby.");
    requireRoom(isCustomMapConfigDraft(config), "Set up the Custom World map before starting the game.");
    const normalized = normalizeCustomMapConfig(config);
    this.customMapConfig = normalized;
    if (isCustomMapConfig(normalized)) {
      const shapeUnchanged =
        this.previewBoard.variant === "custom-world" &&
        sameCustomMapBoardShape(this.lastValidCustomMapConfig, normalized);
      this.lastValidCustomMapConfig = normalized;
      if (!shapeUnchanged) {
        this.previewBoard = createBoard(seededRandom(this.mapSeed), this.variant, normalized);
      }
    }
    this.version++;
  }

  setVictoryPointsToWin(points: number): void {
    requireRoom(!this.game, "The victory target can only be changed in the lobby.");
    requireRoom(isVictoryPointsToWin(points), "Choose a whole number from 3 to 13 victory points.");
    if (points === this.victoryPointsToWin) return;
    this.victoryPointsToWin = points;
    this.version++;
  }

  setBoardTheme(theme: BoardThemeId): void {
    requireRoom(isBoardThemeId(theme), "Choose a supported board theme.");
    if (theme === this.boardThemeId) return;
    this.boardThemeId = theme;
    this.version++;
  }

  shuffleBoard(): void {
    requireRoom(!this.game, "The board can only be shuffled in the lobby.");
    this.mapSeed = generateMapSeed();
    this.previewBoard = createBoard(seededRandom(this.mapSeed), this.variant,
      this.variant === "custom-world" ? this.playableCustomMapConfig() : undefined);
    this.version++;
  }

  /** Rebuilds the preview from a map code so a noted island can be replayed; lobby only. */
  useMapSeed(seed: string): void {
    requireRoom(!this.game, "The board can only be shuffled in the lobby.");
    const normalized = normalizeMapSeed(seed);
    requireRoom(normalized, "Enter a valid 8-character map code.");
    if (normalized === this.mapSeed) return;
    this.mapSeed = normalized;
    this.previewBoard = createBoard(seededRandom(normalized), this.variant,
      this.variant === "custom-world" ? this.playableCustomMapConfig() : undefined);
    this.version++;
  }

  private addSeat(name: string, control: RoomPlayer["control"], connectionId: string | null = null, userId: string | null = null): Seat {
    const index = PLAYER_COLORS.findIndex(color => !this.seats.some(seat => seat.player.color === color));
    const seat: Seat = {
      player: { id: `player-${index + 1}`, name, color: PLAYER_COLORS[index]!, control },
      credential: control === "human" ? generateIdentifier() : null, userId: control === "human" ? userId : null, connectionId, requests: new Map(),
      profile: null,
    };
    this.seats.push(seat);
    this.version++;
    return seat;
  }

  addComputer(language: Language = "en"): void {
    requireRoom(!this.game, "Computers can only be added in the lobby.");
    requireRoom(this.seats.length < 4, "The room already has four players.");
    const names = [...this.seats.map(seat => seat.player.name), ...[...this.waiting.values()].map(entry => entry.name)];
    let number = 1;
    while (names.some(name => name.toLowerCase() === defaultComputerName(language, number).toLowerCase())) number++;
    this.addSeat(defaultComputerName(language, number), "computer");
  }

  removePlayer(playerId: string): string | null {
    requireRoom(!this.game, "Players can only be removed in the lobby.");
    const index = this.seats.findIndex(seat => seat.player.id === playerId);
    requireRoom(index !== -1, "Choose a player in this lobby to remove.");
    const [seat] = this.seats.splice(index, 1);
    this.version++;
    return seat!.connectionId;
  }

  renameComputer(playerId: string, value: string): void {
    requireRoom(!this.game, "Computers can only be renamed in the lobby.");
    const seat = this.seats.find(seat => seat.player.id === playerId && seat.player.control === "computer");
    requireRoom(seat, "Choose a computer in this lobby to rename.");
    requireRoom(validName(value), "Choose a name with 1 to 20 characters and no control characters.");
    const name = value.trim().normalize("NFC");
    const names = [...this.seats.filter(other => other !== seat).map(other => other.player.name), ...[...this.waiting.values()].map(entry => entry.name)];
    requireRoom(!names.some(other => other.toLowerCase() === name.toLowerCase()), "Choose a different name; that name is already in the room.");
    if (name === seat.player.name) return;
    seat.player.name = name;
    this.version++;
  }

  join(connectionId: string, message: JoinMessage): { credential: string | null; revokedConnectionId: string | null } {
    requireRoom(message.secret === this.secret, "This invitation is not valid for this host.");
    requireRoom(!this.waiting.has(connectionId) && !this.seats.some(seat => seat.connectionId === connectionId), "This connection has already joined.");
    if (message.credential) {
      const seat = this.seats.find(seat => seat.credential === message.credential);
      requireRoom(seat, "This reconnect credential is not valid for this room.");
      const revokedConnectionId = seat.connectionId;
      // Revoke the old connection synchronously, before any further action can be processed.
      seat.connectionId = connectionId;
      if (message.userId) seat.userId = message.userId;
      this.version++;
      return { credential: seat.credential, revokedConnectionId };
    }
    requireRoom(validName(message.name), "Choose a name with 1 to 20 characters and no control characters.");
    const name = message.name.trim().normalize("NFC");
    const lowercaseName = name.toLowerCase();
    // A phone that lost its seat credential (QR scan in a new tab, fresh PWA session, cleared
    // storage) reclaims a disconnected human seat by device profile id or exact name in both the
    // lobby and a running game. A still-open connection from the same device profile and seat
    // name is replaced synchronously so a stale half-open WebRTC channel cannot block rejoining.
    const disconnected = this.seats.filter(seat => seat.player.control === "human" && seat.connectionId === null);
    const reclaimable = disconnected.find(seat => message.userId && seat.userId === message.userId)
      ?? disconnected.find(seat => seat.player.name.toLowerCase() === lowercaseName)
      ?? (message.userId
        ? this.seats.find(seat => seat.player.control === "human" && seat.userId === message.userId && seat.player.name.toLowerCase() === lowercaseName)
        : undefined);
    if (reclaimable) {
      const revokedConnectionId = reclaimable.connectionId;
      reclaimable.credential = generateIdentifier();
      reclaimable.userId = message.userId ?? reclaimable.userId;
      reclaimable.connectionId = connectionId;
      this.version++;
      return { credential: reclaimable.credential, revokedConnectionId };
    }
    requireRoom(!this.game, "This game has started. Only a disconnected player's device can rejoin their seat.");
    requireRoom(this.seats.length < 4, "The room already has four players.");
    const stalePending = message.userId
      ? [...this.waiting.entries()].find(([, entry]) => entry.userId === message.userId && entry.name.toLowerCase() === lowercaseName)
      : undefined;
    if (stalePending) {
      const [revokedConnectionId] = stalePending;
      this.waiting.delete(revokedConnectionId);
      this.waiting.set(connectionId, { name, userId: message.userId ?? null });
      this.version++;
      return { credential: null, revokedConnectionId };
    }
    requireRoom(this.waiting.size < 16, "The host has too many pending requests. Try again later.");
    const names = [...this.seats.map(seat => seat.player.name), ...[...this.waiting.values()].map(entry => entry.name)];
    requireRoom(!names.some(other => other.toLowerCase() === lowercaseName), "Choose a different name; that name is already in the room.");
    this.waiting.set(connectionId, { name, userId: message.userId ?? null });
    this.version++;
    return { credential: null, revokedConnectionId: null };
  }

  admit(connectionId: string): string {
    requireRoom(!this.game, "Players cannot be admitted after the game starts.");
    requireRoom(this.seats.length < 4, "The room already has four players.");
    const pending = this.waiting.get(connectionId);
    requireRoom(pending, "That exact join request is no longer connected.");
    const seat = this.addSeat(pending.name, "human", connectionId, pending.userId);
    this.waiting.delete(connectionId);
    return seat.credential!;
  }

  reject(connectionId: string): void {
    requireRoom(this.waiting.delete(connectionId), "That exact join request is no longer pending.");
    this.version++;
  }

  disconnect(connectionId: string): void {
    const seat = this.seats.find(seat => seat.connectionId === connectionId);
    const waiting = this.waiting.delete(connectionId);
    if (seat) seat.connectionId = null;
    if (seat || waiting) this.version++;
  }

  start(): void {
    requireRoom(!this.game, "The game has already started.");
    requireRoom(this.seats.length >= 3 && this.seats.length <= 4, "Add three or four players before starting.");
    requireRoom(this.seats.every(seat => seat.player.control === "computer" || seat.connectionId), "All admitted human players must be connected before starting.");
    requireRoom(this.variant !== "custom-world" || isCustomMapConfig(this.customMapConfig), "Set up the Custom World map before starting the game.");
    this.game = createGame(this.seats.map(seat => seat.player), undefined, this.previewBoard, this.variant, this.victoryPointsToWin,
      this.variant === "custom-world" ? this.playableCustomMapConfig() : undefined);
    // Each game gets a stable identity for player-profile recording, and per-game profile stats start fresh.
    this.gameId = generateIdentifier();
    for (const seat of this.seats) seat.profile = null;
    // The engine numbers input profiles; preserve lobby identity when removed players leave gaps.
    const playerIds = new Map(this.seats.map((seat, index) => [`player-${index + 1}`, seat.player.id]));
    for (const player of this.game.players) player.id = playerIds.get(player.id)!;
    this.game.activePlayerId = playerIds.get(this.game.activePlayerId)!;
    this.game.setupOrder = this.game.setupOrder.map(playerId => playerIds.get(playerId)!);
    if (this.game.startingIslandIds) {
      this.game.startingIslandIds = Object.fromEntries(Object.entries(this.game.startingIslandIds)
        .map(([playerId, islands]) => [playerIds.get(playerId)!, islands]));
    }
    this.initialGame = structuredClone(this.game);
    this.waiting.clear();
    this.version++;
  }

  resetGame(): void {
    requireRoom(this.game && this.initialGame, "The game has not started.");
    this.game = structuredClone(this.initialGame);
    this.gameId = generateIdentifier();
    this.buildMode = null;
    for (const seat of this.seats) seat.profile = null;
    this.version++;
  }

  endGame(): void {
    // Any started game can be abandoned this way: the lobby keeps the same island and seats.
    requireRoom(this.game, "The game has not started.");
    this.game = null;
    this.gameId = null;
    this.initialGame = null;
    this.buildMode = null;
    this.version++;
  }

  /** Stores self-reported profile stats from a phone after that phone's game finished. */
  submitProfile(connectionId: string, stats: ProfileStats): void {
    const seat = this.seats.find(seat => seat.connectionId === connectionId);
    requireRoom(seat, "This connection is not bound to an admitted player.");
    requireRoom(this.game?.phase.type === "finished", "Profile stats are shared only after the game finishes.");
    if (seat.profile?.games === stats.games && seat.profile.wins === stats.wins && seat.profile.totalPoints === stats.totalPoints) return;
    seat.profile = { games: stats.games, wins: stats.wins, totalPoints: stats.totalPoints };
    this.version++;
  }

  /** Connections of connected human seats in a finished game that have not reported profile stats yet. */
  profileRequestConnectionIds(): string[] {
    if (this.game?.phase.type !== "finished") return [];
    return this.seats
      .filter(seat => seat.player.control === "human" && seat.connectionId !== null && seat.profile === null)
      .map(seat => seat.connectionId!);
  }

  selectBuild(piece: BuildMode, connectionId?: string, expectedVersion = this.version): void {
    requireRoom(expectedVersion === this.version, "The game changed. Review the latest state and try again.");
    const game = this.game;
    requireRoom(game, "The game has not started.");
    requireRoom(game.players.find(player => player.id === game.activePlayerId)?.control === "human", "The computer controls its own turn.");
    requireRoom(connectionId === undefined || this.seats.some(seat => seat.connectionId === connectionId && seat.player.id === game.activePlayerId), "Only the active player may choose a build.");
    requireRoom(game.phase.type === "actions" || (isSeafarers(game.variant) && (game.phase.type === "setup-road" || game.phase.type === "road-building") &&
      (piece === "road" || piece === "ship")), "Finish the current phase before choosing a build.");
    requireRoom(piece === null || piece === "road" || piece === "settlement" || piece === "city" ||
      (piece === "sabotage" && game.sabotageEnabled === true) ||
      (isSeafarers(game.variant) && (piece === "ship" || piece === "move-ship")), "Choose a valid build.");
    if (piece && piece !== "move-ship" && game.phase.type === "actions") {
      const player = game.players.find(player => player.id === game.activePlayerId)!;
      requireRoom(RESOURCES.every(resource => player.resources[resource] >= COSTS[piece][resource]), "Not enough resources for this build.");
    }
    this.buildMode = piece;
    this.version++;
  }

  performBoard(value: GameAction, expectedVersion = this.version): void {
    requireRoom(expectedVersion === this.version, "The game changed. Review the latest state and try again.");
    const action = parseAction(value);
    const game = this.game;
    requireRoom(game, "The game has not started.");
    requireRoom(game.players.find(player => player.id === game.activePlayerId)?.control === "human", "The computer controls its own turn.");
    requireRoom(BOARD_ACTIONS.has(action.type), "The shared board can only place pieces or move the robber. Use the active player's phone for other actions.");
    const targets = this.targets();
    const authorized = match(action)
      .with({ type: "place-settlement" }, action => (game.phase.type === "setup-settlement" || game.phase.type === "setup-reveal" || this.buildMode === "settlement") && targets.vertices.includes(action.vertexId))
      .with({ type: "place-city" }, action => this.buildMode === "city" && targets.vertices.includes(action.vertexId))
      .with({ type: "place-road" }, action => (this.buildMode === null || this.buildMode === "road") &&
        targets.edges.includes(action.edgeId) && legalRoadEdges(game, game.activePlayerId).includes(action.edgeId))
      .with({ type: "place-ship" }, action => (this.buildMode === null || this.buildMode === "ship") &&
        targets.edges.includes(action.edgeId) && legalShipEdges(game, game.activePlayerId).includes(action.edgeId))
      .with({ type: "move-ship" }, action => this.buildMode === "move-ship" &&
        legalShipDestinations(game, game.activePlayerId, action.edgeId).includes(action.destinationEdgeId))
      .with({ type: "move-robber" }, action => targets.tiles.includes(action.tileId))
      .with({ type: "reveal-tile" }, action => legalSetupRevealTiles(game, game.activePlayerId).includes(action.tileId))
      .with({ type: "move-pirate" }, action => action.tileId === null
        ? isSeafarers(game.variant) && game.phase.type === "robber" && game.pirateTileId !== null
        : targets.tiles.includes(action.tileId))
      .with({ type: "gild-volcano" }, action => game.phase.type === "volcano-gold" && targets.tiles.includes(action.tileId))
      .with({ type: "sabotage-route" }, action => game.phase.type === "actions" && this.buildMode === "sabotage" && targets.edges.includes(action.edgeId))
      .with({ type: "sabotage-building" }, action => game.phase.type === "actions" && this.buildMode === "sabotage" && targets.vertices.includes(action.vertexId))
      .otherwise(() => false);
    requireRoom(authorized, "Choose a highlighted board target for the current build or phase.");
    this.game = applyAction(game, game.activePlayerId, action);
    this.buildMode = null;
    this.version++;
  }

  performComputer(
    expectedVersion = this.version,
    planned?: { playerId?: string; action?: GameAction },
  ): boolean {
    requireRoom(expectedVersion === this.version, "The game changed. Review the latest state and try again.");
    if (!this.game) return false;
    if (planned?.playerId && planned.action) {
      this.game = applyAction(this.game, planned.playerId, planned.action);
      this.buildMode = null;
      this.version++;
      return true;
    }
    for (const player of this.game.players) {
      const action = chooseComputerAction(this.game, player.id);
      if (!action) continue;
      this.game = applyAction(this.game, player.id, action);
      this.buildMode = null;
      this.version++;
      return true;
    }
    return false;
  }

  command(connectionId: string, command: Command): CommandResult {
    const result: CommandResult = { type: "result", requestId: command.requestId, error: null };
    const seat = this.seats.find(seat => seat.connectionId === connectionId);
    if (!seat) return { ...result, error: { key: "This connection is not bound to an admitted player." } };
    const previous = seat.requests.get(command.requestId);
    if (previous) return previous;
    try {
      const action = command.type === "action" ? parseAction(command.action) : null;
      // Trade actions targeting the same open trade survive unrelated version bumps
      // (another responder answering, a computer move, or a reconnection).
      const trade = this.game?.trade ?? null;
      const isTradeScopedAction = command.type === "action" && command.trade !== undefined && action !== null && (
        action.type === "respond-trade" || action.type === "propose-trade" ||
        action.type === "cancel-trade" || action.type === "complete-trade" ||
        action.type === "offer-trade" || action.type === "request-trade"
      );
      const sameTrade = isTradeScopedAction && command.trade !== undefined && trade !== null &&
        trade.offeredBy === command.trade.offeredBy &&
        sameResources(trade.give, command.trade.give) &&
        sameResources(trade.receive, command.trade.receive);
      const tradeScopedValid = isTradeScopedAction && action !== null && match(action)
        .with({ type: "respond-trade" }, { type: "propose-trade" }, { type: "cancel-trade" }, () => sameTrade)
        .with({ type: "offer-trade" }, { type: "request-trade" }, () => sameTrade && trade !== null && trade.offeredBy === seat.player.id)
        .with({ type: "complete-trade" }, complete => {
          if (!sameTrade || !command.trade?.partnerPrice || trade === null) return false;
          const partnerResponse = trade.responses[complete.playerId];
          return partnerResponse !== undefined && partnerResponse !== false && sameResources(partnerResponse, command.trade.partnerPrice);
        })
        .otherwise(() => false);
      requireRoom(!isTradeScopedAction ? command.version === this.version : tradeScopedValid,
        "The game changed. Review the latest state and try again.");
      if (command.type === "select-build") this.selectBuild(command.piece, connectionId);
      else {
        requireRoom(!BOARD_ACTIONS.has(action!.type), isSeafarers(this.game?.variant)
          ? "Place pieces and move the robber or pirate on the shared board, not a phone."
          : "Place pieces and move the robber on the shared board, not a phone.");
        requireRoom(this.game, "The game has not started.");
        this.game = applyAction(this.game, seat.player.id, action!);
        this.buildMode = null;
        this.version++;
      }
    } catch (error) {
      result.error = gameErrorMessage(error, "The action could not be applied.");
    }
    seat.requests.set(command.requestId, result);
    if (seat.requests.size > 128) seat.requests.delete(seat.requests.keys().next().value!);
    return result;
  }

  private targets(): BoardTargets {
    const targets: BoardTargets = { vertices: [], edges: [], tiles: [] };
    const game = this.game;
    if (!game || game.players.find(player => player.id === game.activePlayerId)?.control === "computer") return targets;
    if (game.phase.type === "setup-settlement" || (game.phase.type === "actions" && this.buildMode === "settlement")) {
      targets.vertices = legalSettlementVertices(game, game.activePlayerId);
    } else if (game.phase.type === "actions" && this.buildMode === "city") {
      targets.vertices = legalCityVertices(game, game.activePlayerId);
    } else if (game.phase.type === "actions" && this.buildMode === "move-ship") {
      targets.edges = movableShipEdges(game, game.activePlayerId).filter(id => legalShipDestinations(game, game.activePlayerId, id).length);
    } else if (game.phase.type === "setup-road" || game.phase.type === "road-building") {
      targets.edges = this.buildMode === "ship" ? legalShipEdges(game, game.activePlayerId)
        : this.buildMode === "road" ? legalRoadEdges(game, game.activePlayerId)
      : [...legalRoadEdges(game, game.activePlayerId), ...legalShipEdges(game, game.activePlayerId)];
    } else if (game.phase.type === "actions" && (this.buildMode === "road" || this.buildMode === "ship")) {
      targets.edges = this.buildMode === "ship" ? legalShipEdges(game, game.activePlayerId) : legalRoadEdges(game, game.activePlayerId);
    } else if (game.phase.type === "setup-reveal") {
      targets.vertices = legalSettlementVertices(game, game.activePlayerId);
      targets.tiles = legalSetupRevealTiles(game, game.activePlayerId);
    } else if (game.phase.type === "robber") {
      targets.tiles = legalRobberOrPirateTiles(game);
    } else if (game.phase.type === "volcano-gold") {
      targets.tiles = legalVolcanoGoldTiles(game);
    } else if (game.phase.type === "actions" && this.buildMode === "sabotage") {
      targets.edges = legalSabotageEdges(game, game.activePlayerId);
      targets.vertices = legalSabotageVertices(game, game.activePlayerId);
    }
    return targets;
  }

  private buildSnapshotPayload(
    connectionId: string | undefined,
    seat: Seat | undefined,
    players: RoomPlayer[],
    sharedGame: PublicGame | null,
    phoneGameBase: PhonePublicGameBase | null,
    boardTargets: BoardTargets,
    hostProfiles?: Record<string, ProfileStats>,
    hostPendingPlayers?: { connectionId: string; name: string }[],
    hostPreviewBoard?: NonNullable<PublicGame["board"]>,
  ): RoomSnapshot {
    const host = connectionId === undefined;
    const game = host || seat ? this.game : null;
    const privatePlayer = game?.players.find(player => player.id === seat?.player.id) ?? null;
    const projectedGame: PublicGame | null = !game
      ? null
      : host
        ? sharedGame
        : seat && phoneGameBase
          ? {
            ...phoneGameBase,
            capabilities: computePhoneCapabilities(game, seat.player.id, boardTargets),
          }
          : null;
    return {
      version: this.version,
      players,
      variant: this.variant,
      victoryPointsToWin: this.victoryPointsToWin,
      ...(this.boardThemeId !== "illustrated" ? { boardThemeId: this.boardThemeId } : {}),
      ...(this.variant === "custom-world" ? { customMapConfig: this.customMapConfig } : {}),
      ...(host || game?.winnerId ? { mapSeed: this.mapSeed } : {}),
      ...(host ? { profiles: hostProfiles ?? Object.fromEntries(this.seats.filter(candidate => candidate.profile).map(candidate => [candidate.player.id, candidate.profile!])) } : {}),
      ...(host ? { pendingPlayers: hostPendingPlayers ?? [...this.waiting].map(([waitingConnectionId, entry]) => ({ connectionId: waitingConnectionId, name: entry.name })) } : {}),
      ...(host && !this.game ? { previewBoard: hostPreviewBoard ?? publicBoard(this.previewBoard) } : {}),
      game: projectedGame,
      playerId: seat?.player.id ?? null,
      privatePlayer,
      privateThefts: game && privatePlayer ? game.thefts.filter(theft => theft.thiefId === privatePlayer.id || theft.victimId === privatePlayer.id) : [],
      privateMonopolies: game && privatePlayer ? game.monopolies.filter(monopoly => (monopoly.losses[privatePlayer.id] ?? 0) > 0) : [],
      privateScore: game && privatePlayer ? getScore(game, privatePlayer.id).total : null,
      buildMode: !game ? null : host || seat?.player.id === game.activePlayerId ? this.buildMode : null,
      ...(host ? { boardTargets: game ? boardTargets : { vertices: [], edges: [], tiles: [] } } : {}),
    };
  }

  snapshot(connectionId?: string): RoomSnapshot {
    const host = connectionId === undefined;
    const seat = host ? undefined : this.seats.find(candidate => candidate.connectionId === connectionId);
    const players = this.seats.map(candidate => ({
      ...candidate.player,
      connected: candidate.player.control === "computer" || candidate.connectionId !== null,
    }));
    const game = host || seat ? this.game : null;
    const sharedGame = game ? buildPublicGamePayload(game, players, this.gameId!) : null;
    const phoneGameBase = !host && sharedGame ? buildPhonePublicGameBase(sharedGame) : null;
    const boardTargets = game ? this.targets() : { vertices: [], edges: [], tiles: [] };
    return structuredClone(this.buildSnapshotPayload(connectionId, seat, players, sharedGame, phoneGameBase, boardTargets));
  }

  /** Builds snapshots for host and every connected peer while computing shared state once. */
  createBroadcastSnapshots(
    connectionIds: readonly string[],
    options?: { clonePeers?: boolean },
  ): { host: RoomSnapshot; peers: Map<string, RoomSnapshot> } {
    const clonePeers = options?.clonePeers ?? true;
    const players = this.seats.map(candidate => ({
      ...candidate.player,
      connected: candidate.player.control === "computer" || candidate.connectionId !== null,
    }));
    const sharedGame = this.game ? buildPublicGamePayload(this.game, players, this.gameId!) : null;
    const phoneGameBase = sharedGame ? buildPhonePublicGameBase(sharedGame) : null;
    const boardTargets = this.game ? this.targets() : { vertices: [], edges: [], tiles: [] };
    const hostProfiles = Object.fromEntries(
      this.seats.filter(candidate => candidate.profile).map(candidate => [candidate.player.id, candidate.profile!]),
    );
    const hostPendingPlayers = [...this.waiting].map(([waitingConnectionId, entry]) => ({
      connectionId: waitingConnectionId,
      name: entry.name,
    }));
    const hostPreviewBoard = this.game ? undefined : publicBoard(this.previewBoard);
    const seatByConnectionId = new Map<string, Seat>();
    for (const candidate of this.seats) {
      if (candidate.connectionId !== null) seatByConnectionId.set(candidate.connectionId, candidate);
    }
    const host = structuredClone(
      this.buildSnapshotPayload(
        undefined,
        undefined,
        players,
        sharedGame,
        null,
        boardTargets,
        hostProfiles,
        hostPendingPlayers,
        hostPreviewBoard,
      ),
    );
    const peers = new Map<string, RoomSnapshot>();
    for (const connectionId of connectionIds) {
      if (peers.has(connectionId)) continue;
      const peerPayload = this.buildSnapshotPayload(
        connectionId,
        seatByConnectionId.get(connectionId),
        players,
        sharedGame,
        phoneGameBase,
        boardTargets,
      );
      peers.set(connectionId, clonePeers ? structuredClone(peerPayload) : peerPayload);
    }
    return { host, peers };
  }
}
