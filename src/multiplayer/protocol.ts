import { RESOURCES } from "../game/engine";
import { GameError, isGameMessage } from "../game/messages";
import type { GameMessage } from "../game/messages";
import { isCustomMapConfigDraft, isFogWorld, isGameVariant, isVictoryPointsToWin, type GameAction, type Resources } from "../game/types";
import { normalizeMapSeed } from "../game/board";
import type { ProfileStats } from "../profile";
import { isBoardThemeId } from "../themes";
import type { BuildMode, RoomSnapshot } from "./types";

export type JoinMessage = { type: "join"; secret: string; name: string; credential?: string; userId?: string };
export type ProfileStatsMessage = { type: "profile-stats"; stats: ProfileStats };
export type SyncRequestMessage = { type: "sync" };
/** Identifies the open trade a player is acting on, so concurrent trade actions survive unrelated version bumps. */
export type TradeIdentity = {
  offeredBy: string;
  give: Resources | null;
  receive: Resources;
  partnerPrice?: Resources;
};
export type Command = { requestId: string; version: number } & (
  | { type: "action"; action: GameAction; trade?: TradeIdentity }
  | { type: "select-build"; piece: BuildMode }
);
export type CommandResult = { type: "result"; requestId: string; error: GameMessage | null };
export type ServerMessage =
  | { type: "snapshot"; snapshot: RoomSnapshot }
  | { type: "admitted"; credential: string }
  | { type: "request-profile" }
  | CommandResult
  | { type: "error"; error: GameMessage; terminal: boolean };

type RecordValue = Record<string, unknown>;
function record(value: unknown): value is RecordValue {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}
function fields(value: RecordValue, required: string[], optional: string[] = []): boolean {
  return required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}
function integer(value: unknown, maximum = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= maximum;
}
function token(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
}
export function validName(value: unknown): value is string {
  return typeof value === "string" && value.length <= 80 && [...value.trim().normalize("NFC")].length >= 1 && [...value.trim().normalize("NFC")].length <= 20 && !/\p{C}/u.test(value);
}
function resource(value: unknown): boolean {
  return RESOURCES.includes(value as never);
}
function profileStats(value: unknown): value is ProfileStats {
  return record(value) && fields(value, ["games", "wins", "totalPoints"]) &&
    ["games", "wins", "totalPoints"].every(key => integer(value[key], 1_000_000));
}
function resources(value: unknown): boolean {
  return record(value) && fields(value, RESOURCES) && RESOURCES.every(resource => integer(value[resource], 19));
}
function tradeIdentity(value: unknown): value is TradeIdentity {
  return record(value) && fields(value, ["offeredBy", "give", "receive"], ["partnerPrice"]) &&
    identifier(value.offeredBy, "player") &&
    (value.give === null || resources(value.give)) && resources(value.receive) &&
    (!Object.hasOwn(value, "partnerPrice") || resources(value.partnerPrice));
}
const IDENTIFIER_PATTERNS = {
  player: /^player-[1-4]$/,
  vertex: /^vertex-[0-9]{1,3}$/,
  edge: /^edge-[0-9]{1,3}$/,
  tile: /^tile-[0-9]{1,3}$/,
  development: /^development-[0-9]{1,3}$/,
} as const;
const ISLAND_ID_PATTERN = /^(main|island-[1-9][0-9]{0,2})$/;
const TEXT_ENCODER = new TextEncoder();

function identifier(value: unknown, kind: "player" | "vertex" | "edge" | "tile" | "development"): value is string {
  return typeof value === "string" && IDENTIFIER_PATTERNS[kind].test(value);
}
function buildMode(value: unknown): value is BuildMode {
  return value === null || value === "road" || value === "ship" || value === "move-ship" || value === "settlement" || value === "city" || value === "sabotage";
}
function messageRecord(value: unknown, maximum: number): RecordValue {
  if (!record(value)) throw new GameError("Invalid network message.");
  let size: number;
  try { size = TEXT_ENCODER.encode(JSON.stringify(value)).byteLength; }
  catch { throw new GameError("Invalid network message."); }
  if (size > maximum) throw new GameError("Network message is too large.");
  return value;
}

export function parseAction(value: unknown): GameAction {
  if (!record(value)) throw new GameError("Invalid game action.");
  let valid = false;
  switch (value.type) {
    case "roll": case "end-turn": case "cancel-knight": case "cancel-volcano-gold": case "cancel-trade": case "buy-development": case "skip-roads":
      valid = fields(value, ["type"]); break;
    case "place-settlement": case "place-city": case "sabotage-building":
      valid = fields(value, ["type", "vertexId"]) && identifier(value.vertexId, "vertex"); break;
    case "place-road": case "place-ship": case "sabotage-route":
      valid = fields(value, ["type", "edgeId"]) && identifier(value.edgeId, "edge"); break;
    case "move-ship":
      valid = fields(value, ["type", "edgeId", "destinationEdgeId"]) && identifier(value.edgeId, "edge") && identifier(value.destinationEdgeId, "edge"); break;
    case "move-pirate":
      valid = fields(value, ["type", "tileId"]) && (value.tileId === null || identifier(value.tileId, "tile")); break;
    case "move-robber": case "reveal-tile": case "gild-volcano":
      valid = fields(value, ["type", "tileId"]) && identifier(value.tileId, "tile"); break;
    case "steal": case "complete-trade":
      valid = fields(value, ["type", "playerId"]) && identifier(value.playerId, "player"); break;
    case "discard": case "choose-gold":
      valid = fields(value, ["type", "resources"]) && resources(value.resources); break;
    case "bank-trade":
      valid = fields(value, ["type", "give", "receive"]) && resource(value.give) && resource(value.receive); break;
    case "offer-trade":
      valid = fields(value, ["type", "give", "receive"]) && resources(value.give) && resources(value.receive); break;
    case "request-trade":
      valid = fields(value, ["type", "receive"]) && resources(value.receive); break;
    case "propose-trade":
      valid = fields(value, ["type", "price"]) && resources(value.price); break;
    case "respond-trade":
      valid = fields(value, ["type", "accept"]) && typeof value.accept === "boolean"; break;
    case "play-development":
      valid = fields(value, ["type", "cardId"], ["resource", "resources"]) && identifier(value.cardId, "development") &&
        (!Object.hasOwn(value, "resource") || resource(value.resource)) && (!Object.hasOwn(value, "resources") || resources(value.resources)); break;
  }
  if (!valid) throw new GameError("Invalid game action or unexpected fields.");
  return value as GameAction;
}

export function parseClientMessage(value: unknown): JoinMessage | Command | ProfileStatsMessage | SyncRequestMessage {
  const message = messageRecord(value, 8192);
  if (message.type === "join" && fields(message, ["type", "secret", "name"], ["credential", "userId"]) && token(message.secret) && validName(message.name) &&
    (!Object.hasOwn(message, "credential") || token(message.credential)) &&
    (!Object.hasOwn(message, "userId") || token(message.userId))) return message as JoinMessage;
  if (message.type === "profile-stats" && fields(message, ["type", "stats"]) && profileStats(message.stats)) {
    return message as ProfileStatsMessage;
  }
  if (message.type === "sync" && fields(message, ["type"])) {
    return { type: "sync" };
  }
  if (token(message.requestId) && integer(message.version)) {
    if (message.type === "action" && fields(message, ["type", "requestId", "version", "action"], ["trade"]) &&
      (!Object.hasOwn(message, "trade") || tradeIdentity(message.trade))) {
      return { type: "action", requestId: message.requestId, version: message.version, action: parseAction(message.action),
        ...(Object.hasOwn(message, "trade") ? { trade: message.trade as TradeIdentity } : {}) };
    }
    if (message.type === "select-build" && fields(message, ["type", "requestId", "version", "piece"]) && buildMode(message.piece)) {
      return { type: "select-build", requestId: message.requestId, version: message.version, piece: message.piece };
    }
  }
  throw new GameError("Invalid network message or unexpected fields.");
}

function array(value: unknown, maximum: number, check: (value: unknown) => boolean): boolean {
  return Array.isArray(value) && value.length <= maximum && value.every(check);
}
const SCORE_BREAKDOWN_FIELDS = ["public", "total", "settlements", "cities", "longestRoad", "largestArmy", "hidden"] as const;

function scoreBreakdown(value: unknown): boolean {
  if (!record(value) || !fields(value, [...SCORE_BREAKDOWN_FIELDS], ["masterSaboteur", "disasterSurvivor", "islands"]) ||
    (Object.hasOwn(value, "masterSaboteur") && !integer(value.masterSaboteur, 2)) ||
    (Object.hasOwn(value, "disasterSurvivor") && value.disasterSurvivor !== 0 && value.disasterSurvivor !== 3) ||
    (Object.hasOwn(value, "islands") && !integer(value.islands, 6))) return false;
  if (!SCORE_BREAKDOWN_FIELDS.every(field => integer(value[field], 35))) return false;
  const parts = value as Record<typeof SCORE_BREAKDOWN_FIELDS[number], number>;
  return parts.public === parts.settlements + parts.cities + parts.longestRoad + parts.largestArmy +
    (typeof value.masterSaboteur === "number" ? value.masterSaboteur : 0) +
    (typeof value.disasterSurvivor === "number" ? value.disasterSurvivor : 0) +
    (typeof value.islands === "number" ? value.islands : 0) &&
    parts.total === parts.public + parts.hidden;
}

function roomPlayer(value: unknown, publicPlayer = false): boolean {
  if (!record(value) || !fields(value, publicPlayer
    ? ["id", "name", "color", "control", "connected", "resourceCount", "developmentCount", "knightsPlayed", "longestRoad", "score"]
    : ["id", "name", "color", "control", "connected"], publicPlayer ? ["sabotagesPlayed", "blessed", "disasterLosses", "islands", "scoreBreakdown"] : [])) return false;
  return identifier(value.id, "player") && validName(value.name) && typeof value.color === "string" && /^#[a-f0-9]{6}$/i.test(value.color) &&
    (value.control === "human" || value.control === "computer") &&
    typeof value.connected === "boolean" &&
    (!publicPlayer || (["resourceCount", "developmentCount", "knightsPlayed", "longestRoad", "score"].every(key => integer(value[key], 95)) &&
      (!Object.hasOwn(value, "sabotagesPlayed") || integer(value.sabotagesPlayed, 95)) &&
      (!Object.hasOwn(value, "blessed") || typeof value.blessed === "boolean") &&
      (!Object.hasOwn(value, "disasterLosses") || integer(value.disasterLosses, 95)) &&
      (!Object.hasOwn(value, "islands") || integer(value.islands, 6)) &&
      (!Object.hasOwn(value, "scoreBreakdown") || scoreBreakdown(value.scoreBreakdown))));
}
function privatePlayer(value: unknown): boolean {
  return record(value) && fields(value, ["id", "name", "color", "control", "resources", "developmentCards", "knightsPlayed", "sabotagesPlayed", "blessed", "disasterLosses"]) &&
    roomPlayer({ id: value.id, name: value.name, color: value.color, control: value.control, connected: true }) && value.control === "human" && resources(value.resources) && integer(value.knightsPlayed, 14) && integer(value.sabotagesPlayed, 95) &&
    typeof value.blessed === "boolean" && integer(value.disasterLosses, 95) &&
    array(value.developmentCards, 70, card => record(card) && fields(card, ["id", "kind", "purchasedTurn"]) && identifier(card.id, "development") && integer(card.purchasedTurn) &&
      ["knight", "victory-point", "road-building", "year-of-plenty", "monopoly", "blessing", "calm-storm", "gild-volcano"].includes(card.kind as string));
}
function phase(value: unknown): boolean {
  if (!record(value)) return false;
  switch (value.type) {
    case "setup-reveal": case "roll": case "actions": case "finished": return fields(value, ["type"]);
    case "setup-settlement": return fields(value, ["type"], ["tileId"]) && (!Object.hasOwn(value, "tileId") || identifier(value.tileId, "tile"));
    case "setup-road": return fields(value, ["type", "vertexId"]) && identifier(value.vertexId, "vertex");
    case "discard": case "gold": return fields(value, ["type", "required"]) && record(value.required) && Object.entries(value.required).every(([key, count]) => identifier(key, "player") && integer(count, 47));
    case "robber": case "volcano-gold": return fields(value, ["type", "returnPhase"]) && ["roll", "actions"].includes(value.returnPhase as string);
    case "steal": return fields(value, ["type", "victimIds", "returnPhase"]) && array(value.victimIds, 3, value => identifier(value, "player")) && ["roll", "actions"].includes(value.returnPhase as string);
    case "road-building": return fields(value, ["type", "remaining", "returnPhase"]) && integer(value.remaining, 2) && ["roll", "actions"].includes(value.returnPhase as string);
    default: return false;
  }
}
function board(value: unknown): boolean {
  const position = (value: RecordValue) => typeof value.x === "number" && Number.isFinite(value.x) && typeof value.y === "number" && Number.isFinite(value.y);
  return record(value) && fields(value, ["tiles", "vertices", "edges", "ports"], ["variant", "fogWorld"]) &&
    (!Object.hasOwn(value, "variant") || isGameVariant(value.variant)) &&
    (!Object.hasOwn(value, "fogWorld") || typeof value.fogWorld === "boolean") &&
    array(value.tiles, 42, tile => record(tile) && fields(tile, ["id", "x", "y", "terrain", "number", "vertexIds"], ["islandId"]) && identifier(tile.id, "tile") && position(tile) &&
      (!Object.hasOwn(tile, "islandId") || (typeof tile.islandId === "string" && ISLAND_ID_PATTERN.test(tile.islandId))) &&
      (resource(tile.terrain) || ["desert", "sea", "gold", "fog", "volcano"].includes(tile.terrain as string)) && (tile.number === null || integer(tile.number, 12)) && array(tile.vertexIds, 6, value => identifier(value, "vertex"))) &&
    array(value.vertices, 130, vertex => record(vertex) && fields(vertex, ["id", "x", "y", "tileIds", "edgeIds", "building"]) && identifier(vertex.id, "vertex") && position(vertex) &&
      array(vertex.tileIds, 3, value => identifier(value, "tile")) && array(vertex.edgeIds, 3, value => identifier(value, "edge")) &&
      (vertex.building === null || (record(vertex.building) && fields(vertex.building, ["playerId", "kind"]) && identifier(vertex.building.playerId, "player") && ["settlement", "city"].includes(vertex.building.kind as string)))) &&
    array(value.edges, 180, edge => record(edge) && fields(edge, ["id", "vertexIds", "playerId"], ["kind"]) &&
      (!Object.hasOwn(edge, "kind") || edge.kind === "road" || edge.kind === "ship") && identifier(edge.id, "edge") && Array.isArray(edge.vertexIds) && edge.vertexIds.length === 2 &&
      edge.vertexIds.every(value => identifier(value, "vertex")) && (edge.playerId === null || identifier(edge.playerId, "player"))) &&
    array(value.ports, 9, port => record(port) && fields(port, ["edgeId", "resource"], ["awaitingCoast"]) &&
      (!Object.hasOwn(port, "awaitingCoast") || typeof port.awaitingCoast === "boolean") &&
      identifier(port.edgeId, "edge") && (port.resource === "any" || resource(port.resource)));
}
function volcanoEruption(value: unknown): boolean {
  return value === null || (
    record(value) &&
    fields(value, ["id", "tileId", "turnNumber", "strikes", "destroyedRoads"]) &&
    integer(value.id) &&
    identifier(value.tileId, "tile") &&
    integer(value.turnNumber) &&
    array(value.strikes, 3, strike =>
      record(strike) &&
      fields(strike, ["vertexId", "affectedPlayerId", "effect"]) &&
      identifier(strike.vertexId, "vertex") &&
      (strike.affectedPlayerId === null || identifier(strike.affectedPlayerId, "player")) &&
      ["none", "downgraded", "destroyed", "spared"].includes(strike.effect as string),
    ) &&
    (value.strikes as unknown[]).length >= 1 &&
    array(value.destroyedRoads, 9, road =>
      record(road) &&
      fields(road, ["edgeId", "playerId"]) &&
      identifier(road.edgeId, "edge") &&
      identifier(road.playerId, "player"),
    )
  );
}
function publicGame(value: unknown): boolean {
  if (!record(value) || !fields(value, ["variant", "victoryPointsToWin", "gameId", "pirateTileId", "shipMoved", "shipsBuiltThisTurn", "board", "bank", "activePlayerId", "turnNumber", "dice", "diceRollTotals", "robberTileId", "awards", "winnerId", "trade", "log", "developmentPlayed", "players", "phase", "canCancelKnight", "canCancelVolcanoGold", "developmentRemaining"], ["sabotageEnabled", "tornadoEnabled", "tornadoRemoved", "startingVolcanoCount", "revealTornadoLocation", "tornadoTileId", "lastEruption"])) return false;
  const trade = value.trade;
  return isGameVariant(value.variant) && isVictoryPointsToWin(value.victoryPointsToWin) &&
    (!Object.hasOwn(value, "sabotageEnabled") || typeof value.sabotageEnabled === "boolean") &&
    (!Object.hasOwn(value, "tornadoEnabled") || typeof value.tornadoEnabled === "boolean") &&
    (!Object.hasOwn(value, "tornadoRemoved") || typeof value.tornadoRemoved === "boolean") &&
    (!Object.hasOwn(value, "startingVolcanoCount") || integer(value.startingVolcanoCount, 42)) &&
    (!Object.hasOwn(value, "revealTornadoLocation") || typeof value.revealTornadoLocation === "boolean") &&
    (!Object.hasOwn(value, "tornadoTileId") || value.tornadoTileId === null || identifier(value.tornadoTileId, "tile")) &&
    (!Object.hasOwn(value, "lastEruption") || volcanoEruption(value.lastEruption)) && token(value.gameId) &&
    (value.pirateTileId === null || identifier(value.pirateTileId, "tile")) && typeof value.shipMoved === "boolean" &&
    array(value.shipsBuiltThisTurn, 15, value => identifier(value, "edge")) &&
    board(value.board) && resources(value.bank) && identifier(value.activePlayerId, "player") && integer(value.turnNumber) &&
    (value.dice === null || (Array.isArray(value.dice) && value.dice.length === 2 && value.dice.every(value => integer(value, 6) && value >= 1))) &&
    Array.isArray(value.diceRollTotals) && value.diceRollTotals.length === 11 && value.diceRollTotals.every(value => integer(value, 10_000)) && (identifier(value.robberTileId, "tile") || ((value.variant === "four-islands" || value.variant === "custom-world" || isFogWorld(value.variant)) && value.robberTileId === "")) &&
    record(value.awards) && fields(value.awards, ["longestRoad", "largestArmy"], ["masterSaboteur", "disasterSurvivor"]) && Object.values(value.awards).every(value => value === null || identifier(value, "player")) &&
    (value.winnerId === null || identifier(value.winnerId, "player")) &&
    (trade === null || (record(trade) && fields(trade, ["offeredBy", "give", "receive", "responses"], ["expiresAt"]) &&
      (!Object.hasOwn(trade, "expiresAt") || integer(trade.expiresAt)) && identifier(trade.offeredBy, "player") &&
      (trade.give === null || resources(trade.give)) && resources(trade.receive) && record(trade.responses) && Object.entries(trade.responses).every(([key, value]) => identifier(key, "player") && (value === false || resources(value))))) &&
    array(value.log, 100, isGameMessage) && typeof value.developmentPlayed === "boolean" &&
    array(value.players, 4, value => roomPlayer(value, true)) && phase(value.phase) && typeof value.canCancelKnight === "boolean" && typeof value.canCancelVolcanoGold === "boolean" && integer(value.developmentRemaining, 70);
}
function snapshot(value: unknown): value is RoomSnapshot {
  if (!record(value) || !fields(value, ["variant", "victoryPointsToWin", "version", "players", "game", "playerId", "privatePlayer", "privateThefts", "privateMonopolies", "privateScore", "buildMode", "boardTargets"], ["mapSeed", "customMapConfig", "boardThemeId"])) return false;
  let previousTheftId = 0;
  let previousMonopolyId = 0;
  return (!Object.hasOwn(value, "mapSeed") || (typeof value.mapSeed === "string" && normalizeMapSeed(value.mapSeed) === value.mapSeed)) &&
    (!Object.hasOwn(value, "customMapConfig") || isCustomMapConfigDraft(value.customMapConfig)) &&
    (!Object.hasOwn(value, "boardThemeId") || isBoardThemeId(value.boardThemeId)) &&
    isGameVariant(value.variant) && isVictoryPointsToWin(value.victoryPointsToWin) &&
    (value.game === null || (record(value.game) && value.game.victoryPointsToWin === value.victoryPointsToWin)) &&
    integer(value.version) && array(value.players, 4, value => roomPlayer(value)) && (value.game === null || publicGame(value.game)) &&
    (value.playerId === null || (identifier(value.playerId, "player") && (value.players as RecordValue[]).some(player => player.id === value.playerId && player.control === "human"))) &&
    (value.privatePlayer === null || (privatePlayer(value.privatePlayer) && (value.privatePlayer as RecordValue).id === value.playerId)) &&
    array(value.privateThefts, 100, theft => {
      if (!record(theft) || !fields(theft, ["id", "thiefId", "victimId", "resource"]) || !integer(theft.id) || theft.id <= previousTheftId ||
        !identifier(theft.thiefId, "player") || !identifier(theft.victimId, "player") || theft.thiefId === theft.victimId || !resource(theft.resource) ||
        !record(value.privatePlayer) || !record(value.game)) return false;
      if ((theft.thiefId !== value.privatePlayer.id && theft.victimId !== value.privatePlayer.id) ||
        !(value.game.players as RecordValue[]).some(player => player.id === theft.thiefId) ||
        !(value.game.players as RecordValue[]).some(player => player.id === theft.victimId)) return false;
      previousTheftId = theft.id;
      return true;
    }) &&
    array(value.privateMonopolies, 100, monopoly => {
      if (!record(monopoly) || !fields(monopoly, ["id", "playerId", "resource", "losses"]) || !integer(monopoly.id) || monopoly.id <= previousMonopolyId ||
        !identifier(monopoly.playerId, "player") || !resource(monopoly.resource) || !record(monopoly.losses)) return false;
      const ownerId = (value.privatePlayer as RecordValue).id;
      if (typeof ownerId !== "string" || monopoly.playerId === ownerId || !Object.hasOwn(monopoly.losses, ownerId) ||
        !Object.entries(monopoly.losses).every(([playerId, count]) => identifier(playerId, "player") && integer(count, 19) && count > 0) ||
        !record(value.game) || !(value.game.players as RecordValue[]).some(player => player.id === monopoly.playerId)) return false;
      previousMonopolyId = monopoly.id;
      return true;
    }) &&
    (value.privateScore === null || integer(value.privateScore, 30)) && buildMode(value.buildMode) && record(value.boardTargets) && fields(value.boardTargets, ["vertices", "edges", "tiles"]) &&
    array(value.boardTargets.vertices, 130, value => identifier(value, "vertex")) && array(value.boardTargets.edges, 180, value => identifier(value, "edge")) && array(value.boardTargets.tiles, 42, value => identifier(value, "tile"));
}

export function parseServerMessage(value: unknown): ServerMessage {
  const message = messageRecord(value, 131072);
  if (message.type === "snapshot" && fields(message, ["type", "snapshot"]) && snapshot(message.snapshot)) return message as ServerMessage;
  if (message.type === "admitted" && fields(message, ["type", "credential"]) && token(message.credential)) return message as ServerMessage;
  if (message.type === "request-profile" && fields(message, ["type"])) return { type: "request-profile" };
  if (message.type === "result" && fields(message, ["type", "requestId", "error"]) && token(message.requestId) &&
    (message.error === null || isGameMessage(message.error))) return message as ServerMessage;
  if (message.type === "error" && fields(message, ["type", "error", "terminal"]) && isGameMessage(message.error) && typeof message.terminal === "boolean") return message as ServerMessage;
  throw new GameError("The host sent an invalid network message.");
}
