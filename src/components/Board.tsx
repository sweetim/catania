import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { match } from "ts-pattern";
import { blockedSettlementVertices } from "../game/engine";
import { adjacentTiles, edgeTiles, hiddenNumberTileIds, isPortRevealed, isResource, portAnchor } from "../game/board";
import { type Board as BoardState, type Player, type Resource, type Terrain, type Tile, type VolcanoEruption } from "../game/types";
import { pieceName, resourceName } from "../i18n";
import { useLanguage, useTranslation } from "../localization";
import { getTerrainName, getThemeName, useBoardTheme } from "../themes";
import { boardTranslations } from "../translations/board";
import { customMapTranslations } from "../translations/customMap";
import { getPlayerLabel } from "./GameUi";
import { ChevronDownIcon, PaletteIcon, PirateShipIcon, SlidersIcon, TrophyIcon, ZoomInIcon, ZoomOutIcon } from "./Icons";
import { HEX_ARTWORK_CLIP_PATH, ResourceArtwork, TerrainArtwork } from "./ThemeArtwork";
import {
  CompositedTornadoToken,
  COMPOSITED_TORNADO_VIEWBOX_HEIGHT,
  COMPOSITED_TORNADO_VIEWBOX_LEFT,
  COMPOSITED_TORNADO_VIEWBOX_TOP,
  COMPOSITED_TORNADO_VIEWBOX_WIDTH,
  TornadoTokenDefinitions,
  TornadoTokenSemanticMarkers,
} from "./TornadoToken";
import { VolcanoEruptionCanvas } from "./VolcanoEruptionCanvas";
import {
  hashText,
  isTornadoRoute,
  orderTornadoBursts,
  planTornadoBurst,
  planTornadoImpact,
  planTornadoTouchdown,
  planTornadoTravelWeave,
  SHIP_SILHOUETTE_PATH,
  TORNADO_BURST_LIFETIME,
  TORNADO_ENTER_DURATION,
  TORNADO_EXIT_DURATION,
  TORNADO_FRAGMENT_OUTLINE,
  TORNADO_FUNNEL_GROUND_HORIZONTAL_OFFSET,
  TORNADO_FUNNEL_GROUND_OFFSET,
  TORNADO_IMPACT_LIFETIME,
  TORNADO_SHATTER_DELAY,
  TORNADO_SPARED_DURATION,
  TORNADO_TRAVEL_DURATION,
  tornadoTokenOrigin,
  type TornadoTouchdown,
} from "./tornadoDestruction";

const tileElevation = 8;

type CoordinateOffset = {
  horizontal: number;
  vertical: number;
  generation: number;
};

type ShipTravel = {
  horizontal: number;
  vertical: number;
  rotationDelta: number;
  generation: number;
};

type HarvestBurst = {
  key: string;
  horizontal: number;
  vertical: number;
  terrain: Resource | "gold";
  amount: 1 | 2 | 4;
  index: number;
};

type BlessingBurst = {
  key: string;
  vertexId: string;
  horizontal: number;
  vertical: number;
  index: number;
};

type TornadoLanding = {
  generation: number;
  tileId: string;
  funnelHorizontal: number;
  funnelVertical: number;
  impactDelay: number;
  sea: boolean;
  mirrored: boolean;
};

type TornadoTravel = CoordinateOffset & {
  fromSea: boolean;
  seed: number;
};

type TornadoExit = {
  horizontal: number;
  vertical: number;
  funnelHorizontal: number;
  funnelVertical: number;
  travelHorizontal: number;
  travelVertical: number;
  generation: number;
  seed: number;
  sea: boolean;
  mirrored: boolean;
};

type TornadoEnter = {
  generation: number;
  travelHorizontal: number;
  travelVertical: number;
  seed: number;
};

type TornadoSparedVertex = {
  key: string;
  vertexId: string;
  horizontal: number;
  vertical: number;
  impactDelay: number;
  sea: boolean;
};

type TornadoBurstContext = {
  funnelHorizontal: number;
  funnelVertical: number;
  impactDelay: number;
  order: number;
  sea: boolean;
  mirrored: boolean;
  vertexId?: string;
  downgrade?: boolean;
  route?: { start: { x: number; y: number }; end: { x: number; y: number } };
};

type SabotageBurst = {
  key: string;
  playerId: string;
  kind: "road" | "ship" | "settlement" | "city";
  color: string;
  horizontal: number;
  vertical: number;
  rotation: number;
  tornado?: TornadoBurstContext;
};

type BuildingSnapshot = {
  playerId: string;
  kind: "settlement" | "city";
  horizontal: number;
  vertical: number;
};

type EdgeSnapshot = {
  playerId: string;
  kind: "road" | "ship";
  horizontal: number;
  vertical: number;
  rotation: number;
  start: { x: number; y: number };
  end: { x: number; y: number };
};

type BoardMotionTracker = {
  initialized: boolean;
  lastBoard: BoardState | null;
  lastRobberTileId: string | undefined;
  lastPirateTileId: string | null | undefined;
  lastTornadoTileId: string | undefined;
  lastHiddenTornadoTileId: string | undefined;
  lastRolledNumber: number | undefined;
  lastProducingKey: string;
  lastSuppressedHarvestKey: string;
  lastEruptionId: number | null;
  lastBlessedKey: string;
  blessedPlayerIds: Set<string>;
  version: number;
  generation: number;
  buildings: Map<string, BuildingSnapshot>;
  edges: Map<string, EdgeSnapshot>;
  visiblePortEdgeIds: Set<string>;
  tileCoordinates: Map<string, { horizontal: number; vertical: number }>;
  tileTerrains: Map<string, Terrain>;
  newSettlements: Map<string, number>;
  upgradedCities: Map<string, number>;
  gildedTiles: Map<string, number>;
  newRoads: Map<string, number>;
  newShips: Map<string, number>;
  movedShips: Map<string, ShipTravel>;
  newPorts: Map<string, number>;
  robberTravel: CoordinateOffset | null;
  pirateTravel: CoordinateOffset | null;
  pirateEnterGeneration: number | null;
  tornadoTravel: TornadoTravel | null;
  tornadoEnter: TornadoEnter | null;
  tornadoExit: TornadoExit | null;
  tornadoLanding: TornadoLanding | null;
  tornadoTouchdown: TornadoTouchdown | null;
  tornadoSparedVertices: TornadoSparedVertex[];
  blockedRollGeneration: number | null;
  harvestBursts: HarvestBurst[];
  sabotageBursts: SabotageBurst[];
  blessingBursts: BlessingBurst[];
  completedKeys: Set<string>;
};

function edgeRotation(start: { x: number; y: number }, end: { x: number; y: number }) {
  const angle = start.x === end.x ? 0 : (Math.atan2(end.y - start.y, end.x - start.x) * 180) / Math.PI;
  return angle > 90 ? angle - 180 : angle < -90 ? angle + 180 : angle;
}

function normalizeHalfTurn(degrees: number) {
  let normalized = degrees;
  while (normalized > 90) normalized -= 180;
  while (normalized < -90) normalized += 180;
  return normalized;
}

function createBoardMotionTracker(): BoardMotionTracker {
  return {
    initialized: false,
    lastBoard: null,
    lastRobberTileId: undefined,
    lastPirateTileId: undefined,
    lastTornadoTileId: undefined,
    lastHiddenTornadoTileId: undefined,
    lastRolledNumber: undefined,
    lastProducingKey: "",
    lastSuppressedHarvestKey: "",
    lastEruptionId: null,
    lastBlessedKey: "",
    blessedPlayerIds: new Set(),
    version: 0,
    generation: 0,
    buildings: new Map(),
    edges: new Map(),
    visiblePortEdgeIds: new Set(),
    tileCoordinates: new Map(),
    tileTerrains: new Map(),
    newSettlements: new Map(),
    upgradedCities: new Map(),
    gildedTiles: new Map(),
    newRoads: new Map(),
    newShips: new Map(),
    movedShips: new Map(),
    newPorts: new Map(),
    robberTravel: null,
    pirateTravel: null,
    pirateEnterGeneration: null,
    tornadoTravel: null,
    tornadoEnter: null,
    tornadoExit: null,
    tornadoLanding: null,
    tornadoTouchdown: null,
    tornadoSparedVertices: [],
    blockedRollGeneration: null,
    harvestBursts: [],
    sabotageBursts: [],
    blessingBursts: [],
    completedKeys: new Set(),
  };
}

const SETTLEMENT_SILHOUETTE_PATH =
  "M-11.5 10.5V-1.6H-13.3L-3.5-14 4-17.5 6.4-14.5V-16.9H9.7V-10.3L13.8-5.1H12V7L4.5 10.5Z";

const CITY_SILHOUETTE_PATH =
  "M-16.5 10.5V-1.8H-18.2L-8-12.6-1.8-15.5.5-13.1V-19.7H3.1V-16.8H4.7V-19.7H7.3V-16.8H8.9V-19.7H11.5L13.6-20.7V-18L15.6-18.9V-21.6L17.7-22.6V7.6L11.5 10.5Z";

const EMPTY_STRING_LIST: string[] = [];

const BLESSING_SPARKLE_OFFSETS = [
  { horizontal: -21, vertical: -6, delay: 0, size: 0.85 },
  { horizontal: 21, vertical: -8, delay: 55, size: 0.9 },
  { horizontal: -15, vertical: -22, delay: 110, size: 0.72 },
  { horizontal: 16, vertical: -23, delay: 165, size: 0.78 },
  { horizontal: -23, vertical: 5, delay: 210, size: 0.6 },
  { horizontal: 23, vertical: 4, delay: 255, size: 0.65 },
] as const;

const SETTLEMENT_SANCTUARY_DOME_PATH =
  "M-17.5 9.5 C-18.5 -14.5 -11 -23 0 -23 C11 -23 18.5 -14.5 17.5 9.5 A17.5 5.2 0 0 1 -17.5 9.5 Z";

const CITY_SANCTUARY_DOME_PATH =
  "M-23.5 9.5 C-26 -26 -16 -31.5 0 -31.5 C16 -31.5 26 -26 23.5 9.5 A23.5 6.2 0 0 1 -23.5 9.5 Z";

const SETTLEMENT_SANCTUARY_GLOSS_PATH =
  "M-12.8 -3 C-11.2 -12.2 -6.8 -17.4 -2.8 -19";

const CITY_SANCTUARY_GLOSS_PATH =
  "M-18.2 -5 C-16.5 -17.5 -10.5 -24.5 -4.2 -26.5";

const SETTLEMENT_SANCTUARY_SHEEN_POINTS = "-7,-36 3,-36 -7,22 -17,22";

const CITY_SANCTUARY_SHEEN_POINTS = "-9,-40 4,-40 -10,24 -23,24";

const WINGED_STAR_LEFT_WING_PATH =
  "M-1.5 0.5 C-4.4 -1.9 -7.8 -2.8 -10.2 -1.3 C-8.3 0.3 -7.2 1.2 -4.6 1.8 C-6 2.5 -7.5 2.7 -8.6 2.3 C-6.1 3.7 -3.4 2.9 -1.4 1.6 Z";

const WINGED_STAR_RIGHT_WING_PATH =
  "M1.5 0.5 C4.4 -1.9 7.8 -2.8 10.2 -1.3 C8.3 0.3 7.2 1.2 4.6 1.8 C6 2.5 7.5 2.7 8.6 2.3 C6.1 3.7 3.4 2.9 1.4 1.6 Z";

const WINGED_STAR_CORE_PATH =
  "M0-4.5 1.125-1.125 4.5 0 1.125 1.125 0 4.5-1.125 1.125-4.5 0-1.125-1.125Z";

const SETTLEMENT_BLESSED_MOTES = [
  { horizontal: -11.5, vertical: -2, radius: 1.2, phaseOffsetMilliseconds: 0 },
  { horizontal: 11.8, vertical: -1.5, radius: 1.3, phaseOffsetMilliseconds: -1333 },
  { horizontal: -9.2, vertical: 3.5, radius: 1.08, phaseOffsetMilliseconds: -2666 },
] as const;

const CITY_BLESSED_MOTES = [
  { horizontal: -14.5, vertical: -4, radius: 1.25, phaseOffsetMilliseconds: 0 },
  { horizontal: 15, vertical: -3, radius: 1.35, phaseOffsetMilliseconds: -1333 },
  { horizontal: -10.5, vertical: 3, radius: 1.15, phaseOffsetMilliseconds: -2666 },
] as const;

type SanctuaryGeometry = {
  backdropVerticalOffset: number;
  backdropHorizontalRadius: number;
  backdropVerticalRadius: number;
  baseHorizontalRadius: number;
  baseVerticalRadius: number;
  domePath: string;
  glossPath: string;
  sheenPoints: string;
  sheenClassName: string;
  finialVerticalOffset: number;
  motes: readonly { horizontal: number; vertical: number; radius: number; phaseOffsetMilliseconds: number }[];
  clipSuffix: "settlement" | "city";
};

function sanctuaryGeometryForPiece(kind: "settlement" | "city"): SanctuaryGeometry {
  return match(kind)
    .with("settlement", () => ({
      backdropVerticalOffset: -3,
      backdropHorizontalRadius: 19,
      backdropVerticalRadius: 20,
      baseHorizontalRadius: 17.5,
      baseVerticalRadius: 5.2,
      domePath: SETTLEMENT_SANCTUARY_DOME_PATH,
      glossPath: SETTLEMENT_SANCTUARY_GLOSS_PATH,
      sheenPoints: SETTLEMENT_SANCTUARY_SHEEN_POINTS,
      sheenClassName: "board-blessed-dome-sheen",
      finialVerticalOffset: -23.3,
      motes: SETTLEMENT_BLESSED_MOTES,
      clipSuffix: "settlement" as const,
    }))
    .with("city", () => ({
      backdropVerticalOffset: -6,
      backdropHorizontalRadius: 23.5,
      backdropVerticalRadius: 24,
      baseHorizontalRadius: 22.5,
      baseVerticalRadius: 6.2,
      domePath: CITY_SANCTUARY_DOME_PATH,
      glossPath: CITY_SANCTUARY_GLOSS_PATH,
      sheenPoints: CITY_SANCTUARY_SHEEN_POINTS,
      sheenClassName: "board-blessed-dome-sheen board-blessed-dome-sheen-city",
      finialVerticalOffset: -31.8,
      motes: CITY_BLESSED_MOTES,
      clipSuffix: "city" as const,
    }))
    .exhaustive();
}

const VOLCANO_GILD_SPARKLES = [
  { horizontal: -26, vertical: -16, delay: 60 },
  { horizontal: 26, vertical: -14, delay: 140 },
  { horizontal: 0, vertical: -30, delay: 200 },
  { horizontal: -20, vertical: 18, delay: 240 },
  { horizontal: 22, vertical: 16, delay: 300 },
] as const;

function BlessedSanctuaryBackdrop({
  geometry,
  illustrationId,
  blessingActivating,
  blessingDelayMilliseconds,
  blessingPhaseDelayMilliseconds,
}: {
  geometry: SanctuaryGeometry;
  illustrationId?: string;
  blessingActivating: boolean;
  blessingDelayMilliseconds: number;
  blessingPhaseDelayMilliseconds: number;
}) {
  const animationStyle = {
    "--blessing-delay": `${blessingDelayMilliseconds}ms`,
    "--blessed-phase-delay": `${blessingPhaseDelayMilliseconds}ms`,
  } as CSSProperties;
  return (
    <g
      className={`board-blessed-aura${blessingActivating ? " board-blessed-aura-entering" : ""}`}
      style={animationStyle}
      aria-hidden="true"
    >
      <ellipse
        className="board-blessed-backdrop"
        cx="0"
        cy={geometry.backdropVerticalOffset}
        rx={geometry.backdropHorizontalRadius}
        ry={geometry.backdropVerticalRadius}
        fill={illustrationId ? `url(#${illustrationId}-blessed-backdrop)` : "#fff3c4"}
        fillOpacity={illustrationId ? undefined : "0.35"}
      />
      <ellipse
        className="board-blessed-base-ring"
        cx="0"
        cy="9.5"
        rx={geometry.baseHorizontalRadius}
        ry={geometry.baseVerticalRadius}
        fill="none"
        stroke="#ba7f15"
        strokeWidth="2.1"
        strokeOpacity="0.72"
      />
      <ellipse
        className="board-blessed-base-ring"
        cx="0"
        cy="9.5"
        rx={geometry.baseHorizontalRadius}
        ry={geometry.baseVerticalRadius}
        fill="none"
        stroke="#fffef6"
        strokeWidth="1.2"
      />
    </g>
  );
}

function BlessedSanctuaryDome({
  geometry,
  illustrationId,
  blessingActivating,
  blessingDelayMilliseconds,
  blessingPhaseDelayMilliseconds,
}: {
  geometry: SanctuaryGeometry;
  illustrationId?: string;
  blessingActivating: boolean;
  blessingDelayMilliseconds: number;
  blessingPhaseDelayMilliseconds: number;
}) {
  const animationStyle = {
    "--blessing-delay": `${blessingDelayMilliseconds}ms`,
    "--blessed-phase-delay": `${blessingPhaseDelayMilliseconds}ms`,
  } as CSSProperties;
  return (
    <g
      className={`board-blessed-dome${blessingActivating ? " board-blessed-dome-entering" : ""}`}
      style={animationStyle}
      aria-hidden="true"
    >
      <g className="board-blessed-dome-rise">
        <path
          d={geometry.domePath}
          fill={illustrationId ? `url(#${illustrationId}-blessed-glass)` : "none"}
        />
        {illustrationId && (
          <g clipPath={`url(#${illustrationId}-blessed-dome-clip-${geometry.clipSuffix})`}>
            <polygon
              className={geometry.sheenClassName}
              points={geometry.sheenPoints}
              fill={`url(#${illustrationId}-blessed-sheen)`}
            />
          </g>
        )}
        <path
          className="board-blessed-dome-rim"
          d={geometry.domePath}
          fill="none"
          stroke="#aa7010"
          strokeWidth="2.2"
          strokeOpacity="0.96"
          strokeLinejoin="round"
        />
        <path
          d={geometry.domePath}
          fill="none"
          stroke="#fffef8"
          strokeWidth="1.35"
          strokeOpacity="0.96"
          strokeLinejoin="round"
        />
        <path
          d={geometry.glossPath}
          fill="none"
          stroke="#ffffff"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeOpacity="0.82"
        />
        {geometry.motes.map((mote, index) => (
          <circle
            key={index}
            className="board-blessed-mote"
            cx={mote.horizontal}
            cy={mote.vertical}
            r={mote.radius}
            fill="#ffffff"
            stroke="#d4981e"
            strokeWidth="0.45"
            style={{ "--mote-delay": `${blessingPhaseDelayMilliseconds + mote.phaseOffsetMilliseconds}ms` } as CSSProperties}
          />
        ))}
      </g>
      <g
        transform={`translate(0 ${geometry.finialVerticalOffset})`}
        className={`board-blessed-crest${blessingActivating ? " board-blessed-crest-entering" : ""}`}
      >
        <g className={blessingActivating ? "board-blessed-finial-enter" : "board-blessed-finial-float"}>
          <circle
            className="board-blessed-star-flare"
            r="9.5"
            fill={illustrationId ? `url(#${illustrationId}-blessed-flare)` : "#fffdf2"}
          />
          <path
            className="board-blessed-wing-left"
            d={WINGED_STAR_LEFT_WING_PATH}
            fill="#fff8d4"
            stroke="#8c590a"
            strokeWidth="0.75"
            strokeLinejoin="round"
          />
          <path
            className="board-blessed-wing-right"
            d={WINGED_STAR_RIGHT_WING_PATH}
            fill="#fff8d4"
            stroke="#8c590a"
            strokeWidth="0.75"
            strokeLinejoin="round"
          />
          <path
            className="board-blessed-star"
            d={WINGED_STAR_CORE_PATH}
            fill="#ffffff"
            stroke="#a66d0f"
            strokeWidth="0.78"
            strokeLinejoin="round"
          />
        </g>
      </g>
    </g>
  );
}

const BoardBuildingPiece = memo(function BoardBuildingPiece({
  kind,
  playerColor,
  playerLabel,
  selected,
  blessed = false,
  illustrationId,
  blessingActivating = false,
  blessingDelayMilliseconds = 0,
  blessingPhaseDelayMilliseconds = 0,
}: {
  kind: "settlement" | "city";
  playerColor: string;
  playerLabel: string | number;
  selected: boolean;
  blessed?: boolean;
  illustrationId?: string;
  blessingActivating?: boolean;
  blessingDelayMilliseconds?: number;
  blessingPhaseDelayMilliseconds?: number;
}) {
  const geometry = blessed ? sanctuaryGeometryForPiece(kind) : null;
  return match(kind)
    .with("settlement", () => (
      <>
        {geometry && (
          <BlessedSanctuaryBackdrop
            geometry={geometry}
            illustrationId={illustrationId}
            blessingActivating={blessingActivating}
            blessingDelayMilliseconds={blessingDelayMilliseconds}
            blessingPhaseDelayMilliseconds={blessingPhaseDelayMilliseconds}
          />
        )}
        <ellipse
          transform="translate(2.5 10.5) rotate(-10)"
          rx="14"
          ry="4.5"
          fill="#22362b"
          opacity="0.25"
        />
        {selected && (
          <circle
            r="24"
            fill="none"
            stroke="#805e2c"
            strokeWidth="3"
            strokeDasharray="4 3"
          />
        )}
        <path
          d={SETTLEMENT_SILHOUETTE_PATH}
          fill={playerColor}
          stroke={blessed ? "#fffdf2" : "#fff7df"}
          strokeWidth={blessed ? "4.0" : "3.6"}
          strokeLinejoin="round"
        />
        <path d={SETTLEMENT_SILHOUETTE_PATH} fill={playerColor} />
        <path
          d="M4.5-1.6 12-5.1V7L4.5 10.5Z"
          fill="#1a2620"
          fillOpacity="0.26"
        />
        <path
          d="M4.5-1.6 12-5.1V-3.1L4.5 .4Z"
          fill="#141e19"
          fillOpacity="0.18"
        />
        <path
          d="M-3.5-14 4-17.5 13.8-5.1 6.3-1.6Z"
          fill="#fff8e3"
          fillOpacity="0.24"
        />
        <path
          d="M6.4-16.9H8.4V-11.9L6.4-14.5Z"
          fill={playerColor}
        />
        <path
          d="M8.4-16.9H9.7V-10.3L8.4-11.9Z"
          fill={playerColor}
        />
        <path
          d="M8.4-16.9H9.7V-10.3L8.4-11.9Z"
          fill="#1a2620"
          fillOpacity="0.28"
        />
        <path
          d="M-11.5 8.8H4.5V10.5H-11.5Z"
          fill="#1a2620"
          fillOpacity="0.14"
        />
        <path
          d="M-11.5-1.5-3.5-11.7 4.5-1.5"
          fill="none"
          stroke="#1a2620"
          strokeOpacity="0.22"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path
          d="M-12.5-2.4-3.5-13.6 4-17.1"
          fill="none"
          stroke="#fffdf3"
          strokeOpacity="0.72"
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M4.5-1.6V10.5M-13.3-1.6-3.5-14 6.3-1.6 13.8-5.1M8.4-16.9V-11.9"
          fill="none"
          stroke="#2f3f36"
          strokeOpacity="0.45"
          strokeWidth="1"
          strokeLinejoin="round"
        />
        <path
          d={SETTLEMENT_SILHOUETTE_PATH}
          fill="none"
          stroke={blessed ? "#5e4216" : "#2f3f36"}
          strokeWidth={blessed ? "1.25" : "1.3"}
          strokeLinejoin="round"
        />
        <path
          d="M-7.9 10.2V4A4.4 4.4 0 0 1 .9 4V10.2Z"
          fill="#fff7e2"
          stroke="#2f3f36"
          strokeOpacity="0.45"
          strokeWidth="0.95"
        />
        <text
          x="-3.5"
          y="7.9"
          textAnchor="middle"
          fill="#2b3d34"
          fontSize="8.5"
          fontWeight="800"
        >
          {playerLabel}
        </text>
        {geometry && (
          <BlessedSanctuaryDome
            geometry={geometry}
            illustrationId={illustrationId}
            blessingActivating={blessingActivating}
            blessingDelayMilliseconds={blessingDelayMilliseconds}
            blessingPhaseDelayMilliseconds={blessingPhaseDelayMilliseconds}
          />
        )}
      </>
    ))
    .with("city", () => (
      <>
        {geometry && (
          <BlessedSanctuaryBackdrop
            geometry={geometry}
            illustrationId={illustrationId}
            blessingActivating={blessingActivating}
            blessingDelayMilliseconds={blessingDelayMilliseconds}
            blessingPhaseDelayMilliseconds={blessingPhaseDelayMilliseconds}
          />
        )}
        <ellipse
          transform="translate(2.5 10.5) rotate(-8)"
          rx="19"
          ry="5.2"
          fill="#22362b"
          opacity="0.26"
        />
        {selected && (
          <circle
            r="24"
            fill="none"
            stroke="#805e2c"
            strokeWidth="3"
            strokeDasharray="4 3"
          />
        )}
        <path
          d={CITY_SILHOUETTE_PATH}
          fill={playerColor}
          stroke={blessed ? "#fffdf2" : "#fff7df"}
          strokeWidth={blessed ? "4.0" : "3.6"}
          strokeLinejoin="round"
        />
        <path d={CITY_SILHOUETTE_PATH} fill={playerColor} />
        <path
          d="M-8-12.6-1.8-15.5 .5-13.1V-3.6Z"
          fill="#fff8e3"
          fillOpacity="0.24"
        />
        <path
          d="M11.5-19.7 13.6-20.7V-18L15.6-18.9V-21.6L17.7-22.6V7.6L11.5 10.5Z"
          fill="#1a2620"
          fillOpacity="0.26"
        />
        <path
          d="M.5-15.2H11.5V-13.8H.5Z"
          fill="#1a2620"
          fillOpacity="0.16"
        />
        <path
          d="M11.5-15.2 17.7-18.1V-16.7L11.5-13.8Z"
          fill="#1a2620"
          fillOpacity="0.14"
        />
        <path
          d="M-16.5 8.8H11.5V10.5H-16.5Z"
          fill="#1a2620"
          fillOpacity="0.14"
        />
        <path
          d="M-16.5-1.7-8-10.5 .5-1.7"
          fill="none"
          stroke="#1a2620"
          strokeOpacity="0.22"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path
          d="M-17.4-2.4-8-12.2-1.8-15.1"
          fill="none"
          stroke="#fffdf3"
          strokeOpacity="0.72"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M.9-19.2H2.7M5.1-19.2H6.9M9.3-19.2H11.1M.8-15.4H11.2"
          fill="none"
          stroke="#fffdf3"
          strokeOpacity="0.55"
          strokeWidth="0.95"
          strokeLinecap="round"
        />
        <path
          d="M.5-13.1V10.5M11.5-19.7V10.5M-18.2-1.8-8-12.6 .5-3.6"
          fill="none"
          stroke="#2f3f36"
          strokeOpacity="0.45"
          strokeWidth="1"
          strokeLinejoin="round"
        />
        <path
          d={CITY_SILHOUETTE_PATH}
          fill="none"
          stroke={blessed ? "#5e4216" : "#2f3f36"}
          strokeWidth={blessed ? "1.25" : "1.3"}
          strokeLinejoin="round"
        />
        <path
          d="M4.2-6.2V-10.2A1.8 1.8 0 0 1 7.8-10.2V-6.2Z"
          fill="#fff2be"
          stroke="#2f3f36"
          strokeOpacity="0.55"
          strokeWidth="0.9"
        />
        <path
          d="M4.6 3.5V.8A1.4 1.4 0 0 1 7.4 .8V3.5Z"
          fill="#fff2be"
          stroke="#2f3f36"
          strokeOpacity="0.55"
          strokeWidth="0.9"
        />
        <path
          d="M13.8-7.8V-11.2L15.4-12V-8.6Z"
          fill="#f6dfa0"
          fillOpacity="0.88"
          stroke="#2f3f36"
          strokeOpacity="0.45"
          strokeWidth="0.8"
          strokeLinejoin="round"
        />
        <path
          d="M-12.4 10.2V4A4.4 4.4 0 0 1-3.6 4V10.2Z"
          fill="#fff7e2"
          stroke="#2f3f36"
          strokeOpacity="0.45"
          strokeWidth="0.95"
        />
        <text
          x="-8"
          y="7.9"
          textAnchor="middle"
          fill="#2b3d34"
          fontSize="8.5"
          fontWeight="800"
        >
          {playerLabel}
        </text>
        {geometry && (
          <BlessedSanctuaryDome
            geometry={geometry}
            illustrationId={illustrationId}
            blessingActivating={blessingActivating}
            blessingDelayMilliseconds={blessingDelayMilliseconds}
            blessingPhaseDelayMilliseconds={blessingPhaseDelayMilliseconds}
          />
        )}
      </>
    ))
    .exhaustive();
});

const NumberToken = memo(function NumberToken({ x, y, number, matchesRoll, blocked, blockedShake = false, popIn = false, illustrationId }: {
  x: number;
  y: number;
  number: number;
  matchesRoll: boolean;
  blocked: boolean;
  blockedShake?: boolean;
  popIn?: boolean;
  illustrationId: string;
}) {
  const probability = 6 - Math.abs(7 - number);
  const frequent = number === 6 || number === 8;
  const bodyClassName = [
    blockedShake ? "board-blocked-shake" : "",
    popIn ? "board-number-peek-pop" : "",
  ].filter(Boolean).join(" ") || undefined;
  return (
    <g
      className={`number-token${matchesRoll ? " number-token-highlight" : ""}${blocked ? " number-token-blocked" : ""}`}
      transform={`translate(${x} ${y + 2})`}
    >
      <g className={bodyClassName}>
        {matchesRoll && (
          <circle
            className="number-token-halo"
            r="25.5"
            fill={blocked ? "none" : "#f4cf75"}
            fillOpacity="0.34"
            stroke={blocked ? "#817d71" : "#ae772c"}
            strokeWidth={blocked ? "1.5" : "2.2"}
            strokeDasharray={blocked ? "3 4" : undefined}
            opacity={blocked ? "0.7" : "1"}
            pointerEvents="none"
          />
        )}
        <circle cy="3.5" r="19.5" fill="#233329" opacity="0.26" />
        <circle cy="1.8" r="19" fill="#ae9872" />
        <circle
          className="number-token-face"
          r="19"
          fill={blocked ? "#e4dfd2" : matchesRoll ? `url(#${illustrationId}-token-hot)` : `url(#${illustrationId}-token)`}
          stroke={blocked ? "#887f6c" : matchesRoll ? "#a5631e" : frequent ? "#c9856e" : "#c8b998"}
          strokeWidth={matchesRoll ? "2.2" : frequent ? "1.5" : "1.2"}
        />
        <circle
          r="16.1"
          fill="none"
          stroke={blocked ? "#bbb29e" : matchesRoll ? "#d7ad51" : frequent ? "#d88a71" : "#e7ddc5"}
          strokeOpacity={frequent && !blocked && !matchesRoll ? "0.55" : "0.9"}
          strokeWidth={frequent ? "0.95" : "0.7"}
        />
        <text
          y="4.5"
          textAnchor="middle"
          fontFamily="Georgia, 'Times New Roman', serif"
          fontSize={frequent ? "24" : "22.5"}
          fontWeight="700"
          fill={frequent ? "#b2432e" : "#32453c"}
        >
          {number}
        </text>
        {Array.from({ length: probability }, (_, index) => (
          <circle
            key={index}
            cx={(index - (probability - 1) / 2) * 4.3}
            cy="11.2"
            r={frequent ? "1.45" : "1.3"}
            fill={frequent ? "#b2432e" : "#55624d"}
          />
        ))}
      </g>
    </g>
  );
});

const EMPTY_TORNADO_PUFFS: readonly { horizontal: number; vertical: number; radius: number; delay: number }[] = [];

const VOLCANO_CRATER_SMOKE_PUFFS = [
  { horizontal: -7, vertical: -26, radius: 9.5, delay: 30 },
  { horizontal: 6, vertical: -34, radius: 12, delay: 110 },
  { horizontal: -2, vertical: -44, radius: 14, delay: 190 },
] as const;

const SABOTAGE_SHARDS = [
  { horizontal: -26, vertical: -22, rotate: -48 },
  { horizontal: 28, vertical: -20, rotate: 52 },
  { horizontal: -30, vertical: 10, rotate: -70 },
  { horizontal: 30, vertical: 14, rotate: 64 },
  { horizontal: -12, vertical: -32, rotate: -25 },
  { horizontal: 14, vertical: 28, rotate: 38 },
] as const;

type CropBounds = {
  minimumHorizontal: number;
  minimumVertical: number;
  maximumHorizontal: number;
  maximumVertical: number;
};

type FinalizedCropBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

function createCropBounds(): CropBounds {
  return {
    minimumHorizontal: Infinity,
    minimumVertical: Infinity,
    maximumHorizontal: -Infinity,
    maximumVertical: -Infinity,
  };
}

function expandCropBounds(
  bounds: CropBounds,
  minimumHorizontal: number,
  minimumVertical: number,
  maximumHorizontal: number,
  maximumVertical: number,
) {
  if (minimumHorizontal < bounds.minimumHorizontal) bounds.minimumHorizontal = minimumHorizontal;
  if (minimumVertical < bounds.minimumVertical) bounds.minimumVertical = minimumVertical;
  if (maximumHorizontal > bounds.maximumHorizontal) bounds.maximumHorizontal = maximumHorizontal;
  if (maximumVertical > bounds.maximumVertical) bounds.maximumVertical = maximumVertical;
}

function finalizeCropBounds(bounds: CropBounds, halfWidth: number, halfHeight: number): FinalizedCropBox | null {
  if (!Number.isFinite(bounds.minimumHorizontal)) return null;
  const clampedLeft = Math.max(-halfWidth, bounds.minimumHorizontal);
  const clampedTop = Math.max(-halfHeight, bounds.minimumVertical);
  const clampedRight = Math.min(halfWidth, bounds.maximumHorizontal);
  const clampedBottom = Math.min(halfHeight, bounds.maximumVertical);
  return {
    x: clampedLeft,
    y: clampedTop,
    width: Math.max(1, clampedRight - clampedLeft),
    height: Math.max(1, clampedBottom - clampedTop),
  };
}

function cropOverlayStyle(
  cropBox: FinalizedCropBox,
  halfWidth: number,
  halfHeight: number,
  viewWidth: number,
  viewHeight: number,
): CSSProperties {
  return {
    left: `${((cropBox.x + halfWidth) / viewWidth) * 100}%`,
    top: `${((cropBox.y + halfHeight) / viewHeight) * 100}%`,
    width: `${(cropBox.width / viewWidth) * 100}%`,
    height: `${(cropBox.height / viewHeight) * 100}%`,
  };
}

function compositedTornadoBoxStyle(
  horizontal: number,
  vertical: number,
  halfWidth: number,
  halfHeight: number,
  viewWidth: number,
  viewHeight: number,
): CSSProperties {
  return {
    left: `${((horizontal + COMPOSITED_TORNADO_VIEWBOX_LEFT + halfWidth) / viewWidth) * 100}%`,
    top: `${((vertical + COMPOSITED_TORNADO_VIEWBOX_TOP + halfHeight) / viewHeight) * 100}%`,
    width: `${(COMPOSITED_TORNADO_VIEWBOX_WIDTH / viewWidth) * 100}%`,
    height: `${(COMPOSITED_TORNADO_VIEWBOX_HEIGHT / viewHeight) * 100}%`,
  };
}

function compositedTornadoTravelStyle(
  offsetHorizontal: number,
  offsetVertical: number,
  midFirst: { x: number; y: number },
  midSecond: { x: number; y: number },
): CSSProperties {
  return {
    "--travel-from-x": `${(offsetHorizontal / COMPOSITED_TORNADO_VIEWBOX_WIDTH) * 100}%`,
    "--travel-from-y": `${(offsetVertical / COMPOSITED_TORNADO_VIEWBOX_HEIGHT) * 100}%`,
    "--travel-mid1-x": `${(midFirst.x / COMPOSITED_TORNADO_VIEWBOX_WIDTH) * 100}%`,
    "--travel-mid1-y": `${(midFirst.y / COMPOSITED_TORNADO_VIEWBOX_HEIGHT) * 100}%`,
    "--travel-mid2-x": `${(midSecond.x / COMPOSITED_TORNADO_VIEWBOX_WIDTH) * 100}%`,
    "--travel-mid2-y": `${(midSecond.y / COMPOSITED_TORNADO_VIEWBOX_HEIGHT) * 100}%`,
  } as CSSProperties;
}

function compositedTrailPuffStyle(
  horizontal: number,
  vertical: number,
  radius: number,
  delay: number,
  sea: boolean,
  halfWidth: number,
  halfHeight: number,
  viewWidth: number,
  viewHeight: number,
): CSSProperties {
  return {
    left: `${((horizontal - radius + halfWidth) / viewWidth) * 100}%`,
    top: `${((vertical - radius + halfHeight) / viewHeight) * 100}%`,
    width: `${((radius * 2) / viewWidth) * 100}%`,
    height: `${((radius * 2) / viewHeight) * 100}%`,
    background: sea
      ? "radial-gradient(circle, rgba(244, 252, 255, 0.95) 0%, rgba(166, 210, 228, 0.74) 52%, rgba(123, 180, 203, 0) 100%)"
      : "radial-gradient(circle, rgba(241, 233, 214, 0.95) 0%, rgba(217, 201, 168, 0.72) 50%, rgba(217, 201, 168, 0) 100%)",
    "--trail-delay": `${delay}ms`,
  } as CSSProperties;
}

const BoardSharedTerrainDefinitions = memo(function BoardSharedTerrainDefinitions({
  idPrefix,
  theme,
  includeSeaGradient = false,
}: {
  idPrefix: string;
  theme: ReturnType<typeof useBoardTheme>;
  includeSeaGradient?: boolean;
}) {
  return (
    <>
      {includeSeaGradient && (
        <radialGradient
          id={`${idPrefix}-sea`}
          cx="46%"
          cy="40%"
          r="66%"
        >
          <stop offset="0" stopColor={theme.sea[0]} />
          <stop offset="0.74" stopColor={theme.sea[1]} />
          <stop offset="1" stopColor={theme.sea[2]} />
        </radialGradient>
      )}
      <linearGradient id={`${idPrefix}-hex-light`} x1="15%" y1="5%" x2="85%" y2="95%">
        <stop offset="0" stopColor="#fffdf6" stopOpacity="0.24" />
        <stop offset="0.48" stopColor="#ffffff" stopOpacity="0" />
        <stop offset="1" stopColor="#1e2d24" stopOpacity="0.18" />
      </linearGradient>
      <linearGradient id={`${idPrefix}-sea-light`} x1="15%" y1="5%" x2="85%" y2="95%">
        <stop offset="0" stopColor="#ffffff" stopOpacity="0.13" />
        <stop offset="0.55" stopColor="#ffffff" stopOpacity="0" />
        <stop offset="1" stopColor="#16353a" stopOpacity="0.14" />
      </linearGradient>
      <linearGradient id={`${idPrefix}-token`} x1="25%" y1="0%" x2="75%" y2="100%">
        <stop offset="0" stopColor="#fffdf5" />
        <stop offset="0.6" stopColor="#faf2dc" />
        <stop offset="1" stopColor="#ede0be" />
      </linearGradient>
      <linearGradient id={`${idPrefix}-token-hot`} x1="25%" y1="0%" x2="75%" y2="100%">
        <stop offset="0" stopColor="#fff6cc" />
        <stop offset="1" stopColor="#f5d784" />
      </linearGradient>
      <pattern
        id={`${idPrefix}-texture`}
        width={theme.id === "illustrated" ? 17 : 24}
        height={theme.id === "illustrated" ? 19 : 24}
        patternUnits="userSpaceOnUse"
      >
        {theme.id === "ceramic" && <path d="M0 0H24V24H0ZM0 12H24M12 0V24" fill="none" stroke="#fffdf4" strokeWidth=".8" opacity=".2" />}
        {theme.id === "wooden" && <path d="M-4 5Q6 1 15 5T28 5M-4 12Q6 8 15 12T28 12M-4 20Q6 16 15 20T28 20" fill="none" stroke="#54361e" strokeWidth=".65" opacity=".2" />}
        {theme.id === "pixel" && <path d="M0 0H4V4H0ZM12 12H16V16H12Z" fill="#ffffff" opacity=".12" />}
        {theme.id === "space" && <path d="M12 2V6M10 4H14M0 24 24 0" stroke="#b9e7ff" strokeWidth=".5" opacity=".18" />}
        {theme.id === "underwater" && <circle cx="12" cy="12" r="6" fill="none" stroke="#d5fff6" strokeWidth=".6" opacity=".16" />}
        <circle cx="3" cy="5" r="0.65" fill="#fff9e7" opacity="0.25" />
        <circle
          cx="13"
          cy="14"
          r="0.55"
          fill="#394f40"
          opacity="0.09"
        />
      </pattern>
      <clipPath id={`${idPrefix}-hex-clip`}>
        <path d={HEX_ARTWORK_CLIP_PATH} />
      </clipPath>
    </>
  );
});

const BoardTerrainHex = memo(function BoardTerrainHex({
  tile,
  points,
  theme,
  terrainLabel,
  description,
  number,
  matchesRoll,
  blocked,
  raised,
  hiddenForRaisedOverlay = false,
  tileElevation,
  peekingThisTile,
  fogRevealVeilKey,
  gildKey,
  hexShake,
  hexTintAnimating,
  tornadoLandingDelayStyle,
  robberHere,
  tornadoHere,
  selectedHighlight,
  blockedShake,
  illustrationId,
  tornadoShakeKey,
  tornadoTintKey,
  onMotionComplete,
  onFogLiftComplete,
}: {
  tile: Tile;
  points: string;
  theme: ReturnType<typeof useBoardTheme>;
  terrainLabel: string;
  description: string;
  number: number | null;
  matchesRoll: boolean;
  blocked: boolean;
  raised: boolean;
  hiddenForRaisedOverlay?: boolean;
  tileElevation: number;
  peekingThisTile: boolean;
  fogRevealVeilKey: string | null;
  gildKey: string | null;
  hexShake: boolean;
  hexTintAnimating: boolean;
  tornadoLandingDelayStyle?: CSSProperties;
  robberHere: boolean;
  tornadoHere: boolean;
  selectedHighlight: boolean;
  blockedShake: boolean;
  illustrationId: string;
  tornadoShakeKey: string | null;
  tornadoTintKey: string | null;
  onMotionComplete: (key: string) => void;
  onFogLiftComplete: (veilKey: string) => void;
}) {
  const terrain = theme.terrain[tile.terrain];
  const isSeaTile = tile.terrain === "sea";
  return (
    <g
      className={hiddenForRaisedOverlay
        ? undefined
        : `terrain-hex${raised ? " terrain-hex-raised" : ""}${hexShake ? " board-tornado-hex-shake" : ""}`}
      transform={raised ? `translate(0 ${-tileElevation})` : undefined}
      style={hexShake ? tornadoLandingDelayStyle : undefined}
      pointerEvents="none"
      role={hiddenForRaisedOverlay ? undefined : "img"}
      aria-label={hiddenForRaisedOverlay ? undefined : description}
      aria-hidden={hiddenForRaisedOverlay ? "true" : undefined}
      onAnimationEnd={hexShake ? event => {
        if (tornadoShakeKey && event.animationName === "board-tornado-hex-shake") onMotionComplete(tornadoShakeKey);
      } : undefined}
    >
      {raised && (
        <path
          className="terrain-hex-raised-shadow"
          d={`M${points.replace(/ /g, " L")}Z`}
          transform={`translate(0 ${tileElevation + 6})`}
          fill="#222a1f"
          stroke="#222a1f"
          strokeWidth="6"
          strokeLinejoin="round"
          opacity="0.16"
          pointerEvents="none"
        />
      )}
      {!isSeaTile && tile.terrain !== "fog" && <polygon
        points={points}
        transform={`translate(0 ${3 + (raised ? tileElevation : 0)})`}
        fill="#5c4d33"
        stroke="#5c4d33"
        strokeWidth="2.8"
        strokeLinejoin="round"
        opacity={raised ? "0.72" : "0.34"}
        pointerEvents="none"
      />}
      <polygon
        points={points}
        fill={terrain.fill}
        stroke={theme.border}
        strokeWidth={isSeaTile ? "1.6" : "2.7"}
        strokeLinejoin="round"
      />
      <polygon
        points={points}
        fill={`url(#${illustrationId}-texture)`}
        pointerEvents="none"
      />
      <polygon
        points={points}
        fill={`url(#${illustrationId}-${isSeaTile ? "sea-light" : "hex-light"})`}
        pointerEvents="none"
      />
      <g transform={`translate(${tile.x} ${tile.y})`}>
        <TerrainArtwork
          terrain={tile.terrain}
          theme={theme}
          clipPathId={`${illustrationId}-hex-clip`}
        />
      </g>
      {!isSeaTile && tile.terrain !== "fog" && (
        <polygon
          points={points}
          transform={`translate(${tile.x} ${tile.y}) scale(0.935) translate(${-tile.x} ${-tile.y})`}
          fill="none"
          stroke="#fffdf6"
          strokeOpacity="0.38"
          strokeWidth="1.2"
          strokeLinejoin="round"
          pointerEvents="none"
        />
      )}
      {robberHere && (
        <polygon
          points={points}
          fill="#1c2a24"
          fillOpacity="0.22"
          pointerEvents="none"
        />
      )}
      {tornadoHere && (
        <polygon
          className={hexTintAnimating ? "board-tornado-hex-tint" : undefined}
          style={hexTintAnimating ? tornadoLandingDelayStyle : undefined}
          points={points}
          fill={isSeaTile ? "#133345" : "#233540"}
          fillOpacity={isSeaTile ? "0.18" : "0.2"}
          pointerEvents="none"
          onAnimationEnd={hexTintAnimating ? event => {
            if (tornadoTintKey && event.animationName === "board-tornado-hex-tint") onMotionComplete(tornadoTintKey);
          } : undefined}
        />
      )}
      {!isSeaTile && (
        <text
          x={tile.x}
          y={tile.y + 42.5}
          textAnchor="middle"
          fill={terrain.ink}
          fillOpacity="0.9"
          fontSize="6.8"
          fontWeight="700"
          letterSpacing="1.6"
        >
          {terrainLabel}
        </text>
      )}
      {number !== null && !peekingThisTile && (
        <NumberToken
          x={tile.x}
          y={tile.y}
          number={number}
          matchesRoll={matchesRoll}
          blocked={blocked}
          blockedShake={blockedShake}
          illustrationId={illustrationId}
        />
      )}
      {fogRevealVeilKey !== null && (
        <g
          key={`fog-reveal-${fogRevealVeilKey}`}
          className="fog-reveal-veil"
          aria-hidden="true"
          onAnimationEnd={event => {
            // Remove the veil once it has lifted so later DOM reordering (for example
            // dice-roll highlights) cannot restart the finished animation.
            if (event.animationName === "fog-lift") {
              onFogLiftComplete(fogRevealVeilKey);
            }
          }}
        >
          <polygon
            points={points}
            fill={theme.terrain.fog.fill}
            stroke={theme.border}
            strokeWidth="3"
            strokeLinejoin="round"
          />
          <polygon points={points} fill={`url(#${illustrationId}-texture)`} />
          <g transform={`translate(${tile.x} ${tile.y})`}>
            <TerrainArtwork terrain="fog" theme={theme} clipPathId={`${illustrationId}-hex-clip`} />
          </g>
        </g>
      )}
      {gildKey !== null && (
        <g
          key={gildKey}
          data-volcano-gilded={tile.id}
          aria-hidden="true"
          pointerEvents="none"
        >
          <polygon
            points={points}
            fill="#ffe26e"
            className="board-volcano-gild-flash"
          />
          <circle
            cx={tile.x}
            cy={tile.y}
            r="28"
            fill="none"
            stroke="#f7d05c"
            strokeWidth="3.6"
            className="board-volcano-gild-ring"
            onAnimationEnd={event => {
              if (event.animationName === "board-volcano-gild-ring") onMotionComplete(gildKey);
            }}
          />
          {VOLCANO_GILD_SPARKLES.map((sparkle, index) => (
            <g
              key={index}
              transform={`translate(${tile.x + sparkle.horizontal} ${tile.y + sparkle.vertical})`}
            >
              <path
                className="board-volcano-gild-sparkle"
                style={{ animationDelay: `${sparkle.delay}ms` }}
                d="M0-6 1.7-1.7 6 0 1.7 1.7 0 6-1.7 1.7-6 0-1.7-1.7Z"
                fill="#fff8cc"
                stroke="#c78d1c"
                strokeWidth="0.9"
              />
            </g>
          ))}
        </g>
      )}
      {selectedHighlight && (
        <polygon
          points={points}
          fill="none"
          stroke="#815b2b"
          strokeWidth="4"
          strokeLinejoin="round"
        />
      )}
    </g>
  );
});

export function useFogRevealHistory() {
  return useRef({
    terrains: new Map<string, Terrain>(),
    generations: new Map<string, number>(),
    completedVeils: new Set<string>(),
    version: 0,
  });
}

export function useBoardMotionHistory() {
  return useRef<BoardMotionTracker | null>(null);
}

export function resetBoardMotionHistory(history: ReturnType<typeof useBoardMotionHistory>) {
  history.current = createBoardMotionTracker();
}

const VICTORY_TARGETS = Array.from({ length: 11 }, (_, index) => index + 3);

const victoryTargetPillClassName = "inline-flex items-center gap-1.5 rounded-full border border-[#e3d3a8] bg-gradient-to-b from-[#fdf7e3] to-[#f3e7c2] px-2.5 py-1 text-[10px] font-bold uppercase tabular-nums tracking-[.08em] text-[#8b6425] shadow-[inset_0_1px_0_#fffdf5,0_1px_3px_#423d2814]";

function VictoryTargetLabel({ victoryTarget }: { victoryTarget: number }) {
  const translateText = useTranslation(boardTranslations);
  return <>
    <span className="whitespace-nowrap @max-[120px]:hidden">{translateText("{points} VP to win", { points: victoryTarget })}</span>
    <span className="hidden whitespace-nowrap @max-[120px]:inline">{translateText("{points} VP", { points: victoryTarget })}</span>
  </>;
}

export function VictoryTargetBadge({ victoryTarget, disabled = false, onChange }: {
  victoryTarget: number;
  disabled?: boolean;
  onChange: (points: number) => void;
}) {
  const translateText = useTranslation(boardTranslations);
  const listboxId = useId();
  const wrapper = useRef<HTMLSpanElement>(null);
  const badge = useRef<HTMLButtonElement>(null);
  const listbox = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [dropUp, setDropUp] = useState(false);

  function toggleOpen() {
    if (!open && badge.current && wrapper.current) {
      const badgeRect = badge.current.getBoundingClientRect();
      let clipTop = 0;
      let clipBottom = window.innerHeight;
      let node: HTMLElement | null = wrapper.current.parentElement;
      while (node) {
        const style = getComputedStyle(node);
        if ([style.overflow, style.overflowY, style.overflowX].some(value => value === "hidden" || value === "clip")) {
          const clipRect = node.getBoundingClientRect();
          clipTop = clipRect.top;
          clipBottom = clipRect.bottom;
          break;
        }
        node = node.parentElement;
      }
      const popupHeight = 170;
      setDropUp(clipBottom - badgeRect.bottom < popupHeight && badgeRect.top - clipTop > clipBottom - badgeRect.bottom);
    }
    setOpen(current => !current);
  }

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      if (!wrapper.current?.contains(event.target as Node | null)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    // Safari can blur a menu control before delivering a tapped item's click.
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [open]);

  function focusTargetOption(index: number) {
    const options = listbox.current?.querySelectorAll<HTMLButtonElement>("[role='option']");
    if (!options?.length) return;
    options[Math.max(0, Math.min(options.length - 1, index))]?.focus();
  }

  function selectTarget(points: number) {
    setOpen(false);
    badge.current?.focus({ preventScroll: true });
    if (points !== victoryTarget) onChange(points);
  }

  return (
    <span ref={wrapper} className="pointer-events-auto relative inline-flex">
      <button
        ref={badge}
        type="button"
        aria-label={translateText("Victory points to win")}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        title={translateText("Victory points to win")}
        disabled={disabled}
        onClick={() => toggleOpen()}
        onKeyDown={event => {
          if (event.key === "Escape" && open) {
            event.preventDefault();
            setOpen(false);
            return;
          }
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          if (open) {
            const options = Array.from(listbox.current?.querySelectorAll("[role='option']") ?? []);
            focusTargetOption(options.findIndex(option => option.getAttribute("aria-selected") === "true"));
            return;
          }
          const next = VICTORY_TARGETS[VICTORY_TARGETS.indexOf(victoryTarget) + (event.key === "ArrowDown" ? 1 : -1)];
          if (next !== undefined) onChange(next);
        }}
        className={`${victoryTargetPillClassName} min-h-11 cursor-pointer transition-colors hover:border-[#cbb37c] hover:from-[#fcf4de] hover:to-[#efe0b5] @max-[80px]:gap-1 @max-[80px]:px-1 @max-[64px]:[&>svg]:hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#886636]`}
      >
        <TrophyIcon className="h-3 w-3 shrink-0 text-[#b58a2d]" />
        <VictoryTargetLabel victoryTarget={victoryTarget} />
        <ChevronDownIcon className="h-3 w-3 shrink-0 opacity-75 @max-[119px]:hidden" />
      </button>
      {open && (
        <div
          ref={listbox}
          id={listboxId}
          role="listbox"
          aria-label={translateText("Victory points to win")}
          className={`absolute left-1/2 z-50 grid w-52 -translate-x-1/2 grid-cols-4 gap-1 rounded-xl border border-line bg-paper p-1.5 shadow-xl ${dropUp ? "bottom-full mb-1" : "top-full mt-1"}`}
          onKeyDown={event => {
            if (event.key === "Escape") {
              event.preventDefault();
              setOpen(false);
              badge.current?.focus();
              return;
            }
            const options = Array.from(listbox.current?.querySelectorAll<HTMLButtonElement>("[role='option']") ?? []);
            const index = options.findIndex(option => option === document.activeElement);
            const deltas = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 } as const;
            if (event.key in deltas) {
              event.preventDefault();
              focusTargetOption(index + deltas[event.key as keyof typeof deltas]);
            } else if (event.key === "Home") {
              event.preventDefault();
              focusTargetOption(0);
            } else if (event.key === "End") {
              event.preventDefault();
              focusTargetOption(options.length - 1);
            }
          }}
        >
          {VICTORY_TARGETS.map(points => (
            <button
              key={points}
              type="button"
              role="option"
              aria-selected={points === victoryTarget}
              className="flex min-h-11 cursor-pointer items-center justify-center rounded-lg px-2 text-sm font-semibold tabular-nums hover:bg-moss aria-selected:bg-forest"
              onClick={() => selectTarget(points)}
            >
              {points}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

type ConfirmationLayoutMetrics = {
  mapScale: number;
  mapOriginHorizontal: number;
  mapOriginVertical: number;
  viewportLeft: number;
  viewportTop: number;
  viewportClientWidth: number;
  viewportClientHeight: number;
  viewportClientLeft: number;
  viewportClientTop: number;
  surfaceLeft: number;
  surfaceTop: number;
  surfaceClientLeft: number;
  surfaceClientTop: number;
  popupWidth: number;
  popupHeight: number;
};

const INITIAL_CONFIRMATION_STYLE: CSSProperties = {
  position: "absolute",
  left: 0,
  top: 0,
  visibility: "hidden",
};

export const Board = memo(function Board({
  board,
  fogRevealHistory,
  boardMotionHistory,
  players,
  robberTileId,
  pirateTileId,
  tornadoTileId,
  tornadoRemoved = false,
  revealTornadoInFog = false,
  routeMode,
  sabotageMode = false,
  lastEruption = null,
  pirateIndicator,
  legalVertexIds = EMPTY_STRING_LIST,
  legalEdgeIds = EMPTY_STRING_LIST,
  legalTileIds = EMPTY_STRING_LIST,
  tileSelectionMode = "robber",
  showBlockedSettlementLocations = false,
  fillBoardWithWater = false,
  producingTileIds = EMPTY_STRING_LIST,
  suppressedHarvestTileId,
  suppressedHarvestVertexIds,
  rolledNumber,
  selectedId,
  confirmation,
  onSelect,
  onChangeTheme,
  onCustomizeMap,
  customizeMapNeedsAttention = false,
  customizeMapDisabled = false,
  headerControls,
  interactive = true,
  compact = false,
  fit = false,
  victoryTarget,
  onChangeVictoryTarget,
  victoryTargetDisabled = false,
}: {
  board: BoardState;
  fogRevealHistory?: ReturnType<typeof useFogRevealHistory>;
  boardMotionHistory?: ReturnType<typeof useBoardMotionHistory>;
  players: (Pick<Player, "id" | "name" | "color" | "control"> & { blessed?: boolean })[];
  robberTileId?: string;
  pirateTileId?: string | null;
  tornadoTileId?: string | null;
  tornadoRemoved?: boolean;
  revealTornadoInFog?: boolean;
  routeMode?: "road" | "ship" | "move-ship" | null;
  sabotageMode?: boolean;
  lastEruption?: VolcanoEruption | null;
  pirateIndicator?: {
    onBoard: boolean;
    enabled: boolean;
    onSelect: () => void;
  };
  legalVertexIds?: string[];
  legalEdgeIds?: string[];
  legalTileIds?: string[];
  tileSelectionMode?: "setup" | "robber" | "volcano-gold";
  showBlockedSettlementLocations?: boolean;
  fillBoardWithWater?: boolean;
  producingTileIds?: string[];
  suppressedHarvestTileId?: string | null;
  suppressedHarvestVertexIds?: string[];
  rolledNumber?: number;
  selectedId?: string | null;
  confirmation?: {
    title: string;
    player?: { name: string; color: string };
    onConfirm: () => void;
    onCancel: () => void;
    choices?: { label: string; icon?: ReactNode; onConfirm: () => void }[];
  };
  onSelect?: (kind: "vertex" | "edge" | "tile", id: string) => void;
  onChangeTheme?: () => void;
  onCustomizeMap?: () => void;
  customizeMapNeedsAttention?: boolean;
  customizeMapDisabled?: boolean;
  headerControls?: ReactNode;
  interactive?: boolean;
  compact?: boolean;
  fit?: boolean;
  victoryTarget?: number;
  onChangeVictoryTarget?: (points: number) => void;
  victoryTargetDisabled?: boolean;
}) {
  const { language } = useLanguage();
  const translateText = useTranslation(boardTranslations);
  const translateCustomMapText = useTranslation(customMapTranslations);
  const theme = useBoardTheme();
  const illustrationId = useId().replace(/:/g, "");
  const terrainIllustrationId = `${illustrationId}-terrain`;
  const raisedIllustrationId = `${illustrationId}-raised`;
  const effectsIllustrationId = `${illustrationId}-fx`;
  const surfaceReference = useRef<HTMLDivElement>(null);
  const viewportReference = useRef<HTMLDivElement>(null);
  const mapReference = useRef<SVGSVGElement>(null);
  const confirmationReference = useRef<HTMLDivElement>(null);
  const confirmButtonReference = useRef<HTMLButtonElement>(null);
  const focusedConfirmationSelectionReference = useRef<string | null>(null);
  const keyboardTargetReference = useRef<{ id: string; key: string } | null>(null);
  const pointerActivatingTargetReference = useRef<string | null>(null);
  const panReference = useRef<{
    x: number;
    y: number;
    left: number;
    top: number;
  } | null>(null);
  const zoomCenterReference = useRef({ x: 0.5, y: 0.5 });
  const [zoom, setZoom] = useState(1);
  const [viewportSize, setViewportSize] = useState({ width: 710, height: 674 });
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [peekedTileId, setPeekedTileId] = useState<string | null>(null);
  const boardTopology = useMemo(() => {
    const nextVerticesById = new Map(board.vertices.map((vertex) => [vertex.id, vertex]));
    const nextTilesById = new Map(board.tiles.map((tile) => [tile.id, tile]));
    let maxHorizontal = 355;
    let maxVertical = 337;
    for (const vertex of board.vertices) {
      const horizontalExtent = Math.abs(vertex.x) + 85;
      const verticalExtent = Math.abs(vertex.y) + 85;
      if (horizontalExtent > maxHorizontal) maxHorizontal = horizontalExtent;
      if (verticalExtent > maxVertical) maxVertical = verticalExtent;
    }
    const nextViewWidth = maxHorizontal * 2;
    const nextViewHeight = maxVertical * 2;
    const nextTilePointsById = new Map<string, string>();
    const nextTileBoundsById = new Map<string, {
      minimumHorizontal: number;
      maximumHorizontal: number;
      minimumVertical: number;
      maximumVertical: number;
    }>();
    for (const tile of board.tiles) {
      let minimumHorizontal = Infinity;
      let maximumHorizontal = -Infinity;
      let minimumVertical = Infinity;
      let maximumVertical = -Infinity;
      const pointStrings: string[] = [];
      for (const id of tile.vertexIds) {
        const vertex = nextVerticesById.get(id)!;
        if (vertex.x < minimumHorizontal) minimumHorizontal = vertex.x;
        if (vertex.x > maximumHorizontal) maximumHorizontal = vertex.x;
        if (vertex.y < minimumVertical) minimumVertical = vertex.y;
        if (vertex.y > maximumVertical) maximumVertical = vertex.y;
        pointStrings.push(`${vertex.x},${vertex.y}`);
      }
      nextTilePointsById.set(tile.id, pointStrings.join(" "));
      nextTileBoundsById.set(tile.id, {
        minimumHorizontal,
        maximumHorizontal,
        minimumVertical,
        maximumVertical,
      });
    }
    const nextEdgeGeometry = board.edges.map((edge) => {
      const start = nextVerticesById.get(edge.vertexIds[0])!;
      const end = nextVerticesById.get(edge.vertexIds[1])!;
      return {
        edge,
        start,
        end,
        x: (start.x + end.x) / 2,
        y: (start.y + end.y) / 2,
        rotation: edgeRotation(start, end),
        coastal: edgeTiles(board, edge).filter(tile => tile.terrain !== "sea" && tile.terrain !== "fog").length === 1,
      };
    });
    const nextCoastalEdges = nextEdgeGeometry.filter(({ coastal }) => coastal);
    const nextEdgeGeometryById = new Map(nextEdgeGeometry.map((entry) => [entry.edge.id, entry]));
    const nextVisiblePorts = board.ports.filter(port => isPortRevealed(board, port));
    const nextVisiblePortAnchors = nextVisiblePorts.map((port) => ({ port, anchor: portAnchor(board, port) }));
    const nextHiddenNumberIds = new Set(hiddenNumberTileIds(board));
    return {
      verticesById: nextVerticesById,
      tilesById: nextTilesById,
      halfWidth: maxHorizontal,
      halfHeight: maxVertical,
      viewWidth: nextViewWidth,
      viewHeight: nextViewHeight,
      tilePointsById: nextTilePointsById,
      tileBoundsById: nextTileBoundsById,
      edgeGeometry: nextEdgeGeometry,
      coastalEdges: nextCoastalEdges,
      edgeGeometryById: nextEdgeGeometryById,
      visiblePorts: nextVisiblePorts,
      visiblePortAnchors: nextVisiblePortAnchors,
      hiddenNumberIds: nextHiddenNumberIds,
    };
  }, [board]);
  const {
    verticesById,
    tilesById,
    halfWidth,
    halfHeight,
    viewWidth,
    viewHeight,
    tilePointsById,
    tileBoundsById,
    edgeGeometry,
    coastalEdges,
    edgeGeometryById,
    visiblePorts,
    visiblePortAnchors,
    hiddenNumberIds,
  } = boardTopology;
  const playersById = useMemo(
    () => new Map(players.map((player) => [player.id, player])),
    [players],
  );
  const localFogRevealHistory = useFogRevealHistory();
  const fogRevealState = fogRevealHistory ?? localFogRevealHistory;
  const [fogRevealRevision, setFogRevealRevision] = useState(0);
  const fogReveals = useMemo(() => {
    const { terrains, generations } = fogRevealState.current;
    // A genuine reveal only turns fog tiles into their discovered terrain; any other terrain
    // change or tile-set change means a different map (variant switch, new code, restart),
    // which must restart tracking instead of playing reveal animations.
    const replacedMap = board.tiles.some(tile => {
      const previous = terrains.get(tile.id);
      return previous !== undefined &&
        previous !== tile.terrain &&
        !(previous === "fog" && tile.terrain !== "fog") &&
        !(previous === "volcano" && tile.terrain === "gold");
    }) || board.tiles.length !== terrains.size;
    if (replacedMap) {
      fogRevealState.current.generations = new Map();
      fogRevealState.current.completedVeils.clear();
      fogRevealState.current.version++;
    } else {
      for (const tile of board.tiles) {
        if (terrains.get(tile.id) === "fog" && tile.terrain !== "fog") {
          generations.set(tile.id, (generations.get(tile.id) ?? 0) + 1);
        }
      }
    }
    fogRevealState.current.terrains = new Map(board.tiles.map((tile) => [tile.id, tile.terrain]));
    return { generations: fogRevealState.current.generations, version: fogRevealState.current.version };
  }, [board, fogRevealState]);
  const canSelect = interactive && Boolean(onSelect);
  const legalVertices = useMemo(() => new Set(canSelect ? legalVertexIds : EMPTY_STRING_LIST), [canSelect, legalVertexIds]);
  const legalEdges = useMemo(() => new Set(canSelect ? legalEdgeIds : EMPTY_STRING_LIST), [canSelect, legalEdgeIds]);
  const legalTiles = useMemo(() => new Set(canSelect ? legalTileIds : EMPTY_STRING_LIST), [canSelect, legalTileIds]);
  const rolledRaisedTileIds = useMemo(
    () => new Set(
      board.tiles
        .filter((tile) => tile.terrain !== "fog" && tile.number !== null && tile.number === rolledNumber)
        .map((tile) => tile.id),
    ),
    [board.tiles, rolledNumber],
  );
  const raisedTileIds = useMemo(
    () => new Set(
      board.tiles
        .filter((tile) =>
          rolledRaisedTileIds.has(tile.id) ||
          (legalTiles.has(tile.id) && (selectedId === tile.id || focusedId === tile.id)),
        )
        .map((tile) => tile.id),
    ),
    [board.tiles, rolledRaisedTileIds, legalTiles, selectedId, focusedId],
  );
  const selectedNonLegalTileId = selectedId && tilesById.has(selectedId) && !legalTiles.has(selectedId)
    ? selectedId
    : null;
  const blockedVertices = useMemo(
    () => showBlockedSettlementLocations ? blockedSettlementVertices(board) : EMPTY_STRING_LIST,
    [board, showBlockedSettlementLocations],
  );
  const peekedTile = peekedTileId === null ? undefined : tilesById.get(peekedTileId);
  const peekedTileRaised = peekedTile !== undefined && raisedTileIds.has(peekedTile.id);
  const mapWidth = fit
    ? Math.min(viewportSize.width, (viewportSize.height * viewWidth) / viewHeight)
    : viewportSize.width;
  const mapBoxWidth = fit ? Math.max(viewportSize.width, mapWidth * zoom) : 0;
  const mapBoxHeight = fit ? Math.max(viewportSize.height, (mapWidth * zoom * viewHeight) / viewWidth) : 0;
  const boardRenderScale = fit && mapBoxWidth > 0 && mapBoxHeight > 0
    ? Math.min(mapBoxWidth / viewWidth, mapBoxHeight / viewHeight)
    : 0;
  const fxViewportStyle: CSSProperties = fit && boardRenderScale > 0
    ? { width: `${viewWidth * boardRenderScale}px`, height: `${viewHeight * boardRenderScale}px` }
    : { width: "100%", height: "100%" };
  const hitRadius = Math.max(20, (22 * viewWidth) / (mapWidth * zoom));
  const { legalEdgeList, legalEdgeRadii, legalVertexList, legalVertexRadii } = useMemo(() => {
    const nextLegalEdgeList = legalEdges.size > 0
      ? edgeGeometry.filter(({ edge }) => legalEdges.has(edge.id))
      : [];
    const nextLegalVertexList = legalVertices.size > 0
      ? board.vertices.filter((vertex) => legalVertices.has(vertex.id))
      : [];
    const edgeRadii = new Map<string, number>();
    if (nextLegalEdgeList.length > 0) {
      for (const entry of nextLegalEdgeList) {
        let radius = hitRadius;
        for (const other of nextLegalEdgeList) {
          if (other.edge.id === entry.edge.id) continue;
          const distance = Math.hypot(other.x - entry.x, other.y - entry.y) - 1;
          if (distance < radius) radius = distance;
        }
        for (const vertex of nextLegalVertexList) {
          const distance = Math.hypot(vertex.x - entry.x, vertex.y - entry.y) * 0.5;
          if (distance < radius) radius = distance;
        }
        edgeRadii.set(entry.edge.id, radius);
      }
    }
    const vertexRadii = new Map<string, number>();
    if (nextLegalVertexList.length > 0) {
      for (const vertex of nextLegalVertexList) {
        let radius = hitRadius;
        for (const other of nextLegalVertexList) {
          if (other.id === vertex.id) continue;
          const distance = Math.hypot(other.x - vertex.x, other.y - vertex.y) - 1;
          if (distance < radius) radius = distance;
        }
        for (const edge of nextLegalEdgeList) {
          const distance = Math.hypot(edge.x - vertex.x, edge.y - vertex.y) * 0.5;
          if (distance < radius) radius = distance;
        }
        vertexRadii.set(vertex.id, radius);
      }
    }
    return {
      legalEdgeList: nextLegalEdgeList,
      legalEdgeRadii: edgeRadii,
      legalVertexList: nextLegalVertexList,
      legalVertexRadii: vertexRadii,
    };
  }, [board.vertices, edgeGeometry, legalEdges, legalVertices, hitRadius]);
  const localMotionReference = useBoardMotionHistory();
  const motionReference = boardMotionHistory ?? localMotionReference;
  if (motionReference.current === null) motionReference.current = createBoardMotionTracker();
  const [motionRevision, setMotionRevision] = useState(0);
  const producingKey = producingTileIds.join(",");
  const suppressedHarvestKey = suppressedHarvestVertexIds
    ? `${suppressedHarvestTileId ?? ""}:${suppressedHarvestVertexIds.join(",")}`
    : "";
  const blessedKey = players.filter(player => player.blessed).map(player => player.id).sort().join(",");
  const visibleTornadoTile = tornadoTileId
    ? (() => {
      const tile = tilesById.get(tornadoTileId);
      return tile && (revealTornadoInFog || tile.terrain !== "fog") ? tile : undefined;
    })()
    : undefined;
  const hiddenTornadoTileId = !visibleTornadoTile && tornadoTileId
    ? (() => {
      const tile = tilesById.get(tornadoTileId);
      return tile && tile.terrain === "fog" ? tile.id : undefined;
    })()
    : undefined;
  const completeMotionKey = useCallback((key: string) => {
    const tracker = motionReference.current!;
    if (tracker.completedKeys.has(key)) return;
    tracker.completedKeys.add(key);
    setMotionRevision(current => current + 1);
  }, [motionReference]);
  const handleFogLiftComplete = useCallback((veilKey: string) => {
    fogRevealState.current.completedVeils.add(veilKey);
    setFogRevealRevision(current => current + 1);
  }, [fogRevealState]);
  const boardMotion = useMemo(() => {
    const tracker = motionReference.current!;
    const sameInput = tracker.initialized &&
      tracker.lastBoard === board &&
      tracker.lastRobberTileId === robberTileId &&
      tracker.lastPirateTileId === pirateTileId &&
      tracker.lastTornadoTileId === visibleTornadoTile?.id &&
      tracker.lastHiddenTornadoTileId === hiddenTornadoTileId &&
      tracker.lastRolledNumber === rolledNumber &&
      tracker.lastProducingKey === producingKey &&
      tracker.lastSuppressedHarvestKey === suppressedHarvestKey &&
      tracker.lastBlessedKey === blessedKey;

    if (!sameInput) {
      const currentBlessedPlayerIds = new Set(players.filter(player => player.blessed).map(player => player.id));
      const currentBuildings = new Map<string, BuildingSnapshot>();
      for (const vertex of board.vertices) {
        if (vertex.building) {
          currentBuildings.set(vertex.id, {
            playerId: vertex.building.playerId,
            kind: vertex.building.kind,
            horizontal: vertex.x,
            vertical: vertex.y,
          });
        }
      }
      const currentEdges = new Map<string, EdgeSnapshot>();
      for (const item of edgeGeometry) {
        if (item.edge.playerId) {
          currentEdges.set(item.edge.id, {
            playerId: item.edge.playerId,
            kind: item.edge.kind === "ship" ? "ship" : "road",
            horizontal: item.x,
            vertical: item.y,
            rotation: item.rotation,
            start: { x: item.start.x, y: item.start.y },
            end: { x: item.end.x, y: item.end.y },
          });
        }
      }
      const currentVisiblePortEdgeIds = new Set(visiblePorts.map(port => port.edgeId));
      const currentTileCoordinates = new Map(
        board.tiles.map(tile => [tile.id, { horizontal: tile.x, vertical: tile.y }]),
      );
      const currentTileTerrains = new Map(board.tiles.map(tile => [tile.id, tile.terrain]));

      const removedShips: { edgeId: string; snapshot: EdgeSnapshot }[] = [];
      const removedRoads: { edgeId: string; snapshot: EdgeSnapshot }[] = [];
      const removedBuildings: { vertexId: string; snapshot: BuildingSnapshot }[] = [];
      const downgradedCities: { vertexId: string; snapshot: BuildingSnapshot }[] = [];
      const addedShips: { edgeId: string; snapshot: EdgeSnapshot }[] = [];
      const addedRoads: string[] = [];

      if (tracker.initialized) {
        for (const [vertexId, previousBuilding] of tracker.buildings) {
          const nextBuilding = currentBuildings.get(vertexId);
          if (!nextBuilding) {
            removedBuildings.push({ vertexId, snapshot: previousBuilding });
          } else if (previousBuilding.kind === "city" && nextBuilding.kind === "settlement" && previousBuilding.playerId === nextBuilding.playerId) {
            downgradedCities.push({ vertexId, snapshot: previousBuilding });
          }
        }
        for (const [edgeId, previousEdge] of tracker.edges) {
          const nextEdge = currentEdges.get(edgeId);
          if (!nextEdge) {
            if (previousEdge.kind === "ship") removedShips.push({ edgeId, snapshot: previousEdge });
            else removedRoads.push({ edgeId, snapshot: previousEdge });
          }
        }
        for (const [edgeId, nextEdge] of currentEdges) {
          if (!tracker.edges.has(edgeId)) {
            if (nextEdge.kind === "ship") addedShips.push({ edgeId, snapshot: nextEdge });
            else addedRoads.push(edgeId);
          }
        }
      }

      const validSingleShipMove = removedShips.length === 1 &&
        addedShips.length === 1 &&
        removedShips[0]!.snapshot.playerId === addedShips[0]!.snapshot.playerId;

      const removedNonMovedShips = validSingleShipMove ? [] : removedShips;
      const tornadoMoved = visibleTornadoTile?.id !== tracker.lastTornadoTileId;
      const tornadoLanded = Boolean(visibleTornadoTile) && tornadoMoved;
      const tornadoStruckVertexIds = new Set(tornadoLanded ? visibleTornadoTile!.vertexIds : []);
      const tornadoRouteEdgeIds = new Set(tornadoLanded
        ? edgeGeometry.filter(({ edge }) => edge.vertexIds.every(id => visibleTornadoTile!.vertexIds.includes(id))).map(({ edge }) => edge.id)
        : []);
      const tornadoRemovedCount = removedBuildings.filter(({ vertexId }) => tornadoStruckVertexIds.has(vertexId)).length +
        [...removedRoads, ...removedNonMovedShips].filter(({ edgeId }) => tornadoRouteEdgeIds.has(edgeId)).length;
      const nonTornadoDowngradedCount = downgradedCities.filter(({ vertexId }) => !tornadoStruckVertexIds.has(vertexId)).length;
      const totalDestroyedCount = removedBuildings.length + removedRoads.length + removedNonMovedShips.length - tornadoRemovedCount;
      const sabotageRemoval = !tornadoMoved &&
        totalDestroyedCount > 0 &&
        totalDestroyedCount <= 2 &&
        addedRoads.length === 0 &&
        (validSingleShipMove || addedShips.length === 0);

      const replacedBoard = !tracker.initialized ||
        board.tiles.length !== tracker.tileTerrains.size ||
        board.tiles.some(tile => {
          const previousTerrain = tracker.tileTerrains.get(tile.id);
          return previousTerrain !== undefined &&
            previousTerrain !== tile.terrain &&
            !(previousTerrain === "fog" && tile.terrain !== "fog") &&
            !(previousTerrain === "volcano" && tile.terrain === "gold");
        }) ||
        (totalDestroyedCount > 0 && !sabotageRemoval) ||
        (tornadoMoved && (totalDestroyedCount > 0 || nonTornadoDowngradedCount > 0));

      if (replacedBoard) {
        tracker.version++;
        tracker.newSettlements.clear();
        tracker.upgradedCities.clear();
        tracker.gildedTiles.clear();
        tracker.newRoads.clear();
        tracker.newShips.clear();
        tracker.movedShips.clear();
        tracker.newPorts.clear();
        tracker.robberTravel = null;
        tracker.pirateTravel = null;
        tracker.pirateEnterGeneration = null;
        tracker.tornadoTravel = null;
        tracker.tornadoEnter = null;
        tracker.tornadoExit = null;
        tracker.tornadoLanding = null;
        tracker.tornadoTouchdown = visibleTornadoTile
          ? planTornadoTouchdown(hashText(visibleTornadoTile.id), visibleTornadoTile.number !== null)
          : null;
        tracker.tornadoSparedVertices = [];
        tracker.blockedRollGeneration = null;
        tracker.harvestBursts = [];
        tracker.sabotageBursts = [];
        tracker.blessingBursts = [];
        tracker.completedKeys.clear();
      } else {
        for (const tile of board.tiles) {
          if (tracker.tileTerrains.get(tile.id) === "volcano" && tile.terrain === "gold") {
            tracker.gildedTiles.set(tile.id, ++tracker.generation);
          }
        }
        const pendingBlessingBursts = tracker.blessingBursts.filter(burst => !tracker.completedKeys.has(burst.key));
        const newlyBlessedPlayerIds = [...currentBlessedPlayerIds].filter(id => !tracker.blessedPlayerIds.has(id));
        if (newlyBlessedPlayerIds.length > 0) {
          const blessingGeneration = ++tracker.generation;
          let burstIndex = 0;
          for (const vertex of board.vertices) {
            if (!vertex.building || !newlyBlessedPlayerIds.includes(vertex.building.playerId)) continue;
            pendingBlessingBursts.push({
              key: `${tracker.version}:blessing:${blessingGeneration}:${vertex.id}`,
              vertexId: vertex.id,
              horizontal: vertex.x,
              vertical: vertex.y,
              index: burstIndex++,
            });
          }
        }
        tracker.blessingBursts = pendingBlessingBursts;
        for (const [vertexId, current] of currentBuildings) {
          const previous = tracker.buildings.get(vertexId);
          if (!previous && current.kind === "settlement") {
            tracker.newSettlements.set(vertexId, ++tracker.generation);
          } else if (previous?.kind !== "city" && current.kind === "city") {
            tracker.newSettlements.delete(vertexId);
            tracker.upgradedCities.set(vertexId, ++tracker.generation);
          }
        }

        if (visibleTornadoTile && tornadoLanded) {
          tracker.tornadoExit = null;
          const nextCoordinate = currentTileCoordinates.get(visibleTornadoTile.id);
          const previousCoordinate = tracker.lastTornadoTileId
            ? tracker.tileCoordinates.get(tracker.lastTornadoTileId)
            : undefined;
          const uncoveredFromFog = tracker.tileTerrains.get(visibleTornadoTile.id) === "fog";
          const destinationSea = visibleTornadoTile.terrain === "sea";
          const landingGeneration = ++tracker.generation;
          const nextTouchdown = planTornadoTouchdown(
            hashText(`${visibleTornadoTile.id}:${landingGeneration}`),
            visibleTornadoTile.number !== null,
          );
          const previousTouchdown = tracker.tornadoTouchdown ?? {
            horizontal: TORNADO_FUNNEL_GROUND_HORIZONTAL_OFFSET,
            vertical: TORNADO_FUNNEL_GROUND_OFFSET,
            mirrored: false,
          };
          tracker.tornadoTouchdown = nextTouchdown;
          if (previousCoordinate && nextCoordinate) {
            const previousFunnelX = previousCoordinate.horizontal + previousTouchdown.horizontal;
            const previousFunnelY = previousCoordinate.vertical + previousTouchdown.vertical;
            const nextFunnelX = nextCoordinate.horizontal + nextTouchdown.horizontal;
            const nextFunnelY = nextCoordinate.vertical + nextTouchdown.vertical;
            tracker.tornadoTravel = {
              horizontal: previousFunnelX - nextFunnelX,
              vertical: previousFunnelY - nextFunnelY,
              generation: landingGeneration,
              fromSea: tracker.lastTornadoTileId
                ? tracker.tileTerrains.get(tracker.lastTornadoTileId) === "sea"
                : false,
              seed: hashText(`${visibleTornadoTile.id}:${landingGeneration}:weave`),
            };
            tracker.tornadoEnter = null;
            tracker.tornadoLanding = {
              generation: landingGeneration,
              tileId: visibleTornadoTile.id,
              funnelHorizontal: nextFunnelX,
              funnelVertical: nextFunnelY,
              impactDelay: TORNADO_TRAVEL_DURATION,
              sea: destinationSea,
              mirrored: nextTouchdown.mirrored,
            };
          } else if (nextCoordinate && !uncoveredFromFog) {
            tracker.tornadoTravel = null;
            const adjacentNeighbors = adjacentTiles(board, visibleTornadoTile);
            const exactHiddenOrigin = tracker.lastHiddenTornadoTileId
              ? adjacentNeighbors.find(tile => tile.id === tracker.lastHiddenTornadoTileId)
              : undefined;
            const adjacentFogTiles = adjacentNeighbors.filter(tile => tile.terrain === "fog");
            const originFogTile = exactHiddenOrigin ?? (adjacentFogTiles.length > 0
              ? adjacentFogTiles[hashText(`${visibleTornadoTile.id}:${landingGeneration}:emerge`) % adjacentFogTiles.length]
              : undefined);
            const fogCoordinate = originFogTile ? currentTileCoordinates.get(originFogTile.id) : undefined;
            const toFunnelX = nextCoordinate.horizontal + nextTouchdown.horizontal;
            const toFunnelY = nextCoordinate.vertical + nextTouchdown.vertical;
            if (originFogTile && fogCoordinate) {
              const fogStart = planTornadoTouchdown(
                hashText(`${originFogTile.id}:${landingGeneration}:emerge-spot`),
                false,
              );
              const fromFunnelX = fogCoordinate.horizontal + fogStart.horizontal;
              const fromFunnelY = fogCoordinate.vertical + fogStart.vertical;
              tracker.tornadoEnter = {
                generation: landingGeneration,
                travelHorizontal: fromFunnelX - toFunnelX,
                travelVertical: fromFunnelY - toFunnelY,
                seed: hashText(`${visibleTornadoTile.id}:${landingGeneration}:enter`),
              };
            } else {
              tracker.tornadoEnter = {
                generation: landingGeneration,
                travelHorizontal: 0,
                travelVertical: 0,
                seed: 0,
              };
            }
            tracker.tornadoLanding = {
              generation: landingGeneration,
              tileId: visibleTornadoTile.id,
              funnelHorizontal: toFunnelX,
              funnelVertical: toFunnelY,
              impactDelay: TORNADO_ENTER_DURATION,
              sea: destinationSea,
              mirrored: nextTouchdown.mirrored,
            };
          } else {
            tracker.tornadoTravel = null;
            tracker.tornadoEnter = {
              generation: landingGeneration,
              travelHorizontal: 0,
              travelVertical: 0,
              seed: 0,
            };
            tracker.tornadoLanding = null;
          }
        } else if (!visibleTornadoTile) {
          if (tracker.lastTornadoTileId) {
            const previousCoordinate = tracker.tileCoordinates.get(tracker.lastTornadoTileId);
            const exitTouchdown = tracker.tornadoTouchdown ?? {
              horizontal: TORNADO_FUNNEL_GROUND_HORIZONTAL_OFFSET,
              vertical: TORNADO_FUNNEL_GROUND_OFFSET,
              mirrored: false,
            };
            const exitGeneration = ++tracker.generation;
            const previousTile = board.tiles.find(tile => tile.id === tracker.lastTornadoTileId);
            const exactFogTile = tornadoTileId
              ? board.tiles.find(tile => tile.id === tornadoTileId && tile.terrain === "fog")
              : undefined;
            const adjacentFogTiles = previousTile
              ? adjacentTiles(board, previousTile).filter(tile => tile.terrain === "fog")
              : [];
            const destinationFogTile = tornadoRemoved
              ? undefined
              : exactFogTile ?? (adjacentFogTiles.length > 0
                ? adjacentFogTiles[hashText(`${tracker.lastTornadoTileId}:${exitGeneration}`) % adjacentFogTiles.length]
                : undefined);
            const fogCoordinate = destinationFogTile
              ? currentTileCoordinates.get(destinationFogTile.id)
              : undefined;
            if (previousCoordinate && fogCoordinate && destinationFogTile) {
              const fogLanding = planTornadoTouchdown(hashText(`${destinationFogTile.id}:${exitGeneration}`), false);
              const destinationTouchdown: TornadoTouchdown = {
                horizontal: fogLanding.horizontal,
                vertical: fogLanding.vertical,
                mirrored: exitTouchdown.mirrored,
              };
              const fromFunnelX = previousCoordinate.horizontal + exitTouchdown.horizontal;
              const fromFunnelY = previousCoordinate.vertical + exitTouchdown.vertical;
              const toFunnelX = fogCoordinate.horizontal + destinationTouchdown.horizontal;
              const toFunnelY = fogCoordinate.vertical + destinationTouchdown.vertical;
              const destinationOrigin = tornadoTokenOrigin(
                { x: fogCoordinate.horizontal, y: fogCoordinate.vertical },
                destinationTouchdown,
              );
              tracker.tornadoExit = {
                horizontal: destinationOrigin.x,
                vertical: destinationOrigin.y,
                funnelHorizontal: toFunnelX,
                funnelVertical: toFunnelY,
                travelHorizontal: fromFunnelX - toFunnelX,
                travelVertical: fromFunnelY - toFunnelY,
                generation: exitGeneration,
                seed: hashText(`${destinationFogTile.id}:${exitGeneration}:exit`),
                sea: tracker.tileTerrains.get(tracker.lastTornadoTileId) === "sea",
                mirrored: exitTouchdown.mirrored,
              };
            } else if (previousCoordinate) {
              const exitOrigin = tornadoTokenOrigin(
                { x: previousCoordinate.horizontal, y: previousCoordinate.vertical },
                exitTouchdown,
              );
              tracker.tornadoExit = {
                horizontal: exitOrigin.x,
                vertical: exitOrigin.y,
                funnelHorizontal: previousCoordinate.horizontal + exitTouchdown.horizontal,
                funnelVertical: previousCoordinate.vertical + exitTouchdown.vertical,
                travelHorizontal: 0,
                travelVertical: 0,
                generation: exitGeneration,
                seed: hashText(`${tracker.lastTornadoTileId}:${exitGeneration}:exit`),
                sea: tracker.tileTerrains.get(tracker.lastTornadoTileId) === "sea",
                mirrored: exitTouchdown.mirrored,
              };
            } else {
              tracker.tornadoExit = null;
            }
          }
          tracker.tornadoTravel = null;
          tracker.tornadoEnter = null;
          tracker.tornadoLanding = null;
          tracker.tornadoTouchdown = null;
          tracker.tornadoSparedVertices = [];
        }

        const isNewVolcanoEruption = Boolean(lastEruption && lastEruption.id !== tracker.lastEruptionId);
        const volcanoStruckVertexIds = new Set(
          isNewVolcanoEruption && lastEruption
            ? lastEruption.strikes
              .filter(strike => strike.effect === "destroyed" || strike.effect === "downgraded")
              .map(strike => strike.vertexId)
            : [],
        );
        const volcanoDestroyedRoadEdgeIds = new Set(
          isNewVolcanoEruption && lastEruption
            ? lastEruption.destroyedRoads.map(road => road.edgeId)
            : [],
        );
        const pendingSabotageBursts = tracker.sabotageBursts.filter(burst => !tracker.completedKeys.has(burst.key));
        const newTornadoBursts: SabotageBurst[] = [];
        const tornadoBurstBase = tornadoLanded && visibleTornadoTile
          ? {
            funnelHorizontal: tracker.tornadoLanding?.funnelHorizontal ?? (visibleTornadoTile.x + (tracker.tornadoTouchdown?.horizontal ?? TORNADO_FUNNEL_GROUND_HORIZONTAL_OFFSET)),
            funnelVertical: tracker.tornadoLanding?.funnelVertical ?? (visibleTornadoTile.y + (tracker.tornadoTouchdown?.vertical ?? TORNADO_FUNNEL_GROUND_OFFSET)),
            impactDelay: tracker.tornadoLanding?.impactDelay ?? 0,
            sea: visibleTornadoTile.terrain === "sea",
            mirrored: tracker.tornadoLanding?.mirrored ?? Boolean(tracker.tornadoTouchdown?.mirrored),
          }
          : null;
        if (tornadoLanded && visibleTornadoTile && visibleTornadoTile.terrain !== "fog" && tracker.tornadoLanding) {
          const sparedVertices: TornadoSparedVertex[] = [];
          for (const vertexId of visibleTornadoTile.vertexIds) {
            const previous = tracker.buildings.get(vertexId);
            const current = currentBuildings.get(vertexId);
            if (previous && current && previous.kind === current.kind && previous.playerId === current.playerId) {
              sparedVertices.push({
                key: `${tracker.version}:tornado-spared:${++tracker.generation}:${vertexId}`,
                vertexId,
                horizontal: current.horizontal,
                vertical: current.vertical,
                impactDelay: tracker.tornadoLanding.impactDelay,
                sea: tracker.tornadoLanding.sea,
              });
            }
          }
          tracker.tornadoSparedVertices = sparedVertices;
        }
        for (const { vertexId, snapshot } of removedBuildings) {
          tracker.newSettlements.delete(vertexId);
          tracker.upgradedCities.delete(vertexId);
          if (volcanoStruckVertexIds.has(vertexId)) continue;
          const color = playersById.get(snapshot.playerId)?.color ?? "#8a2f22";
          const burst: SabotageBurst = {
            key: `${tracker.version}:sabotage:${++tracker.generation}:${vertexId}`,
            playerId: snapshot.playerId,
            kind: snapshot.kind,
            color,
            horizontal: snapshot.horizontal,
            vertical: snapshot.vertical,
            rotation: 0,
            ...(tornadoBurstBase && tornadoStruckVertexIds.has(vertexId)
              ? { tornado: { ...tornadoBurstBase, order: 0 } }
              : {}),
          };
          if (burst.tornado) newTornadoBursts.push(burst);
          else pendingSabotageBursts.push(burst);
        }
        for (const { vertexId, snapshot } of downgradedCities) {
          tracker.upgradedCities.delete(vertexId);
          if (volcanoStruckVertexIds.has(vertexId)) continue;
          const color = playersById.get(snapshot.playerId)?.color ?? "#8a2f22";
          const burst: SabotageBurst = {
            key: `${tracker.version}:sabotage:${++tracker.generation}:${vertexId}`,
            playerId: snapshot.playerId,
            kind: "city",
            color,
            horizontal: snapshot.horizontal,
            vertical: snapshot.vertical,
            rotation: 0,
            ...(tornadoBurstBase && tornadoStruckVertexIds.has(vertexId)
              ? { tornado: { ...tornadoBurstBase, order: 0, vertexId, downgrade: true } }
              : {}),
          };
          if (burst.tornado) newTornadoBursts.push(burst);
          else pendingSabotageBursts.push(burst);
        }
        for (const { edgeId, snapshot } of [...removedRoads, ...removedNonMovedShips]) {
          tracker.newRoads.delete(edgeId);
          tracker.newShips.delete(edgeId);
          tracker.movedShips.delete(edgeId);
          if (volcanoDestroyedRoadEdgeIds.has(edgeId)) continue;
          const color = playersById.get(snapshot.playerId)?.color ?? "#8a2f22";
          const burst: SabotageBurst = {
            key: `${tracker.version}:sabotage:${++tracker.generation}:${edgeId}`,
            playerId: snapshot.playerId,
            kind: snapshot.kind,
            color,
            horizontal: snapshot.horizontal,
            vertical: snapshot.vertical,
            rotation: snapshot.rotation,
            ...(tornadoBurstBase && tornadoRouteEdgeIds.has(edgeId)
              ? { tornado: { ...tornadoBurstBase, order: 0, route: { start: snapshot.start, end: snapshot.end } } }
              : {}),
          };
          if (burst.tornado) newTornadoBursts.push(burst);
          else pendingSabotageBursts.push(burst);
        }
        const orderedNewTornadoBursts = orderTornadoBursts(newTornadoBursts).map((burst, order) => ({
          ...burst,
          tornado: { ...burst.tornado!, order },
        }));
        tracker.sabotageBursts = [...pendingSabotageBursts, ...orderedNewTornadoBursts];

        for (const edgeId of addedRoads) {
          tracker.newRoads.set(edgeId, ++tracker.generation);
        }

        if (validSingleShipMove) {
          const from = removedShips[0]!;
          const to = addedShips[0]!;
          tracker.newShips.delete(from.edgeId);
          tracker.movedShips.delete(from.edgeId);
          tracker.movedShips.set(to.edgeId, {
            horizontal: from.snapshot.horizontal - to.snapshot.horizontal,
            vertical: from.snapshot.vertical - to.snapshot.vertical,
            rotationDelta: normalizeHalfTurn(from.snapshot.rotation - to.snapshot.rotation),
            generation: ++tracker.generation,
          });
        } else {
          for (const added of addedShips) {
            tracker.newShips.set(added.edgeId, ++tracker.generation);
          }
        }

        for (const edgeId of currentVisiblePortEdgeIds) {
          if (!tracker.visiblePortEdgeIds.has(edgeId)) {
            tracker.newPorts.set(edgeId, ++tracker.generation);
          }
        }

        if (robberTileId && tracker.lastRobberTileId && robberTileId !== tracker.lastRobberTileId) {
          const previousCoordinate = tracker.tileCoordinates.get(tracker.lastRobberTileId);
          const nextCoordinate = currentTileCoordinates.get(robberTileId);
          if (previousCoordinate && nextCoordinate) {
            tracker.robberTravel = {
              horizontal: previousCoordinate.horizontal - nextCoordinate.horizontal,
              vertical: previousCoordinate.vertical - nextCoordinate.vertical,
              generation: ++tracker.generation,
            };
          }
        }

        if (pirateTileId && pirateTileId !== tracker.lastPirateTileId) {
          const previousCoordinate = tracker.lastPirateTileId
            ? tracker.tileCoordinates.get(tracker.lastPirateTileId)
            : undefined;
          const nextCoordinate = currentTileCoordinates.get(pirateTileId);
          if (previousCoordinate && nextCoordinate) {
            tracker.pirateTravel = {
              horizontal: previousCoordinate.horizontal - nextCoordinate.horizontal,
              vertical: previousCoordinate.vertical - nextCoordinate.vertical,
              generation: ++tracker.generation,
            };
            tracker.pirateEnterGeneration = null;
          } else {
            tracker.pirateTravel = null;
            tracker.pirateEnterGeneration = ++tracker.generation;
          }
        } else if (!pirateTileId) {
          tracker.pirateTravel = null;
          tracker.pirateEnterGeneration = null;
        }

        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          for (const burst of tracker.blessingBursts) {
            tracker.completedKeys.add(burst.key);
          }
          for (const [tileId, gildGeneration] of tracker.gildedTiles) {
            tracker.completedKeys.add(`${tracker.version}:volcano-gild:${tileId}:${gildGeneration}`);
          }
          if (tornadoLanded) {
            const landingGeneration = tracker.tornadoLanding?.generation ??
              tracker.tornadoTravel?.generation ??
              tracker.tornadoEnter?.generation ??
              tracker.generation;
            for (const name of ["travel", "enter", "trail", "impact", "shake", "tint"]) {
              tracker.completedKeys.add(`${tracker.version}:tornado-${name}:${landingGeneration}`);
            }
            for (const burst of tracker.sabotageBursts) {
              if (burst.tornado) tracker.completedKeys.add(burst.key);
            }
            for (const spared of tracker.tornadoSparedVertices) {
              tracker.completedKeys.add(spared.key);
            }
          }
          if (tracker.tornadoExit) {
            tracker.completedKeys.add(`${tracker.version}:tornado-exit:${tracker.tornadoExit.generation}`);
          }
        }

        const rollActivated = rolledNumber !== undefined &&
          (
            tracker.lastRolledNumber !== rolledNumber ||
            (producingKey !== "" && tracker.lastProducingKey !== producingKey) ||
            (suppressedHarvestKey !== "" && tracker.lastSuppressedHarvestKey !== suppressedHarvestKey)
          );

        if (rolledNumber === undefined) {
          tracker.harvestBursts = [];
          tracker.blockedRollGeneration = null;
        } else if (rollActivated) {
          const blockedRollTile = board.tiles.find(tile =>
            (tile.id === robberTileId || tile.id === tornadoTileId) &&
            tile.terrain !== "fog" &&
            tile.number !== null &&
            tile.number === rolledNumber,
          );
          tracker.blockedRollGeneration = blockedRollTile ? ++tracker.generation : null;

          const activeProducingTiles = rolledNumber === 7
            ? []
            : producingTileIds.length > 0
              ? board.tiles.filter(tile => producingTileIds.includes(tile.id) && (isResource(tile.terrain) || tile.terrain === "gold" || tile.terrain === "volcano"))
              : board.tiles.filter(tile =>
                tile.id !== robberTileId &&
                tile.id !== tornadoTileId &&
                tile.number === rolledNumber &&
                (isResource(tile.terrain) || tile.terrain === "gold" || tile.terrain === "volcano"),
              );

          const suppressedSet = suppressedHarvestVertexIds !== undefined ? new Set(suppressedHarvestVertexIds) : null;
          const gainsByVertex = new Map<string, { terrain: Resource | "gold"; amount: 1 | 2 | 4 }[]>();
          for (const tile of activeProducingTiles) {
            const terrain: Resource | "gold" = tile.terrain === "volcano" ? "gold" : tile.terrain as Resource | "gold";
            for (const vertexId of tile.vertexIds) {
              if (tile.terrain === "volcano") {
                if (suppressedSet !== null) {
                  if ((suppressedHarvestTileId == null || tile.id === suppressedHarvestTileId) && suppressedSet.has(vertexId)) continue;
                } else if (lastEruption?.tileId === tile.id && lastEruption.strikes.some(strike => strike.vertexId === vertexId)) {
                  continue;
                }
              }
              const vertex = verticesById.get(vertexId);
              if (!vertex?.building) continue;
              const amount: 1 | 2 | 4 = tile.terrain === "volcano"
                ? (vertex.building.kind === "city" ? 4 : 2)
                : (vertex.building.kind === "city" ? 2 : 1);
              const entries = gainsByVertex.get(vertexId) ?? [];
              entries.push({ terrain, amount });
              gainsByVertex.set(vertexId, entries);
            }
          }

          const rollGeneration = ++tracker.generation;
          const bursts: HarvestBurst[] = [];
          let burstIndex = 0;
          for (const [vertexId, entries] of gainsByVertex) {
            const vertex = verticesById.get(vertexId)!;
            entries.forEach((entry, indexOnVertex) => {
              const horizontalOffset = (indexOnVertex - (entries.length - 1) / 2) * 30;
              bursts.push({
                key: `${tracker.version}:harvest:${rollGeneration}:${vertexId}:${indexOnVertex}`,
                horizontal: vertex.x + horizontalOffset,
                vertical: vertex.y,
                terrain: entry.terrain,
                amount: entry.amount,
                index: burstIndex++,
              });
            });
          }
          tracker.harvestBursts = bursts;
        }
      }

      tracker.initialized = true;
      tracker.lastBoard = board;
      tracker.lastRobberTileId = robberTileId;
      tracker.lastPirateTileId = pirateTileId;
      tracker.lastTornadoTileId = visibleTornadoTile?.id;
      tracker.lastHiddenTornadoTileId = hiddenTornadoTileId;
      tracker.lastRolledNumber = rolledNumber;
      tracker.lastProducingKey = producingKey;
      tracker.lastSuppressedHarvestKey = suppressedHarvestKey;
      tracker.lastEruptionId = lastEruption?.id ?? null;
      tracker.lastBlessedKey = blessedKey;
      tracker.blessedPlayerIds = currentBlessedPlayerIds;
      tracker.buildings = currentBuildings;
      tracker.edges = currentEdges;
      tracker.visiblePortEdgeIds = currentVisiblePortEdgeIds;
      tracker.tileCoordinates = currentTileCoordinates;
      tracker.tileTerrains = currentTileTerrains;
    }

    return tracker;
  }, [board, players, robberTileId, pirateTileId, visibleTornadoTile, hiddenTornadoTileId, tornadoRemoved, rolledNumber, producingKey, suppressedHarvestTileId, suppressedHarvestVertexIds, suppressedHarvestKey, blessedKey, lastEruption, revealTornadoInFog]);
  const isMotionActive = useCallback(
    (key: string | null): key is string =>
      key !== null && !boardMotion.completedKeys.has(key),
    [boardMotion, boardMotion.version, boardMotion.generation, motionRevision],
  );
  const blockedRollKey = boardMotion.blockedRollGeneration === null
    ? null
    : `${boardMotion.version}:blocked-roll:${boardMotion.blockedRollGeneration}`;
  const blockedRollActive = isMotionActive(blockedRollKey);
  const activeHarvestBursts = useMemo(
    () => boardMotion.harvestBursts.filter(burst => isMotionActive(burst.key)),
    [boardMotion.harvestBursts, isMotionActive],
  );
  const activeSabotageBursts = useMemo(
    () => boardMotion.sabotageBursts.filter(burst => isMotionActive(burst.key)),
    [boardMotion.sabotageBursts, isMotionActive],
  );
  const activeBlessingBursts = useMemo(
    () => boardMotion.blessingBursts.filter(burst => isMotionActive(burst.key)),
    [boardMotion.blessingBursts, isMotionActive],
  );
  const blessingBurstByVertexId = useMemo(
    () => new Map(activeBlessingBursts.map(burst => [burst.vertexId, burst])),
    [activeBlessingBursts],
  );
  const tornadoTravel = boardMotion.tornadoTravel;
  const tornadoTravelKey = tornadoTravel === null
    ? null
    : `${boardMotion.version}:tornado-travel:${tornadoTravel.generation}`;
  const tornadoTravelActive = isMotionActive(tornadoTravelKey);
  const tornadoEnter = boardMotion.tornadoEnter;
  const tornadoEnterKey = tornadoEnter === null
    ? null
    : `${boardMotion.version}:tornado-enter:${tornadoEnter.generation}`;
  const tornadoEnterActive = tornadoEnter !== null && isMotionActive(tornadoEnterKey);
  const tornadoExit = boardMotion.tornadoExit;
  const tornadoExitKey = tornadoExit === null
    ? null
    : `${boardMotion.version}:tornado-exit:${tornadoExit.generation}`;
  const tornadoExitActive = tornadoExit !== null && isMotionActive(tornadoExitKey);
  const tornadoTrailKey = tornadoTravel === null
    ? null
    : `${boardMotion.version}:tornado-trail:${tornadoTravel.generation}`;
  const tornadoTrailActive = tornadoTravel !== null && isMotionActive(tornadoTrailKey);
  const activeTornadoSpared = useMemo(
    () => boardMotion.tornadoSparedVertices.filter(entry => isMotionActive(entry.key)),
    [boardMotion.tornadoSparedVertices, isMotionActive],
  );
  const sparedByVertexId = useMemo(
    () => new Map(activeTornadoSpared.map(entry => [entry.vertexId, entry])),
    [activeTornadoSpared],
  );
  const [retiredEruptionKey, setRetiredEruptionKey] = useState<string | null>(null);
  const [settledEruptionKey, setSettledEruptionKey] = useState<string | null>(null);
  const eruptionInstanceKey = lastEruption ? `${boardMotion.version}:${lastEruption.id}` : null;
  useEffect(() => {
    if (!eruptionInstanceKey) return;
    const timer = window.setTimeout(() => {
      setRetiredEruptionKey(eruptionInstanceKey);
    }, 4800);
    return () => window.clearTimeout(timer);
  }, [eruptionInstanceKey]);
  const showLastEruption = Boolean(lastEruption && eruptionInstanceKey !== retiredEruptionKey);
  const tornadoLanding = boardMotion.tornadoLanding;
  const tornadoLandingGeneration = tornadoLanding === null ? null : tornadoLanding.generation;
  const tornadoImpactKey = tornadoLandingGeneration === null
    ? null
    : `${boardMotion.version}:tornado-impact:${tornadoLandingGeneration}`;
  const tornadoImpactActive = tornadoLanding !== null && isMotionActive(tornadoImpactKey);
  const tornadoShakeKey = tornadoLandingGeneration === null
    ? null
    : `${boardMotion.version}:tornado-shake:${tornadoLandingGeneration}`;
  const tornadoShakeActive = isMotionActive(tornadoShakeKey);
  const tornadoTintKey = tornadoLandingGeneration === null
    ? null
    : `${boardMotion.version}:tornado-tint:${tornadoLandingGeneration}`;
  const tornadoTintActive = isMotionActive(tornadoTintKey);
  const tornadoLandingDelayStyle = useMemo(
    () => (tornadoLanding === null
      ? undefined
      : ({ "--impact-delay": `${tornadoLanding.impactDelay}ms` } as CSSProperties)),
    [tornadoLanding],
  );
  const tornadoImpactPuffs = useMemo(
    () => (tornadoImpactActive && tornadoImpactKey ? planTornadoImpact(hashText(tornadoImpactKey)) : EMPTY_TORNADO_PUFFS),
    [tornadoImpactActive, tornadoImpactKey],
  );
  const tornadoBursts = useMemo(() => {
    const planTornadoPiece = (burst: SabotageBurst) => {
      const tornado = burst.tornado!;
      const shared = {
        playerColor: burst.color,
        position: { x: burst.horizontal, y: burst.vertical },
        funnel: { x: tornado.funnelHorizontal, y: tornado.funnelVertical },
        impactDelay: tornado.impactDelay,
        order: tornado.order,
        seed: hashText(burst.key),
        mirrored: tornado.mirrored,
      };
      return match(burst.kind)
        .with("road", "ship", kind => planTornadoBurst({
          ...shared,
          kind,
          rotation: burst.rotation,
          route: tornado.route ?? edgeGeometry.find(({ x, y }) => x === burst.horizontal && y === burst.vertical)!,
        }))
        .otherwise(kind => planTornadoBurst({ ...shared, kind }));
    };
    return activeSabotageBursts
      .filter(burst => Boolean(burst.tornado))
      .map(burst => ({ burst, plan: planTornadoPiece(burst) }));
  }, [activeSabotageBursts, edgeGeometry]);
  const pendingDowngradeByVertexId = useMemo(() => {
    const downgrades = new Map<string, { impactDelay: number; pieceDelay: number }>();
    for (const { burst, plan } of tornadoBursts) {
      if (burst.tornado?.downgrade && burst.tornado.vertexId) {
        downgrades.set(burst.tornado.vertexId, {
          impactDelay: burst.tornado.impactDelay,
          pieceDelay: plan.pieceDelay,
        });
      }
    }
    return downgrades;
  }, [tornadoBursts]);
  const visibleTornadoTouchdown = useMemo(
    () => (
      visibleTornadoTile
        ? (boardMotion.tornadoTouchdown ?? planTornadoTouchdown(
          hashText(visibleTornadoTile.id),
          visibleTornadoTile.number !== null,
        ))
        : null
    ),
    [visibleTornadoTile, boardMotion.tornadoTouchdown],
  );
  const tornadoTravelWeave = useMemo(
    () => (
      visibleTornadoTile && visibleTornadoTouchdown && (tornadoTravelActive || tornadoTrailActive) && tornadoTravel !== null
        ? planTornadoTravelWeave(
          tornadoTravel.horizontal,
          tornadoTravel.vertical,
          tornadoTravel.seed,
          visibleTornadoTouchdown.mirrored,
        )
        : null
    ),
    [visibleTornadoTile, visibleTornadoTouchdown, tornadoTravelActive, tornadoTrailActive, tornadoTravel],
  );
  const hasEnterTravel = Boolean(
    tornadoEnterActive &&
    tornadoEnter !== null &&
    (tornadoEnter.travelHorizontal !== 0 || tornadoEnter.travelVertical !== 0),
  );
  const tornadoEnterWeave = useMemo(
    () => (
      visibleTornadoTile && visibleTornadoTouchdown && hasEnterTravel && tornadoEnter !== null
        ? planTornadoTravelWeave(
          tornadoEnter.travelHorizontal,
          tornadoEnter.travelVertical,
          tornadoEnter.seed,
          visibleTornadoTouchdown.mirrored,
        )
        : null
    ),
    [visibleTornadoTile, visibleTornadoTouchdown, hasEnterTravel, tornadoEnter],
  );
  const hasExitTravel = Boolean(
    !visibleTornadoTile &&
    tornadoExitActive &&
    tornadoExit &&
    (tornadoExit.travelHorizontal !== 0 || tornadoExit.travelVertical !== 0),
  );
  const tornadoExitWeave = useMemo(
    () => (
      hasExitTravel && tornadoExit
        ? planTornadoTravelWeave(
          tornadoExit.travelHorizontal,
          tornadoExit.travelVertical,
          tornadoExit.seed,
          tornadoExit.mirrored,
        )
        : null
    ),
    [hasExitTravel, tornadoExit],
  );
  const tileDescriptionsById = useMemo(() => {
    const descriptions = new Map<string, string>();
    const producingSet = new Set(producingTileIds);
    const nameForTerrain = (terrain: Terrain) =>
      isResource(terrain)
        ? resourceName(language, terrain).toLowerCase()
        : translateText(
          terrain === "sea"
            ? "Sea"
            : terrain === "fog"
              ? "Fog"
              : terrain === "gold"
                ? "Gold"
                : terrain === "volcano"
                  ? "Volcano"
                  : "Desert",
        ).toLowerCase();
    for (const tile of board.tiles) {
      const number = tile.terrain === "fog" ? null : tile.number;
      const probability = number === null ? 0 : 6 - Math.abs(7 - number);
      let nextDescription = tile.terrain === "fog"
        ? translateText("Unexplored fog; terrain and number concealed")
        : translateText(number === null
          ? "{terrain}, {resource}, no production"
          : "{terrain}, {resource}, roll {number}, {probability} chances out of 36", {
          terrain: getTerrainName(theme, tile.terrain, language),
          resource: nameForTerrain(tile.terrain),
          number: number ?? "",
          probability,
        });
      if (tile.terrain !== "fog" && robberTileId === tile.id) {
        nextDescription = translateText("{description}, blocked by the robber", { description: nextDescription });
      }
      if (tornadoTileId === tile.id && (tile.terrain === "fog" ? revealTornadoInFog : tile.terrain !== "sea")) {
        nextDescription = translateText("{description}, blocked by the tornado", { description: nextDescription });
      }
      if (tile.terrain !== "fog" && producingSet.has(tile.id)) {
        nextDescription = translateText("{description}, produced resources this roll", { description: nextDescription });
      }
      descriptions.set(tile.id, nextDescription);
    }
    return descriptions;
  }, [board.tiles, theme, language, robberTileId, tornadoTileId, revealTornadoInFog, producingTileIds, translateText]);
  const dynamicTiles = useMemo(
    () => board.tiles.filter((tile) => raisedTileIds.has(tile.id)),
    [board.tiles, raisedTileIds],
  );
  const raisedCropBox = useMemo(() => {
    if (dynamicTiles.length === 0) return null;
    const bounds = createCropBounds();
    for (const tile of dynamicTiles) {
      const tileBounds = tileBoundsById.get(tile.id)!;
      expandCropBounds(
        bounds,
        tileBounds.minimumHorizontal - 14,
        tileBounds.minimumVertical - 20,
        tileBounds.maximumHorizontal + 14,
        tileBounds.maximumVertical + 24,
      );
    }
    return finalizeCropBounds(bounds, halfWidth, halfHeight);
  }, [dynamicTiles, tileBoundsById, halfWidth, halfHeight]);
  const renderTerrainHex = (
    tile: Tile,
    targetIllustrationId: string,
    hiddenForRaisedOverlay = false,
    raised = false,
    selectedHighlight = false,
  ) => {
    const points = tilePointsById.get(tile.id)!;
    const number = tile.terrain === "fog" ? null : tile.number;
    const matchesRoll = !hiddenForRaisedOverlay && number !== null && number === rolledNumber;
    const blocked = !hiddenForRaisedOverlay && matchesRoll && (robberTileId === tile.id || tornadoTileId === tile.id);
    const peekingThisTile = peekedTileId === tile.id && hiddenNumberIds.has(tile.id);
    const fogRevealGeneration = fogReveals.generations.get(tile.id);
    const rawVeilKey = fogRevealGeneration === undefined
      ? null
      : `${fogReveals.version}:${tile.id}:${fogRevealGeneration}`;
    const activeVeilKey = !hiddenForRaisedOverlay && rawVeilKey !== null && !fogRevealState.current.completedVeils.has(rawVeilKey)
      ? rawVeilKey
      : null;
    const hexShake = !hiddenForRaisedOverlay && !raised && tornadoShakeActive && tornadoLanding?.tileId === tile.id;
    const hexTintAnimating = !hiddenForRaisedOverlay && tornadoTintActive && tornadoLanding?.tileId === tile.id;
    const rawGildGeneration = boardMotion.gildedTiles.get(tile.id);
    const rawGildKey = rawGildGeneration === undefined
      ? null
      : `${boardMotion.version}:volcano-gild:${tile.id}:${rawGildGeneration}`;
    const gildKey = !hiddenForRaisedOverlay && isMotionActive(rawGildKey) ? rawGildKey : null;
    return (
      <BoardTerrainHex
        key={tile.id}
        tile={tile}
        points={points}
        theme={theme}
        terrainLabel={tile.terrain === "sea" ? "" : getTerrainName(theme, tile.terrain, language).toUpperCase()}
        description={tileDescriptionsById.get(tile.id) ?? ""}
        number={number}
        matchesRoll={matchesRoll}
        blocked={blocked}
        raised={raised}
        hiddenForRaisedOverlay={hiddenForRaisedOverlay}
        tileElevation={tileElevation}
        peekingThisTile={peekingThisTile}
        fogRevealVeilKey={activeVeilKey}
        gildKey={gildKey}
        hexShake={hexShake}
        hexTintAnimating={hexTintAnimating}
        tornadoLandingDelayStyle={hexShake || hexTintAnimating ? tornadoLandingDelayStyle : undefined}
        robberHere={tile.terrain !== "fog" && robberTileId === tile.id}
        tornadoHere={(revealTornadoInFog || tile.terrain !== "fog") && tornadoTileId === tile.id}
        selectedHighlight={selectedHighlight}
        blockedShake={!hiddenForRaisedOverlay && blocked && blockedRollActive}
        illustrationId={targetIllustrationId}
        tornadoShakeKey={tornadoShakeKey}
        tornadoTintKey={tornadoTintKey}
        onMotionComplete={completeMotionKey}
        onFogLiftComplete={handleFogLiftComplete}
      />
    );
  };
  const nonTornadoSabotageBursts = useMemo(
    () => activeSabotageBursts.filter((burst) => !burst.tornado),
    [activeSabotageBursts],
  );
  const resolvedEruption = useMemo(() => {
    if (!showLastEruption || !lastEruption) return null;
    const eruptingTile = tilesById.get(lastEruption.tileId);
    if (!eruptingTile) return null;
    const craterHorizontal = eruptingTile.x;
    const craterVertical = eruptingTile.y - 24;
    const resolvedStrikes = lastEruption.strikes.flatMap((strike, strikeIndex) => {
      const struckVertex = verticesById.get(strike.vertexId);
      if (!struckVertex) return [];
      const deltaHorizontal = struckVertex.x - craterHorizontal;
      const deltaVertical = struckVertex.y - craterVertical;
      const distance = Math.max(1, Math.hypot(deltaHorizontal, deltaVertical));
      const unitHorizontal = deltaHorizontal / distance;
      const unitVertical = deltaVertical / distance;
      const perpendicularHorizontal = -unitVertical;
      const perpendicularVertical = unitHorizontal;
      const curveSign = (lastEruption.id + strikeIndex) % 2 === 0 ? 1 : -1;
      const isUpperCorner = struckVertex.y < craterVertical + 8;
      const isBottomCenterCorner = Math.abs(struckVertex.x - eruptingTile.x) < 12 && struckVertex.y > eruptingTile.y;

      let firstControlHorizontal: number;
      let firstControlVertical: number;
      let secondControlHorizontal: number;
      let secondControlVertical: number;

      if (isUpperCorner) {
        const lateralLift = Math.abs(deltaHorizontal) < 10 ? 18 * curveSign : deltaHorizontal * 0.16;
        firstControlHorizontal = craterHorizontal + deltaHorizontal * 0.25 + lateralLift;
        firstControlVertical = craterVertical - 20 + deltaVertical * 0.15;
        secondControlHorizontal = craterHorizontal + deltaHorizontal * 0.72 + lateralLift * 0.45;
        secondControlVertical = craterVertical - 12 + deltaVertical * 0.65;
      } else if (isBottomCenterCorner) {
        firstControlHorizontal = craterHorizontal + 26 * curveSign;
        firstControlVertical = craterVertical + deltaVertical * 0.32;
        secondControlHorizontal = craterHorizontal + 22 * curveSign;
        secondControlVertical = craterVertical + deltaVertical * 0.72;
      } else {
        const slopeSide = deltaHorizontal >= 0 ? 1 : -1;
        firstControlHorizontal = craterHorizontal + deltaHorizontal * 0.34 + perpendicularHorizontal * 11 * slopeSide;
        firstControlVertical = craterVertical + deltaVertical * 0.26 + perpendicularVertical * 11 * slopeSide;
        secondControlHorizontal = craterHorizontal + deltaHorizontal * 0.72 - perpendicularHorizontal * 7 * slopeSide;
        secondControlVertical = craterVertical + deltaVertical * 0.74 - perpendicularVertical * 7 * slopeSide;
      }

      const lavaCubic = [
        Number(craterHorizontal.toFixed(1)),
        Number(craterVertical.toFixed(1)),
        Number(firstControlHorizontal.toFixed(1)),
        Number(firstControlVertical.toFixed(1)),
        Number(secondControlHorizontal.toFixed(1)),
        Number(secondControlVertical.toFixed(1)),
        Number(struckVertex.x.toFixed(1)),
        Number(struckVertex.y.toFixed(1)),
      ] as const;
      const lavaPath = `M ${lavaCubic[0]} ${lavaCubic[1]} C ${lavaCubic[2]} ${lavaCubic[3]}, ${lavaCubic[4]} ${lavaCubic[5]}, ${lavaCubic[6]} ${lavaCubic[7]}`;

      const branchEndHorizontal = craterHorizontal + deltaHorizontal * 0.56 + perpendicularHorizontal * 14 * curveSign;
      const branchEndVertical = craterVertical + deltaVertical * 0.56 + perpendicularVertical * 14 * curveSign;
      const branchQuadratic = !isUpperCorner
        ? ([
          Number((craterHorizontal + deltaHorizontal * 0.18 + (isBottomCenterCorner ? 11 * curveSign : 0)).toFixed(1)),
          Number((craterVertical + deltaVertical * 0.18).toFixed(1)),
          Number((firstControlHorizontal + perpendicularHorizontal * 6 * curveSign).toFixed(1)),
          Number((firstControlVertical + 4).toFixed(1)),
          Number(branchEndHorizontal.toFixed(1)),
          Number(branchEndVertical.toFixed(1)),
        ] as const)
        : null;
      const affectedPlayerColor = (strike.affectedPlayerId
        ? playersById.get(strike.affectedPlayerId)?.color
        : undefined) ?? "#c9502c";
      return [{
        strike,
        struckVertex,
        lavaCubic,
        lavaPath,
        branchQuadratic,
        affectedPlayerColor,
      }];
    });
    if (resolvedStrikes.length === 0) return null;
    const destroyedRoads = lastEruption.destroyedRoads.flatMap((destroyedRoad) => {
      const geometry = edgeGeometryById.get(destroyedRoad.edgeId);
      if (!geometry) return [];
      const roadColor = playersById.get(destroyedRoad.playerId)?.color ?? "#c9502c";
      return [{ destroyedRoad, geometry, roadColor }];
    });
    return {
      eruption: lastEruption,
      eruptingTile,
      craterHorizontal,
      craterVertical,
      resolvedStrikes,
      streams: resolvedStrikes.map(({ lavaCubic, branchQuadratic }) => ({ lavaCubic, branchQuadratic })),
      canvasStrikes: resolvedStrikes.map(({ strike, struckVertex, affectedPlayerColor }) => ({
        x: struckVertex.x,
        y: struckVertex.y,
        effect: strike.effect,
        affectedPlayerColor,
      })),
      destroyedRoads,
      canvasDestroyedRoads: destroyedRoads.map(({ geometry, roadColor }) => ({
        x: geometry.x,
        y: geometry.y,
        rotation: geometry.rotation,
        color: roadColor,
      })),
    };
  }, [showLastEruption, lastEruption, tilesById, verticesById, edgeGeometryById, playersById]);
  const visibleTornadoPosition = useMemo(() => {
    if (!visibleTornadoTile || !visibleTornadoTouchdown) return null;
    const tokenOrigin = tornadoTokenOrigin({ x: visibleTornadoTile.x, y: visibleTornadoTile.y }, visibleTornadoTouchdown);
    return {
      tokenX: tokenOrigin.x,
      tokenY: tokenOrigin.y - (raisedTileIds.has(visibleTornadoTile.id) ? tileElevation : 0),
      funnelGroundX: visibleTornadoTile.x + visibleTornadoTouchdown.horizontal,
      funnelGroundY: visibleTornadoTile.y + visibleTornadoTouchdown.vertical,
    };
  }, [visibleTornadoTile, visibleTornadoTouchdown, raisedTileIds]);
  const tornadoCropBox = useMemo(() => {
    const bounds = createCropBounds();
    if (visibleTornadoTile && visibleTornadoTouchdown && visibleTornadoPosition) {
      const { tokenX, tokenY, funnelGroundX, funnelGroundY } = visibleTornadoPosition;
      expandCropBounds(bounds, tokenX - 62, tokenY - 82, tokenX + 62, tokenY + 56);
      const activeMotionWeave = tornadoTravelActive ? tornadoTravelWeave : tornadoEnterWeave;
      const activeMotionOffset = tornadoTravelActive && tornadoTravel
        ? { horizontal: tornadoTravel.horizontal, vertical: tornadoTravel.vertical }
        : hasEnterTravel && tornadoEnter
          ? { horizontal: tornadoEnter.travelHorizontal, vertical: tornadoEnter.travelVertical }
          : null;
      if (activeMotionOffset && activeMotionWeave) {
        expandCropBounds(
          bounds,
          tokenX + activeMotionOffset.horizontal - 68,
          tokenY + activeMotionOffset.vertical - 88,
          tokenX + activeMotionOffset.horizontal + 68,
          tokenY + activeMotionOffset.vertical + 62,
        );
        expandCropBounds(
          bounds,
          tokenX + activeMotionWeave.midFirst.x - 68,
          tokenY + activeMotionWeave.midFirst.y - 88,
          tokenX + activeMotionWeave.midFirst.x + 68,
          tokenY + activeMotionWeave.midFirst.y + 62,
        );
        expandCropBounds(
          bounds,
          tokenX + activeMotionWeave.midSecond.x - 68,
          tokenY + activeMotionWeave.midSecond.y - 88,
          tokenX + activeMotionWeave.midSecond.x + 68,
          tokenY + activeMotionWeave.midSecond.y + 62,
        );
        for (const puff of activeMotionWeave.puffs) {
          expandCropBounds(
            bounds,
            funnelGroundX + puff.horizontal - 36,
            funnelGroundY + puff.vertical - 36,
            funnelGroundX + puff.horizontal + 36,
            funnelGroundY + puff.vertical + 36,
          );
        }
      }
    }
    if (!visibleTornadoTile && tornadoExitActive && tornadoExit) {
      expandCropBounds(
        bounds,
        tornadoExit.horizontal - 68,
        tornadoExit.vertical - 88,
        tornadoExit.horizontal + 68,
        tornadoExit.vertical + 62,
      );
      if (tornadoExitWeave) {
        expandCropBounds(
          bounds,
          tornadoExit.horizontal + tornadoExit.travelHorizontal - 68,
          tornadoExit.vertical + tornadoExit.travelVertical - 88,
          tornadoExit.horizontal + tornadoExit.travelHorizontal + 68,
          tornadoExit.vertical + tornadoExit.travelVertical + 62,
        );
        expandCropBounds(
          bounds,
          tornadoExit.horizontal + tornadoExitWeave.midFirst.x - 68,
          tornadoExit.vertical + tornadoExitWeave.midFirst.y - 88,
          tornadoExit.horizontal + tornadoExitWeave.midFirst.x + 68,
          tornadoExit.vertical + tornadoExitWeave.midFirst.y + 62,
        );
        expandCropBounds(
          bounds,
          tornadoExit.horizontal + tornadoExitWeave.midSecond.x - 68,
          tornadoExit.vertical + tornadoExitWeave.midSecond.y - 88,
          tornadoExit.horizontal + tornadoExitWeave.midSecond.x + 68,
          tornadoExit.vertical + tornadoExitWeave.midSecond.y + 62,
        );
        for (const puff of tornadoExitWeave.puffs) {
          if (!puff.fromSource) continue;
          expandCropBounds(
            bounds,
            tornadoExit.funnelHorizontal + puff.horizontal - 36,
            tornadoExit.funnelVertical + puff.vertical - 36,
            tornadoExit.funnelHorizontal + puff.horizontal + 36,
            tornadoExit.funnelVertical + puff.vertical + 36,
          );
        }
      }
    }
    if (tornadoImpactActive && tornadoLanding) {
      const impactVerticalOrigin = tornadoLanding.funnelVertical - TORNADO_FUNNEL_GROUND_OFFSET;
      expandCropBounds(
        bounds,
        tornadoLanding.funnelHorizontal - 90,
        impactVerticalOrigin - 90,
        tornadoLanding.funnelHorizontal + 90,
        impactVerticalOrigin + 65,
      );
    }
    for (const { burst } of tornadoBursts) {
      expandCropBounds(bounds, burst.horizontal - 80, burst.vertical - 80, burst.horizontal + 80, burst.vertical + 80);
      if (burst.tornado) {
        expandCropBounds(
          bounds,
          burst.tornado.funnelHorizontal - 75,
          burst.tornado.funnelVertical - 90,
          burst.tornado.funnelHorizontal + 75,
          burst.tornado.funnelVertical + 65,
        );
      }
    }
    for (const entry of activeTornadoSpared) {
      const vertex = verticesById.get(entry.vertexId);
      if (!vertex?.building || vertex.building.kind === "city" || pendingDowngradeByVertexId.has(entry.vertexId)) {
        continue;
      }
      expandCropBounds(bounds, vertex.x - 36, vertex.y - 36, vertex.x + 36, vertex.y + 36);
    }
    return finalizeCropBounds(bounds, halfWidth, halfHeight);
  }, [
    visibleTornadoTile,
    visibleTornadoTouchdown,
    visibleTornadoPosition,
    tornadoTravelActive,
    tornadoTravelWeave,
    tornadoTravel,
    hasEnterTravel,
    tornadoEnter,
    tornadoEnterWeave,
    tornadoExitActive,
    tornadoExit,
    tornadoExitWeave,
    tornadoImpactActive,
    tornadoLanding,
    tornadoBursts,
    activeTornadoSpared,
    verticesById,
    pendingDowngradeByVertexId,
    halfWidth,
    halfHeight,
  ]);
  const volcanoCropBox = useMemo(() => {
    if (!resolvedEruption) return null;
    const bounds = createCropBounds();
    const { craterHorizontal, craterVertical, resolvedStrikes, destroyedRoads } = resolvedEruption;
    expandCropBounds(bounds, craterHorizontal - 60, craterVertical - 85, craterHorizontal + 60, craterVertical + 45);
    for (const { struckVertex } of resolvedStrikes) {
      expandCropBounds(bounds, struckVertex.x - 65, struckVertex.y - 65, struckVertex.x + 65, struckVertex.y + 65);
    }
    for (const { geometry } of destroyedRoads) {
      expandCropBounds(bounds, geometry.x - 55, geometry.y - 55, geometry.x + 55, geometry.y + 55);
    }
    return finalizeCropBounds(bounds, halfWidth, halfHeight);
  }, [resolvedEruption, halfWidth, halfHeight]);
  const transientEffectsCropBox = useMemo(() => {
    const bounds = createCropBounds();
    for (const burst of activeBlessingBursts) {
      expandCropBounds(bounds, burst.horizontal - 55, burst.vertical - 75, burst.horizontal + 55, burst.vertical + 45);
    }
    for (const burst of activeHarvestBursts) {
      const centerVertical = burst.vertical - 24;
      expandCropBounds(bounds, burst.horizontal - 45, centerVertical - 65, burst.horizontal + 45, centerVertical + 35);
    }
    for (const burst of nonTornadoSabotageBursts) {
      expandCropBounds(bounds, burst.horizontal - 65, burst.vertical - 65, burst.horizontal + 65, burst.vertical + 65);
    }
    return finalizeCropBounds(bounds, halfWidth, halfHeight);
  }, [activeBlessingBursts, activeHarvestBursts, nonTornadoSabotageBursts, halfWidth, halfHeight]);
  const activeMotionExpiries: { key: string; timeoutMs: number }[] = [
    ...activeHarvestBursts.map(burst => ({
      key: burst.key,
      timeoutMs: Math.min(burst.index, 6) * 45 + 1500,
    })),
    ...(tornadoTravelActive && tornadoTravelKey ? [{ key: tornadoTravelKey, timeoutMs: TORNADO_TRAVEL_DURATION + 1500 }] : []),
    ...(tornadoEnterActive && tornadoEnterKey ? [{ key: tornadoEnterKey, timeoutMs: TORNADO_ENTER_DURATION + 1500 }] : []),
    ...(tornadoExitActive && tornadoExitKey ? [{ key: tornadoExitKey, timeoutMs: TORNADO_EXIT_DURATION + 1500 }] : []),
    ...(tornadoTrailActive && tornadoTrailKey ? [{ key: tornadoTrailKey, timeoutMs: TORNADO_TRAVEL_DURATION + 1500 }] : []),
    ...(tornadoImpactActive && tornadoImpactKey && tornadoLanding ? [{ key: tornadoImpactKey, timeoutMs: tornadoLanding.impactDelay + TORNADO_IMPACT_LIFETIME + 1500 }] : []),
    ...(tornadoShakeActive && tornadoShakeKey && tornadoLanding ? [{ key: tornadoShakeKey, timeoutMs: tornadoLanding.impactDelay + 260 + 1500 }] : []),
    ...(tornadoTintActive && tornadoTintKey && tornadoLanding ? [{ key: tornadoTintKey, timeoutMs: tornadoLanding.impactDelay + 160 + 1500 }] : []),
    ...activeTornadoSpared.map(entry => ({
      key: entry.key,
      timeoutMs: entry.impactDelay + 60 + TORNADO_SPARED_DURATION + 1500,
    })),
    ...activeSabotageBursts.map(burst => ({
      key: burst.key,
      timeoutMs: burst.tornado
        ? burst.tornado.impactDelay + 20 + burst.tornado.order * 35 + 18 + TORNADO_BURST_LIFETIME + 1500
        : 2500,
    })),
    ...activeBlessingBursts.map(burst => ({
      key: burst.key,
      timeoutMs: Math.min(burst.index, 6) * 55 + 1800,
    })),
  ];
  const completeActiveTornadoAndSabotageMotions = useEffectEvent(() => {
    if (activeMotionExpiries.length === 0) return;
    const tracker = motionReference.current!;
    let changed = false;
    for (const { key } of activeMotionExpiries) {
      if (!tracker.completedKeys.has(key)) {
        tracker.completedKeys.add(key);
        changed = true;
      }
    }
    if (changed) setMotionRevision(current => current + 1);
  });
  const selectedPoint = selectedId
    ? verticesById.get(selectedId) ??
    edgeGeometryById.get(selectedId) ??
    tilesById.get(selectedId)
    : undefined;
  const hasConfirmation = Boolean(confirmation && selectedPoint && canSelect);

  useEffect(() => {
    const viewport = viewportReference.current;
    if (!viewport) return;
    function measureViewport() {
      if (!viewport || viewport.clientWidth <= 0 || viewport.clientHeight <= 0) {
        completeActiveTornadoAndSabotageMotions();
        return;
      }
      const bounds = viewport.getBoundingClientRect();
      const nextWidth = Math.floor(bounds.width);
      const nextHeight = Math.floor(bounds.height);
      setViewportSize(current =>
        current.width === nextWidth && current.height === nextHeight
          ? current
          : { width: nextWidth, height: nextHeight },
      );
    }
    const observer = new ResizeObserver(measureViewport);
    observer.observe(viewport);
    measureViewport();
    return () => observer.disconnect();
  }, []);

  const activeExpirySignature = activeMotionExpiries.map(entry => `${entry.key}@${entry.timeoutMs}`).join("|");
  useEffect(() => {
    if (activeMotionExpiries.length === 0) return;
    const viewport = viewportReference.current;
    if (viewport && (viewport.clientWidth <= 0 || viewport.clientHeight <= 0)) {
      completeActiveTornadoAndSabotageMotions();
      return;
    }
    const timers = activeMotionExpiries.map(({ key, timeoutMs }) =>
      window.setTimeout(() => completeMotionKey(key), timeoutMs),
    );
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [activeExpirySignature]);

  useLayoutEffect(() => {
    const viewport = viewportReference.current;
    if (!viewport) return;
    viewport.scrollLeft =
      zoomCenterReference.current.x * viewport.scrollWidth -
      viewport.clientWidth / 2;
    viewport.scrollTop =
      zoomCenterReference.current.y * viewport.scrollHeight -
      viewport.clientHeight / 2;
  }, [zoom]);

  const selectedPointReference = useRef(selectedPoint);
  selectedPointReference.current = selectedPoint;
  const selectedIdReference = useRef(selectedId);
  selectedIdReference.current = selectedId;
  const appliedPopupMaxHeightReference = useRef<string | null>(null);
  const viewWidthReference = useRef(viewWidth);
  viewWidthReference.current = viewWidth;
  const viewHeightReference = useRef(viewHeight);
  viewHeightReference.current = viewHeight;
  const halfWidthReference = useRef(halfWidth);
  halfWidthReference.current = halfWidth;
  const halfHeightReference = useRef(halfHeight);
  halfHeightReference.current = halfHeight;
  const tileBoundsByIdReference = useRef(tileBoundsById);
  tileBoundsByIdReference.current = tileBoundsById;
  const edgeGeometryByIdReference = useRef(edgeGeometryById);
  edgeGeometryByIdReference.current = edgeGeometryById;
  const verticesByIdReference = useRef(verticesById);
  verticesByIdReference.current = verticesById;
  const legalEdgeRadiiReference = useRef(legalEdgeRadii);
  legalEdgeRadiiReference.current = legalEdgeRadii;
  const legalVertexRadiiReference = useRef(legalVertexRadii);
  legalVertexRadiiReference.current = legalVertexRadii;
  const hitRadiusReference = useRef(hitRadius);
  hitRadiusReference.current = hitRadius;
  const confirmationLayoutCacheReference = useRef<ConfirmationLayoutMetrics | null>(null);
  const confirmationLayoutSignatureReference = useRef<string | null>(null);

  const positionConfirmation = useCallback((forceMeasure = false) => {
    const surface = surfaceReference.current;
    const viewport = viewportReference.current;
    const map = mapReference.current;
    const popup = confirmationReference.current;
    const activePoint = selectedPointReference.current;
    if (!activePoint || !surface || !viewport || !map || !popup) return;

    let metrics = forceMeasure ? null : confirmationLayoutCacheReference.current;
    if (!metrics) {
      const viewportClientWidth = viewport.clientWidth;
      const viewportClientHeight = viewport.clientHeight;
      const mapRect = map.getBoundingClientRect();
      const currentViewWidth = viewWidthReference.current;
      const currentViewHeight = viewHeightReference.current;
      if (!viewportClientWidth || !viewportClientHeight || mapRect.width <= 0 || mapRect.height <= 0 || currentViewWidth <= 0 || currentViewHeight <= 0) {
        confirmationLayoutCacheReference.current = null;
        popup.style.visibility = "hidden";
        return;
      }
      const nextMaxHeight = `${Math.max(0, viewportClientHeight - 16)}px`;
      if (appliedPopupMaxHeightReference.current !== nextMaxHeight) {
        popup.style.maxHeight = nextMaxHeight;
        appliedPopupMaxHeightReference.current = nextMaxHeight;
      }
      const viewportRect = viewport.getBoundingClientRect();
      const surfaceRect = surface.getBoundingClientRect();
      const popupRect = popup.getBoundingClientRect();
      const mapScale = Math.min(mapRect.width / currentViewWidth, mapRect.height / currentViewHeight);
      const mapOriginHorizontal = mapRect.left + (mapRect.width - currentViewWidth * mapScale) / 2 + halfWidthReference.current * mapScale;
      const mapOriginVertical = mapRect.top + (mapRect.height - currentViewHeight * mapScale) / 2 + halfHeightReference.current * mapScale;
      metrics = {
        mapScale,
        mapOriginHorizontal,
        mapOriginVertical,
        viewportLeft: viewportRect.left,
        viewportTop: viewportRect.top,
        viewportClientWidth,
        viewportClientHeight,
        viewportClientLeft: viewport.clientLeft,
        viewportClientTop: viewport.clientTop,
        surfaceLeft: surfaceRect.left,
        surfaceTop: surfaceRect.top,
        surfaceClientLeft: surface.clientLeft,
        surfaceClientTop: surface.clientTop,
        popupWidth: popupRect.width,
        popupHeight: popupRect.height,
      };
      confirmationLayoutCacheReference.current = metrics;
    }

    const selectionKey = selectedIdReference.current ?? null;
    const anchorHorizontal = activePoint.x * metrics.mapScale + metrics.mapOriginHorizontal;
    const anchorVertical = activePoint.y * metrics.mapScale + metrics.mapOriginVertical;
    let targetLeft = anchorHorizontal;
    let targetRight = anchorHorizontal;
    let targetTop = anchorVertical;
    let targetBottom = anchorVertical;

    if (selectionKey) {
      const selectedTileBounds = tileBoundsByIdReference.current.get(selectionKey);
      if (selectedTileBounds) {
        targetLeft = selectedTileBounds.minimumHorizontal * metrics.mapScale + metrics.mapOriginHorizontal;
        targetRight = selectedTileBounds.maximumHorizontal * metrics.mapScale + metrics.mapOriginHorizontal;
        targetTop = selectedTileBounds.minimumVertical * metrics.mapScale + metrics.mapOriginVertical;
        targetBottom = selectedTileBounds.maximumVertical * metrics.mapScale + metrics.mapOriginVertical;
      } else {
        const selectedEdge = edgeGeometryByIdReference.current.get(selectionKey);
        if (selectedEdge) {
          const radius = legalEdgeRadiiReference.current.get(selectionKey) ?? hitRadiusReference.current;
          const startHorizontal = selectedEdge.start.x * 0.85 + selectedEdge.end.x * 0.15;
          const startVertical = selectedEdge.start.y * 0.85 + selectedEdge.end.y * 0.15;
          const endHorizontal = selectedEdge.start.x * 0.15 + selectedEdge.end.x * 0.85;
          const endVertical = selectedEdge.start.y * 0.15 + selectedEdge.end.y * 0.85;
          const minimumHorizontal = Math.min(selectedEdge.x - radius, startHorizontal - 6, endHorizontal - 6);
          const maximumHorizontal = Math.max(selectedEdge.x + radius, startHorizontal + 6, endHorizontal + 6);
          const minimumVertical = Math.min(selectedEdge.y - radius, startVertical - 6, endVertical - 6);
          const maximumVertical = Math.max(selectedEdge.y + radius, startVertical + 6, endVertical + 6);
          targetLeft = minimumHorizontal * metrics.mapScale + metrics.mapOriginHorizontal;
          targetRight = maximumHorizontal * metrics.mapScale + metrics.mapOriginHorizontal;
          targetTop = minimumVertical * metrics.mapScale + metrics.mapOriginVertical;
          targetBottom = maximumVertical * metrics.mapScale + metrics.mapOriginVertical;
        } else {
          const selectedVertex = verticesByIdReference.current.get(selectionKey);
          if (selectedVertex) {
            const baseRadius = legalVertexRadiiReference.current.get(selectionKey) ?? hitRadiusReference.current;
            const extent = Math.max(baseRadius, (selectedVertex.building ? 24 : 17.5) + 1.6);
            targetLeft = (selectedVertex.x - extent) * metrics.mapScale + metrics.mapOriginHorizontal;
            targetRight = (selectedVertex.x + extent) * metrics.mapScale + metrics.mapOriginHorizontal;
            targetTop = (selectedVertex.y - extent) * metrics.mapScale + metrics.mapOriginVertical;
            targetBottom = (selectedVertex.y + extent) * metrics.mapScale + metrics.mapOriginVertical;
          }
        }
      }
    }

    const minimumLeft = metrics.viewportLeft + metrics.viewportClientLeft + 8;
    const minimumTop = metrics.viewportTop + metrics.viewportClientTop + 8;
    const maximumLeft = Math.max(minimumLeft, minimumLeft + metrics.viewportClientWidth - 16 - metrics.popupWidth);
    const maximumTop = Math.max(minimumTop, minimumTop + metrics.viewportClientHeight - 16 - metrics.popupHeight);
    const below = targetBottom + 12;
    const above = targetTop - 12 - metrics.popupHeight;
    let left = anchorHorizontal - metrics.popupWidth / 2;
    let top = below;
    if (below > maximumTop) {
      if (above >= minimumTop) top = above;
      else if (targetRight + 12 <= maximumLeft) {
        left = targetRight + 12;
        top = anchorVertical - metrics.popupHeight / 2;
      } else if (targetLeft - 12 - metrics.popupWidth >= minimumLeft) {
        left = targetLeft - 12 - metrics.popupWidth;
        top = anchorVertical - metrics.popupHeight / 2;
      } else if (minimumTop - above < below - maximumTop) top = above;
    }
    const resolvedLeft = Math.max(minimumLeft, Math.min(maximumLeft, left)) - metrics.surfaceLeft - metrics.surfaceClientLeft;
    const resolvedTop = Math.max(minimumTop, Math.min(maximumTop, top)) - metrics.surfaceTop - metrics.surfaceClientTop;
    popup.style.transform = `translate3d(${resolvedLeft}px, ${resolvedTop}px, 0)`;
    popup.style.visibility = "visible";
    if (focusedConfirmationSelectionReference.current !== selectionKey) {
      focusedConfirmationSelectionReference.current = selectionKey;
      confirmButtonReference.current?.focus({ preventScroll: true });
    }
  }, []);

  useLayoutEffect(() => {
    const viewport = viewportReference.current;
    const map = mapReference.current;
    const popup = confirmationReference.current;
    if (!hasConfirmation || !viewport || !map || !popup) {
      appliedPopupMaxHeightReference.current = null;
      confirmationLayoutCacheReference.current = null;
      confirmationLayoutSignatureReference.current = null;
      return;
    }

    let pendingFrame: number | null = null;
    const schedulePositionConfirmation = () => {
      confirmationLayoutCacheReference.current = null;
      if (pendingFrame !== null) return;
      pendingFrame = window.requestAnimationFrame(() => {
        pendingFrame = null;
        positionConfirmation(true);
      });
    };

    const observer = new ResizeObserver(schedulePositionConfirmation);
    observer.observe(viewport);
    observer.observe(map);
    observer.observe(popup);
    viewport.addEventListener("scroll", schedulePositionConfirmation, { passive: true });
    window.addEventListener("scroll", schedulePositionConfirmation, { passive: true });
    return () => {
      if (pendingFrame !== null) window.cancelAnimationFrame(pendingFrame);
      observer.disconnect();
      viewport.removeEventListener("scroll", schedulePositionConfirmation);
      window.removeEventListener("scroll", schedulePositionConfirmation);
    };
  }, [hasConfirmation, positionConfirmation]);

  const confirmationLayoutSignature = hasConfirmation && confirmation
    ? `${zoom}:${viewportSize.width}:${viewportSize.height}:${viewWidth}:${viewHeight}:${confirmation.player?.name ?? ""}:${confirmation.title}:${confirmation.choices?.map((choice) => choice.label).join("|") ?? ""}`
    : null;

  useLayoutEffect(() => {
    if (!hasConfirmation || !selectedPoint) {
      focusedConfirmationSelectionReference.current = null;
      confirmationLayoutCacheReference.current = null;
      confirmationLayoutSignatureReference.current = null;
      return;
    }
    const layoutChanged = confirmationLayoutSignatureReference.current !== confirmationLayoutSignature;
    confirmationLayoutSignatureReference.current = confirmationLayoutSignature;
    positionConfirmation(layoutChanged);
  }, [hasConfirmation, selectedId, selectedPoint, selectedPoint?.x, selectedPoint?.y, confirmationLayoutSignature, positionConfirmation]);

  function cancelConfirmation() {
    const target = mapReference.current?.querySelector<SVGGElement>('[role="button"][aria-pressed="true"]');
    keyboardTargetReference.current = null;
    confirmation?.onCancel();
    if (target?.isConnected && target.getClientRects().length && !target.closest("[inert]")) {
      target.focus({ preventScroll: true });
    }
  }

  function runConfirmation(action: () => void) {
    const focusWasInConfirmation = confirmationReference.current?.contains(document.activeElement);
    action();
    const viewport = viewportReference.current;
    if (focusWasInConfirmation && viewport?.getClientRects().length && !viewport.closest("[inert]")) {
      viewport.focus({ preventScroll: true });
    }
  }

  function changeZoom(nextZoom: number) {
    const viewport = viewportReference.current;
    if (viewport) {
      zoomCenterReference.current = {
        x:
          (viewport.scrollLeft + viewport.clientWidth / 2) /
          viewport.scrollWidth,
        y:
          (viewport.scrollTop + viewport.clientHeight / 2) /
          viewport.scrollHeight,
      };
    }
    setZoom(Math.min(2.5, Math.max(1, nextZoom)));
  }

  function terrainResourceName(terrain: Terrain) {
    return isResource(terrain) ? resourceName(language, terrain).toLowerCase()
      : translateText(terrain === "sea" ? "Sea" : terrain === "fog" ? "Fog" : terrain === "gold" ? "Gold" : terrain === "volcano" ? "Volcano" : "Desert").toLowerCase();
  }

  function tileDescription(tile: Tile) {
    return tileDescriptionsById.get(tile.id) ?? "";
  }

  function targetProperties(
    kind: "vertex" | "edge" | "tile",
    id: string,
    label: string,
  ) {
    return {
      role: "button" as const,
      tabIndex: 0,
      "aria-label": label,
      "aria-pressed": selectedId === id,
      className: "cursor-pointer outline-none",
      onPointerDown: () => {
        pointerActivatingTargetReference.current = id;
      },
      onPointerCancel: () => {
        if (pointerActivatingTargetReference.current === id) pointerActivatingTargetReference.current = null;
      },
      onClick: () => {
        pointerActivatingTargetReference.current = null;
        keyboardTargetReference.current = null;
        onSelect?.(kind, id);
      },
      onKeyDown: (event: KeyboardEvent<SVGGElement>) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          if (!event.repeat) keyboardTargetReference.current = { id, key: event.key };
        }
      },
      onKeyUp: (event: KeyboardEvent<SVGGElement>) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          // Finish the selecting key before moving focus to the native Confirm button.
          const target = keyboardTargetReference.current;
          keyboardTargetReference.current = null;
          if (target?.id === id && target.key === event.key) onSelect?.(kind, id);
        }
      },
      onFocus: () => {
        if (pointerActivatingTargetReference.current !== id) setFocusedId(id);
      },
      onBlur: () => {
        if (pointerActivatingTargetReference.current === id) pointerActivatingTargetReference.current = null;
        if (keyboardTargetReference.current?.id === id) keyboardTargetReference.current = null;
        setFocusedId((current) => (current === id ? null : current));
      },
    };
  }

  const staticTerrainLayer = useMemo(() => (
    <div className="board-terrain-layer">
      <svg
        viewBox={`${-halfWidth} ${-halfHeight} ${viewWidth} ${viewHeight}`}
        className="block h-full w-full select-none"
        fontFamily="ui-sans-serif, system-ui, sans-serif"
      >
        <defs>
          <BoardSharedTerrainDefinitions idPrefix={terrainIllustrationId} theme={theme} includeSeaGradient />
        </defs>

        <g aria-hidden="true">
          {!fillBoardWithWater && (
            <>
              <path
                d="M-302-159C-273-260-165-318-40-315C95-340 245-274 296-169C350-67 332 92 267 195C198 291 72 322-42 309C-169 321-286 244-315 129C-345 26-341-54-302-159Z"
                transform={`scale(${(halfWidth * 1.045) / 355} ${(halfHeight * 1.045) / 337})`}
                fill={`url(#${terrainIllustrationId}-sea)`}
              />
              <path
                d="M-302-159C-273-260-165-318-40-315C95-340 245-274 296-169C350-67 332 92 267 195C198 291 72 322-42 309C-169 321-286 244-315 129C-345 26-341-54-302-159Z"
                transform={`scale(${(halfWidth * 0.995) / 355} ${(halfHeight * 0.995) / 337})`}
                fill="none"
                stroke="#ffffff"
                strokeOpacity="0.24"
                strokeWidth="1.2"
              />
              <ellipse
                rx={halfWidth - 20}
                ry={halfHeight - 19}
                fill="none"
                stroke="#86aca1"
                strokeWidth="0.8"
                strokeDasharray="2 7"
                opacity="0.45"
              />
            </>
          )}
          <path
            d="M-287-103q8-5 16 0t16 0M-306-88q8-5 16 0t16 0M240 134q8-5 16 0t16 0M250 148q8-5 16 0t16 0M-189 250q8-5 16 0t16 0M95-279q8-5 16 0t16 0M108-265q8-5 16 0t16 0"
            fill="none"
            stroke="#6e9c91"
            strokeWidth="1.4"
            strokeLinecap="round"
            opacity="0.48"
          />
          <g
            transform={`translate(${halfWidth - 52} ${-halfHeight + 52})`}
            fill="none"
            stroke="#7a9385"
            opacity="0.72"
          >
            <circle r="18" strokeWidth="0.7" />
            <circle r="13" strokeWidth="0.45" strokeDasharray="1.5 2.5" opacity="0.65" />
            <path d="M0-24V24M-24 0H24" strokeWidth="0.7" />
            <path
              d="M0-17 3.8 0 0 17-3.8 0Z"
              fill="#7a9385"
              strokeWidth="0.8"
            />
            <path d="M0-17 3.8 0H0Z" fill="#fffdf6" fillOpacity="0.55" stroke="none" />
            <text
              y="-29"
              textAnchor="middle"
              fill="#678172"
              stroke="none"
              fontSize="8.5"
              fontWeight="700"
              letterSpacing="2"
            >
              {translateText("N")}
            </text>
          </g>
          <g
            stroke="#ffffff"
            strokeOpacity="0.32"
            strokeWidth="23"
            strokeLinecap="round"
          >
            {coastalEdges.map(({ edge, start, end }) => (
              <line
                key={`foam-${edge.id}`}
                x1={start.x}
                y1={start.y}
                x2={end.x}
                y2={end.y}
              />
            ))}
          </g>
          <g
            transform="translate(0 4)"
            stroke="#294f46"
            strokeOpacity="0.18"
            strokeWidth="15.5"
            strokeLinecap="round"
          >
            {coastalEdges.map(({ edge, start, end }) => (
              <line
                key={`coast-shadow-${edge.id}`}
                x1={start.x}
                y1={start.y}
                x2={end.x}
                y2={end.y}
              />
            ))}
          </g>
          <g
            stroke={theme.coast}
            strokeWidth="13.5"
            strokeLinecap="round"
          >
            {coastalEdges.map(({ edge, start, end }) => (
              <line
                key={edge.id}
                x1={start.x}
                y1={start.y}
                x2={end.x}
                y2={end.y}
              />
            ))}
          </g>
        </g>

        {board.tiles.map((tile) =>
          renderTerrainHex(
            tile,
            terrainIllustrationId,
            rolledRaisedTileIds.has(tile.id),
            false,
            selectedNonLegalTileId === tile.id,
          ),
        )}

        <g
          aria-hidden="true"
          stroke="#b8a777"
          strokeWidth="1.2"
          strokeLinecap="round"
          opacity="0.75"
        >
          {coastalEdges.map(({ edge, start, end }) => (
            <line
              key={edge.id}
              x1={start.x}
              y1={start.y}
              x2={end.x}
              y2={end.y}
            />
          ))}
        </g>

        {legalTiles.size > 0 && (
          <g aria-hidden="true" pointerEvents="none">
            {board.tiles
              .filter((tile) => legalTiles.has(tile.id))
              .map((tile) => (
                <polygon
                  key={tile.id}
                  points={tilePointsById.get(tile.id)!}
                  fill={tileSelectionMode === "volcano-gold" ? "#fff2b3" : "transparent"}
                  fillOpacity={tileSelectionMode === "volcano-gold" ? "0.1" : "1"}
                  stroke={tileSelectionMode === "volcano-gold" ? "#f2c249" : "#fff4d4"}
                  strokeWidth="2.5"
                  strokeDasharray="5 5"
                  strokeLinejoin="round"
                />
              ))}
          </g>
        )}
      </svg>
    </div>
  ), [
    selectedNonLegalTileId,
    rolledRaisedTileIds,
    legalTiles,
    tileSelectionMode,
    board.tiles,
    theme,
    language,
    translateText,
    fillBoardWithWater,
    terrainIllustrationId,
    halfWidth,
    halfHeight,
    viewWidth,
    viewHeight,
    coastalEdges,
    tilePointsById,
    tileDescriptionsById,
    rolledNumber,
    robberTileId,
    tornadoTileId,
    revealTornadoInFog,
    peekedTileId,
    hiddenNumberIds,
    fogReveals,
    fogRevealRevision,
    boardMotion,
    tornadoShakeActive,
    tornadoTintActive,
    tornadoLanding,
    tornadoLandingDelayStyle,
    blockedRollActive,
    isMotionActive,
    tornadoShakeKey,
    tornadoTintKey,
    completeMotionKey,
    handleFogLiftComplete,
  ]);

  return (
    <div
      ref={surfaceReference}
      data-theme={theme.id}
      data-variant={board.variant ?? "original"}
      style={{ backgroundColor: theme.surface, borderColor: theme.id === "illustrated" ? "#dcd7c7" : theme.border }}
      className={`board-surface relative isolate w-full min-w-0 overflow-hidden rounded-[1.5rem] border border-[#dcd7c7] bg-[#f4f0e5] text-[#394b42] shadow-[0_8px_30px_-18px_#354c45] ${fit ? "board-surface-fit flex h-full min-h-0 flex-col" : ""}`}
      onKeyDown={(event) => {
        if (event.key === "Escape" && hasConfirmation) {
          event.preventDefault();
          event.stopPropagation();
          cancelConfirmation();
        }
      }}
    >
      {headerControls && <div className="board-header-controls">{headerControls}</div>}
      {!compact && (
        <div
          className="pointer-events-none absolute left-5 top-4 z-10 hidden sm:block"
          aria-hidden="true"
        >
          <p className="text-[10px] font-bold tracking-[0.24em] text-[#687b6e]" style={theme.id === "illustrated" ? undefined : { color: theme.terrain.ore.ink }}>
            {translateText("THE ISLAND")}
          </p>
          <p className="mt-1 font-serif text-xs italic text-[#7c8879]" style={theme.id === "illustrated" ? undefined : { color: theme.terrain.ore.ink }}>
            {translateText("A place to begin.")}
          </p>
        </div>
      )}
      <div
        ref={viewportReference}
        role="region"
        aria-label={translateText("Island map. Use the zoom controls to enlarge, then scroll or drag to pan.")}
        tabIndex={zoom > 1 ? 0 : -1}
        className={`board-viewport w-full overflow-auto overscroll-contain outline-offset-[-3px] focus-visible:outline-2 focus-visible:outline-[#8b6438] ${fit ? "min-h-0 flex-1" : ""} ${zoom > 1 ? "cursor-grab active:cursor-grabbing" : ""}`}
        style={{
          aspectRatio: fit ? undefined : `${viewWidth} / ${viewHeight}`,
          touchAction: "pan-x pan-y",
          backgroundImage: fillBoardWithWater
            ? `radial-gradient(ellipse 65% 65% at 48% 43%, ${theme.sea[0]} 0%, ${theme.sea[1]} 78%, ${theme.sea[2]} 100%)`
            : undefined,
        }}
        onPointerDown={(event) => {
          if (zoom === 1 || event.pointerType !== "mouse" || event.button !== 0)
            return;
          if ((event.target as Element).closest('[role="button"]')) return;
          const viewport = event.currentTarget;
          panReference.current = {
            x: event.clientX,
            y: event.clientY,
            left: viewport.scrollLeft,
            top: viewport.scrollTop,
          };
          viewport.setPointerCapture(event.pointerId);
          event.preventDefault();
        }}
        onPointerMove={(event) => {
          const pan = panReference.current;
          if (!pan) return;
          event.currentTarget.scrollLeft = pan.left - event.clientX + pan.x;
          event.currentTarget.scrollTop = pan.top - event.clientY + pan.y;
        }}
        onPointerUp={(event) => {
          panReference.current = null;
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
        }}
        onPointerCancel={() => {
          panReference.current = null;
        }}
        onLostPointerCapture={() => {
          panReference.current = null;
        }}
      >
        <div
          className="board-map"
          style={{
            width: fit
              ? Math.max(viewportSize.width, mapWidth * zoom)
              : `${zoom * 100}%`,
            height: fit
              ? Math.max(viewportSize.height, (mapWidth * zoom * viewHeight) / viewWidth)
              : undefined,
            aspectRatio: fit ? undefined : `${viewWidth} / ${viewHeight}`,
          }}
        >
          {staticTerrainLayer}
          <div className="board-raised-layer">
            {raisedCropBox && (
              <div className="board-fx-frame">
                <div className="board-fx-viewport" style={fxViewportStyle}>
                  <svg
                    className="board-fx-crop"
                    viewBox={`${raisedCropBox.x} ${raisedCropBox.y} ${raisedCropBox.width} ${raisedCropBox.height}`}
                    style={cropOverlayStyle(raisedCropBox, halfWidth, halfHeight, viewWidth, viewHeight)}
                    fontFamily="ui-sans-serif, system-ui, sans-serif"
                  >
                    <defs>
                      <BoardSharedTerrainDefinitions idPrefix={raisedIllustrationId} theme={theme} />
                    </defs>
                    {dynamicTiles.map((tile) => renderTerrainHex(tile, raisedIllustrationId, false, true, false))}
                    {dynamicTiles
                      .filter((tile) => legalTiles.has(tile.id) && (selectedId === tile.id || focusedId === tile.id))
                      .map((tile) => {
                        const points = tilePointsById.get(tile.id)!;
                        return (
                          <g key={`raised-highlight-${tile.id}`} pointerEvents="none">
                            <polygon
                              points={points}
                              transform={`translate(0 ${-tileElevation})`}
                              fill={tileSelectionMode === "volcano-gold" ? "#ffe375" : "#fff5cb"}
                              fillOpacity={tileSelectionMode === "volcano-gold" ? "0.28" : "0.2"}
                              stroke={tileSelectionMode === "volcano-gold" ? "#7a520d" : "#553e20"}
                              strokeWidth="5"
                              strokeLinejoin="round"
                            />
                            <polygon
                              points={points}
                              transform={`translate(0 ${-tileElevation})`}
                              fill="none"
                              stroke="#fff5d8"
                              strokeWidth="1"
                              strokeLinejoin="round"
                            />
                          </g>
                        );
                      })}
                  </svg>
                </div>
              </div>
            )}
          </div>
          <svg
            ref={mapReference}
            viewBox={`${-halfWidth} ${-halfHeight} ${viewWidth} ${viewHeight}`}
            className="block h-full w-full select-none"
            role="group"
            aria-labelledby={`${illustrationId}-title ${illustrationId}-description`}
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            <title id={`${illustrationId}-title`}>{translateText("Catan island")}</title>
            <desc id={`${illustrationId}-description`}>
              {translateText(canSelect
                ? "{tiles} terrain hexes and {ports} coastal harbors. Numbers show dice rolls; dots show their probability. Pieces carry their player's number. Highlighted locations can be selected with Enter or Space."
                : "{tiles} terrain hexes and {ports} coastal harbors. Numbers show dice rolls; dots show their probability. Pieces carry their player's number. Read-only board.",
                { tiles: board.tiles.length, ports: visiblePorts.length })}
            </desc>
            <defs>
              <BoardSharedTerrainDefinitions idPrefix={illustrationId} theme={theme} />
              <linearGradient id={`${illustrationId}-robber`} x1="20%" y1="0%" x2="85%" y2="100%">
                <stop offset="0" stopColor="#55665d" />
                <stop offset="0.5" stopColor="#313f39" />
                <stop offset="1" stopColor="#1b2621" />
              </linearGradient>
              <radialGradient id={`${illustrationId}-blessed-backdrop`} cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#ffffff" stopOpacity="0.88" />
                <stop offset="45%" stopColor="#fff3c4" stopOpacity="0.42" />
                <stop offset="78%" stopColor="#e6f5ff" stopOpacity="0.16" />
                <stop offset="100%" stopColor="#e6f5ff" stopOpacity="0" />
              </radialGradient>
              <linearGradient id={`${illustrationId}-blessed-glass`} x1="20%" y1="0%" x2="80%" y2="100%">
                <stop offset="0%" stopColor="#ffffff" stopOpacity="0.18" />
                <stop offset="28%" stopColor="#fffaf0" stopOpacity="0" />
                <stop offset="76%" stopColor="#ffea9e" stopOpacity="0.03" />
                <stop offset="100%" stopColor="#ffe794" stopOpacity="0.16" />
              </linearGradient>
              <linearGradient id={`${illustrationId}-blessed-sheen`} x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#ffffff" stopOpacity="0" />
                <stop offset="50%" stopColor="#ffffff" stopOpacity="0.72" />
                <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
              </linearGradient>
              <radialGradient id={`${illustrationId}-blessed-flare`} cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#ffffff" stopOpacity="0.96" />
                <stop offset="45%" stopColor="#fff3b0" stopOpacity="0.58" />
                <stop offset="100%" stopColor="#ffd244" stopOpacity="0" />
              </radialGradient>
              <clipPath id={`${illustrationId}-blessed-dome-clip-settlement`}>
                <path d={SETTLEMENT_SANCTUARY_DOME_PATH} />
              </clipPath>
              <clipPath id={`${illustrationId}-blessed-dome-clip-city`}>
                <path d={CITY_SANCTUARY_DOME_PATH} />
              </clipPath>
            </defs>

            {/* Pieces, coastal harbors, and interaction targets paint above static and raised terrain. */}

            {visiblePortAnchors.map(({ port, anchor }) => {
              const { x, y, portX, portY } = anchor;
              const ratio = port.resource === "any" ? "3:1" : "2:1";
              const portGeneration = boardMotion.newPorts.get(port.edgeId);
              const portRevealKey = portGeneration === undefined
                ? null
                : `${boardMotion.version}:port:${port.edgeId}:${portGeneration}`;
              const portRevealing = isMotionActive(portRevealKey);
              return (
                <g
                  key={port.edgeId}
                  className={portRevealing ? "board-harbor-reveal" : undefined}
                  role="img"
                  aria-label={port.resource === "any"
                    ? translateText("Any resource harbor, trade {ratio}", { ratio })
                    : translateText("{resource} harbor, trade {ratio}", { resource: resourceName(language, port.resource).toLowerCase(), ratio })}
                  onAnimationEnd={event => {
                    if (portRevealKey && event.animationName === "board-harbor-reveal") completeMotionKey(portRevealKey);
                  }}
                >
                  <path
                    d={`M${x} ${y}L${portX} ${portY}`}
                    stroke="#e8d8ac"
                    strokeWidth="8"
                  />
                  <path
                    d={`M${x} ${y}L${portX} ${portY}`}
                    stroke="#9a8864"
                    strokeWidth="1.4"
                    strokeDasharray="2 3"
                  />
                  <g transform={`translate(${portX} ${portY})`}>
                    {port.resource === "any" ? (
                      <>
                        <rect
                          x="-27"
                          y="-15"
                          width="54"
                          height="33"
                          rx="9"
                          fill="#547f72"
                          opacity="0.12"
                        />
                        <rect
                          x="-27"
                          y="-17"
                          width="54"
                          height="33"
                          rx="9"
                          fill="#f7f0d9"
                          stroke="#a8b6a0"
                          strokeWidth="1"
                        />
                        <text
                          y="-4"
                          textAnchor="middle"
                          fill="#425c4d"
                          fontSize="13"
                          fontWeight="750"
                          fontFamily="Georgia, 'Times New Roman', serif"
                        >
                          {ratio}
                        </text>
                        <g
                          transform="translate(-19 1.5) scale(0.45)"
                          fill="none"
                          stroke="#567060"
                          strokeWidth="2.4"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <circle cx="12" cy="5" r="2.5" />
                          <path d="M12 7.5v13M7 12h10M5 15a7 7 0 0 0 14 0" />
                        </g>
                        <text
                          x="4"
                          y="10"
                          textAnchor="middle"
                          fill="#61715c"
                          fontSize="7.5"
                          fontWeight="700"
                          letterSpacing="0.8"
                        >
                          {translateText("ANY")}
                        </text>
                      </>
                    ) : (
                      <>
                        <rect
                          x="-27"
                          y="-15"
                          width="54"
                          height="33"
                          rx="9"
                          fill={theme.resources[port.resource]}
                          opacity="0.25"
                        />
                        <rect
                          x="-27"
                          y="-17"
                          width="54"
                          height="33"
                          rx="9"
                          fill={theme.resources[port.resource]}
                          stroke="#ffffff"
                          strokeOpacity="0.5"
                          strokeWidth="1"
                        />
                        <text
                          y="-5"
                          textAnchor="middle"
                          fill="#ffffff"
                          fontSize="13"
                          fontWeight="750"
                          fontFamily="Georgia, 'Times New Roman', serif"
                        >
                          {ratio}
                        </text>
                        <g
                          transform="translate(-23 0) scale(0.44)"
                          color="#ffffff"
                        >
                          <ResourceArtwork resource={port.resource} theme={theme} compact />
                        </g>
                        <text
                          x="-5"
                          y="10"
                          textAnchor="start"
                          fill="#ffffff"
                          fontSize="7"
                          fontWeight="700"
                          letterSpacing="0.5"
                        >
                          {resourceName(language, port.resource).toUpperCase()}
                        </text>
                      </>
                    )}
                  </g>
                </g>
              );
            })}

            {peekedTile && hiddenNumberIds.has(peekedTile.id) && peekedTile.number !== null && (
              <g
                className={`number-peek${peekedTileRaised ? " terrain-hex-raised" : ""}`}
                transform={peekedTileRaised ? `translate(0 ${-tileElevation})` : undefined}
                aria-hidden="true"
                pointerEvents="none"
              >
                <NumberToken
                  x={peekedTile.x}
                  y={peekedTile.y}
                  number={peekedTile.number}
                  matchesRoll={peekedTile.number === rolledNumber}
                  blocked={peekedTile.number === rolledNumber && (robberTileId === peekedTile.id || tornadoTileId === peekedTile.id)}
                  blockedShake={peekedTile.number === rolledNumber && (robberTileId === peekedTile.id || tornadoTileId === peekedTile.id) && blockedRollActive}
                  popIn
                  illustrationId={illustrationId}
                />
              </g>
            )}

            {board.tiles
              .filter((tile) => legalTiles.has(tile.id))
              .map((tile) => {
                const points = tilePointsById.get(tile.id)!;
                return (
                  <g
                    key={tile.id}
                    {...targetProperties(
                      "tile",
                      tile.id,
                      tileSelectionMode === "setup"
                        ? translateText("Choose starting cell at {location}", { location: tile.id })
                        : tileSelectionMode === "volcano-gold"
                          ? translateText(tile.number === null ? "Turn volcano into gold" : "Turn volcano {number} into gold", { number: tile.number ?? "" })
                          : tile.terrain === "sea"
                            ? translateText("Move pirate to sea")
                            : translateText(tile.number === null ? "Move robber to {resource}" : "Move robber to {resource} {number}", {
                              resource: terrainResourceName(tile.terrain), number: tile.number ?? "",
                            }),
                    )}
                  >
                    <polygon points={points} fill="transparent" />
                  </g>
                );
              })}

            {edgeGeometry
              .filter(({ edge }) => edge.playerId)
              .map(({ edge, start, end, x, y, rotation }) => {
                const player = playersById.get(edge.playerId!)!;
                if (edge.kind === "ship") {
                  const shipEnterGeneration = boardMotion.newShips.get(edge.id);
                  const shipEnterKey = shipEnterGeneration === undefined
                    ? null
                    : `${boardMotion.version}:ship:${edge.id}:${shipEnterGeneration}`;
                  const shipEnterActive = isMotionActive(shipEnterKey);
                  const movedShip = boardMotion.movedShips.get(edge.id);
                  const shipSailKey = movedShip === undefined
                    ? null
                    : `${boardMotion.version}:ship-move:${edge.id}:${movedShip.generation}`;
                  const shipSailActive = isMotionActive(shipSailKey);
                  const rippleGeneration = shipSailActive
                    ? movedShip!.generation
                    : shipEnterActive ? shipEnterGeneration! : null;
                  const shipRippleKey = rippleGeneration === null
                    ? null
                    : `${boardMotion.version}:ship-ripple:${edge.id}:${rippleGeneration}`;
                  const shipRippleActive = isMotionActive(shipRippleKey);
                  return (
                    <g key={edge.id} pointerEvents="none">
                      {shipRippleActive && (
                        <circle
                          key={shipRippleKey}
                          cx={x}
                          cy={y}
                          className="board-water-ripple"
                          r="15"
                          aria-hidden="true"
                          onAnimationEnd={event => {
                            if (event.animationName === "board-water-ripple") completeMotionKey(shipRippleKey);
                          }}
                        />
                      )}
                      <g
                        key={shipSailActive ? shipSailKey : shipEnterActive ? shipEnterKey : "ship-still"}
                        className={shipSailActive ? "board-ship-sail" : shipEnterActive ? "board-ship-enter" : undefined}
                        style={shipSailActive ? ({
                          "--ship-from-x": `${movedShip!.horizontal}px`,
                          "--ship-from-y": `${movedShip!.vertical}px`,
                          transformOrigin: `${x}px ${y}px`,
                        } as CSSProperties) : shipEnterActive ? { transformOrigin: `${x}px ${y}px` } : undefined}
                        onAnimationEnd={event => {
                          if (shipSailKey && event.animationName === "board-ship-sail") completeMotionKey(shipSailKey);
                          if (shipEnterKey && event.animationName === "board-ship-drop") completeMotionKey(shipEnterKey);
                        }}
                      >
                        <g
                          className={shipSailActive && movedShip!.rotationDelta !== 0 ? "board-ship-turn" : undefined}
                          style={shipSailActive && movedShip!.rotationDelta !== 0 ? ({
                            "--ship-from-rotation": `${movedShip!.rotationDelta}deg`,
                            transformOrigin: `${x}px ${y}px`,
                          } as CSSProperties) : undefined}
                        >
                          <g
                            role="img"
                            aria-label={translateText("{player}'s ship at {location}", { player: player.name, location: edge.id })}
                            transform={rotation === 0 ? `translate(${x} ${y}) scale(0.65)`
                              : `translate(${x} ${y}) rotate(${rotation}) scale(0.65) translate(0 -12)`}
                          >
                            {selectedId === edge.id && <ellipse rx="23" ry="27" fill="none" stroke="#8c672e" strokeWidth="3" />}
                            <path d="M-19 6h38l-7 12H-12Z" fill={player.color} stroke="#fff5dc" strokeWidth="2" />
                            <path d="M0-22V6M3-20 18 2H3ZM-4-15-16 2h12Z" fill={player.color} stroke="#fff5dc" strokeWidth="1.5" />
                            <text y="15" transform={`rotate(${-rotation} 0 12)`} textAnchor="middle" fill="#fff5dc" fontSize="10" fontWeight="800">
                              {players.findIndex(candidate => candidate.id === player.id) + 1}
                            </text>
                          </g>
                        </g>
                      </g>
                    </g>
                  );
                }
                const roadGeneration = boardMotion.newRoads.get(edge.id);
                const roadEnterKey = roadGeneration === undefined
                  ? null
                  : `${boardMotion.version}:road:${edge.id}:${roadGeneration}`;
                const roadEnterActive = isMotionActive(roadEnterKey);
                return (
                  <g
                    key={edge.id}
                    className={roadEnterActive ? "board-road-enter" : undefined}
                    role="img"
                    aria-label={translateText("{player}'s road at {location}", { player: player.name, location: edge.id })}
                    pointerEvents="none"
                    onAnimationEnd={event => {
                      if (roadEnterKey && event.animationName === "board-road-draw") completeMotionKey(roadEnterKey);
                    }}
                  >
                    {selectedId === edge.id && (
                      <line
                        x1={start.x}
                        y1={start.y}
                        x2={end.x}
                        y2={end.y}
                        stroke="#8c672e"
                        strokeWidth="20"
                        strokeLinecap="round"
                      />
                    )}
                    <line
                      x1={start.x}
                      y1={start.y + 2}
                      x2={end.x}
                      y2={end.y + 2}
                      pathLength={roadEnterActive ? 1 : undefined}
                      className={roadEnterActive ? "board-road-stroke" : undefined}
                      stroke="#364b3a"
                      strokeOpacity="0.3"
                      strokeWidth="13"
                      strokeLinecap="round"
                    />
                    <line
                      x1={start.x}
                      y1={start.y}
                      x2={end.x}
                      y2={end.y}
                      pathLength={roadEnterActive ? 1 : undefined}
                      className={roadEnterActive ? "board-road-stroke" : undefined}
                      stroke="#fff5dc"
                      strokeWidth="13"
                      strokeLinecap="round"
                    />
                    <line
                      x1={start.x}
                      y1={start.y}
                      x2={end.x}
                      y2={end.y}
                      pathLength={roadEnterActive ? 1 : undefined}
                      className={roadEnterActive ? "board-road-stroke" : undefined}
                      stroke={player.color}
                      strokeWidth="9"
                      strokeLinecap="round"
                    />
                    <line
                      x1={start.x}
                      y1={start.y - 1}
                      x2={end.x}
                      y2={end.y - 1}
                      pathLength={roadEnterActive ? 1 : undefined}
                      className={roadEnterActive ? "board-road-stroke" : undefined}
                      stroke="#fffdf6"
                      strokeOpacity="0.28"
                      strokeWidth="2"
                      strokeLinecap="round"
                    />
                    <circle
                      cx={x}
                      cy={y}
                      r="6"
                      className={roadEnterActive ? "board-road-badge" : undefined}
                      fill="#fff7e2"
                      stroke={player.color}
                      strokeWidth="1.4"
                    />
                    <text
                      x={x}
                      y={y + 2.6}
                      className={roadEnterActive ? "board-road-badge" : undefined}
                      textAnchor="middle"
                      fill="#33483d"
                      fontSize="7.5"
                      fontWeight="800"
                    >
                      {players.findIndex(
                        (candidate) => candidate.id === player.id,
                      ) + 1}
                    </text>
                  </g>
                );
              })}

            {legalEdgeList.map(({ edge, start, end, x, y }) => {
              const highlighted =
                selectedId === edge.id || focusedId === edge.id;
              // A generous touch target must never cover another road's or legal vertex's visible center.
              const radius = legalEdgeRadii.get(edge.id) ?? hitRadius;
              const owner = edge.playerId ? playersById.get(edge.playerId) : undefined;
              const edgeLabel = sabotageMode
                ? translateText(edge.kind === "ship" ? "Destroy {player}'s ship at {location}" : "Destroy {player}'s road at {location}", { player: owner?.name ?? "", location: edge.id })
                : translateText(routeMode === "move-ship" ? "Move ship at {location}" :
                  routeMode === "ship" || edgeTiles(board, edge).every(tile => tile.terrain === "sea" || tile.terrain === "fog")
                    ? "Build ship at {location}" : "Build road at {location}", { location: edge.id });
              return (
                <g
                  key={edge.id}
                    {...targetProperties(
                      "edge",
                      edge.id,
                      edgeLabel,
                    )}
                  >
                    <circle cx={x} cy={y} r={radius} fill="transparent" />
                    <line
                      x1={start.x * 0.85 + end.x * 0.15}
                      y1={start.y * 0.85 + end.y * 0.15}
                      x2={start.x * 0.15 + end.x * 0.85}
                      y2={start.y * 0.15 + end.y * 0.85}
                      stroke={sabotageMode ? "#fde4df" : "#fff4d4"}
                      strokeWidth={highlighted ? "12" : "9"}
                      strokeLinecap="round"
                      pointerEvents="none"
                    />
                    <line
                      x1={start.x * 0.85 + end.x * 0.15}
                      y1={start.y * 0.85 + end.y * 0.15}
                      x2={start.x * 0.15 + end.x * 0.85}
                      y2={start.y * 0.15 + end.y * 0.85}
                      stroke={sabotageMode ? (highlighted ? "#7c261b" : "#c75442") : (highlighted ? "#664b28" : "#b48b45")}
                      strokeWidth={highlighted ? "7" : "4"}
                      strokeDasharray={highlighted ? undefined : "3 6"}
                      strokeLinecap="round"
                      pointerEvents="none"
                    />
                    <circle
                      cx={x}
                      cy={y}
                      r={highlighted ? 8.5 : 6.5}
                      className={highlighted ? undefined : "legal-target-pulse"}
                      fill={sabotageMode ? (highlighted ? "#8a2f22" : "#fde4df") : (highlighted ? "#664b28" : "#fff4d4")}
                      stroke={sabotageMode ? (highlighted ? "#fde4df" : "#b84a39") : (highlighted ? "#fff4d4" : "#a77a3a")}
                      strokeWidth="1.5"
                      pointerEvents="none"
                    />
                    <path
                      d={sabotageMode
                        ? `M${x - 2.4} ${y - 2.4}L${x + 2.4} ${y + 2.4}M${x - 2.4} ${y + 2.4}L${x + 2.4} ${y - 2.4}`
                        : `M${x - 2.5} ${y}h5M${x} ${y - 2.5}v5`}
                      stroke={sabotageMode ? (highlighted ? "#fde4df" : "#8a2f22") : (highlighted ? "#fff4d4" : "#8a642d")}
                      strokeWidth="1.4"
                      strokeLinecap="round"
                      pointerEvents="none"
                    />
                  </g>
                );
              })}

            {blockedVertices.map((vertexId) => {
              const vertex = verticesById.get(vertexId)!;
              return (
                <g
                  key={vertexId}
                  transform={`translate(${vertex.x} ${vertex.y})`}
                  role="img"
                  aria-label={translateText("Settlement blocked at {location}: adjacent settlement or city", { location: vertexId })}
                  pointerEvents="none"
                >
                  <circle r="9" fill="#f4f0e5" fillOpacity="0.9" />
                  <path d="M-4-4 4 4M-4 4 4-4" fill="none" stroke="#775f55" strokeWidth="1.5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                </g>
              );
            })}

            {board.vertices
              .filter((vertex) => vertex.building)
              .map((vertex) => {
                const building = vertex.building!;
                const player = playersById.get(building.playerId)!;
                const city = building.kind === "city";
                const settlementGeneration = boardMotion.newSettlements.get(vertex.id);
                const settlementEnterKey = !city && settlementGeneration !== undefined
                  ? `${boardMotion.version}:settlement:${vertex.id}:${settlementGeneration}`
                  : null;
                const settlementEnterActive = isMotionActive(settlementEnterKey);
                const settlementRingKey = !city && settlementGeneration !== undefined
                  ? `${boardMotion.version}:settlement-ring:${vertex.id}:${settlementGeneration}`
                  : null;
                const settlementRingActive = isMotionActive(settlementRingKey);
                const cityGeneration = boardMotion.upgradedCities.get(vertex.id);
                const cityUpgradeKey = city && cityGeneration !== undefined
                  ? `${boardMotion.version}:city:${vertex.id}:${cityGeneration}`
                  : null;
                const cityUpgradeActive = isMotionActive(cityUpgradeKey);
                const cityRingKey = city && cityGeneration !== undefined
                  ? `${boardMotion.version}:city-ring:${vertex.id}:${cityGeneration}`
                  : null;
                const cityRingActive = isMotionActive(cityRingKey);
                const pendingDowngrade = !city ? pendingDowngradeByVertexId.get(vertex.id) : undefined;
                const pendingSpared = !city && !pendingDowngrade ? sparedByVertexId.get(vertex.id) : undefined;
                const blessingBurst = blessingBurstByVertexId.get(vertex.id);
                const blessed = player.blessed === true;
                return (
                  <g
                    key={vertex.id}
                    pointerEvents="none"
                    data-blessed={blessed ? "true" : undefined}
                  >
                    {settlementRingActive && (
                      <circle
                        key={settlementRingKey}
                        cx={vertex.x}
                        cy={vertex.y}
                        className="board-placement-ring"
                        r="14"
                        fill="none"
                        stroke={player.color}
                        strokeWidth="2.6"
                        aria-hidden="true"
                        onAnimationEnd={event => {
                          if (event.animationName === "board-ring-expand") completeMotionKey(settlementRingKey);
                        }}
                      />
                    )}
                    {cityRingActive && (
                      <circle
                        key={cityRingKey}
                        cx={vertex.x}
                        cy={vertex.y}
                        className="board-upgrade-ring"
                        r="16"
                        fill="none"
                        stroke="#e7ba43"
                        strokeWidth="3"
                        aria-hidden="true"
                        onAnimationEnd={event => {
                          if (event.animationName === "board-ring-expand") completeMotionKey(cityRingKey);
                        }}
                      />
                    )}
                    <g
                      className={cityUpgradeActive
                        ? "board-city-upgrade"
                        : settlementEnterActive
                          ? "board-settlement-enter"
                          : pendingDowngrade
                            ? "board-tornado-downgrade-reveal"
                            : pendingSpared
                              ? "board-tornado-spared-shake"
                              : blessingBurst
                                ? "board-blessing-building-pulse"
                                : undefined}
                      style={cityUpgradeActive || settlementEnterActive
                        ? { transformOrigin: `${vertex.x}px ${vertex.y}px` }
                        : pendingDowngrade
                          ? ({ transformOrigin: `${vertex.x}px ${vertex.y}px`, "--shatter-delay": `${pendingDowngrade.impactDelay + pendingDowngrade.pieceDelay + TORNADO_SHATTER_DELAY}ms` } as CSSProperties)
                          : pendingSpared
                            ? ({ transformOrigin: `${vertex.x}px ${vertex.y}px`, "--spared-delay": `${pendingSpared.impactDelay + 60}ms` } as CSSProperties)
                            : blessingBurst
                              ? ({ transformOrigin: `${vertex.x}px ${vertex.y}px`, "--blessing-delay": `${Math.min(blessingBurst.index, 6) * 55}ms` } as CSSProperties)
                              : undefined}
                      onAnimationEnd={event => {
                        if (settlementEnterKey && event.animationName === "board-settlement-drop") completeMotionKey(settlementEnterKey);
                        if (cityUpgradeKey && event.animationName === "board-city-upgrade") completeMotionKey(cityUpgradeKey);
                        if (pendingSpared && event.animationName === "board-tornado-spared-shake") completeMotionKey(pendingSpared.key);
                      }}
                    >
                      <g
                        transform={`translate(${vertex.x} ${vertex.y})`}
                        role="img"
                        aria-label={blessed
                          ? translateText("{player}'s blessed {piece} at {location}", { player: player.name, piece: pieceName(language, building.kind), location: vertex.id })
                          : translateText("{player}'s {piece} at {location}", { player: player.name, piece: pieceName(language, building.kind), location: vertex.id })}
                      >
                        <BoardBuildingPiece
                          kind={building.kind}
                          playerColor={player.color}
                          playerLabel={getPlayerLabel(
                            player,
                            players.findIndex(
                              (candidate) => candidate.id === player.id,
                            ) + 1,
                          )}
                          selected={selectedId === vertex.id}
                          blessed={blessed}
                          illustrationId={illustrationId}
                          blessingActivating={Boolean(blessingBurst)}
                          blessingDelayMilliseconds={blessingBurst ? Math.min(blessingBurst.index, 6) * 55 : 0}
                          blessingPhaseDelayMilliseconds={-(hashText(vertex.id) % 4000)}
                        />
                      </g>
                    </g>
                  </g>
                );
              })}

            {board.tiles.filter(tile => tile.id === pirateTileId && tile.terrain === "sea").map(tile => {
              const pirateTravel = boardMotion.pirateTravel;
              const pirateTravelKey = pirateTravel === null
                ? null
                : `${boardMotion.version}:pirate-travel:${pirateTravel.generation}`;
              const pirateTravelActive = isMotionActive(pirateTravelKey);
              const pirateEnterKey = boardMotion.pirateEnterGeneration === null
                ? null
                : `${boardMotion.version}:pirate-enter:${boardMotion.pirateEnterGeneration}`;
              const pirateEnterActive = isMotionActive(pirateEnterKey);
              const pirateRippleKey = pirateTravelActive
                ? `${boardMotion.version}:pirate-ripple:${pirateTravel!.generation}`
                : pirateEnterActive
                  ? `${boardMotion.version}:pirate-ripple:${boardMotion.pirateEnterGeneration!}`
                  : null;
              const pirateRippleActive = isMotionActive(pirateRippleKey);
              return (
                <g key="pirate" pointerEvents="none">
                  {pirateRippleActive && (
                    <circle
                      key={pirateRippleKey}
                      cx={tile.x}
                      cy={tile.y - 6}
                      className="board-water-ripple"
                      r="18"
                      aria-hidden="true"
                      onAnimationEnd={event => {
                        if (event.animationName === "board-water-ripple") completeMotionKey(pirateRippleKey);
                      }}
                    />
                  )}
                  <g
                    key={pirateTravelActive ? pirateTravelKey : pirateEnterActive ? pirateEnterKey : "pirate-still"}
                    className={pirateTravelActive ? "board-piece-travel" : pirateEnterActive ? "board-ship-enter" : undefined}
                    style={pirateTravelActive ? ({
                      "--travel-from-x": `${pirateTravel!.horizontal}px`,
                      "--travel-from-y": `${pirateTravel!.vertical}px`,
                    } as CSSProperties) : pirateEnterActive ? { transformOrigin: `${tile.x}px ${tile.y - 6}px` } : undefined}
                    onAnimationEnd={event => {
                      if (pirateTravelKey && event.animationName === "board-piece-travel") completeMotionKey(pirateTravelKey);
                      if (pirateEnterKey && event.animationName === "board-ship-drop") completeMotionKey(pirateEnterKey);
                    }}
                  >
                    <g
                      transform={`translate(${tile.x} ${tile.y - 6})`}
                      role="img"
                      aria-label={translateText("Pirate; adjacent ships cannot be built or moved")}
                    >
                      <path d="M-21 7h42l-8 12H-13ZM0-26V7M3-24 19 3H3Z" fill="#253b36" stroke="#fff5dc" strokeWidth="2" />
                      <path d="m8-8 6 6m0-6-6 6" stroke="#fff5dc" strokeWidth="2" />
                    </g>
                  </g>
                </g>
              );
            })}
            {board.tiles
              .filter((tile) => tile.id === robberTileId && tile.terrain !== "sea" && tile.terrain !== "fog")
              .map((tile) => {
                const robberTravel = boardMotion.robberTravel;
                const robberTravelKey = robberTravel === null
                  ? null
                  : `${boardMotion.version}:robber-travel:${robberTravel.generation}`;
                const robberTravelActive = isMotionActive(robberTravelKey);
                const robberBlockedShake = !robberTravelActive &&
                  blockedRollActive &&
                  tile.number !== null &&
                  tile.number === rolledNumber;
                return (
                  <g
                    key={robberTravelActive ? robberTravelKey : robberBlockedShake ? blockedRollKey : "robber"}
                    className={robberTravelActive ? "board-piece-travel" : robberBlockedShake ? "board-blocked-shake" : undefined}
                    style={robberTravelActive ? ({
                      "--travel-from-x": `${robberTravel!.horizontal}px`,
                      "--travel-from-y": `${robberTravel!.vertical}px`,
                    } as CSSProperties) : undefined}
                    pointerEvents="none"
                    onAnimationEnd={event => {
                      if (robberTravelKey && event.animationName === "board-piece-travel") completeMotionKey(robberTravelKey);
                      if (blockedRollKey && event.animationName === "board-blocked-shake") completeMotionKey(blockedRollKey);
                    }}
                  >
                    <g
                      transform={`translate(${tile.x + 24} ${tile.y + 18 - (raisedTileIds.has(tile.id) ? tileElevation : 0)})`}
                      role="img"
                      aria-label={translateText(tile.number === null ? "Robber on {resource}; production blocked" : "Robber on {resource} {number}; production blocked", {
                        resource: terrainResourceName(tile.terrain), number: tile.number ?? "",
                      })}
                    >
                      <ellipse
                        cy="13"
                        rx="13.5"
                        ry="4.5"
                        fill="#1a2c26"
                        opacity="0.32"
                      />
                      <path
                        d="M-10 11Q-12 8-8 3L-5-4Q-11-12-5-17Q0-21 5-17Q11-12 5-4L8 3Q12 8 10 11Z"
                        fill={`url(#${illustrationId}-robber)`}
                        stroke="#fff6dd"
                        strokeWidth="2.1"
                        strokeLinejoin="round"
                      />
                      <path
                        d="M-3-15Q-6-12-3-9M-5 5-3-1"
                        fill="none"
                        stroke="#a4b4aa"
                        strokeOpacity="0.85"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                      />
                      <path d="M-8 8H8" stroke="#18241f" strokeWidth="2" />
                    </g>
                  </g>
                );
              })}

            {legalVertexList.map((vertex) => {
              const highlighted =
                selectedId === vertex.id || focusedId === vertex.id;
              const occupied = Boolean(vertex.building);
              const radius = legalVertexRadii.get(vertex.id) ?? hitRadius;
              const building = vertex.building;
              const owner = building ? playersById.get(building.playerId) : undefined;
              const vertexLabel = sabotageMode && building
                  ? translateText(building.kind === "city" ? "Reduce {player}'s city to a settlement at {location}" : "Destroy {player}'s settlement at {location}", { player: owner?.name ?? "", location: vertex.id })
                  : translateText(occupied ? "Upgrade to city at {location}" : "Place settlement at {location}", { location: vertex.id });
                return (
                  <g
                    key={vertex.id}
                    {...targetProperties(
                      "vertex",
                      vertex.id,
                      vertexLabel,
                    )}
                  >
                    <circle
                      cx={vertex.x}
                      cy={vertex.y}
                      r={radius}
                      fill="transparent"
                    />
                    <circle
                      cx={vertex.x}
                      cy={vertex.y}
                      r={occupied ? 24 : highlighted ? 17.5 : 13.5}
                      className={highlighted ? undefined : "legal-target-pulse"}
                      fill={occupied ? "none" : "#fff5d9"}
                      fillOpacity="0.8"
                      stroke={sabotageMode ? (highlighted ? "#7c261b" : "#c75442") : (highlighted ? "#5d4525" : "#b68c45")}
                      strokeWidth={highlighted ? "3.2" : sabotageMode ? "2.4" : "1.6"}
                      strokeDasharray={
                        occupied && !highlighted ? "3 3" : undefined
                      }
                      pointerEvents="none"
                    />
                    {!occupied && (
                      <circle
                        cx={vertex.x}
                        cy={vertex.y}
                        r={highlighted ? 10 : 8}
                        fill={highlighted ? "#76562a" : "#faf2d6"}
                        stroke="#ae8540"
                        strokeWidth="1.5"
                        pointerEvents="none"
                      />
                    )}
                    {!occupied && (
                      <path
                        d={`M${vertex.x - 3.5} ${vertex.y}h7M${vertex.x} ${vertex.y - 3.5}v7`}
                        stroke={highlighted ? "#fff4d4" : "#8b652f"}
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        pointerEvents="none"
                      />
                    )}
                  </g>
                );
              })}
            {board.tiles
              .filter(tile => hiddenNumberIds.has(tile.id))
              .map(tile => (
                <circle
                  key={`number-peek-${tile.id}`}
                  cx={tile.x}
                  cy={tile.y + 2}
                  r="20"
                  fill="transparent"
                  className="number-peek-target cursor-pointer outline-none"
                  role="button"
                  tabIndex={0}
                  aria-pressed={peekedTileId === tile.id}
                  aria-label={`${tileDescription(tile)}. ${translateText("Toggle to reveal the number hidden by this harbor")}`}
                  onClick={() => setPeekedTileId(current => current === tile.id ? null : tile.id)}
                  onKeyDown={event => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      if (!event.repeat) setPeekedTileId(current => current === tile.id ? null : tile.id);
                    }
                  }}
                />
              ))}
          </svg>
          <div className="board-fx-layer">
            {(tornadoCropBox || volcanoCropBox || transientEffectsCropBox) && (
              <div className="board-fx-frame">
                <div className="board-fx-viewport" style={fxViewportStyle}>
                  {tornadoCropBox && (
                    <svg
                      className="board-fx-crop"
                      viewBox={`${tornadoCropBox.x} ${tornadoCropBox.y} ${tornadoCropBox.width} ${tornadoCropBox.height}`}
                      style={cropOverlayStyle(tornadoCropBox, halfWidth, halfHeight, viewWidth, viewHeight)}
                      fontFamily="ui-sans-serif, system-ui, sans-serif"
                    >
                      {(activeTornadoSpared.length > 0 || tornadoImpactActive || tornadoBursts.length > 0) && (
                        <defs>
                          <TornadoTokenDefinitions idPrefix={`${effectsIllustrationId}-tornado`} />
                        </defs>
                      )}

                      {activeTornadoSpared.map((entry) => {
                        const vertex = verticesById.get(entry.vertexId);
                        if (!vertex?.building || vertex.building.kind === "city" || pendingDowngradeByVertexId.has(entry.vertexId)) {
                          return null;
                        }
                        return (
                          <circle
                            key={entry.key}
                            cx={vertex.x}
                            cy={vertex.y + 4}
                            className="board-tornado-spared-puff"
                            data-tornado-spared={entry.vertexId}
                            style={{ "--spared-delay": `${entry.impactDelay + 60}ms` } as CSSProperties}
                            r="14"
                            fill={`url(#${effectsIllustrationId}-tornado-${entry.sea ? "spray" : "dust"})`}
                            aria-hidden="true"
                          />
                        );
                      })}

                      {tornadoImpactActive && tornadoLanding && (() => {
                        const impactFill = `url(#${effectsIllustrationId}-tornado-${tornadoLanding.sea ? "spray" : "dust"})`;
                        const ringPrimary = tornadoLanding.sea ? "#e8f9ff" : "#fff6dd";
                        const ringSecondary = tornadoLanding.sea ? "#7fb8cf" : "#a9bcc7";
                        const ringTertiary = tornadoLanding.sea ? "#d5f1fa" : "#e8f1f5";
                        return (
                          <g
                            key={tornadoImpactKey}
                            transform={`translate(${tornadoLanding.funnelHorizontal} ${tornadoLanding.funnelVertical - TORNADO_FUNNEL_GROUND_OFFSET})`}
                            style={tornadoLandingDelayStyle}
                            pointerEvents="none"
                            aria-hidden="true"
                          >
                            <g className="board-tornado-impact-fx">
                              <ellipse className="board-tornado-dust-ring" cx="0" cy={TORNADO_FUNNEL_GROUND_OFFSET} rx="22" ry="7.5" fill="none" stroke={ringPrimary} strokeOpacity="0.75" strokeWidth="2.4" />
                              <g transform={`rotate(12 0 ${TORNADO_FUNNEL_GROUND_OFFSET})`}>
                                <ellipse
                                  className="board-tornado-dust-ring board-tornado-dust-ring-late"
                                  style={{ "--dust-ring-delay": `${tornadoLanding.impactDelay + 90}ms` } as CSSProperties}
                                  cx="-2"
                                  cy={TORNADO_FUNNEL_GROUND_OFFSET + 1}
                                  rx="22"
                                  ry="7.5"
                                  fill="none"
                                  stroke={ringSecondary}
                                  strokeOpacity="0.7"
                                  strokeWidth="2.0"
                                  strokeDasharray="16 9 24 12"
                                />
                              </g>
                              <g transform={`rotate(-40 0 ${TORNADO_FUNNEL_GROUND_OFFSET})`}>
                                <ellipse
                                  className="board-tornado-dust-ring board-tornado-dust-ring-late"
                                  style={{ "--dust-ring-delay": `${tornadoLanding.impactDelay + 90}ms` } as CSSProperties}
                                  cx="2"
                                  cy={TORNADO_FUNNEL_GROUND_OFFSET - 1}
                                  rx="22"
                                  ry="7.5"
                                  fill="none"
                                  stroke={ringTertiary}
                                  strokeOpacity="0.7"
                                  strokeWidth="1.6"
                                  strokeDasharray="30 14 10 18"
                                />
                              </g>
                              {tornadoImpactPuffs.map((puff, index) => (
                                <circle
                                  key={index}
                                  className="board-tornado-puff"
                                  style={{
                                    "--puff-delay": `${tornadoLanding.impactDelay + puff.delay}ms`,
                                    "--puff-duration": "840ms",
                                  } as CSSProperties}
                                  cx={puff.horizontal}
                                  cy={puff.vertical}
                                  r={puff.radius}
                                  fill={impactFill}
                                />
                              ))}
                              <ellipse
                                className="board-tornado-puff"
                                style={{ "--puff-delay": `${tornadoLanding.impactDelay + 40}ms`, "--puff-duration": "900ms" } as CSSProperties}
                                cx="0"
                                cy="21.5"
                                rx="16"
                                ry="10"
                                fill={impactFill}
                              />
                              <circle
                                className="board-tornado-burst-lifetime"
                                style={{ "--piece-delay": "var(--impact-delay)", "--burst-lifetime": `${TORNADO_IMPACT_LIFETIME}ms` } as CSSProperties}
                                r="0.01"
                                fill="none"
                                onAnimationEnd={event => {
                                  if (tornadoImpactKey && event.animationName === "board-tornado-burst-lifetime") completeMotionKey(tornadoImpactKey);
                                }}
                              />
                            </g>
                          </g>
                        );
                      })()}

                      {tornadoBursts.map(({ burst, plan }) => {
                        const playerIndex = players.findIndex(candidate => candidate.id === burst.playerId) + 1;
                        const label = getPlayerLabel(playersById.get(burst.playerId)!, playerIndex);
                        const isRoute = isTornadoRoute(burst.kind);
                        const dustFill = `url(#${effectsIllustrationId}-tornado-${burst.tornado!.sea ? "spray" : "dust"})`;
                        const pieceDelayTotal = burst.tornado!.impactDelay + plan.pieceDelay;
                        const shatterDelay = pieceDelayTotal + TORNADO_SHATTER_DELAY;
                        return (
                          <g
                            key={burst.key}
                            className="board-tornado-piece"
                            transform={`translate(${burst.horizontal} ${burst.vertical})`}
                            style={{ "--piece-delay": `${pieceDelayTotal}ms`, "--shatter-delay": `${shatterDelay}ms` } as CSSProperties}
                            pointerEvents="none"
                            aria-hidden="true"
                            data-tornado-burst={burst.kind}
                          >
                            <g className="board-tornado-ghost">
                              {match(burst.kind)
                                .with("settlement", "city", kind => (
                                  <BoardBuildingPiece kind={kind} playerColor={burst.color} playerLabel={label} selected={false} />
                                ))
                                .with("ship", () => (
                                  <g transform={burst.rotation === 0 ? "scale(0.65)" : `rotate(${burst.rotation}) scale(0.65) translate(0 -12)`}>
                                    <path d="M-19 6h38l-7 12H-12Z" fill={burst.color} stroke="#fff5dc" strokeWidth="2" />
                                    <path d="M0-22V6M3-20 18 2H3ZM-4-15-16 2h12Z" fill={burst.color} stroke="#fff5dc" strokeWidth="1.5" />
                                    <text y="15" transform={`rotate(${-burst.rotation} 0 12)`} textAnchor="middle" fill="#fff5dc" fontSize="10" fontWeight="800">
                                      {label}
                                    </text>
                                  </g>
                                ))
                                .with("road", () => plan.route !== null && (
                                  <>
                                    <line x1={plan.route.start.x} y1={plan.route.start.y + 2} x2={plan.route.end.x} y2={plan.route.end.y + 2} stroke="#364b3a" strokeOpacity="0.3" strokeWidth="13" strokeLinecap="round" />
                                    <line x1={plan.route.start.x} y1={plan.route.start.y} x2={plan.route.end.x} y2={plan.route.end.y} stroke="#fff5dc" strokeWidth="13" strokeLinecap="round" />
                                    <line x1={plan.route.start.x} y1={plan.route.start.y} x2={plan.route.end.x} y2={plan.route.end.y} stroke={burst.color} strokeWidth="9" strokeLinecap="round" />
                                    <line x1={plan.route.start.x} y1={plan.route.start.y - 1} x2={plan.route.end.x} y2={plan.route.end.y - 1} stroke="#fffdf6" strokeOpacity="0.28" strokeWidth="2" strokeLinecap="round" />
                                    <circle r="6" fill="#fff7e2" stroke={burst.color} strokeWidth="1.4" />
                                    <text y="2.6" textAnchor="middle" fill="#33483d" fontSize="7.5" fontWeight="800">
                                      {label}
                                    </text>
                                  </>
                                ))
                                .exhaustive()}
                            </g>
                            {match(burst.kind)
                              .with("road", () => (
                                <g transform={`rotate(${plan.rotation}) scale(${plan.scale})`}>
                                  <rect className="board-tornado-crack-flash" x="-30" y="-5.5" width="60" height="11" rx="5.5" fill="#fff7df" />
                                </g>
                              ))
                              .with("ship", () => (
                                <g transform={burst.rotation === 0 ? "scale(0.65)" : `rotate(${burst.rotation}) scale(0.65) translate(0 -12)`}>
                                  <path className="board-tornado-crack-flash" d={SHIP_SILHOUETTE_PATH} fill="#fff7df" />
                                </g>
                              ))
                              .with("city", () => (
                                <path className="board-tornado-crack-flash" d={CITY_SILHOUETTE_PATH} fill="#fff7df" />
                              ))
                              .with("settlement", () => (
                                <path className="board-tornado-crack-flash" d={SETTLEMENT_SILHOUETTE_PATH} fill="#fff7df" />
                              ))
                              .exhaustive()}
                            <circle
                              className="board-tornado-puff"
                              style={{ "--puff-delay": `${shatterDelay}ms`, "--puff-duration": "640ms" } as CSSProperties}
                              cx="-3"
                              cy={isRoute ? 0 : 7}
                              r="7"
                              fill={dustFill}
                            />
                            <circle
                              className="board-tornado-puff"
                              style={{ "--puff-delay": `${shatterDelay + 70}ms`, "--puff-duration": "760ms" } as CSSProperties}
                              cx="4"
                              cy={isRoute ? -2 : 5}
                              r="9.5"
                              fill={dustFill}
                            />
                            <g className="board-tornado-fragments">
                              {plan.fragments.map((fragment, index) => (
                                <g key={index} className="board-tornado-fragment-path" style={fragment.style}>
                                  <g className="board-tornado-fragment-spin">
                                    <polygon points={fragment.points} fill={fragment.fill} stroke={TORNADO_FRAGMENT_OUTLINE} strokeWidth={fragment.strokeWidth} strokeLinejoin="round" />
                                  </g>
                                </g>
                              ))}
                            </g>
                            <circle
                              className="board-tornado-burst-lifetime"
                              style={{ "--burst-lifetime": `${TORNADO_BURST_LIFETIME}ms` } as CSSProperties}
                              r="0.01"
                              fill="none"
                              onAnimationEnd={event => {
                                if (event.animationName === "board-tornado-burst-lifetime") completeMotionKey(burst.key);
                              }}
                            />
                          </g>
                        );
                      })}

                      {!visibleTornadoTile && tornadoExitActive && tornadoExit && (
                        <g
                          key={tornadoExitKey}
                          data-tornado-exit="true"
                          data-tornado-exit-travel={hasExitTravel ? `${Math.round(tornadoExit.travelHorizontal)},${Math.round(tornadoExit.travelVertical)}` : "0,0"}
                          data-tornado-marker="true"
                          pointerEvents="none"
                          aria-hidden="true"
                        />
                      )}

                      {visibleTornadoTile && visibleTornadoTouchdown && visibleTornadoPosition && (() => {
                        const isSeaTornado = visibleTornadoTile.terrain === "sea";
                        const { tokenX, tokenY, funnelGroundX, funnelGroundY } = visibleTornadoPosition;
                        const tornadoBlockedShake = !tornadoTravelActive &&
                          !tornadoEnterActive &&
                          blockedRollActive &&
                          visibleTornadoTile.number !== null &&
                          visibleTornadoTile.number === rolledNumber;
                        const tornadoMotionAttribute = tornadoTravelActive ? "moving" : tornadoEnterActive ? "entering" : "idle";
                        return (
                          <g
                            key="tornado"
                            pointerEvents="none"
                            data-tornado-tile={visibleTornadoTile.id}
                            data-tornado-motion={tornadoMotionAttribute}
                            data-tornado-touchdown={`${visibleTornadoTouchdown.horizontal},${visibleTornadoTouchdown.vertical}`}
                            data-tornado-enter-travel={hasEnterTravel && tornadoEnter ? `${Math.round(tornadoEnter.travelHorizontal)},${Math.round(tornadoEnter.travelVertical)}` : undefined}
                          >
                            {tornadoTrailActive && tornadoTravel && tornadoTravelWeave && (
                              <g
                                key={tornadoTrailKey}
                                className="board-tornado-trail"
                                transform={`translate(${funnelGroundX} ${funnelGroundY})`}
                                aria-hidden="true"
                              >
                                {tornadoTravelWeave.windArcs.map((arc, index) => (
                                  <path
                                    key={`arc-${index}`}
                                    className="board-tornado-trail-arc"
                                    style={{ "--trail-delay": `${arc.delay}ms` } as CSSProperties}
                                    d={arc.path}
                                    fill="none"
                                    stroke={(arc.fromSource ? tornadoTravel.fromSea : isSeaTornado) ? "#d9f3fc" : "#fff6dd"}
                                    strokeOpacity="0.65"
                                    strokeWidth="1.8"
                                    strokeLinecap="round"
                                  />
                                ))}
                              </g>
                            )}
                            {hasEnterTravel && tornadoEnterWeave && (
                              <g
                                key={`${tornadoEnterKey}:trail`}
                                className="board-tornado-trail"
                                transform={`translate(${funnelGroundX} ${funnelGroundY})`}
                                aria-hidden="true"
                              >
                                {tornadoEnterWeave.windArcs.filter(arc => !arc.fromSource).map((arc, index) => (
                                  <path
                                    key={`arc-${index}`}
                                    className="board-tornado-trail-arc"
                                    style={{ "--trail-delay": `${arc.delay}ms` } as CSSProperties}
                                    d={arc.path}
                                    fill="none"
                                    stroke={isSeaTornado ? "#d9f3fc" : "#fff6dd"}
                                    strokeOpacity="0.65"
                                    strokeWidth="1.8"
                                    strokeLinecap="round"
                                  />
                                ))}
                              </g>
                            )}
                            <g
                              className={tornadoTravelActive
                                ? "board-tornado-travel"
                                : hasEnterTravel
                                  ? "board-tornado-enter-travel"
                                  : tornadoEnterActive
                                    ? "board-tornado-enter"
                                    : tornadoBlockedShake
                                      ? "board-blocked-shake"
                                      : undefined}
                              data-tornado-marker="true"
                            >
                              <g
                                transform={`translate(${tokenX} ${tokenY})`}
                                role="img"
                                aria-label={visibleTornadoTile.terrain === "fog"
                                  ? translateText("Tornado in fog; location revealed")
                                  : translateText(visibleTornadoTile.terrain === "sea"
                                    ? "Tornado on sea; corners and routes at risk"
                                    : visibleTornadoTile.number === null
                                      ? "Tornado on {resource}; production blocked"
                                      : "Tornado on {resource} {number}; production blocked", {
                                      resource: terrainResourceName(visibleTornadoTile.terrain),
                                      number: visibleTornadoTile.number ?? "",
                                    })}
                              >
                                <g className={hasEnterTravel ? "board-tornado-enter-fade" : undefined}>
                                  <TornadoTokenSemanticMarkers
                                    surface={isSeaTornado ? "sea" : "land"}
                                    leaning={tornadoTravelActive || hasEnterTravel}
                                    active={tornadoTravelActive || hasEnterTravel || tornadoImpactActive || tornadoBlockedShake}
                                    entering={tornadoEnterActive && !hasEnterTravel}
                                    mirrored={visibleTornadoTouchdown.mirrored}
                                  />
                                </g>
                              </g>
                            </g>
                          </g>
                        );
                      })()}
                    </svg>
                  )}

                  {!visibleTornadoTile && tornadoExitActive && tornadoExit && (
                    <>
                      {tornadoExitWeave?.puffs.filter(puff => puff.fromSource).map((puff, index) => (
                        <div
                          key={`${tornadoExitKey}:trail:${index}`}
                          className="board-tornado-composited-trail-puff"
                          style={compositedTrailPuffStyle(
                            tornadoExit.funnelHorizontal + puff.horizontal,
                            tornadoExit.funnelVertical + puff.vertical,
                            puff.radius,
                            puff.delay,
                            tornadoExit.sea,
                            halfWidth,
                            halfHeight,
                            viewWidth,
                            viewHeight,
                          )}
                          aria-hidden="true"
                        />
                      ))}
                      <CompositedTornadoToken
                        idPrefix={`${effectsIllustrationId}-tornado-exit`}
                        surface={tornadoExit.sea ? "sea" : "land"}
                        leanAngle={tornadoExitWeave?.leanAngle ?? 0}
                        leanDuration={TORNADO_EXIT_DURATION}
                        leaning={hasExitTravel}
                        active={hasExitTravel}
                        mirrored={tornadoExit.mirrored}
                        hostClassName="board-tornado-composited-exit-host"
                        hostStyle={compositedTornadoBoxStyle(
                          tornadoExit.horizontal,
                          tornadoExit.vertical,
                          halfWidth,
                          halfHeight,
                          viewWidth,
                          viewHeight,
                        )}
                        motionKey={tornadoExitKey ?? "tornado-exit"}
                        motionClassName="board-tornado-composited-travel-exit"
                        motionStyle={tornadoExitWeave
                          ? compositedTornadoTravelStyle(
                            tornadoExit.travelHorizontal,
                            tornadoExit.travelVertical,
                            tornadoExitWeave.midFirst,
                            tornadoExitWeave.midSecond,
                          )
                          : undefined}
                        fadeClassName="board-tornado-composited-fade-exit"
                        onMotionAnimationEnd={event => {
                          if (event.target !== event.currentTarget) return;
                          if (tornadoExitKey && event.animationName === "board-tornado-exit") {
                            completeMotionKey(tornadoExitKey);
                          }
                        }}
                      />
                    </>
                  )}

                  {visibleTornadoTile && visibleTornadoTouchdown && visibleTornadoPosition && (() => {
                    const isSeaTornado = visibleTornadoTile.terrain === "sea";
                    const { tokenX, tokenY, funnelGroundX, funnelGroundY } = visibleTornadoPosition;
                    const tornadoBlockedShake = !tornadoTravelActive &&
                      !tornadoEnterActive &&
                      blockedRollActive &&
                      visibleTornadoTile.number !== null &&
                      visibleTornadoTile.number === rolledNumber;
                    const activeMotionWeave = tornadoTravelActive ? tornadoTravelWeave : tornadoEnterWeave;
                    const activeMotionOffset = tornadoTravelActive && tornadoTravel
                      ? { horizontal: tornadoTravel.horizontal, vertical: tornadoTravel.vertical }
                      : hasEnterTravel && tornadoEnter
                        ? { horizontal: tornadoEnter.travelHorizontal, vertical: tornadoEnter.travelVertical }
                        : null;
                    const compositedMotionKey = tornadoTravelActive
                      ? (tornadoTravelKey ?? "tornado-travel")
                      : tornadoEnterActive
                        ? (tornadoEnterKey ?? "tornado-enter")
                        : tornadoBlockedShake
                          ? (blockedRollKey ?? "tornado-blocked")
                          : "tornado-still";
                    const compositedMotionClassName = tornadoTravelActive
                      ? "board-tornado-composited-travel-move"
                      : hasEnterTravel
                        ? "board-tornado-composited-travel-enter"
                        : tornadoEnterActive
                          ? "board-tornado-composited-enter-pop"
                          : tornadoBlockedShake
                            ? "board-tornado-composited-blocked"
                            : undefined;
                    return (
                      <>
                        {tornadoTrailActive && tornadoTravel && tornadoTravelWeave && tornadoTravelWeave.puffs.map((puff, index) => (
                          <div
                            key={`${tornadoTrailKey}:puff:${index}`}
                            className="board-tornado-composited-trail-puff"
                            style={compositedTrailPuffStyle(
                              funnelGroundX + puff.horizontal,
                              funnelGroundY + puff.vertical,
                              puff.radius,
                              puff.delay,
                              puff.fromSource ? tornadoTravel.fromSea : isSeaTornado,
                              halfWidth,
                              halfHeight,
                              viewWidth,
                              viewHeight,
                            )}
                            aria-hidden="true"
                            onAnimationEnd={index === tornadoTravelWeave.puffs.length - 1 ? event => {
                              if (tornadoTrailKey && event.animationName === "board-tornado-puff") {
                                completeMotionKey(tornadoTrailKey);
                              }
                            } : undefined}
                          />
                        ))}
                        {hasEnterTravel && tornadoEnterWeave && tornadoEnterWeave.puffs.filter(puff => !puff.fromSource).map((puff, index) => (
                          <div
                            key={`${tornadoEnterKey}:puff:${index}`}
                            className="board-tornado-composited-trail-puff"
                            style={compositedTrailPuffStyle(
                              funnelGroundX + puff.horizontal,
                              funnelGroundY + puff.vertical,
                              puff.radius,
                              puff.delay,
                              isSeaTornado,
                              halfWidth,
                              halfHeight,
                              viewWidth,
                              viewHeight,
                            )}
                            aria-hidden="true"
                          />
                        ))}
                        <CompositedTornadoToken
                          idPrefix={`${effectsIllustrationId}-tornado-live`}
                          surface={isSeaTornado ? "sea" : "land"}
                          leanAngle={activeMotionWeave?.leanAngle ?? 0}
                          leanDuration={hasEnterTravel ? TORNADO_ENTER_DURATION : undefined}
                          leaning={tornadoTravelActive || hasEnterTravel}
                          active={tornadoTravelActive || hasEnterTravel || tornadoImpactActive || tornadoBlockedShake}
                          mirrored={visibleTornadoTouchdown.mirrored}
                          hostStyle={compositedTornadoBoxStyle(
                            tokenX,
                            tokenY,
                            halfWidth,
                            halfHeight,
                            viewWidth,
                            viewHeight,
                          )}
                          motionKey={compositedMotionKey}
                          motionClassName={compositedMotionClassName}
                          motionStyle={activeMotionOffset && activeMotionWeave
                            ? compositedTornadoTravelStyle(
                              activeMotionOffset.horizontal,
                              activeMotionOffset.vertical,
                              activeMotionWeave.midFirst,
                              activeMotionWeave.midSecond,
                            )
                            : undefined}
                          fadeClassName={hasEnterTravel ? "board-tornado-composited-fade-enter" : undefined}
                          onMotionAnimationEnd={event => {
                            if (event.target !== event.currentTarget) return;
                            if (tornadoTravelKey && event.animationName === "board-tornado-travel") {
                              completeMotionKey(tornadoTravelKey);
                            }
                            if (tornadoEnterKey && (event.animationName === "board-tornado-enter" || event.animationName === "board-tornado-enter-travel")) {
                              completeMotionKey(tornadoEnterKey);
                            }
                            if (blockedRollKey && event.animationName === "board-blocked-shake") {
                              completeMotionKey(blockedRollKey);
                            }
                          }}
                        />
                      </>
                    );
                  })()}

                  {volcanoCropBox && resolvedEruption && (() => {
                    const {
                      eruption,
                      craterHorizontal,
                      craterVertical,
                      resolvedStrikes,
                      streams,
                      canvasStrikes,
                      destroyedRoads,
                      canvasDestroyedRoads,
                    } = resolvedEruption;
                    const isSettled = eruptionInstanceKey !== null && settledEruptionKey === eruptionInstanceKey;
                    return (
                      <div
                        className="board-fx-crop"
                        style={cropOverlayStyle(volcanoCropBox, halfWidth, halfHeight, viewWidth, viewHeight)}
                      >
                        <VolcanoEruptionCanvas
                          key={`eruption-canvas-${eruptionInstanceKey}`}
                          cropBox={volcanoCropBox}
                          eruptionId={eruption.id}
                          craterHorizontal={craterHorizontal}
                          craterVertical={craterVertical}
                          streams={streams}
                          strikes={canvasStrikes}
                          destroyedRoads={canvasDestroyedRoads}
                          citySilhouettePath={CITY_SILHOUETTE_PATH}
                          settlementSilhouettePath={SETTLEMENT_SILHOUETTE_PATH}
                          onAnimationSettled={() => {
                            if (eruptionInstanceKey) setSettledEruptionKey(eruptionInstanceKey);
                          }}
                        />
                        <svg
                          className="board-volcano-eruption-markers absolute inset-0 block h-full w-full pointer-events-none select-none"
                          viewBox={`${volcanoCropBox.x} ${volcanoCropBox.y} ${volcanoCropBox.width} ${volcanoCropBox.height}`}
                          fontFamily="ui-sans-serif, system-ui, sans-serif"
                        >
                          <g
                            key={`eruption-${eruption.id}`}
                            className="board-volcano-eruption"
                            data-eruption-tile={eruption.tileId}
                            data-eruption-strikes={resolvedStrikes.length}
                            pointerEvents="none"
                            aria-hidden="true"
                          >
                            {resolvedStrikes.map(({ strike, lavaPath }) => (
                              <g key={`stream-${strike.vertexId}`} className="board-volcano-lava-stream">
                                <path
                                  className="board-volcano-lava-body"
                                  d={lavaPath}
                                  fill="none"
                                  stroke="none"
                                  style={{ opacity: isSettled ? 0 : 1 }}
                                />
                                <path
                                  className="board-volcano-lava-core"
                                  d={lavaPath}
                                  fill="none"
                                  stroke="none"
                                  style={{ opacity: isSettled ? 0 : 1 }}
                                />
                              </g>
                            ))}

                            <g transform={`translate(${craterHorizontal} ${craterVertical})`}>
                              <ellipse
                                className="board-volcano-crater-flare"
                                cx="0"
                                cy="0"
                                rx="22"
                                ry="11"
                                fill="none"
                              />
                              {VOLCANO_CRATER_SMOKE_PUFFS.map((puff, index) => (
                                <circle
                                  key={`smoke-${index}`}
                                  className="board-volcano-smoke"
                                  cx="0"
                                  cy="-2"
                                  r={puff.radius}
                                  fill="none"
                                />
                              ))}
                            </g>

                            {destroyedRoads.map(({ destroyedRoad, geometry }) => (
                              <g
                                key={`road-${destroyedRoad.edgeId}`}
                                transform={`translate(${geometry.x} ${geometry.y})`}
                                data-eruption-road={destroyedRoad.edgeId}
                              />
                            ))}

                            {resolvedStrikes.map(({ strike, struckVertex }) => {
                              const severeImpact = strike.effect === "destroyed" || strike.effect === "downgraded";
                              return (
                                <g
                                  key={`impact-${strike.vertexId}`}
                                  transform={`translate(${struckVertex.x} ${struckVertex.y})`}
                                  data-eruption-vertex={strike.vertexId}
                                  data-eruption-effect={strike.effect}
                                >
                                  <path
                                    className="board-volcano-impact-pool"
                                    d="M-16 -2 C-17 -11, -8 -18, 2 -14 C11 -17, 19 -8, 16 1 C19 10, 10 18, 1 15 C-8 19, -18 11, -16 2 Z"
                                    fill="none"
                                    style={{ opacity: isSettled ? 0 : 1 }}
                                  />
                                  {severeImpact && (
                                    <g data-eruption-building={strike.effect === "downgraded" ? "city" : "settlement"} />
                                  )}
                                </g>
                              );
                            })}
                          </g>
                        </svg>
                      </div>
                    );
                  })()}

                  {transientEffectsCropBox && (
                    <svg
                      className="board-fx-crop"
                      viewBox={`${transientEffectsCropBox.x} ${transientEffectsCropBox.y} ${transientEffectsCropBox.width} ${transientEffectsCropBox.height}`}
                      style={cropOverlayStyle(transientEffectsCropBox, halfWidth, halfHeight, viewWidth, viewHeight)}
                      fontFamily="ui-sans-serif, system-ui, sans-serif"
                    >
                      {activeBlessingBursts.length > 0 && (
                        <defs>
                          <radialGradient id={`${effectsIllustrationId}-blessed-flare`} cx="50%" cy="50%" r="50%">
                            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.96" />
                            <stop offset="45%" stopColor="#fff3b0" stopOpacity="0.58" />
                            <stop offset="100%" stopColor="#ffd244" stopOpacity="0" />
                          </radialGradient>
                          <linearGradient id={`${effectsIllustrationId}-blessing-beam`} x1="0%" y1="0%" x2="0%" y2="100%">
                            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.08" />
                            <stop offset="35%" stopColor="#fffce8" stopOpacity="0.75" />
                            <stop offset="82%" stopColor="#ffe680" stopOpacity="0.42" />
                            <stop offset="100%" stopColor="#ffd244" stopOpacity="0" />
                          </linearGradient>
                        </defs>
                      )}

                      {activeBlessingBursts.map(burst => {
                        const delayMilliseconds = Math.min(burst.index, 6) * 55;
                        return (
                          <g
                            key={burst.key}
                            transform={`translate(${burst.horizontal} ${burst.vertical})`}
                            pointerEvents="none"
                            aria-hidden="true"
                            data-blessing-activation={burst.vertexId}
                          >
                            <polygon
                              className="board-blessing-beam"
                              points="-10,-46 10,-46 22,14 -22,14"
                              fill={`url(#${effectsIllustrationId}-blessing-beam)`}
                              style={{ animationDelay: `${delayMilliseconds}ms` }}
                            />
                            <circle
                              className="board-blessing-glow"
                              r="22"
                              fill={`url(#${effectsIllustrationId}-blessed-flare)`}
                              style={{ animationDelay: `${delayMilliseconds}ms` }}
                              onAnimationEnd={event => {
                                if (event.animationName === "board-blessing-glow") completeMotionKey(burst.key);
                              }}
                            />
                            <ellipse
                              className="board-blessing-ring"
                              cy="9.5"
                              rx="16"
                              ry="5"
                              fill="none"
                              stroke="#ffd244"
                              strokeWidth="2.4"
                              style={{ animationDelay: `${delayMilliseconds + 100}ms` }}
                            />
                            <ellipse
                              className="board-blessing-ring board-blessing-ring-secondary"
                              cy="9.5"
                              rx="14"
                              ry="4.4"
                              fill="none"
                              stroke="#fffef2"
                              strokeWidth="1.6"
                              style={{ animationDelay: `${delayMilliseconds + 240}ms` }}
                            />
                            {BLESSING_SPARKLE_OFFSETS.map((sparkle, index) => (
                              <g
                                key={index}
                                transform={`translate(${sparkle.horizontal} ${sparkle.vertical}) scale(${sparkle.size})`}
                              >
                                <path
                                  className="board-blessing-sparkle"
                                  style={{ animationDelay: `${delayMilliseconds + 260 + sparkle.delay}ms` }}
                                  d={WINGED_STAR_CORE_PATH}
                                  fill="#fffef5"
                                  stroke="#ae7310"
                                  strokeWidth="0.7"
                                  strokeLinejoin="round"
                                />
                              </g>
                            ))}
                          </g>
                        );
                      })}

                      {activeHarvestBursts.map((burst) => {
                        const accent = burst.terrain === "gold" ? "#c9982c" : theme.resources[burst.terrain];
                        return (
                          <g
                            key={burst.key}
                            transform={`translate(${burst.horizontal} ${burst.vertical - 24})`}
                            pointerEvents="none"
                            aria-hidden="true"
                          >
                            <g
                              className="board-harvest-chip"
                              style={{ animationDelay: `${Math.min(burst.index, 6) * 45}ms` }}
                              onAnimationEnd={event => {
                                if (event.animationName === "board-harvest-rise") completeMotionKey(burst.key);
                              }}
                            >
                              <rect
                                x="-19"
                                y="-10.5"
                                width="38"
                                height="21"
                                rx="10.5"
                                fill="#fffdf6"
                                stroke={accent}
                                strokeWidth="1.8"
                              />
                              {burst.terrain === "gold" ? (
                                <g transform="translate(-8 0)">
                                  <circle r="6" fill="#f7dc7a" stroke="#b5831d" strokeWidth="1.2" />
                                  <circle r="3.4" fill="none" stroke="#c9982c" strokeWidth="0.9" />
                                </g>
                              ) : (
                                <g transform="translate(-15 -6.5) scale(0.42)" color={accent}>
                                  <ResourceArtwork resource={burst.terrain} theme={theme} />
                                </g>
                              )}
                              <text
                                x="7.5"
                                y="3.5"
                                textAnchor="middle"
                                fill="#2f4239"
                                fontSize="10.5"
                                fontWeight="800"
                              >
                                +{burst.amount}
                              </text>
                            </g>
                          </g>
                        );
                      })}

                      {nonTornadoSabotageBursts.map((burst) => (
                        <g
                          key={burst.key}
                          transform={`translate(${burst.horizontal} ${burst.vertical})`}
                          pointerEvents="none"
                          aria-hidden="true"
                          data-sabotage-burst={burst.kind}
                        >
                          <circle className="board-sabotage-ring" r="28" fill="none" stroke="#d9483b" strokeWidth="3.2" />
                          <circle className="board-sabotage-ring board-sabotage-ring-secondary" r="20" fill="none" stroke="#f59e0b" strokeWidth="2.4" />
                          <g className="board-sabotage-piece">
                            {burst.kind === "road" ? (
                              <g transform={`rotate(${burst.rotation})`}>
                                <rect x="-22" y="-5" width="44" height="10" rx="4" fill={burst.color} stroke="#3b1610" strokeWidth="1.5" />
                                <path d="M-3 -6 L2 0 L-2 6" fill="none" stroke="#fff7ed" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                              </g>
                            ) : burst.kind === "ship" ? (
                              <g transform={`rotate(${burst.rotation})`}>
                                <path d="M-16 3 L16 3 L11 10 L-11 10 Z" fill={burst.color} stroke="#3b1610" strokeWidth="1.5" />
                                <path d="M0 -13 L12 1 L0 1 Z" fill={burst.color} fillOpacity=".82" stroke="#3b1610" strokeWidth="1.2" />
                                <path d="M-4 -10 L3 0 L-3 9" fill="none" stroke="#fff7ed" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                              </g>
                            ) : burst.kind === "city" ? (
                              <path d={CITY_SILHOUETTE_PATH} fill={burst.color} stroke="#3b1610" strokeWidth="1.6" />
                            ) : (
                              <path d={SETTLEMENT_SILHOUETTE_PATH} fill={burst.color} stroke="#3b1610" strokeWidth="1.6" />
                            )}
                          </g>
                          {SABOTAGE_SHARDS.map((shard, index) => (
                            <polygon
                              key={index}
                              className="board-sabotage-shard"
                              points="-4,-2 4,-3 2,3 -3,2"
                              fill={index % 2 === 0 ? burst.color : "#f59e0b"}
                              stroke="#3b1610"
                              strokeWidth="0.9"
                              style={{
                                "--shard-x": `${shard.horizontal}px`,
                                "--shard-y": `${shard.vertical}px`,
                                "--shard-rotate": `${shard.rotate}deg`,
                              } as CSSProperties}
                            />
                          ))}
                          <g
                            className="board-sabotage-emblem"
                            onAnimationEnd={event => {
                              if (event.animationName === "board-sabotage-emblem") completeMotionKey(burst.key);
                            }}
                          >
                            <circle r="13" fill="#8a2f22" stroke="#fff7ed" strokeWidth="2.2" />
                            <path d="M-4.5 -5.5 L0.5 -0.5 L-2.5 0.5 L4.5 6" fill="none" stroke="#fde047" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                            <path d="M-5 5 L5 -5" fill="none" stroke="#fff7ed" strokeWidth="1.8" strokeLinecap="round" opacity=".85" />
                          </g>
                        </g>
                      ))}
                    </svg>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      {hasConfirmation && confirmation && (
        <div
          ref={confirmationReference}
          role="group"
          aria-label={translateText("Placement confirmation")}
          data-selection-id={selectedId}
          className="placement-confirmation"
          style={INITIAL_CONFIRMATION_STYLE}
        >
          {confirmation.player && (
            <p className="placement-confirmation-player">
              <span className="placement-confirmation-player-dot" style={{ backgroundColor: confirmation.player.color }} />
              {confirmation.player.name}
            </p>
          )}
          <p id={`${illustrationId}-confirmation-title`}>{confirmation.title}</p>
          <div className={confirmation.choices ? "placement-confirmation-choices" : undefined}>
            <button type="button" className="button-secondary" onClick={cancelConfirmation}>
              {translateText("Cancel")}
            </button>
            {confirmation.choices ? confirmation.choices.map((choice, index) => (
              <button
                key={choice.label}
                ref={index === 0 ? confirmButtonReference : undefined}
                type="button"
                aria-label={choice.label}
                aria-describedby={`${illustrationId}-confirmation-title`}
                className="button-primary"
                onClick={() => runConfirmation(choice.onConfirm)}
              >
                {choice.icon && <span className="flex shrink-0 items-center [&>svg]:h-4 [&>svg]:w-4">{choice.icon}</span>}
                {choice.label}
              </button>
            )) : (
              <button
                ref={confirmButtonReference}
                type="button"
                aria-label={translateText("Confirm placement")}
                aria-describedby={`${illustrationId}-confirmation-title`}
                className="button-primary"
                onClick={() => runConfirmation(confirmation.onConfirm)}
              >
                {translateText("Confirm")}
              </button>
            )}
          </div>
        </div>
      )}
      <div
        className={`board-controls flex flex-wrap min-w-0 shrink-0 items-center justify-end gap-2 border-t border-[#e0ddcd] bg-[#f8f5eb] ${compact ? "px-3 py-2" : "px-4 py-3 sm:px-5"}`}
      >
        {onChangeTheme && (
          <button
            type="button"
            className={`board-theme-button ${!onCustomizeMap && victoryTarget === undefined && !pirateIndicator ? "mr-auto" : ""}`}
            onClick={onChangeTheme}
            aria-label={translateText("Change theme")}
            aria-haspopup="dialog"
            title={translateText("Change theme: {theme}", { theme: getThemeName(theme, language) })}
          >
            <PaletteIcon className="h-[18px] w-[18px] shrink-0" />
            <span className="board-theme-label">{translateText("Theme")}</span>
          </button>
        )}
        {onCustomizeMap && (
          <button
            type="button"
            className={`board-customize-button ${victoryTarget === undefined && !pirateIndicator ? "mr-auto" : ""}`}
            data-attention={customizeMapNeedsAttention ? "true" : undefined}
            disabled={customizeMapDisabled}
            onClick={onCustomizeMap}
            aria-label={translateCustomMapText("Customize the map")}
            aria-haspopup="dialog"
            title={translateCustomMapText("Customize the map")}
          >
            <SlidersIcon className="h-[18px] w-[18px] shrink-0" />
            <span className="board-customize-label">{translateCustomMapText("Customize")}</span>
            {customizeMapNeedsAttention && (
              <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-clay" />
            )}
          </button>
        )}
        {pirateIndicator && (
          <button
            type="button"
            className="board-pirate-button button-secondary min-w-0 px-2.5 text-xs disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-white/50"
            disabled={!pirateIndicator.enabled}
            onClick={pirateIndicator.onSelect}
          >
            <PirateShipIcon className="h-4 w-4 shrink-0" />
            <span className="truncate">{translateText(pirateIndicator.onBoard ? "Move pirate off board" : "Pirate off board")}</span>
          </button>
        )}
        {victoryTarget !== undefined && (
          <span className="@container pointer-events-none flex min-w-0 flex-1 items-center justify-center">
            {onChangeVictoryTarget ? (
              <VictoryTargetBadge victoryTarget={victoryTarget} disabled={victoryTargetDisabled} onChange={onChangeVictoryTarget} />
            ) : (
              <span className={victoryTargetPillClassName}>
                <TrophyIcon className="h-3 w-3 shrink-0 text-[#b58a2d]" />
                <VictoryTargetLabel victoryTarget={victoryTarget} />
              </span>
            )}
          </span>
        )}
        <div
          className="flex shrink-0 items-center gap-1"
          role="group"
          aria-label={translateText("Map zoom controls")}
        >
          <button
            type="button"
            aria-label={translateText("Zoom out")}
            disabled={zoom === 1}
            onClick={() => changeZoom(zoom - 0.25)}
            className="flex size-11 items-center justify-center rounded-xl border border-[#dcdccb] bg-[#fffdf5] text-[#455e4d] transition-colors hover:bg-[#e9edde] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#886636] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <ZoomOutIcon className="h-4 w-4" />
          </button>
          <output
            aria-live="polite"
            aria-label={translateText("Zoom level")}
            className="min-w-10 text-center text-[10px] font-semibold tabular-nums text-[#6a7862]"
          >
            {Math.round(zoom * 100)}%
          </output>
          <button
            type="button"
            aria-label={translateText("Zoom in")}
            disabled={zoom === 2.5}
            onClick={() => changeZoom(zoom + 0.25)}
            className="flex size-11 items-center justify-center rounded-xl border border-[#dcdccb] bg-[#fffdf5] text-[#455e4d] transition-colors hover:bg-[#e9edde] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#886636] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <ZoomInIcon className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
});
