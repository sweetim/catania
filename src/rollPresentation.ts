import { emptyResources, RESOURCES } from "./game/engine";
import { getBoardIndex, isResource } from "./game/board";
import type { GameState, Resource, Resources } from "./game/types";

export type VolcanoStrikeOutcome = "struck" | "spared" | "blessed";

export type RollOutcome = {
  id: string;
  playerName: string;
  dice: [number, number];
  gains: Record<string, Resources>;
  producingTileIds: string[];
  blockedTileIds: string[];
  tornadoBlockedTileIds?: string[];
  shortages: Resource[];
  totalReceived: number;
  pendingGold?: number;
  pendingGoldByPlayer?: Record<string, number>;
  volcanoStrikeOutcomeByPlayer?: Record<string, VolcanoStrikeOutcome>;
  eruptedTileId?: string;
  eruptedStruckVertexIds?: string[];
};

export function getRollOutcome(previous: GameState, next: GameState): RollOutcome {
  const gains: Record<string, Resources> = {};
  const paid = emptyResources();
  let totalReceived = 0;
  for (const player of next.players) {
    const previousPlayer = previous.players.find(previousPlayer => previousPlayer.id === player.id)!;
    const received = emptyResources();
    for (const resource of RESOURCES) {
      received[resource] = player.resources[resource] - previousPlayer.resources[resource];
      paid[resource] += received[resource];
      totalReceived += received[resource];
    }
    gains[player.id] = received;
  }

  const dice: [number, number] = [...next.dice!];
  const rolledNumber = dice[0] + dice[1];
  const demand = emptyResources();
  const producingTileIds: string[] = [];
  const blockedTileIds: string[] = [];
  const tornadoBlockedTileIds: string[] = [];
  const newEruption = next.lastEruption && next.lastEruption.id !== previous.lastEruption?.id
    ? next.lastEruption
    : null;
  const eruptedStruckVertexIds = newEruption ? newEruption.strikes.map(strike => strike.vertexId) : [];
  const eruptedStruckSet = new Set(eruptedStruckVertexIds);
  const volcanoStrikeOutcomeByPlayer: Record<string, VolcanoStrikeOutcome> = {};
  if (newEruption) {
    for (const strike of newEruption.strikes) {
      if (!strike.affectedPlayerId || strike.effect === "none") continue;
      const outcome: VolcanoStrikeOutcome = strike.effect === "destroyed" || strike.effect === "downgraded"
        ? "struck"
        : next.players.find(player => player.id === strike.affectedPlayerId)?.blessed
          ? "blessed"
          : "spared";
      if (outcome === "struck" || !volcanoStrikeOutcomeByPlayer[strike.affectedPlayerId]) {
        volcanoStrikeOutcomeByPlayer[strike.affectedPlayerId] = outcome;
      }
    }
  }
  const { verticesById } = getBoardIndex(next.board);
  if (rolledNumber !== 7) {
    for (const tile of next.board.tiles) {
      if (tile.number !== rolledNumber || (!isResource(tile.terrain) && tile.terrain !== "gold" && tile.terrain !== "volcano")) continue;
      if (tile.id === next.robberTileId || tile.id === next.tornadoTileId) {
        (tile.id === next.robberTileId ? blockedTileIds : tornadoBlockedTileIds).push(tile.id);
        continue;
      }
      let produced = false;
      for (const vertexId of tile.vertexIds) {
        if (tile.terrain === "volcano" && newEruption?.tileId === tile.id && eruptedStruckSet.has(vertexId)) continue;
        const building = verticesById.get(vertexId)?.building;
        if (!building) continue;
        if (isResource(tile.terrain)) {
          demand[tile.terrain] += building.kind === "city" ? 2 : 1;
          if (gains[building.playerId]![tile.terrain] > 0) produced = true;
        } else {
          produced = true;
        }
      }
      if (produced) producingTileIds.push(tile.id);
    }
  }

  return {
    id: `${next.turnNumber}-${next.activePlayerId}`,
    playerName: next.players.find(player => player.id === next.activePlayerId)!.name,
    dice, gains, producingTileIds, blockedTileIds,
    ...(tornadoBlockedTileIds.length ? { tornadoBlockedTileIds } : {}),
    shortages: RESOURCES.filter(resource => demand[resource] > paid[resource]),
    totalReceived,
    ...(next.phase.type === "gold"
      ? {
        pendingGold: Object.values(next.phase.required).reduce((total, count) => total + count, 0),
        pendingGoldByPlayer: { ...next.phase.required },
      }
      : {}),
    ...(Object.keys(volcanoStrikeOutcomeByPlayer).length > 0 ? { volcanoStrikeOutcomeByPlayer } : {}),
    ...(newEruption && eruptedStruckVertexIds.length > 0
      ? { eruptedTileId: newEruption.tileId, eruptedStruckVertexIds }
      : {}),
  };
}
