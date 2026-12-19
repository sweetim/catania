import { describe, expect, test } from "bun:test";
import { HostRoom } from "../../src/multiplayer/state";
import { computeSharedRollProduction, detectPlayerSabotages, detectSharedPublicEvents } from "../../src/multiplayer/presentation";
import { DEFAULT_CUSTOM_MAP_CONFIG } from "../../src/game/types";

function startedRoom(variant: "original" | "seafarers" = "original") {
  const room = new HostRoom("presentation-secret");
  room.setVariant(variant);
  room.useMapSeed("ABCDEFGH");
  for (const [index, name] of ["Ada", "Grace", "Linus"].entries()) {
    room.join(`connection-${index + 1}`, { type: "join", name, secret: "presentation-secret" });
    room.admit(`connection-${index + 1}`);
  }
  room.start();
  return room;
}

describe("shared board roll production", () => {
  test("reports producing tiles and excludes tiles blocked by robber or bank shortages", () => {
    const room = startedRoom();
    const game = room.game!;
    const targetTile = game.board.tiles.find(tile => tile.terrain === "wood" && tile.number !== null && tile.id !== game.robberTileId && tile.id !== game.tornadoTileId)!;
    const secondTile = game.board.tiles.find(tile =>
      tile.id !== targetTile.id &&
      tile.terrain !== "desert" &&
      tile.number !== null &&
      tile.id !== game.robberTileId &&
      tile.vertexIds.every(vertexId => !targetTile.vertexIds.includes(vertexId)),
    )!;
    secondTile.terrain = "brick";
    secondTile.number = targetTile.number;
    // Clear any other tile with the same number so only targetTile and secondTile match the roll.
    for (const tile of game.board.tiles) {
      if (tile.id !== targetTile.id && tile.id !== secondTile.id && tile.number === targetTile.number) {
        tile.number = tile.number === 12 ? 2 : 12;
      }
    }
    const firstVertex = game.board.vertices.find(vertex => vertex.id === targetTile.vertexIds[0])!;
    const secondVertex = game.board.vertices.find(vertex => vertex.id === secondTile.vertexIds[0])!;
    firstVertex.building = { playerId: "player-1", kind: "city" };
    secondVertex.building = { playerId: "player-2", kind: "settlement" };

    const previous = room.snapshot().game!;
    game.dice = [Math.min(6, targetTile.number! - 1), targetTile.number! - Math.min(6, targetTile.number! - 1)];
    // Wood paid 2 from bank, brick suffered a total bank shortage (0 paid despite 1 demanded).
    game.bank.wood -= 2;
    const next = room.snapshot().game!;

    const result = computeSharedRollProduction(previous, next);
    expect(result.producingTileIds).toContain(targetTile.id);
    expect(result.producingTileIds).not.toContain(secondTile.id);
    expect(result.shortages).toEqual(["brick"]);
  });

  test("returns empty production on a rolled seven", () => {
    const room = startedRoom();
    const previous = room.snapshot().game!;
    room.game!.dice = [3, 4];
    const next = room.snapshot().game!;
    expect(computeSharedRollProduction(previous, next)).toEqual({ producingTileIds: [], shortages: [] });
  });
});

describe("shared board public event detection", () => {
  test("detects award claims, steals, island bonuses, development plays, robberies, and sabotage", () => {
    const room = startedRoom("seafarers");
    const game = room.game!;
    let nextId = 1;
    const allocateId = () => nextId++;

    const previous = room.snapshot().game!;
    game.awards.longestRoad = "player-1";
    game.awards.largestArmy = "player-2";
    game.log.push(
      { key: "{player} plays {kind}.", parameters: { player: "Ada", kind: "monopoly" } },
      { key: "{player} steals one resource card from {victim}.", parameters: { player: "Ada", victim: "Grace" } },
      { key: "{player} reduces {victim}'s city to a settlement.", parameters: { player: "Ada", victim: "Linus" } },
    );
    const next = room.snapshot().game!;
    const events = detectSharedPublicEvents(previous, next, allocateId);

    expect(events).toEqual([
      expect.objectContaining({ kind: "award", award: "longest-road", playerName: "Ada" }),
      expect.objectContaining({ kind: "award", award: "largest-army", playerName: "Grace" }),
      expect.objectContaining({ kind: "development", cardKind: "monopoly", playerName: "Ada" }),
      expect.objectContaining({ kind: "robbery", thiefName: "Ada", victimName: "Grace", emptyHand: false }),
      expect.objectContaining({ kind: "sabotage", pieceKind: "city", actorName: "Ada", victimName: "Linus" }),
    ]);
    expect(events[0] && "previousHolderName" in events[0]).toBe(false);
    expect(events[1] && "previousHolderName" in events[1]).toBe(false);

    const beforeSteal = room.snapshot().game!;
    game.awards.longestRoad = "player-2";
    game.awards.masterSaboteur = "player-1";
    const afterSteal = room.snapshot().game!;
    expect(detectSharedPublicEvents(beforeSteal, afterSteal, allocateId)).toEqual([
      expect.objectContaining({ kind: "award", award: "longest-road", playerName: "Grace", previousHolderName: "Ada" }),
      expect.objectContaining({ kind: "award", award: "master-saboteur", playerName: "Ada" }),
    ]);

    const beforeSabotageSteal = room.snapshot().game!;
    game.awards.masterSaboteur = "player-2";
    const afterSabotageSteal = room.snapshot().game!;
    expect(detectSharedPublicEvents(beforeSabotageSteal, afterSabotageSteal, allocateId)).toEqual([
      expect.objectContaining({ kind: "award", award: "master-saboteur", playerName: "Grace", previousHolderName: "Ada" }),
    ]);
  });
});

describe("shared board roll production with the tornado", () => {
  test("excludes a hex blocked by the tornado", () => {
    const room = new HostRoom("presentation-secret");
    room.setVariant("custom-world");
    room.setCustomMapConfig({ ...DEFAULT_CUSTOM_MAP_CONFIG, tornado: true });
    for (const [index, name] of ["Ada", "Grace", "Linus"].entries()) {
      room.join(`connection-${index + 1}`, { type: "join", name, secret: "presentation-secret" });
      room.admit(`connection-${index + 1}`);
    }
    room.start();
    const game = room.game!;
    const targetTile = game.board.tiles.find(tile => tile.terrain === "wood" && tile.number !== null && tile.id !== game.robberTileId && tile.id !== game.tornadoTileId)!;
    for (const tile of game.board.tiles) {
      if (tile.id !== targetTile.id && tile.number === targetTile.number) tile.number = tile.number === 12 ? 2 : 12;
    }
    game.board.vertices.find(vertex => vertex.id === targetTile.vertexIds[0])!.building = { playerId: "player-1", kind: "city" };
    const previous = room.snapshot().game!;
    game.dice = [Math.min(6, targetTile.number! - 1), targetTile.number! - Math.min(6, targetTile.number! - 1)];
    game.bank.wood -= 2;
    expect(computeSharedRollProduction(previous, room.snapshot().game!).producingTileIds).toEqual([targetTile.id]);
    game.tornadoTileId = targetTile.id;
    expect(computeSharedRollProduction(previous, room.snapshot().game!).producingTileIds).not.toContain(targetTile.id);
    expect(room.snapshot().game!.tornadoTileId).toBe(targetTile.id);
    expect(room.snapshot().game!.tornadoEnabled).toBe(true);
  });
});

describe("private sabotage victim detection", () => {
  test("detects opponent sabotage of roads, ships, settlements, and cities while ignoring volcano and non-sabotage losses", () => {
    const room = startedRoom("seafarers");
    const game = room.game!;
    let nextId = 1;
    const allocateId = () => nextId++;

    game.activePlayerId = "player-1";
    const previous = room.snapshot().game!;
    game.log.push(
      { key: "{player} destroys {victim}'s settlement.", parameters: { player: "Ada", victim: "Grace" } },
      { key: "{player} reduces {victim}'s city to a settlement.", parameters: { player: "Ada", victim: "Grace" } },
      { key: "{player} destroys {victim}'s road.", parameters: { player: "Ada", victim: "Grace" } },
      { key: "{player} destroys {victim}'s ship.", parameters: { player: "Ada", victim: "Grace" } },
      // Self-targeted or another player's victim entries must be ignored.
      { key: "{player} destroys {victim}'s road.", parameters: { player: "Grace", victim: "Grace" } },
      { key: "{player} destroys {victim}'s settlement.", parameters: { player: "Ada", victim: "Linus" } },
    );
    const next = room.snapshot().game!;

    const sabotages = detectPlayerSabotages(previous, next, "player-2", allocateId);
    expect(sabotages.map(item => ({ saboteurId: item.saboteurId, kind: item.kind }))).toEqual([
      { saboteurId: "player-1", kind: "settlement" },
      { saboteurId: "player-1", kind: "city" },
      { saboteurId: "player-1", kind: "road" },
      { saboteurId: "player-1", kind: "ship" },
    ]);

    // Volcano damage on another player's turn must never be attributed as sabotage.
    const beforeVolcano = room.snapshot().game!;
    const roadEdge = game.board.edges[0]!;
    const settlementVertex = game.board.vertices[0]!;
    const cityVertex = game.board.vertices[1]!;
    roadEdge.playerId = "player-2";
    roadEdge.kind = "road";
    settlementVertex.building = { playerId: "player-2", kind: "settlement" };
    cityVertex.building = { playerId: "player-2", kind: "city" };
    const preEruption = room.snapshot().game!;
    roadEdge.playerId = null;
    delete roadEdge.kind;
    settlementVertex.building = null;
    cityVertex.building = { playerId: "player-2", kind: "settlement" };
    game.log.push(
      { key: "Volcano eruption reduces {victim}'s city to a settlement.", parameters: { victim: "Grace" } },
      { key: "Volcano eruption destroys {victim}'s settlement.", parameters: { victim: "Grace" } },
      { key: "Volcano eruption destroys {victim}'s road.", parameters: { victim: "Grace" } },
    );
    const afterVolcano = room.snapshot().game!;
    expect(detectPlayerSabotages(preEruption, afterVolcano, "player-2", allocateId)).toEqual([]);
    expect(beforeVolcano.gameId).toBe(afterVolcano.gameId);

    // Log ring-buffer wraparound at 100 entries still detects sabotage followed by another log entry.
    game.log = Array.from({ length: 100 }, (_, index) => ({
      key: "{player} begins a turn." as const,
      parameters: { player: `Turn ${index}` },
    }));
    const fullLogBefore = room.snapshot().game!;
    game.log.push(
      { key: "{player} destroys {victim}'s road.", parameters: { player: "Ada", victim: "Grace" } },
      { key: "{player} takes {award}.", parameters: { player: "Ada", award: "Master Saboteur" } },
    );
    game.log = game.log.slice(-100);
    const fullLogAfter = room.snapshot().game!;
    expect(detectPlayerSabotages(fullLogBefore, fullLogAfter, "player-2", allocateId)).toEqual([
      expect.objectContaining({ saboteurId: "player-1", victimId: "player-2", kind: "road" }),
    ]);

    // Disaster Survivor award claim/steal and disaster dev card plays appear in shared public events.
    game.awards.disasterSurvivor = "player-1";
    game.log.push(
      { key: "{player} plays {kind}.", parameters: { player: "Grace", kind: "blessing" } },
      { key: "{player} plays {kind}.", parameters: { player: "Ada", kind: "calm-storm" } },
      { key: "{player} plays {kind}.", parameters: { player: "Grace", kind: "gild-volcano" } },
    );
    const withDisasterBefore = room.snapshot().game!;
    game.awards.disasterSurvivor = "player-2";
    const withDisasterAfter = room.snapshot().game!;
    expect(detectSharedPublicEvents(fullLogAfter, withDisasterBefore, allocateId)).toEqual([
      expect.objectContaining({ kind: "award", award: "disaster-survivor", playerName: "Ada" }),
      expect.objectContaining({ kind: "development", cardKind: "blessing", playerName: "Grace" }),
      expect.objectContaining({ kind: "development", cardKind: "calm-storm", playerName: "Ada" }),
      expect.objectContaining({ kind: "development", cardKind: "gild-volcano", playerName: "Grace" }),
    ]);
    expect(detectSharedPublicEvents(withDisasterBefore, withDisasterAfter, allocateId)).toEqual([
      expect.objectContaining({ kind: "award", award: "disaster-survivor", playerName: "Grace", previousHolderName: "Ada" }),
    ]);
  });

  test("includes producing volcanoes and struck vertices in shared production and emits volcano toast events without sabotage false positives", () => {
    const room = new HostRoom("volcano-presentation-secret");
    room.setVariant("custom-world");
    room.setCustomMapConfig({ ...DEFAULT_CUSTOM_MAP_CONFIG, wood: 4, volcano: 2 });
    for (const [index, name] of ["Ada", "Grace", "Linus"].entries()) {
      room.join(`connection-${index + 1}`, { type: "join", name, secret: "volcano-presentation-secret" });
      room.admit(`connection-${index + 1}`);
    }
    room.start();
    const game = room.game!;
    const volcanoes = game.board.tiles.filter(tile => tile.terrain === "volcano");
    const [firstVolcano, secondVolcano] = volcanoes as [typeof volcanoes[number], typeof volcanoes[number]];
    for (const tile of game.board.tiles) tile.number = null;
    for (const vertex of game.board.vertices) vertex.building = null;
    firstVolcano.number = 6;
    secondVolcano.number = 6;
    const struckCorner = firstVolcano.vertexIds[0]!;
    const survivorCorner = firstVolcano.vertexIds[2]!;
    const secondCorner = secondVolcano.vertexIds.find(id => !firstVolcano.vertexIds.includes(id))!;
    game.board.vertices.find(vertex => vertex.id === struckCorner)!.building = { playerId: "player-1", kind: "city" };
    game.board.vertices.find(vertex => vertex.id === survivorCorner)!.building = { playerId: "player-2", kind: "settlement" };
    game.board.vertices.find(vertex => vertex.id === secondCorner)!.building = { playerId: "player-3", kind: "city" };

    let nextId = 1;
    const allocateId = () => nextId++;
    const previous = room.snapshot().game!;
    game.dice = [3, 3];
    game.board.vertices.find(vertex => vertex.id === struckCorner)!.building = { playerId: "player-1", kind: "settlement" };
    game.lastEruption = {
      id: 1,
      tileId: firstVolcano.id,
      turnNumber: 3,
      strikes: [{ vertexId: struckCorner, affectedPlayerId: "player-1", effect: "downgraded" }],
      destroyedRoads: [],
    };
    const next = room.snapshot().game!;

    expect(computeSharedRollProduction(previous, next)).toEqual({
      producingTileIds: expect.arrayContaining([firstVolcano.id, secondVolcano.id]),
      shortages: [],
      eruptedTileId: firstVolcano.id,
      eruptedStruckVertexIds: [struckCorner],
    });
    expect(detectSharedPublicEvents(previous, next, allocateId)).toEqual([
      { id: 1, kind: "volcano", affectedNames: ["Ada"] },
    ]);
    expect(detectPlayerSabotages(previous, next, "player-1", allocateId)).toEqual([]);

    // Harmless eruption emits volcano toast with empty affectedNames.
    const beforeHarmless = room.snapshot().game!;
    game.lastEruption = {
      id: 2,
      tileId: secondVolcano.id,
      turnNumber: 4,
      strikes: [{ vertexId: secondVolcano.vertexIds[4]!, affectedPlayerId: null, effect: "none" }],
      destroyedRoads: [],
    };
    const afterHarmless = room.snapshot().game!;
    expect(detectSharedPublicEvents(beforeHarmless, afterHarmless, allocateId)).toEqual([
      { id: 2, kind: "volcano", affectedNames: [] },
    ]);
  });
});
