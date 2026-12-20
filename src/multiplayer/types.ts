import type {
  Board,
  CustomMapConfig,
  GameAction,
  GamePhase,
  GameState,
  GameVariant,
  MonopolyEvent,
  Player,
  Resource,
  Resources,
  TheftEvent,
  TradeOffer,
  VolcanoEruption,
} from "../game/types";
import type { Language } from "../i18n";
import type { GameMessage } from "../game/messages";
import type { ProfileStats } from "../profile";
import type { BoardThemeId } from "../themes";
import type { LocalNetworkAddress } from "../nativeBridge";
import type { TradeIdentity } from "./protocol";

export type { LocalNetworkAddress };
export type HostConnectionMode = "local" | "online";
export type LocalServerStatus = "idle" | "starting" | "running" | "error";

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

export type PhoneCapabilities = {
  tradeRatios: Record<Resource, number>;
  pieceCounts: {
    settlements: number;
    cities: number;
    roads: number;
    ships: number;
  };
  canPlace: {
    road: boolean;
    ship: boolean;
    settlement: boolean;
    city: boolean;
    moveShip: boolean;
    sabotage: boolean;
  };
  fogWorld: boolean;
  hasVolcanoes: boolean;
  hasRevealedVolcano: boolean;
  secondSettlement: boolean;
  canSkipRoads: boolean;
};

export type PublicGame = Pick<GameState,
  "bank" | "activePlayerId" | "turnNumber" | "dice" | "diceRollTotals" |
  "variant" | "victoryPointsToWin" | "sabotageEnabled" | "tornadoEnabled" | "tornadoRemoved" | "startingVolcanoCount" | "revealTornadoLocation" | "tornadoTileId" | "shipMoved" |
  "awards" | "winnerId" | "log" | "trade" | "developmentPlayed" | "lastEruption"
> & Partial<Pick<GameState, "robberTileId" | "pirateTileId" | "shipsBuiltThisTurn">> & {
  board?: Omit<Board, "fogDiscoveryDeck" | "fogDiscoveriesByTileId">;
  capabilities?: PhoneCapabilities;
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
  boardTargets?: { vertices: string[]; edges: string[]; tiles: string[] };
};

export type PublicPlayerDelta = Partial<Omit<PublicPlayer, "id" | "scoreBreakdown">> & {
  scoreBreakdown?: ScoreBreakdown | null;
};

export type PublicGameDelta = {
  bank?: Resources;
  activePlayerId?: string;
  turnNumber?: number;
  dice?: [number, number] | null;
  diceRollDelta?: [number, number][];
  tornadoRemoved?: boolean;
  tornadoTileId?: string | null;
  shipMoved?: boolean;
  awards?: PublicGame["awards"];
  winnerId?: string | null;
  trade?: TradeOffer | null;
  lastEruption?: VolcanoEruption | null;
  addedLog?: GameMessage[];
  developmentPlayed?: boolean;
  players?: Record<string, PublicPlayerDelta>;
  phase?: PublicGame["phase"];
  canCancelKnight?: boolean;
  canCancelVolcanoGold?: boolean;
  developmentRemaining?: number;
  capabilities?: PhoneCapabilities;
};

export type RoomSnapshotDelta = {
  baseVersion: number;
  version: number;
  variant?: GameVariant;
  victoryPointsToWin?: number;
  boardThemeId?: BoardThemeId | null;
  customMapConfig?: CustomMapConfig | null;
  mapSeed?: string | null;
  players?: RoomPlayer[];
  playerId?: string | null;
  privatePlayer?: Player | null;
  addedThefts?: TheftEvent[];
  addedMonopolies?: MonopolyEvent[];
  privateScore?: number | null;
  buildMode?: BuildMode;
  game?: PublicGameDelta;
};

export type Invitation = { hostId: string; secret: string; localServer?: string };

export type SessionView = {
  role: "host" | "player";
  status: "connecting" | "connected" | "disconnected" | "closed";
  signalingDisconnected?: boolean;
  connectionMode?: HostConnectionMode;
  localServerSupported?: boolean;
  localServerStatus?: LocalServerStatus;
  localServerPort?: number | null;
  localAddresses?: LocalNetworkAddress[];
  selectedLocalAddress?: string | null;
  localError?: GameMessage | null;
  transport?: "local" | "webrtc";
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
  setConnectionMode?: (mode: HostConnectionMode) => void;
  selectLocalAddress?: (address: string) => void;
  refreshLocalNetwork?: () => void;
  refreshSignaling?: () => void;
  announceClose?: () => void;
  close: () => void;
};
