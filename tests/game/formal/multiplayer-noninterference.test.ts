import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { seededRandom } from "../../../src/game/board";
import { applyAction, createGame, RESOURCES } from "../../../src/game/engine";
import { HostRoom, publicGame } from "../../../src/multiplayer/state";
import type { DevelopmentKind, GameState, GameVariant, Resource } from "../../../src/game/types";
import { enumerateLegalActions } from "./helpers";

const VALID_SEED_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
function makeValidSeed(index: number): string {
  let value = index;
  let result = "";
  for (let position = 0; position < 8; position++) {
    result += VALID_SEED_ALPHABET[value % VALID_SEED_ALPHABET.length]!;
    value = Math.floor(value / VALID_SEED_ALPHABET.length);
  }
  return result;
}
type PrivateHostRoom = {
  game: GameState;
  gameId: string;
  seats: Array<{
    player: { id: string; name: string; color: string; control: "human" | "computer" };
    connectionId: string | null;
  }>;
};

function setupRoom(variant: GameVariant, seed: string, customFogTornado = false): {
  room: HostRoom;
  connections: string[];
} {
  const room = new HostRoom("secret-token-12345");
  room.setVariant(variant);
  if (variant === "custom-world" && customFogTornado) {
    room.setCustomMapConfig({
      wood: 5, brick: 4, wool: 5, grain: 5, ore: 4, gold: 2, volcano: 2, desert: 2, sea: 13,
      fog: true, sabotage: true, tornado: true, revealTornado: false,
    });
  }
  room.useMapSeed(seed);
  room.join("conn-1", { type: "join", secret: "secret-token-12345", name: "Ada" });
  room.admit("conn-1");
  room.join("conn-2", { type: "join", secret: "secret-token-12345", name: "Grace" });
  room.admit("conn-2");
  room.join("conn-3", { type: "join", secret: "secret-token-12345", name: "Lin" });
  room.admit("conn-3");
  room.start();
  return { room, connections: ["conn-1", "conn-2", "conn-3"] };
}

function advanceRoomToPlay(room: HostRoom, seed: string, maxSteps = 28): void {
  const random = seededRandom(seed);
  const internal = room as unknown as PrivateHostRoom;
  for (let step = 0; step < maxSteps; step++) {
    if (internal.game.phase.type === "finished" || internal.game.turnNumber >= 2) break;
    const candidates = enumerateLegalActions(internal.game, step);
    if (candidates.length === 0) break;
    const selected = candidates[step % candidates.length]!;
    internal.game = applyAction(internal.game, selected.playerId, selected.action, random);
  }
}

function mutateSecretsForObserver(state: GameState, observerPlayerId: string | null, salt: number): GameState {
  const mutated = structuredClone(state);
  const random = seededRandom(`SEC${salt.toString(36).toUpperCase().padStart(5, "0").slice(0, 5)}`);

  // 1. Reallocate every opponent's resources while preserving exact total resourceCount.
  for (const player of mutated.players) {
    if (player.id === observerPlayerId) continue;
    const total = RESOURCES.reduce((sum, resource) => sum + player.resources[resource], 0);
    if (total === 0) continue;
    const nextHand = { wood: 0, brick: 0, wool: 0, grain: 0, ore: 0 };
    for (let index = 0; index < total; index++) {
      const resource = RESOURCES[Math.floor(random() * RESOURCES.length)] as Resource;
      nextHand[resource]++;
    }
    player.resources = nextHand;
  }

  // 2. Replace every opponent's unplayed development card kinds while preserving developmentCount.
  // Note: during an unfinished game, victory-point cards are hidden from public score and publicGame.
  if (mutated.phase.type !== "finished") {
    const replacementKinds: DevelopmentKind[] = ["victory-point", "knight", "monopoly", "year-of-plenty", "road-building"];
    for (const player of mutated.players) {
      if (player.id === observerPlayerId) continue;
      player.developmentCards = player.developmentCards.map((card, index) => ({
        ...card,
        kind: replacementKinds[(index + salt) % replacementKinds.length]!,
      }));
    }
  }

  // 3. Reverse / mutate developmentDeck order while preserving length.
  mutated.developmentDeck = mutated.developmentDeck.map((_kind, index) =>
    (["knight", "victory-point", "monopoly", "year-of-plenty", "road-building"] as DevelopmentKind[])[(index + salt) % 5]!,
  );

  // 4. Mutate unrevealed fog discovery deck and map entries.
  if (mutated.board.fogDiscoveryDeck) {
    mutated.board.fogDiscoveryDeck = mutated.board.fogDiscoveryDeck.map((_entry, index) => ({
      terrain: (["wood", "brick", "gold", "sea", "desert"] as const)[(index + salt) % 5]!,
      number: index % 2 === 0 ? 6 : 8,
    }));
  }
  if (mutated.board.fogDiscoveriesByTileId) {
    const keys = Object.keys(mutated.board.fogDiscoveriesByTileId);
    for (let index = 0; index < keys.length; index++) {
      const tileId = keys[index]!;
      mutated.board.fogDiscoveriesByTileId[tileId] = {
        terrain: (["ore", "grain", "wool", "gold", "sea"] as const)[(index + salt) % 5]!,
        number: index % 2 === 0 ? 5 : 9,
      };
    }
  }

  // 5. Move hidden tornado between two unrevealed fog tiles when revealTornadoLocation is false.
  if (mutated.tornadoEnabled && !mutated.revealTornadoLocation && mutated.tornadoTileId) {
    const currentTile = mutated.board.tiles.find(tile => tile.id === mutated.tornadoTileId);
    if (currentTile?.terrain === "fog") {
      const otherFogTile = mutated.board.tiles.find(tile => tile.terrain === "fog" && tile.id !== currentTile.id);
      if (otherFogTile) {
        mutated.tornadoTileId = otherFogTile.id;
      }
    }
  }

  // 6. Adjust bank resources? Wait: bank IS public! Do NOT touch bank.
  return mutated;
}

describe("multiplayer non-interference (information flow security)", () => {
  test("publicGame and phone/host snapshots are invariant under secret mutations across variants", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<GameVariant>("original", "seafarers", "fog-islands", "foggy-world", "volcano-islands", "custom-world"),
        fc.integer({ min: 1, max: 500 }),
        (variant, salt) => {
          const seed = makeValidSeed(salt);
          const { room, connections } = setupRoom(variant, seed, true);
          advanceRoomToPlay(room, seed, 24);
          const internal = room as unknown as PrivateHostRoom;

          // Inject realistic secret state into every player and ensure non-empty hands & cards.
          internal.game.players.forEach((player, index) => {
            player.resources = { wood: 2 + index, brick: 1, wool: 1, grain: 0, ore: 1 };
            player.developmentCards = [
              { id: `development-${index * 2 + 1}`, kind: "knight", purchasedTurn: 0 },
              { id: `development-${index * 2 + 2}`, kind: "victory-point", purchasedTurn: 0 },
            ];
          });
          // Put tornado on a fog tile if present.
          if (internal.game.tornadoEnabled && !internal.game.revealTornadoLocation) {
            const fogTile = internal.game.board.tiles.find(tile => tile.terrain === "fog");
            if (fogTile) internal.game.tornadoTileId = fogTile.id;
          }

          const originalGame = structuredClone(internal.game);
          const roomPlayers = internal.seats.map(seat => ({ ...seat.player, connected: true }));

          // Host observer (observerPlayerId = null).
          const hostBefore = room.snapshot();
          const publicBefore = publicGame(originalGame, roomPlayers, internal.gameId);
          internal.game = mutateSecretsForObserver(originalGame, null, salt);
          const hostAfter = room.snapshot();
          const publicAfter = publicGame(internal.game, roomPlayers, internal.gameId);
          expect(publicAfter).toEqual(publicBefore);
          expect(hostAfter).toEqual(hostBefore);

          // Each phone seat observer.
          for (const connectionId of connections) {
            internal.game = structuredClone(originalGame);
            const seat = internal.seats.find(candidate => candidate.connectionId === connectionId)!;
            const phoneBefore = room.snapshot(connectionId);
            internal.game = mutateSecretsForObserver(originalGame, seat.player.id, salt + 17);
            const phoneAfter = room.snapshot(connectionId);
            expect(phoneAfter).toEqual(phoneBefore);
          }
        },
      ),
      { numRuns: 24, seed: 20261222 },
    );
  }, 60_000);

  test("privateThefts and privateMonopolies never leak uninvolved players' private events", () => {
    const { room, connections } = setupRoom("original", "THEFT234");
    const internal = room as unknown as PrivateHostRoom;
    const [playerOne, playerTwo, playerThree] = ["player-1", "player-2", "player-3"] as const;
    internal.game.thefts = [
      { id: 1, thiefId: playerOne, victimId: playerTwo, resource: "wood" },
    ];
    internal.game.monopolies = [
      { id: 1, playerId: playerOne, resource: "ore", losses: { [playerTwo]: 3 } },
    ];

    const firstSnapshot = room.snapshot(connections[0]!);
    const secondSnapshot = room.snapshot(connections[1]!);
    const thirdSnapshot = room.snapshot(connections[2]!);
    const hostSnapshot = room.snapshot();

    expect(firstSnapshot.privateThefts).toHaveLength(1);
    expect(secondSnapshot.privateThefts).toHaveLength(1);
    expect(thirdSnapshot.privateThefts).toEqual([]);
    expect(hostSnapshot.privateThefts).toEqual([]);

    expect(firstSnapshot.privateMonopolies).toEqual([]);
    expect(secondSnapshot.privateMonopolies).toHaveLength(1);
    expect(thirdSnapshot.privateMonopolies).toEqual([]);
    expect(hostSnapshot.privateMonopolies).toEqual([]);
  });

  test("createBroadcastSnapshots matches individual snapshot calls byte-for-byte", () => {
    const { room, connections } = setupRoom("custom-world", "BCAST234", true);
    advanceRoomToPlay(room, "BCAST234", 18);
    const broadcast = room.createBroadcastSnapshots(connections);
    expect(broadcast.host).toEqual(room.snapshot());
    for (const connectionId of connections) {
      expect(broadcast.peers.get(connectionId)).toEqual(room.snapshot(connectionId));
    }
  });

  test("host publicGame strips fogDiscoveryDeck and fogDiscoveriesByTileId completely", () => {
    const state = createGame(
      [
        { name: "Ada", color: "#b85d47", control: "human" },
        { name: "Grace", color: "#477c91", control: "human" },
        { name: "Lin", color: "#c1953d", control: "human" },
      ],
      seededRandom("FOGSTRP1"),
      undefined,
      "foggy-world",
    );
    const players = state.players.map(player => ({
      id: player.id,
      name: player.name,
      color: player.color,
      control: player.control,
      connected: true,
    }));
    const projected = publicGame(state, players, "game-1");
    expect(projected.board).toBeDefined();
    expect("fogDiscoveryDeck" in projected.board!).toBe(false);
    expect("fogDiscoveriesByTileId" in projected.board!).toBe(false);
  });
});
