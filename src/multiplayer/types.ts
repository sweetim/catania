import type { Board, CustomMapConfig, GameAction, GamePhase, GameState, GameVariant, MonopolyEvent, Player, TheftEvent } from "../game/types";
import type { Language } from "../i18n";
import type { GameMessage } from "../game/messages";
import type { ProfileStats } from "../profile";
import type { BoardThemeId } from "../themes";
import type { TradeIdentity } from "./protocol";

export type BuildMode = "road" | "ship" | "move-ship" | "settlement" | "city" | "sabotage" | null;

export type RoomPlayer = Pick<Player, "id" | "name" | "color" | "control"> & {
  connected: boolean;
};

export type PublicPlayer = RoomPlayer & {
  resourceCount: number;
  developmentCount: number;
  knightsPlayed: number;
  sabotagesPlayed?: number;
  blessed?: boolean;
  disasterLosses?: number;
  longestRoad: number;
  score: number;
  islands?: number;
  scoreBreakdown?: ScoreBreakdown;
};

export type ScoreBreakdown = {
  public: number;
  total: number;
  settlements: number;
  cities: number;
  longestRoad: number;
  largestArmy: number;
  masterSaboteur?: number;
  disasterSurvivor?: number;
  hidden: number;
  islands?: number;
};

export type PublicGame = Pick<GameState,
  "bank" | "activePlayerId" | "turnNumber" | "dice" | "diceRollTotals" |
  "robberTileId" | "pirateTileId" | "variant" | "victoryPointsToWin" | "sabotageEnabled" | "tornadoEnabled" | "tornadoRemoved" | "startingVolcanoCount" | "revealTornadoLocation" | "tornadoTileId" | "shipMoved" | "shipsBuiltThisTurn" |
  "awards" | "winnerId" | "log" | "trade" | "developmentPlayed" | "lastEruption"
> & {
  board: Omit<Board, "fogDiscoveryDeck" | "fogDiscoveriesByTileId">;
  gameId: string;
  players: PublicPlayer[];
  phase: Exclude<GamePhase, { type: "robber" | "gold" | "volcano-gold" }> | {
    type: "gold";
    required: Record<string, number>;
  } | {
    type: "robber";
    returnPhase: "roll" | "actions";
  } | {
    type: "volcano-gold";
    returnPhase: "roll" | "actions";
  };
  canCancelKnight: boolean;
  canCancelVolcanoGold: boolean;
  developmentRemaining: number;
};

export type RoomSnapshot = {
  variant: GameVariant;
  victoryPointsToWin: number;
  boardThemeId?: BoardThemeId;
  version: number;
  players: RoomPlayer[];
  customMapConfig?: CustomMapConfig;
  pendingPlayers?: { connectionId: string; name: string }[];
  previewBoard?: Omit<Board, "fogDiscoveryDeck" | "fogDiscoveriesByTileId">;
  mapSeed?: string;
  profiles?: Record<string, ProfileStats>;
  game: PublicGame | null;
  playerId: string | null;
  privatePlayer: Player | null;
  privateThefts: TheftEvent[];
  privateMonopolies: MonopolyEvent[];
  privateScore: number | null;
  buildMode: BuildMode;
  boardTargets: { vertices: string[]; edges: string[]; tiles: string[] };
};

export type Invitation = { hostId: string; secret: string };

export type SessionView = {
  role: "host" | "player";
  status: "connecting" | "connected" | "disconnected" | "closed";
  signalingDisconnected?: boolean;
  invitationUrl: string | null;
  snapshot: RoomSnapshot | null;
  error: GameMessage | null;
  pending: boolean;
};

export type MultiplayerSession = {
  setVariant: (variant: GameVariant) => void;
  setVictoryPointsToWin: (points: number) => void;
  setBoardTheme: (theme: BoardThemeId) => void;
  setCustomMapConfig: (config: CustomMapConfig) => void;
  startGame: () => void;
  resetGame: () => void;
  endGame: () => void;
  shuffleBoard: () => void;
  useMapSeed: (seed: string) => void;
  admit: (connectionId: string) => void;
  reject: (connectionId: string) => void;
  addComputer: (language?: Language) => void;
  removePlayer: (playerId: string) => void;
  renameComputer: (playerId: string, name: string) => void;
  perform: (action: GameAction, expectedVersion?: number, trade?: TradeIdentity) => void;
  selectBuild: (piece: BuildMode, expectedVersion?: number) => void;
  reconnect: () => void;
  refreshSignaling?: () => void;
  announceClose?: () => void;
  close: () => void;
};
