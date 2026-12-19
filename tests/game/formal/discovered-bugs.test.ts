import { describe, expect, test } from "bun:test";
import { createBoard, getBoardIndex, portAnchor, seededRandom } from "../../../src/game/board";
import { applyAction, createGame, legalRoadEdges } from "../../../src/game/engine";
import { decodeServerWireMessage, encodeWireMessage, parseServerMessage, validatePhoneSnapshot } from "../../../src/multiplayer/protocol";
import { HostRoom } from "../../../src/multiplayer/state";
import type { GameState } from "../../../src/game/types";

type PrivateHostRoom = {
  game: GameState;
  version: number;
};

describe("formal verification discovered bugs (regression suite)", () => {
  test(
    "BUG-01: portAnchor returns finite coordinates for awaitingCoast ports on center edge-60 of 42-hex fog boards",
    () => {
      const board = createBoard(seededRandom("WBH5JGHW"), "mystery-world");
      for (const port of board.ports) {
        const anchor = portAnchor(board, port);
        expect(Number.isFinite(anchor.portX)).toBe(true);
        expect(Number.isFinite(anchor.portY)).toBe(true);
      }
    },
  );

  test(
    "BUG-02: HostRoom.command trade-scoped identity check matches identical Resources objects regardless of key order",
    () => {
      const room = new HostRoom("secret-key-order-123");
      room.useMapSeed("TRD2RD34");
      room.join("conn-1", { type: "join", secret: "secret-key-order-123", name: "Ada" });
      room.admit("conn-1");
      room.join("conn-2", { type: "join", secret: "secret-key-order-123", name: "Grace" });
      room.admit("conn-2");
      room.join("conn-3", { type: "join", secret: "secret-key-order-123", name: "Lin" });
      room.admit("conn-3");
      room.start();

      const internal = room as unknown as PrivateHostRoom;
      internal.game.phase = { type: "actions" };
      internal.game.turnNumber = 2;
      internal.game.players.find(player => player.id === "player-1")!.resources = { wood: 2, brick: 0, wool: 0, grain: 0, ore: 0 };
      internal.game.players.find(player => player.id === "player-2")!.resources = { wood: 0, brick: 2, wool: 0, grain: 0, ore: 0 };
      internal.game.bank = { wood: 17, brick: 17, wool: 19, grain: 19, ore: 19 };
      internal.game.activePlayerId = "player-1";
      internal.version++;

      const offerResult = room.command("conn-1", {
        type: "action",
        requestId: "req-offer",
        version: internal.version,
        action: {
          type: "offer-trade",
          give: { wood: 1, brick: 0, wool: 0, grain: 0, ore: 0 },
          receive: { wood: 0, brick: 1, wool: 0, grain: 0, ore: 0 },
        },
      });
      expect(offerResult.error).toBeNull();

      // Unrelated version bump triggers trade-scoped identity comparison in HostRoom.command.
      internal.version++;
      const mismatchedResult = room.command("conn-2", {
        type: "action",
        requestId: "req-respond-mismatch",
        version: internal.version - 1,
        action: { type: "respond-trade", accept: true },
        trade: {
          offeredBy: "player-1",
          give: { brick: 0, grain: 0, ore: 0, wood: 2, wool: 0 },
          receive: { brick: 1, grain: 0, ore: 0, wood: 0, wool: 0 },
        },
      });
      expect(mismatchedResult.error).not.toBeNull();

      const respondResult = room.command("conn-2", {
        type: "action",
        requestId: "req-respond",
        version: internal.version - 1,
        action: { type: "respond-trade", accept: true },
        trade: {
          offeredBy: "player-1",
          give: { brick: 0, grain: 0, ore: 0, wood: 1, wool: 0 },
          receive: { brick: 1, grain: 0, ore: 0, wood: 0, wool: 0 },
        },
      });
      expect(respondResult.error).toBeNull();

      // Unrelated version bump triggers partnerPrice comparison in complete-trade.
      internal.version++;
      const completeMismatch = room.command("conn-1", {
        type: "action",
        requestId: "req-complete-mismatch",
        version: internal.version - 1,
        action: { type: "complete-trade", playerId: "player-2" },
        trade: {
          offeredBy: "player-1",
          give: { brick: 0, grain: 0, ore: 0, wood: 1, wool: 0 },
          receive: { brick: 1, grain: 0, ore: 0, wood: 0, wool: 0 },
          partnerPrice: { brick: 0, grain: 0, ore: 0, wood: 2, wool: 0 },
        },
      });
      expect(completeMismatch.error).not.toBeNull();

      const completeResult = room.command("conn-1", {
        type: "action",
        requestId: "req-complete",
        version: internal.version - 1,
        action: { type: "complete-trade", playerId: "player-2" },
        trade: {
          offeredBy: "player-1",
          give: { brick: 0, grain: 0, ore: 0, wood: 1, wool: 0 },
          receive: { brick: 1, grain: 0, ore: 0, wood: 0, wool: 0 },
          partnerPrice: { brick: 0, grain: 0, ore: 0, wood: 1, wool: 0 },
        },
      });
      expect(completeResult.error).toBeNull();
    },
  );

  test(
    "BUG-03: place-road during road-building reveals adjacent fog before checking remaining legal edges",
    () => {
      const state = createGame(
        [
          { name: "Ada", color: "#b85d47", control: "human" },
          { name: "Grace", color: "#477c91", control: "human" },
          { name: "Lin", color: "#c1953d", control: "human" },
        ],
        seededRandom("RBFOG789"),
        undefined,
        "foggy-world",
      );
      const index = getBoardIndex(state.board);
      const activePlayerId = state.activePlayerId;
      const opponentPlayerId = state.players.find(player => player.id !== activePlayerId)!.id;
      const landTile = state.board.tiles.find(tile => tile.vertexIds.every(vertexId => index.verticesById.get(vertexId)!.tileIds.length === 3))!;
      const adjacentTileIds = new Set<string>();
      for (const vertexId of landTile.vertexIds) {
        for (const tileId of index.verticesById.get(vertexId)!.tileIds) {
          if (tileId !== landTile.id) adjacentTileIds.add(tileId);
        }
      }
      const adjacentTiles = [...adjacentTileIds].map(tileId => index.tilesById.get(tileId)!);
      const firstFogTile = adjacentTiles[0]!;
      const secondFogTile = adjacentTiles.find(tile => tile.id !== firstFogTile.id && tile.vertexIds.some(vertexId => firstFogTile.vertexIds.includes(vertexId)))!;

      for (const tile of state.board.tiles) {
        if (tile.id === landTile.id) {
          tile.terrain = "wood";
          tile.number = 6;
        } else if (tile.id === firstFogTile.id || tile.id === secondFogTile.id) {
          tile.terrain = "fog";
          tile.number = null;
        } else {
          tile.terrain = "sea";
          tile.number = null;
        }
      }
      state.board.fogDiscoveriesByTileId = {
        [firstFogTile.id]: { terrain: "wood", number: 8 },
        [secondFogTile.id]: { terrain: "sea", number: null },
      };

      const sharedVertices = landTile.vertexIds.filter(vertexId => firstFogTile.vertexIds.includes(vertexId));
      const farVertex = index.verticesById.get(sharedVertices.find(vertexId => secondFogTile.vertexIds.includes(vertexId))!)!;
      const nearVertex = index.verticesById.get(sharedVertices.find(vertexId => vertexId !== farVertex.id)!)!;
      const bridgeEdge = state.board.edges.find(edge => edge.vertexIds.includes(nearVertex.id) && edge.vertexIds.includes(farVertex.id))!;

      nearVertex.building = { playerId: activePlayerId, kind: "settlement" };
      for (const edge of state.board.edges) {
        if (edge.id !== bridgeEdge.id && edge.vertexIds.every(vertexId => landTile.vertexIds.includes(vertexId))) {
          edge.playerId = opponentPlayerId;
        }
      }
      let placedShips = 0;
      for (const edge of state.board.edges) {
        if (placedShips >= 15) break;
        if (
          edge.playerId === null &&
          edge.id !== bridgeEdge.id &&
          !landTile.vertexIds.some(vertexId => edge.vertexIds.includes(vertexId)) &&
          !firstFogTile.vertexIds.some(vertexId => edge.vertexIds.includes(vertexId)) &&
          !secondFogTile.vertexIds.some(vertexId => edge.vertexIds.includes(vertexId))
        ) {
          edge.playerId = activePlayerId;
          edge.kind = "ship";
          placedShips++;
        }
      }
      state.phase = { type: "road-building", remaining: 2, returnPhase: "actions" };
      state.turnNumber = 2;

      const after = applyAction(state, activePlayerId, { type: "place-road", edgeId: bridgeEdge.id });
      const revealedRoadOptions = legalRoadEdges(after, activePlayerId);
      expect(revealedRoadOptions.length).toBeGreaterThan(0);
      expect(after.phase).toEqual({ type: "road-building", remaining: 1, returnPhase: "actions" });

      // Revealing gold during road-building keeps remaining: 1 as resumePhase.
      state.board.fogDiscoveriesByTileId = {
        [firstFogTile.id]: { terrain: "gold", number: 8 },
        [secondFogTile.id]: { terrain: "sea", number: null },
      };
      const afterGoldReveal = applyAction(state, activePlayerId, { type: "place-road", edgeId: bridgeEdge.id });
      expect(afterGoldReveal.phase).toEqual({
        type: "gold",
        required: { [activePlayerId]: 1 },
        resumePhase: { type: "road-building", remaining: 1, returnPhase: "actions" },
        resumePlayerId: activePlayerId,
      });
      const resumed = applyAction(afterGoldReveal, activePlayerId, {
        type: "choose-gold",
        resources: { wood: 1, brick: 0, wool: 0, grain: 0, ore: 0 },
      });
      expect(resumed.phase).toEqual({ type: "road-building", remaining: 1, returnPhase: "actions" });
    },
  );

  test(
    "BUG-04: validatePhoneSnapshot, parseServerMessage, and decodeServerWireMessage reject null privatePlayer with non-empty privateMonopolies safely",
    () => {
      const room = new HostRoom("secret-bug04-12345");
      room.useMapSeed("B4G4T3ST");
      room.join("conn-1", { type: "join", secret: "secret-bug04-12345", name: "Ada" });
      room.admit("conn-1");
      room.join("conn-2", { type: "join", secret: "secret-bug04-12345", name: "Grace" });
      room.admit("conn-2");
      room.join("conn-3", { type: "join", secret: "secret-bug04-12345", name: "Lin" });
      room.admit("conn-3");
      room.start();

      const malformed = room.snapshot("conn-1");
      malformed.playerId = null;
      malformed.privatePlayer = null;
      malformed.privateScore = null;
      malformed.privateThefts = [];
      malformed.privateMonopolies = [{ id: 1, playerId: "player-1", resource: "wood", losses: { "player-2": 1 } }];

      expect(validatePhoneSnapshot(malformed)).toBe(false);
      expect(() => parseServerMessage({ type: "snapshot", snapshot: malformed })).toThrow("The host sent an invalid network message.");
      expect(() => decodeServerWireMessage(encodeWireMessage({ type: "snapshot", snapshot: malformed }))).toThrow("The host sent an invalid network message.");
    },
  );

  test(
    "empty-bank gold roll and mid-queue bank depletion skip straight to actions",
    () => {
      const state = createGame(
        [
          { name: "Ada", color: "#b85d47", control: "human" },
          { name: "Grace", color: "#477c91", control: "human" },
          { name: "Lin", color: "#c1953d", control: "human" },
        ],
        seededRandom("GLDEMPTY"),
        undefined,
        "seafarers",
      );
      const activePlayerId = state.activePlayerId;
      const otherPlayerId = state.players.find(player => player.id !== activePlayerId)!.id;
      const goldTile = state.board.tiles.find(tile => tile.terrain === "gold")!;
      for (const tile of state.board.tiles) tile.number = tile.id === goldTile.id ? 6 : null;
      state.board.vertices.find(vertex => vertex.id === goldTile.vertexIds[0])!.building = { playerId: activePlayerId, kind: "settlement" };
      state.phase = { type: "roll" };
      state.bank = { wood: 0, brick: 0, wool: 0, grain: 0, ore: 0 };

      const afterEmptyRoll = applyAction(state, activePlayerId, { type: "roll" }, () => 0.4);
      expect(afterEmptyRoll.phase).toEqual({ type: "actions" });

      // Multi-recipient gold phase exits immediately once the first recipient takes the final bank card.
      const multiGold = structuredClone(state);
      multiGold.phase = { type: "gold", required: { [activePlayerId]: 1, [otherPlayerId]: 1 } };
      multiGold.bank = { wood: 1, brick: 0, wool: 0, grain: 0, ore: 0 };
      const afterChoice = applyAction(multiGold, activePlayerId, {
        type: "choose-gold",
        resources: { wood: 1, brick: 0, wool: 0, grain: 0, ore: 0 },
      });
      expect(afterChoice.phase).toEqual({ type: "actions" });
    },
  );
});
