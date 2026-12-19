import { RESOURCES } from "../game/engine";
import { GameError, isGameMessage } from "../game/messages";
import type { GameMessage } from "../game/messages";
import { isCustomMapConfigDraft, isGameVariant, isVictoryPointsToWin, type GameAction, type Resources } from "../game/types";
import { normalizeMapSeed } from "../game/board";
import type { ProfileStats } from "../profile";
import { isBoardThemeId } from "../themes";
import type { BuildMode, RoomSnapshot, RoomSnapshotDelta } from "./types";

export const MAXIMUM_CLIENT_MESSAGE_BYTES = 8192;
export const MAXIMUM_SERVER_MESSAGE_BYTES = 32768;

export type JoinMessage = { type: "join"; secret: string; name: string; credential?: string; userId?: string };
export type ProfileStatsMessage = { type: "profile-stats"; stats: ProfileStats };
export type ResyncMessage = { type: "resync" };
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
export type ClientMessage = JoinMessage | Command | ProfileStatsMessage | ResyncMessage;
export type CommandResult = { type: "result"; requestId: string; error: GameMessage | null };
export type ServerMessage =
  | { type: "snapshot"; snapshot: RoomSnapshot }
  | { type: "delta"; delta: RoomSnapshotDelta }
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
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder("utf-8", { fatal: true });

function identifier(value: unknown, kind: "player" | "vertex" | "edge" | "tile" | "development"): value is string {
  return typeof value === "string" && IDENTIFIER_PATTERNS[kind].test(value);
}
function buildMode(value: unknown): value is BuildMode {
  return value === null || value === "road" || value === "ship" || value === "move-ship" || value === "settlement" || value === "city" || value === "sabotage";
}
function messageRecord(value: unknown, maximumBytes: number, checkSize: boolean): RecordValue {
  if (!record(value)) throw new GameError("Invalid network message.");
  if (checkSize) {
    let byteLength: number;
    try { byteLength = TEXT_ENCODER.encode(JSON.stringify(value)).byteLength; }
    catch { throw new GameError("Invalid network message."); }
    if (byteLength > maximumBytes) throw new GameError("Network message is too large.");
  }
  return value;
}

export function encodeWireMessage(message: ClientMessage | ServerMessage): Uint8Array {
  return TEXT_ENCODER.encode(JSON.stringify(message));
}

function decodeWirePayload(raw: unknown, maximumBytes: number, invalidMessage: GameMessage["key"]): unknown {
  let bytes: Uint8Array;
  if (raw instanceof ArrayBuffer) {
    bytes = new Uint8Array(raw);
  } else if (ArrayBuffer.isView(raw)) {
    bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  } else {
    throw new GameError(invalidMessage);
  }
  if (bytes.byteLength > maximumBytes) {
    throw new GameError("Network message is too large.");
  }
  try {
    return JSON.parse(TEXT_DECODER.decode(bytes));
  } catch {
    throw new GameError(invalidMessage);
  }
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

function parseClientMessageInternal(value: unknown, checkSize: boolean): ClientMessage {
  const message = messageRecord(value, MAXIMUM_CLIENT_MESSAGE_BYTES, checkSize);
  if (message.type === "join" && fields(message, ["type", "secret", "name"], ["credential", "userId"]) && token(message.secret) && validName(message.name) &&
    (!Object.hasOwn(message, "credential") || token(message.credential)) &&
    (!Object.hasOwn(message, "userId") || token(message.userId))) return message as JoinMessage;
  if (message.type === "profile-stats" && fields(message, ["type", "stats"]) && profileStats(message.stats)) {
    return message as ProfileStatsMessage;
  }
  if (message.type === "resync" && fields(message, ["type"])) {
    return { type: "resync" };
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

export function parseClientMessage(value: unknown): ClientMessage {
  return parseClientMessageInternal(value, true);
}

export function decodeClientWireMessage(raw: unknown): ClientMessage {
  const parsed = decodeWirePayload(raw, MAXIMUM_CLIENT_MESSAGE_BYTES, "Invalid network message.");
  return parseClientMessageInternal(parsed, false);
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
    case "discard": return fields(value, ["type", "required"]) && record(value.required) && Object.entries(value.required).every(([key, count]) => identifier(key, "player") && integer(count, 47));
    case "gold": return fields(value, ["type", "required"]) && record(value.required) && Object.entries(value.required).every(([key, count]) => identifier(key, "player") && integer(count, 95));
    case "robber": case "volcano-gold": return fields(value, ["type", "returnPhase"]) && ["roll", "actions"].includes(value.returnPhase as string);
    case "steal": return fields(value, ["type", "victimIds", "returnPhase"]) && array(value.victimIds, 3, value => identifier(value, "player")) && ["roll", "actions"].includes(value.returnPhase as string);
    case "road-building": return fields(value, ["type", "remaining", "returnPhase"]) && integer(value.remaining, 2) && ["roll", "actions"].includes(value.returnPhase as string);
    default: return false;
  }
}
function phoneCapabilities(value: unknown): boolean {
  if (!record(value) || !fields(value, [
    "tradeRatios",
    "pieceCounts",
    "canPlace",
    "fogWorld",
    "hasVolcanoes",
    "hasRevealedVolcano",
    "secondSettlement",
    "canSkipRoads",
  ])) return false;
  const tradeRatios = value.tradeRatios;
  const pieceCounts = value.pieceCounts;
  const canPlace = value.canPlace;
  return record(tradeRatios) &&
    fields(tradeRatios, RESOURCES) &&
    RESOURCES.every(item => integer(tradeRatios[item], 4) && (tradeRatios[item] as number) >= 2) &&
    record(pieceCounts) &&
    fields(pieceCounts, ["settlements", "cities", "roads", "ships"]) &&
    integer(pieceCounts.settlements, 5) &&
    integer(pieceCounts.cities, 4) &&
    integer(pieceCounts.roads, 15) &&
    integer(pieceCounts.ships, 15) &&
    record(canPlace) &&
    fields(canPlace, ["road", "ship", "settlement", "city", "moveShip", "sabotage"]) &&
    ["road", "ship", "settlement", "city", "moveShip", "sabotage"].every(key => typeof canPlace[key] === "boolean") &&
    typeof value.fogWorld === "boolean" &&
    typeof value.hasVolcanoes === "boolean" &&
    typeof value.hasRevealedVolcano === "boolean" &&
    typeof value.secondSettlement === "boolean" &&
    typeof value.canSkipRoads === "boolean";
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
function diceValue(value: unknown): boolean {
  return value === null || (Array.isArray(value) && value.length === 2 && value.every(entry => integer(entry, 6) && entry >= 1));
}
function awardsValue(value: unknown): boolean {
  return record(value) &&
    fields(value, ["longestRoad", "largestArmy"], ["masterSaboteur", "disasterSurvivor"]) &&
    Object.values(value).every(entry => entry === null || identifier(entry, "player"));
}
function tradeOfferValue(value: unknown): boolean {
  return value === null || (
    record(value) &&
    fields(value, ["offeredBy", "give", "receive", "responses"], ["expiresAt"]) &&
    (!Object.hasOwn(value, "expiresAt") || integer(value.expiresAt)) &&
    identifier(value.offeredBy, "player") &&
    (value.give === null || resources(value.give)) &&
    resources(value.receive) &&
    record(value.responses) &&
    Object.entries(value.responses).every(([key, entry]) => identifier(key, "player") && (entry === false || resources(entry)))
  );
}
function diceRollDeltaValue(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > 11) return false;
  const seenIndices = new Set<number>();
  for (const entry of value) {
    if (!Array.isArray(entry) || entry.length !== 2) return false;
    const [index, count] = entry;
    if (!integer(index, 10) || !integer(count, 10_000) || seenIndices.has(index)) return false;
    seenIndices.add(index);
  }
  return true;
}
function theftEventList(value: unknown): boolean {
  let previousTheftId = 0;
  return array(value, 100, theft => {
    if (
      !record(theft) ||
      !fields(theft, ["id", "thiefId", "victimId", "resource"]) ||
      !integer(theft.id) ||
      theft.id <= previousTheftId ||
      !identifier(theft.thiefId, "player") ||
      !identifier(theft.victimId, "player") ||
      theft.thiefId === theft.victimId ||
      !resource(theft.resource)
    ) {
      return false;
    }
    previousTheftId = theft.id;
    return true;
  });
}
function monopolyEventList(value: unknown): boolean {
  let previousMonopolyId = 0;
  return array(value, 100, monopoly => {
    if (
      !record(monopoly) ||
      !fields(monopoly, ["id", "playerId", "resource", "losses"]) ||
      !integer(monopoly.id) ||
      monopoly.id <= previousMonopolyId ||
      !identifier(monopoly.playerId, "player") ||
      !resource(monopoly.resource) ||
      !record(monopoly.losses)
    ) {
      return false;
    }
    const lossEntries = Object.entries(monopoly.losses);
    if (
      lossEntries.length === 0 ||
      !lossEntries.every(([playerId, count]) =>
        identifier(playerId, "player") &&
        playerId !== monopoly.playerId &&
        integer(count, 19) &&
        count > 0,
      )
    ) {
      return false;
    }
    previousMonopolyId = monopoly.id;
    return true;
  });
}
function publicPlayerDelta(value: unknown): boolean {
  if (!record(value) || !fields(value, [], [
    "name", "color", "control", "connected", "resourceCount", "developmentCount", "knightsPlayed",
    "sabotagesPlayed", "blessed", "disasterLosses", "longestRoad", "score", "islands", "scoreBreakdown",
  ])) return false;
  return (!Object.hasOwn(value, "name") || validName(value.name)) &&
    (!Object.hasOwn(value, "color") || (typeof value.color === "string" && /^#[a-f0-9]{6}$/i.test(value.color))) &&
    (!Object.hasOwn(value, "control") || value.control === "human" || value.control === "computer") &&
    (!Object.hasOwn(value, "connected") || typeof value.connected === "boolean") &&
    (!Object.hasOwn(value, "resourceCount") || integer(value.resourceCount, 95)) &&
    (!Object.hasOwn(value, "developmentCount") || integer(value.developmentCount, 95)) &&
    (!Object.hasOwn(value, "knightsPlayed") || integer(value.knightsPlayed, 95)) &&
    (!Object.hasOwn(value, "sabotagesPlayed") || integer(value.sabotagesPlayed, 95)) &&
    (!Object.hasOwn(value, "blessed") || typeof value.blessed === "boolean") &&
    (!Object.hasOwn(value, "disasterLosses") || integer(value.disasterLosses, 95)) &&
    (!Object.hasOwn(value, "longestRoad") || integer(value.longestRoad, 95)) &&
    (!Object.hasOwn(value, "score") || integer(value.score, 95)) &&
    (!Object.hasOwn(value, "islands") || integer(value.islands, 6)) &&
    (!Object.hasOwn(value, "scoreBreakdown") || value.scoreBreakdown === null || scoreBreakdown(value.scoreBreakdown));
}
function publicGameDelta(value: unknown): boolean {
  if (!record(value) || !fields(value, [], [
    "bank", "activePlayerId", "turnNumber", "dice", "diceRollDelta", "tornadoRemoved", "tornadoTileId",
    "shipMoved", "awards", "winnerId", "trade", "lastEruption", "addedLog", "developmentPlayed",
    "players", "phase", "canCancelKnight", "canCancelVolcanoGold", "developmentRemaining", "capabilities",
  ])) return false;
  return (!Object.hasOwn(value, "bank") || resources(value.bank)) &&
    (!Object.hasOwn(value, "activePlayerId") || identifier(value.activePlayerId, "player")) &&
    (!Object.hasOwn(value, "turnNumber") || integer(value.turnNumber)) &&
    (!Object.hasOwn(value, "dice") || diceValue(value.dice)) &&
    (!Object.hasOwn(value, "diceRollDelta") || diceRollDeltaValue(value.diceRollDelta)) &&
    (!Object.hasOwn(value, "tornadoRemoved") || typeof value.tornadoRemoved === "boolean") &&
    (!Object.hasOwn(value, "tornadoTileId") || value.tornadoTileId === null || identifier(value.tornadoTileId, "tile")) &&
    (!Object.hasOwn(value, "shipMoved") || typeof value.shipMoved === "boolean") &&
    (!Object.hasOwn(value, "awards") || awardsValue(value.awards)) &&
    (!Object.hasOwn(value, "winnerId") || value.winnerId === null || identifier(value.winnerId, "player")) &&
    (!Object.hasOwn(value, "trade") || tradeOfferValue(value.trade)) &&
    (!Object.hasOwn(value, "lastEruption") || volcanoEruption(value.lastEruption)) &&
    (!Object.hasOwn(value, "addedLog") || array(value.addedLog, 12, isGameMessage)) &&
    (!Object.hasOwn(value, "developmentPlayed") || typeof value.developmentPlayed === "boolean") &&
    (!Object.hasOwn(value, "players") || (
      record(value.players) &&
      Object.keys(value.players).length <= 4 &&
      Object.entries(value.players).every(([playerId, playerDelta]) => identifier(playerId, "player") && publicPlayerDelta(playerDelta))
    )) &&
    (!Object.hasOwn(value, "phase") || phase(value.phase)) &&
    (!Object.hasOwn(value, "canCancelKnight") || typeof value.canCancelKnight === "boolean") &&
    (!Object.hasOwn(value, "canCancelVolcanoGold") || typeof value.canCancelVolcanoGold === "boolean") &&
    (!Object.hasOwn(value, "developmentRemaining") || integer(value.developmentRemaining, 70)) &&
    (!Object.hasOwn(value, "capabilities") || phoneCapabilities(value.capabilities));
}
function roomSnapshotDelta(value: unknown): value is RoomSnapshotDelta {
  if (!record(value) || !fields(value, ["baseVersion", "version"], [
    "variant", "victoryPointsToWin", "boardThemeId", "customMapConfig", "mapSeed", "players",
    "playerId", "privatePlayer", "addedThefts", "addedMonopolies", "privateScore", "buildMode", "game",
  ])) return false;
  return integer(value.baseVersion) &&
    integer(value.version) &&
    value.version > value.baseVersion &&
    (!Object.hasOwn(value, "variant") || isGameVariant(value.variant)) &&
    (!Object.hasOwn(value, "victoryPointsToWin") || isVictoryPointsToWin(value.victoryPointsToWin)) &&
    (!Object.hasOwn(value, "boardThemeId") || value.boardThemeId === null || isBoardThemeId(value.boardThemeId)) &&
    (!Object.hasOwn(value, "customMapConfig") || value.customMapConfig === null || isCustomMapConfigDraft(value.customMapConfig)) &&
    (!Object.hasOwn(value, "mapSeed") || value.mapSeed === null || (typeof value.mapSeed === "string" && normalizeMapSeed(value.mapSeed) === value.mapSeed)) &&
    (!Object.hasOwn(value, "players") || array(value.players, 4, entry => roomPlayer(entry))) &&
    (!Object.hasOwn(value, "playerId") || value.playerId === null || identifier(value.playerId, "player")) &&
    (!Object.hasOwn(value, "privatePlayer") || value.privatePlayer === null || privatePlayer(value.privatePlayer)) &&
    (!Object.hasOwn(value, "addedThefts") || theftEventList(value.addedThefts)) &&
    (!Object.hasOwn(value, "addedMonopolies") || monopolyEventList(value.addedMonopolies)) &&
    (!Object.hasOwn(value, "privateScore") || value.privateScore === null || integer(value.privateScore, 30)) &&
    (!Object.hasOwn(value, "buildMode") || buildMode(value.buildMode)) &&
    (!Object.hasOwn(value, "game") || publicGameDelta(value.game));
}
function publicGame(value: unknown): boolean {
  if (!record(value) || !fields(value, [
    "variant", "victoryPointsToWin", "gameId", "shipMoved", "capabilities", "bank", "activePlayerId", "turnNumber",
    "dice", "diceRollTotals", "awards", "winnerId", "trade", "log", "developmentPlayed", "players", "phase",
    "canCancelKnight", "canCancelVolcanoGold", "developmentRemaining",
  ], [
    "sabotageEnabled", "tornadoEnabled", "tornadoRemoved", "startingVolcanoCount", "revealTornadoLocation",
    "tornadoTileId", "lastEruption",
  ])) return false;
  return isGameVariant(value.variant) && isVictoryPointsToWin(value.victoryPointsToWin) &&
    (!Object.hasOwn(value, "sabotageEnabled") || typeof value.sabotageEnabled === "boolean") &&
    (!Object.hasOwn(value, "tornadoEnabled") || typeof value.tornadoEnabled === "boolean") &&
    (!Object.hasOwn(value, "tornadoRemoved") || typeof value.tornadoRemoved === "boolean") &&
    (!Object.hasOwn(value, "startingVolcanoCount") || integer(value.startingVolcanoCount, 42)) &&
    (!Object.hasOwn(value, "revealTornadoLocation") || typeof value.revealTornadoLocation === "boolean") &&
    (!Object.hasOwn(value, "tornadoTileId") || value.tornadoTileId === null || identifier(value.tornadoTileId, "tile")) &&
    (!Object.hasOwn(value, "lastEruption") || volcanoEruption(value.lastEruption)) && token(value.gameId) &&
    typeof value.shipMoved === "boolean" &&
    phoneCapabilities(value.capabilities) && resources(value.bank) && identifier(value.activePlayerId, "player") && integer(value.turnNumber) &&
    diceValue(value.dice) &&
    Array.isArray(value.diceRollTotals) && value.diceRollTotals.length === 11 && value.diceRollTotals.every(entry => integer(entry, 10_000)) &&
    awardsValue(value.awards) &&
    (value.winnerId === null || identifier(value.winnerId, "player")) &&
    tradeOfferValue(value.trade) &&
    array(value.log, 12, isGameMessage) && typeof value.developmentPlayed === "boolean" &&
    array(value.players, 4, entry => roomPlayer(entry, true)) && phase(value.phase) && typeof value.canCancelKnight === "boolean" && typeof value.canCancelVolcanoGold === "boolean" && integer(value.developmentRemaining, 70);
}
export function validatePhoneSnapshot(value: unknown): value is RoomSnapshot {
  if (!record(value) || !fields(value, ["variant", "victoryPointsToWin", "version", "players", "game", "playerId", "privatePlayer", "privateThefts", "privateMonopolies", "privateScore", "buildMode"], ["mapSeed", "customMapConfig", "boardThemeId"])) return false;
  let previousTheftId = 0;
  let previousMonopolyId = 0;
  return (!Object.hasOwn(value, "mapSeed") || (typeof value.mapSeed === "string" && normalizeMapSeed(value.mapSeed) === value.mapSeed)) &&
    (!Object.hasOwn(value, "customMapConfig") || isCustomMapConfigDraft(value.customMapConfig)) &&
    (!Object.hasOwn(value, "boardThemeId") || isBoardThemeId(value.boardThemeId)) &&
    isGameVariant(value.variant) && isVictoryPointsToWin(value.victoryPointsToWin) &&
    (value.game === null || (record(value.game) && value.game.victoryPointsToWin === value.victoryPointsToWin)) &&
    integer(value.version) && array(value.players, 4, entry => roomPlayer(entry)) && (value.game === null || publicGame(value.game)) &&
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
        !identifier(monopoly.playerId, "player") || !resource(monopoly.resource) || !record(monopoly.losses) ||
        !record(value.privatePlayer) || !record(value.game)) return false;
      const ownerId = value.privatePlayer.id;
      if (typeof ownerId !== "string" || monopoly.playerId === ownerId || !Object.hasOwn(monopoly.losses, ownerId) ||
        !Object.entries(monopoly.losses).every(([playerId, count]) => identifier(playerId, "player") && integer(count, 19) && count > 0) ||
        !(value.game.players as RecordValue[]).some(player => player.id === monopoly.playerId)) return false;
      previousMonopolyId = monopoly.id;
      return true;
    }) &&
    (value.privateScore === null || integer(value.privateScore, 30)) && buildMode(value.buildMode);
}

function parseServerMessageInternal(value: unknown, checkSize: boolean): ServerMessage {
  const message = messageRecord(value, MAXIMUM_SERVER_MESSAGE_BYTES, checkSize);
  if (message.type === "snapshot" && fields(message, ["type", "snapshot"]) && validatePhoneSnapshot(message.snapshot)) return message as ServerMessage;
  if (message.type === "delta" && fields(message, ["type", "delta"]) && roomSnapshotDelta(message.delta)) return message as ServerMessage;
  if (message.type === "admitted" && fields(message, ["type", "credential"]) && token(message.credential)) return message as ServerMessage;
  if (message.type === "request-profile" && fields(message, ["type"])) return { type: "request-profile" };
  if (message.type === "result" && fields(message, ["type", "requestId", "error"]) && token(message.requestId) &&
    (message.error === null || isGameMessage(message.error))) return message as ServerMessage;
  if (message.type === "error" && fields(message, ["type", "error", "terminal"]) && isGameMessage(message.error) && typeof message.terminal === "boolean") return message as ServerMessage;
  throw new GameError("The host sent an invalid network message.");
}

export function parseServerMessage(value: unknown): ServerMessage {
  return parseServerMessageInternal(value, true);
}

export function decodeServerWireMessage(raw: unknown): ServerMessage {
  const parsed = decodeWirePayload(raw, MAXIMUM_SERVER_MESSAGE_BYTES, "The host sent an invalid network message.");
  return parseServerMessageInternal(parsed, false);
}
