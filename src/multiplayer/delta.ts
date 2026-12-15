import type { GameMessage } from "../game/messages";
import type {
  PublicGame,
  PublicGameDelta,
  PublicPlayer,
  PublicPlayerDelta,
  RoomSnapshot,
  RoomSnapshotDelta,
} from "./types";

const PHONE_LOG_LIMIT = 12;
const PRIVATE_EVENT_LIMIT = 100;

function deepEqual(first: unknown, second: unknown): boolean {
  if (Object.is(first, second)) return true;
  if (typeof first !== "object" || typeof second !== "object" || first === null || second === null) {
    return false;
  }
  if (Array.isArray(first) || Array.isArray(second)) {
    if (!Array.isArray(first) || !Array.isArray(second) || first.length !== second.length) {
      return false;
    }
    for (let index = 0; index < first.length; index++) {
      if (!deepEqual(first[index], second[index])) return false;
    }
    return true;
  }
  const firstRecord = first as Record<string, unknown>;
  const secondRecord = second as Record<string, unknown>;
  const firstKeys = Object.keys(firstRecord);
  const secondKeys = Object.keys(secondRecord);
  if (firstKeys.length !== secondKeys.length) return false;
  for (const key of firstKeys) {
    if (!Object.hasOwn(secondRecord, key) || !deepEqual(firstRecord[key], secondRecord[key])) {
      return false;
    }
  }
  return true;
}

function findLogOverlap(previousEntries: readonly GameMessage[], nextEntries: readonly GameMessage[]): number {
  const maximumOverlap = Math.min(previousEntries.length, nextEntries.length);
  for (let overlap = maximumOverlap; overlap > 0; overlap--) {
    let matches = true;
    const previousStart = previousEntries.length - overlap;
    for (let index = 0; index < overlap; index++) {
      if (!deepEqual(previousEntries[previousStart + index], nextEntries[index])) {
        matches = false;
        break;
      }
    }
    if (matches) return overlap;
  }
  return 0;
}

function computeAddedLog(
  previousLog: readonly GameMessage[],
  nextLog: readonly GameMessage[],
  previousFullLog?: readonly GameMessage[],
  nextFullLog?: readonly GameMessage[],
): GameMessage[] | null {
  let rawAdded: readonly GameMessage[];
  if (previousFullLog !== undefined && nextFullLog !== undefined) {
    if (previousFullLog.length === nextFullLog.length && deepEqual(previousFullLog, nextFullLog)) {
      if (deepEqual(previousLog, nextLog)) return [];
      rawAdded = nextLog.slice(findLogOverlap(previousLog, nextLog));
    } else {
      let isExactPrefix = nextFullLog.length >= previousFullLog.length;
      if (isExactPrefix) {
        for (let index = 0; index < previousFullLog.length; index++) {
          if (!deepEqual(previousFullLog[index], nextFullLog[index])) {
            isExactPrefix = false;
            break;
          }
        }
      }
      if (isExactPrefix) {
        rawAdded = nextFullLog.slice(previousFullLog.length);
      } else {
        const overlap = findLogOverlap(previousFullLog, nextFullLog);
        rawAdded = nextFullLog.slice(overlap);
      }
    }
  } else {
    if (deepEqual(previousLog, nextLog)) return [];
    const overlap = findLogOverlap(previousLog, nextLog);
    rawAdded = nextLog.slice(overlap);
  }
  const boundedAdded = rawAdded.slice(-PHONE_LOG_LIMIT);
  const reconstructedLog = [...previousLog, ...boundedAdded].slice(-PHONE_LOG_LIMIT);
  if (!deepEqual(reconstructedLog, nextLog)) return null;
  if (boundedAdded.length === 0) return [];
  return structuredClone(boundedAdded) as GameMessage[];
}

function computeAddedEvents<EventType extends { id: number }>(
  previousEvents: readonly EventType[],
  nextEvents: readonly EventType[],
): EventType[] | null {
  const lastPreviousIdentifier = previousEvents.at(-1)?.id ?? 0;
  const addedEvents = nextEvents.filter(event => event.id > lastPreviousIdentifier);
  const reconstructedEvents = [...previousEvents, ...addedEvents].slice(-PRIVATE_EVENT_LIMIT);
  if (!deepEqual(reconstructedEvents, nextEvents)) return null;
  if (addedEvents.length === 0) return [];
  return structuredClone(addedEvents) as EventType[];
}

type DiffResult<DeltaType> =
  | { kind: "fallback" }
  | { kind: "unchanged" }
  | { kind: "changed"; delta: DeltaType };

function buildPublicPlayerDelta(
  previousPlayer: PublicPlayer,
  nextPlayer: PublicPlayer,
): DiffResult<PublicPlayerDelta> {
  const delta: PublicPlayerDelta = {};
  if (previousPlayer.name !== nextPlayer.name) delta.name = nextPlayer.name;
  if (previousPlayer.color !== nextPlayer.color) delta.color = nextPlayer.color;
  if (previousPlayer.control !== nextPlayer.control) delta.control = nextPlayer.control;
  if (previousPlayer.connected !== nextPlayer.connected) delta.connected = nextPlayer.connected;
  if (previousPlayer.resourceCount !== nextPlayer.resourceCount) delta.resourceCount = nextPlayer.resourceCount;
  if (previousPlayer.developmentCount !== nextPlayer.developmentCount) delta.developmentCount = nextPlayer.developmentCount;
  if (previousPlayer.knightsPlayed !== nextPlayer.knightsPlayed) delta.knightsPlayed = nextPlayer.knightsPlayed;
  if (previousPlayer.longestRoad !== nextPlayer.longestRoad) delta.longestRoad = nextPlayer.longestRoad;
  if (previousPlayer.score !== nextPlayer.score) delta.score = nextPlayer.score;

  for (const field of ["sabotagesPlayed", "disasterLosses", "islands"] as const) {
    const previousHasField = Object.hasOwn(previousPlayer, field);
    const nextHasField = Object.hasOwn(nextPlayer, field);
    if (previousHasField && !nextHasField) return { kind: "fallback" };
    if (previousPlayer[field] !== nextPlayer[field]) {
      delta[field] = nextPlayer[field];
    }
  }

  if (Object.hasOwn(nextPlayer, "blessed") && nextPlayer.blessed === false) {
    return { kind: "fallback" };
  }
  const previousBlessed = previousPlayer.blessed === true;
  const nextBlessed = nextPlayer.blessed === true;
  if (previousBlessed !== nextBlessed) {
    delta.blessed = nextBlessed;
  }

  const previousHasBreakdown = Object.hasOwn(previousPlayer, "scoreBreakdown");
  const nextHasBreakdown = Object.hasOwn(nextPlayer, "scoreBreakdown");
  if (previousHasBreakdown && !nextHasBreakdown) {
    delta.scoreBreakdown = null;
  } else if (nextHasBreakdown && !deepEqual(previousPlayer.scoreBreakdown, nextPlayer.scoreBreakdown)) {
    delta.scoreBreakdown = structuredClone(nextPlayer.scoreBreakdown!);
  }

  return Object.keys(delta).length === 0 ? { kind: "unchanged" } : { kind: "changed", delta };
}

function buildPublicGameDelta(
  previousGame: PublicGame,
  nextGame: PublicGame,
  previousFullLog?: readonly GameMessage[],
  nextFullLog?: readonly GameMessage[],
): DiffResult<PublicGameDelta> {
  if (
    previousGame.gameId !== nextGame.gameId ||
    previousGame.variant !== nextGame.variant ||
    previousGame.victoryPointsToWin !== nextGame.victoryPointsToWin ||
    previousGame.sabotageEnabled !== nextGame.sabotageEnabled ||
    previousGame.tornadoEnabled !== nextGame.tornadoEnabled ||
    previousGame.startingVolcanoCount !== nextGame.startingVolcanoCount ||
    previousGame.revealTornadoLocation !== nextGame.revealTornadoLocation ||
    Object.hasOwn(previousGame, "tornadoTileId") !== Object.hasOwn(nextGame, "tornadoTileId") ||
    Object.hasOwn(previousGame, "lastEruption") !== Object.hasOwn(nextGame, "lastEruption") ||
    Object.hasOwn(previousGame, "board") ||
    Object.hasOwn(nextGame, "board") ||
    Object.hasOwn(previousGame, "robberTileId") ||
    Object.hasOwn(nextGame, "robberTileId") ||
    Object.hasOwn(previousGame, "pirateTileId") ||
    Object.hasOwn(nextGame, "pirateTileId") ||
    Object.hasOwn(previousGame, "shipsBuiltThisTurn") ||
    Object.hasOwn(nextGame, "shipsBuiltThisTurn") ||
    !previousGame.capabilities ||
    !nextGame.capabilities ||
    previousGame.players.length !== nextGame.players.length ||
    previousGame.diceRollTotals.length !== 11 ||
    nextGame.diceRollTotals.length !== 11
  ) {
    return { kind: "fallback" };
  }

  if (Object.hasOwn(nextGame, "tornadoRemoved") && nextGame.tornadoRemoved === false) {
    return { kind: "fallback" };
  }

  const delta: PublicGameDelta = {};
  if (!deepEqual(previousGame.bank, nextGame.bank)) {
    delta.bank = { ...nextGame.bank };
  }
  if (previousGame.activePlayerId !== nextGame.activePlayerId) {
    delta.activePlayerId = nextGame.activePlayerId;
  }
  if (previousGame.turnNumber !== nextGame.turnNumber) {
    delta.turnNumber = nextGame.turnNumber;
  }
  if (!deepEqual(previousGame.dice, nextGame.dice)) {
    delta.dice = nextGame.dice ? [nextGame.dice[0], nextGame.dice[1]] : null;
  }

  const changedDiceRolls: [number, number][] = [];
  for (let index = 0; index < nextGame.diceRollTotals.length; index++) {
    const nextCount = nextGame.diceRollTotals[index]!;
    if (previousGame.diceRollTotals[index] !== nextCount) {
      changedDiceRolls.push([index, nextCount]);
    }
  }
  if (changedDiceRolls.length > 0) {
    delta.diceRollDelta = changedDiceRolls;
  }

  const previousTornadoRemoved = previousGame.tornadoRemoved === true;
  const nextTornadoRemoved = nextGame.tornadoRemoved === true;
  if (previousTornadoRemoved !== nextTornadoRemoved) {
    delta.tornadoRemoved = nextTornadoRemoved;
  }
  if (Object.hasOwn(nextGame, "tornadoTileId") && previousGame.tornadoTileId !== nextGame.tornadoTileId) {
    delta.tornadoTileId = nextGame.tornadoTileId ?? null;
  }
  if (previousGame.shipMoved !== nextGame.shipMoved) {
    delta.shipMoved = nextGame.shipMoved;
  }
  if (!deepEqual(previousGame.awards, nextGame.awards)) {
    delta.awards = { ...nextGame.awards };
  }
  if (previousGame.winnerId !== nextGame.winnerId) {
    delta.winnerId = nextGame.winnerId;
  }
  if (!deepEqual(previousGame.trade, nextGame.trade)) {
    delta.trade = structuredClone(nextGame.trade);
  }
  if (Object.hasOwn(nextGame, "lastEruption") && !deepEqual(previousGame.lastEruption, nextGame.lastEruption)) {
    delta.lastEruption = structuredClone(nextGame.lastEruption ?? null);
  }

  const addedLog = computeAddedLog(previousGame.log, nextGame.log, previousFullLog, nextFullLog);
  if (addedLog === null) return { kind: "fallback" };
  if (addedLog.length > 0) {
    delta.addedLog = addedLog;
  }

  if (previousGame.developmentPlayed !== nextGame.developmentPlayed) {
    delta.developmentPlayed = nextGame.developmentPlayed;
  }

  const playerDeltas: Record<string, PublicPlayerDelta> = {};
  for (let index = 0; index < nextGame.players.length; index++) {
    const previousPlayer = previousGame.players[index]!;
    const nextPlayer = nextGame.players[index]!;
    if (previousPlayer.id !== nextPlayer.id) return { kind: "fallback" };
    const playerResult = buildPublicPlayerDelta(previousPlayer, nextPlayer);
    if (playerResult.kind === "fallback") return { kind: "fallback" };
    if (playerResult.kind === "changed") {
      playerDeltas[nextPlayer.id] = playerResult.delta;
    }
  }
  if (Object.keys(playerDeltas).length > 0) {
    delta.players = playerDeltas;
  }

  if (!deepEqual(previousGame.phase, nextGame.phase)) {
    delta.phase = structuredClone(nextGame.phase);
  }
  if (previousGame.canCancelKnight !== nextGame.canCancelKnight) {
    delta.canCancelKnight = nextGame.canCancelKnight;
  }
  if (previousGame.canCancelVolcanoGold !== nextGame.canCancelVolcanoGold) {
    delta.canCancelVolcanoGold = nextGame.canCancelVolcanoGold;
  }
  if (previousGame.developmentRemaining !== nextGame.developmentRemaining) {
    delta.developmentRemaining = nextGame.developmentRemaining;
  }
  if (!deepEqual(previousGame.capabilities, nextGame.capabilities)) {
    delta.capabilities = structuredClone(nextGame.capabilities);
  }

  return Object.keys(delta).length === 0 ? { kind: "unchanged" } : { kind: "changed", delta };
}

function hasHostOnlySnapshotFields(snapshot: RoomSnapshot): boolean {
  return (
    Object.hasOwn(snapshot, "boardTargets") ||
    Object.hasOwn(snapshot, "previewBoard") ||
    Object.hasOwn(snapshot, "pendingPlayers") ||
    Object.hasOwn(snapshot, "profiles")
  );
}

export function buildRoomSnapshotDelta(
  previousSnapshot: RoomSnapshot,
  nextSnapshot: RoomSnapshot,
  previousFullLog?: readonly GameMessage[],
  nextFullLog?: readonly GameMessage[],
): RoomSnapshotDelta | null {
  if (
    previousSnapshot.game === null ||
    nextSnapshot.game === null ||
    previousSnapshot.game.gameId !== nextSnapshot.game.gameId ||
    previousSnapshot.playerId !== nextSnapshot.playerId ||
    previousSnapshot.variant !== nextSnapshot.variant ||
    nextSnapshot.version <= previousSnapshot.version ||
    hasHostOnlySnapshotFields(previousSnapshot) ||
    hasHostOnlySnapshotFields(nextSnapshot)
  ) {
    return null;
  }

  const delta: RoomSnapshotDelta = {
    baseVersion: previousSnapshot.version,
    version: nextSnapshot.version,
  };

  if (previousSnapshot.victoryPointsToWin !== nextSnapshot.victoryPointsToWin) {
    delta.victoryPointsToWin = nextSnapshot.victoryPointsToWin;
  }
  if (previousSnapshot.boardThemeId !== nextSnapshot.boardThemeId) {
    delta.boardThemeId = nextSnapshot.boardThemeId ?? null;
  }
  if (!deepEqual(previousSnapshot.customMapConfig, nextSnapshot.customMapConfig)) {
    delta.customMapConfig = nextSnapshot.customMapConfig ? structuredClone(nextSnapshot.customMapConfig) : null;
  }
  if (previousSnapshot.mapSeed !== nextSnapshot.mapSeed) {
    delta.mapSeed = nextSnapshot.mapSeed ?? null;
  }
  if (!deepEqual(previousSnapshot.players, nextSnapshot.players)) {
    delta.players = structuredClone(nextSnapshot.players);
  }
  if (!deepEqual(previousSnapshot.privatePlayer, nextSnapshot.privatePlayer)) {
    delta.privatePlayer = structuredClone(nextSnapshot.privatePlayer);
  }

  const addedThefts = computeAddedEvents(previousSnapshot.privateThefts, nextSnapshot.privateThefts);
  if (addedThefts === null) return null;
  if (addedThefts.length > 0) {
    delta.addedThefts = addedThefts;
  }

  const addedMonopolies = computeAddedEvents(previousSnapshot.privateMonopolies, nextSnapshot.privateMonopolies);
  if (addedMonopolies === null) return null;
  if (addedMonopolies.length > 0) {
    delta.addedMonopolies = addedMonopolies;
  }

  if (previousSnapshot.privateScore !== nextSnapshot.privateScore) {
    delta.privateScore = nextSnapshot.privateScore;
  }
  if (previousSnapshot.buildMode !== nextSnapshot.buildMode) {
    delta.buildMode = nextSnapshot.buildMode;
  }

  const gameDeltaResult = buildPublicGameDelta(
    previousSnapshot.game,
    nextSnapshot.game,
    previousFullLog,
    nextFullLog,
  );
  if (gameDeltaResult.kind === "fallback") return null;
  if (gameDeltaResult.kind === "changed") {
    delta.game = gameDeltaResult.delta;
  }

  return delta;
}

export function isEmptyRoomSnapshotDelta(delta: RoomSnapshotDelta): boolean {
  return Object.keys(delta).every(key => key === "baseVersion" || key === "version");
}

function appendBoundedEvents<EventType extends { id: number }>(
  previousEvents: readonly EventType[],
  addedEvents: readonly EventType[],
): EventType[] | null {
  let previousIdentifier = previousEvents.at(-1)?.id ?? 0;
  for (const event of addedEvents) {
    if (event.id <= previousIdentifier) return null;
    previousIdentifier = event.id;
  }
  return [...previousEvents, ...(structuredClone(addedEvents) as EventType[])].slice(-PRIVATE_EVENT_LIMIT);
}

export function applyRoomSnapshotDelta(
  previousSnapshot: RoomSnapshot,
  delta: RoomSnapshotDelta,
): RoomSnapshot | null {
  if (
    previousSnapshot.version !== delta.baseVersion ||
    delta.version <= delta.baseVersion ||
    previousSnapshot.game === null
  ) {
    return null;
  }

  const nextSnapshot: RoomSnapshot = {
    ...previousSnapshot,
    version: delta.version,
  };

  if (Object.hasOwn(delta, "variant") && delta.variant !== undefined) {
    nextSnapshot.variant = delta.variant;
  }
  if (Object.hasOwn(delta, "victoryPointsToWin") && delta.victoryPointsToWin !== undefined) {
    nextSnapshot.victoryPointsToWin = delta.victoryPointsToWin;
  }
  if (Object.hasOwn(delta, "boardThemeId")) {
    if (delta.boardThemeId === null) {
      delete nextSnapshot.boardThemeId;
    } else if (delta.boardThemeId !== undefined) {
      nextSnapshot.boardThemeId = delta.boardThemeId;
    }
  }
  if (Object.hasOwn(delta, "customMapConfig")) {
    if (delta.customMapConfig === null) {
      delete nextSnapshot.customMapConfig;
    } else if (delta.customMapConfig !== undefined) {
      nextSnapshot.customMapConfig = structuredClone(delta.customMapConfig);
    }
  }
  if (Object.hasOwn(delta, "mapSeed")) {
    if (delta.mapSeed === null) {
      delete nextSnapshot.mapSeed;
    } else if (delta.mapSeed !== undefined) {
      nextSnapshot.mapSeed = delta.mapSeed;
    }
  }
  if (Object.hasOwn(delta, "players") && delta.players !== undefined) {
    nextSnapshot.players = structuredClone(delta.players);
  }
  if (Object.hasOwn(delta, "playerId") && delta.playerId !== undefined) {
    nextSnapshot.playerId = delta.playerId;
  }
  if (Object.hasOwn(delta, "privatePlayer") && delta.privatePlayer !== undefined) {
    nextSnapshot.privatePlayer = structuredClone(delta.privatePlayer);
  }
  if (delta.addedThefts !== undefined && delta.addedThefts.length > 0) {
    const nextThefts = appendBoundedEvents(previousSnapshot.privateThefts, delta.addedThefts);
    if (nextThefts === null) return null;
    nextSnapshot.privateThefts = nextThefts;
  }
  if (delta.addedMonopolies !== undefined && delta.addedMonopolies.length > 0) {
    const nextMonopolies = appendBoundedEvents(previousSnapshot.privateMonopolies, delta.addedMonopolies);
    if (nextMonopolies === null) return null;
    nextSnapshot.privateMonopolies = nextMonopolies;
  }
  if (Object.hasOwn(delta, "privateScore") && delta.privateScore !== undefined) {
    nextSnapshot.privateScore = delta.privateScore;
  }
  if (Object.hasOwn(delta, "buildMode") && delta.buildMode !== undefined) {
    nextSnapshot.buildMode = delta.buildMode;
  }

  if (delta.game !== undefined) {
    const gameDelta = delta.game;
    const nextGame: PublicGame = { ...previousSnapshot.game };

    if (Object.hasOwn(gameDelta, "bank") && gameDelta.bank !== undefined) {
      nextGame.bank = { ...gameDelta.bank };
    }
    if (Object.hasOwn(gameDelta, "activePlayerId") && gameDelta.activePlayerId !== undefined) {
      nextGame.activePlayerId = gameDelta.activePlayerId;
    }
    if (Object.hasOwn(gameDelta, "turnNumber") && gameDelta.turnNumber !== undefined) {
      nextGame.turnNumber = gameDelta.turnNumber;
    }
    if (Object.hasOwn(gameDelta, "dice") && gameDelta.dice !== undefined) {
      nextGame.dice = gameDelta.dice ? [gameDelta.dice[0], gameDelta.dice[1]] : null;
    }
    if (gameDelta.diceRollDelta !== undefined && gameDelta.diceRollDelta.length > 0) {
      const nextDiceRollTotals = [...previousSnapshot.game.diceRollTotals];
      for (const [index, count] of gameDelta.diceRollDelta) {
        if (index < 0 || index >= nextDiceRollTotals.length) return null;
        nextDiceRollTotals[index] = count;
      }
      nextGame.diceRollTotals = nextDiceRollTotals;
    }
    if (Object.hasOwn(gameDelta, "tornadoRemoved") && gameDelta.tornadoRemoved !== undefined) {
      if (gameDelta.tornadoRemoved) {
        nextGame.tornadoRemoved = true;
      } else {
        delete nextGame.tornadoRemoved;
      }
    }
    if (Object.hasOwn(gameDelta, "tornadoTileId") && gameDelta.tornadoTileId !== undefined) {
      nextGame.tornadoTileId = gameDelta.tornadoTileId;
    }
    if (Object.hasOwn(gameDelta, "shipMoved") && gameDelta.shipMoved !== undefined) {
      nextGame.shipMoved = gameDelta.shipMoved;
    }
    if (Object.hasOwn(gameDelta, "awards") && gameDelta.awards !== undefined) {
      nextGame.awards = { ...gameDelta.awards };
    }
    if (Object.hasOwn(gameDelta, "winnerId") && gameDelta.winnerId !== undefined) {
      nextGame.winnerId = gameDelta.winnerId;
    }
    if (Object.hasOwn(gameDelta, "trade") && gameDelta.trade !== undefined) {
      nextGame.trade = structuredClone(gameDelta.trade);
    }
    if (Object.hasOwn(gameDelta, "lastEruption") && gameDelta.lastEruption !== undefined) {
      nextGame.lastEruption = structuredClone(gameDelta.lastEruption);
    }
    if (gameDelta.addedLog !== undefined && gameDelta.addedLog.length > 0) {
      nextGame.log = [...previousSnapshot.game.log, ...structuredClone(gameDelta.addedLog)].slice(-PHONE_LOG_LIMIT);
    }
    if (Object.hasOwn(gameDelta, "developmentPlayed") && gameDelta.developmentPlayed !== undefined) {
      nextGame.developmentPlayed = gameDelta.developmentPlayed;
    }
    if (gameDelta.players !== undefined) {
      const knownPlayerIds = new Set(previousSnapshot.game.players.map(player => player.id));
      for (const playerId of Object.keys(gameDelta.players)) {
        if (!knownPlayerIds.has(playerId)) return null;
      }
      nextGame.players = previousSnapshot.game.players.map(previousPlayer => {
        if (!Object.hasOwn(gameDelta.players!, previousPlayer.id)) {
          return previousPlayer;
        }
        const playerDelta = gameDelta.players![previousPlayer.id]!;
        const nextPlayer: PublicPlayer = { ...previousPlayer };
        if (Object.hasOwn(playerDelta, "name") && playerDelta.name !== undefined) nextPlayer.name = playerDelta.name;
        if (Object.hasOwn(playerDelta, "color") && playerDelta.color !== undefined) nextPlayer.color = playerDelta.color;
        if (Object.hasOwn(playerDelta, "control") && playerDelta.control !== undefined) nextPlayer.control = playerDelta.control;
        if (Object.hasOwn(playerDelta, "connected") && playerDelta.connected !== undefined) nextPlayer.connected = playerDelta.connected;
        if (Object.hasOwn(playerDelta, "resourceCount") && playerDelta.resourceCount !== undefined) nextPlayer.resourceCount = playerDelta.resourceCount;
        if (Object.hasOwn(playerDelta, "developmentCount") && playerDelta.developmentCount !== undefined) nextPlayer.developmentCount = playerDelta.developmentCount;
        if (Object.hasOwn(playerDelta, "knightsPlayed") && playerDelta.knightsPlayed !== undefined) nextPlayer.knightsPlayed = playerDelta.knightsPlayed;
        if (Object.hasOwn(playerDelta, "sabotagesPlayed") && playerDelta.sabotagesPlayed !== undefined) nextPlayer.sabotagesPlayed = playerDelta.sabotagesPlayed;
        if (Object.hasOwn(playerDelta, "blessed") && playerDelta.blessed !== undefined) {
          if (playerDelta.blessed) {
            nextPlayer.blessed = true;
          } else {
            delete nextPlayer.blessed;
          }
        }
        if (Object.hasOwn(playerDelta, "disasterLosses") && playerDelta.disasterLosses !== undefined) nextPlayer.disasterLosses = playerDelta.disasterLosses;
        if (Object.hasOwn(playerDelta, "longestRoad") && playerDelta.longestRoad !== undefined) nextPlayer.longestRoad = playerDelta.longestRoad;
        if (Object.hasOwn(playerDelta, "score") && playerDelta.score !== undefined) nextPlayer.score = playerDelta.score;
        if (Object.hasOwn(playerDelta, "islands") && playerDelta.islands !== undefined) nextPlayer.islands = playerDelta.islands;
        if (Object.hasOwn(playerDelta, "scoreBreakdown")) {
          if (playerDelta.scoreBreakdown === null) {
            delete nextPlayer.scoreBreakdown;
          } else if (playerDelta.scoreBreakdown !== undefined) {
            nextPlayer.scoreBreakdown = structuredClone(playerDelta.scoreBreakdown);
          }
        }
        return nextPlayer;
      });
    }
    if (Object.hasOwn(gameDelta, "phase") && gameDelta.phase !== undefined) {
      nextGame.phase = structuredClone(gameDelta.phase);
    }
    if (Object.hasOwn(gameDelta, "canCancelKnight") && gameDelta.canCancelKnight !== undefined) {
      nextGame.canCancelKnight = gameDelta.canCancelKnight;
    }
    if (Object.hasOwn(gameDelta, "canCancelVolcanoGold") && gameDelta.canCancelVolcanoGold !== undefined) {
      nextGame.canCancelVolcanoGold = gameDelta.canCancelVolcanoGold;
    }
    if (Object.hasOwn(gameDelta, "developmentRemaining") && gameDelta.developmentRemaining !== undefined) {
      nextGame.developmentRemaining = gameDelta.developmentRemaining;
    }
    if (Object.hasOwn(gameDelta, "capabilities") && gameDelta.capabilities !== undefined) {
      nextGame.capabilities = structuredClone(gameDelta.capabilities);
    }

    nextSnapshot.game = nextGame;
  }

  return nextSnapshot;
}
