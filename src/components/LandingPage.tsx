import { useEffect, useId, useMemo, useState } from "react";
import { match } from "ts-pattern";
import { createBoard, seededRandom } from "../game/board";
import { RESOURCES } from "../game/engine";
import type { Board as BoardState, Building, Player, Resource, Terrain } from "../game/types";
import { resourceName } from "../i18n";
import { LanguageSelector, useLanguage, useTranslation } from "../localization";
import { BOARD_THEMES, BoardThemeContext, getThemeName, type BoardTheme, type BoardThemeId } from "../themes";
import { landingTranslations } from "../translations/landing";
import { Board } from "./Board";
import { Logo, ResourceIcon } from "./GameUi";
import {
  ArrowRightIcon,
  CheckIcon,
  GlobeIcon,
  MapFoldIcon,
  PassDeviceIcon,
  QrCodeIcon,
  RobotIcon,
  SingleDeviceIcon,
  VibrateIcon,
} from "./Icons";
import { HEX_ARTWORK_CLIP_PATH, TerrainArtwork } from "./ThemeArtwork";
import { TornadoToken, TornadoTokenDefinitions } from "./TornadoToken";
import { SHIP_SILHOUETTE_PATH } from "./tornadoDestruction";

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

type InstallStatus = "manual" | "prompt-ready" | "installed";
type TwistIdentifier = "volcano" | "custom" | "fog" | "seafarers";

type LandingPageProperties = {
  boardThemeId: BoardThemeId;
  onChangeTheme: (themeIdentifier: BoardThemeId) => void;
  onEnterApp: () => void;
};

type TwistSpotlight = {
  identifier: TwistIdentifier;
  badge: keyof typeof landingTranslations;
  title: keyof typeof landingTranslations;
  description: keyof typeof landingTranslations;
  highlights: readonly (keyof typeof landingTranslations)[];
};

type SharedTableStep = {
  number: string;
  title: keyof typeof landingTranslations;
  description: keyof typeof landingTranslations;
};

const HERO_MAP_SEED = "CATANIA1";

const HERO_PREVIEW_PLAYERS: readonly Pick<Player, "id" | "name" | "color" | "control">[] = [
  { id: "hero-player-1", name: "Alex", color: "#b85d47", control: "human" },
  { id: "hero-player-2", name: "Sam", color: "#477c91", control: "human" },
  { id: "hero-player-3", name: "Jordan", color: "#c1953d", control: "human" },
];

const HERO_PHONE_HAND_COUNTS: Record<Resource, number> = {
  wood: 2,
  brick: 1,
  wool: 1,
  grain: 2,
  ore: 1,
};

const BOARD_THEME_ORDER: readonly BoardThemeId[] = [
  "illustrated",
  "ceramic",
  "wooden",
  "pixel",
  "space",
  "underwater",
];

const TWIST_SPOTLIGHTS: readonly TwistSpotlight[] = [
  {
    identifier: "volcano",
    badge: "High Risk, High Gold",
    title: "Volcano Islands",
    description: "Active volcanoes shower neighboring settlements and cities with gold—until an eruption rains lava across 1 to 3 corners, downgrading cities and shattering exposed roads.",
    highlights: [
      "Volcanoes stay off-limits to the robber",
      "Gold production when lucky, lava strikes when it erupts",
    ],
  },
  {
    identifier: "custom",
    badge: "Map Builder + Chaos",
    title: "Custom World: Tornado & Sabotage",
    description: "Design all 42 tiles yourself, toggle full-map fog, unleash a roving Tornado that wrecks any hex on a 7, and spend 1 of every resource to Sabotage rival routes and cities.",
    highlights: [
      "Custom counts across all 9 terrains",
      "Master Saboteur bonus award",
    ],
  },
  {
    identifier: "fog",
    badge: "100% Blind Discovery",
    title: "Foggy & Mystery Worlds",
    description: "Start with every single hex veiled in fog. Roads and ships reveal fixed terrain for immediate discovery resources while harbors claim newly uncovered coastlines.",
    highlights: [
      "Mystery World rolls a fresh hidden terrain pool",
      "Fair per-device exploration rules",
    ],
  },
  {
    identifier: "seafarers",
    badge: "Maritime Expansion",
    title: "Seafarers & Four Islands",
    description: "Build coastal fleets, relocate open-ended ships each turn, dodge the pirate ship, mine gold fields, and race across open water for +2 VP island expansion bonuses.",
    highlights: [
      "13 VP in New Shores · 12 VP in Four Islands",
      "Ships and roads connect via coastal settlements",
    ],
  },
];

const ALL_SCENARIO_LABELS: readonly (keyof typeof landingTranslations)[] = [
  "Original",
  "Heading for New Shores",
  "Four Islands",
  "Fog Islands",
  "Foggy World",
  "Mystery World",
  "Volcano Islands",
  "Custom World",
];

const SHARED_TABLE_STEPS: readonly SharedTableStep[] = [
  {
    number: "01",
    title: "Open the Shared Board",
    description: "Place a laptop, tablet, or TV browser at the center of the table. Pick any of the 8 scenarios, choose a theme, and set a 3–13 VP target.",
  },
  {
    number: "02",
    title: "Friends Scan the QR Code",
    description: "Players scan the room QR code with their phone camera or the in-app scanner. Mix 3–4 humans and AI seats, each with their own EN or JA UI.",
  },
  {
    number: "03",
    title: "Private Hands, Live Table",
    description: "Roll dice, trade, view secret VP cards, and receive private theft or sabotage alerts on your phone while building together on the shared island.",
  },
];

const FRICTION_REDUCERS: readonly (keyof typeof landingTranslations)[] = [
  "No sign-up",
  "All 8 scenarios free",
  "Works offline",
  "English & 日本語",
];

function createPopulatedHeroBoard(): BoardState {
  const baseBoard = createBoard(seededRandom(HERO_MAP_SEED), "original");
  const vertices = baseBoard.vertices.map(vertex => ({ ...vertex, building: null as Building | null }));
  const edges = baseBoard.edges.map(edge => ({ ...edge }));
  const tileByIdentifier = new Map(baseBoard.tiles.map(tile => [tile.id, tile]));
  const vertexByIdentifier = new Map(vertices.map(vertex => [vertex.id, vertex]));
  const edgeByIdentifier = new Map(edges.map(edge => [edge.id, edge]));

  const placementTargets: readonly {
    playerIdentifier: string;
    kind: "settlement" | "city";
    targetHorizontal: number;
    targetVertical: number;
    roadHops: number;
  }[] = [
    { playerIdentifier: "hero-player-1", kind: "city", targetHorizontal: -72, targetVertical: -74, roadHops: 2 },
    { playerIdentifier: "hero-player-2", kind: "city", targetHorizontal: 74, targetVertical: -66, roadHops: 2 },
    { playerIdentifier: "hero-player-3", kind: "settlement", targetHorizontal: -84, targetVertical: 62, roadHops: 2 },
    { playerIdentifier: "hero-player-1", kind: "settlement", targetHorizontal: 56, targetVertical: 64, roadHops: 1 },
    { playerIdentifier: "hero-player-2", kind: "settlement", targetHorizontal: -4, targetVertical: -136, roadHops: 1 },
    { playerIdentifier: "hero-player-3", kind: "settlement", targetHorizontal: 8, targetVertical: 132, roadHops: 1 },
  ];

  const isLegalVertex = (vertex: (typeof vertices)[number]) => {
    if (vertex.building !== null) return false;
    return vertex.edgeIds.every(edgeIdentifier => {
      const incidentEdge = edgeByIdentifier.get(edgeIdentifier);
      if (!incidentEdge) return true;
      const neighborIdentifier = incidentEdge.vertexIds[0] === vertex.id
        ? incidentEdge.vertexIds[1]
        : incidentEdge.vertexIds[0];
      return vertexByIdentifier.get(neighborIdentifier)?.building === null;
    });
  };

  for (const placement of placementTargets) {
    const chosenVertex = vertices
      .filter(vertex => {
        if (!isLegalVertex(vertex)) return false;
        const producingTileCount = vertex.tileIds.filter(tileIdentifier => {
          const terrain = tileByIdentifier.get(tileIdentifier)?.terrain;
          return terrain !== undefined && terrain !== "desert";
        }).length;
        return producingTileCount >= 2;
      })
      .sort((first, second) => {
        const firstDistance = Math.hypot(first.x - placement.targetHorizontal, first.y - placement.targetVertical);
        const secondDistance = Math.hypot(second.x - placement.targetHorizontal, second.y - placement.targetVertical);
        return firstDistance - secondDistance;
      })[0];

    if (!chosenVertex) continue;
    chosenVertex.building = { playerId: placement.playerIdentifier, kind: placement.kind };

    let currentVertex = chosenVertex;
    for (let hop = 0; hop < placement.roadHops; hop++) {
      const candidateEdge = currentVertex.edgeIds
        .map(edgeIdentifier => edgeByIdentifier.get(edgeIdentifier))
        .filter((edge): edge is NonNullable<typeof edge> => edge !== undefined && edge.playerId === null)
        .sort((first, second) => {
          const firstOppositeIdentifier = first.vertexIds[0] === currentVertex.id ? first.vertexIds[1] : first.vertexIds[0];
          const secondOppositeIdentifier = second.vertexIds[0] === currentVertex.id ? second.vertexIds[1] : second.vertexIds[0];
          const firstOpposite = vertexByIdentifier.get(firstOppositeIdentifier);
          const secondOpposite = vertexByIdentifier.get(secondOppositeIdentifier);
          const firstBlocked = firstOpposite?.building !== null ? 1 : 0;
          const secondBlocked = secondOpposite?.building !== null ? 1 : 0;
          if (firstBlocked !== secondBlocked) return firstBlocked - secondBlocked;
          return (secondOpposite?.tileIds.length ?? 0) - (firstOpposite?.tileIds.length ?? 0);
        })[0];
      if (!candidateEdge) break;
      candidateEdge.playerId = placement.playerIdentifier;
      candidateEdge.kind = "road";
      const nextVertexIdentifier = candidateEdge.vertexIds[0] === currentVertex.id
        ? candidateEdge.vertexIds[1]
        : candidateEdge.vertexIds[0];
      const nextVertex = vertexByIdentifier.get(nextVertexIdentifier);
      if (!nextVertex || (nextVertex.building !== null && nextVertex.building.playerId !== placement.playerIdentifier)) {
        break;
      }
      currentVertex = nextVertex;
    }
  }

  return {
    ...baseBoard,
    vertices,
    edges,
  };
}

function TwistHexTile({
  terrain,
  theme,
  clipPathIdentifier,
  horizontalPosition,
  verticalPosition,
  scale = 0.62,
}: {
  terrain: Terrain;
  theme: BoardTheme;
  clipPathIdentifier: string;
  horizontalPosition: number;
  verticalPosition: number;
  scale?: number;
}) {
  return (
    <g transform={`translate(${horizontalPosition} ${verticalPosition}) scale(${scale})`}>
      <polygon
        points="0,-58 50,-29 50,29 0,58 -50,29 -50,-29"
        fill={theme.terrain[terrain].fill}
        stroke={theme.border}
        strokeWidth="4"
        strokeLinejoin="round"
      />
      <TerrainArtwork
        terrain={terrain}
        theme={theme}
        clipPathId={clipPathIdentifier}
      />
    </g>
  );
}

function TwistSpotlightPreview({
  twistIdentifier,
  theme,
  identifierPrefix,
}: {
  twistIdentifier: TwistIdentifier;
  theme: BoardTheme;
  identifierPrefix: string;
}) {
  const hexClipIdentifier = `${identifierPrefix}-${twistIdentifier}-hex-clip`;
  const tornadoTokenPrefix = `${identifierPrefix}-${twistIdentifier}-tornado`;

  return (
    <div className="landing-twist-preview" style={{ backgroundColor: theme.surface }}>
      <svg
        viewBox="-118 -64 236 128"
        className="h-full w-full"
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          <clipPath id={hexClipIdentifier}>
            <path d={HEX_ARTWORK_CLIP_PATH} />
          </clipPath>
          {twistIdentifier === "custom" ? <TornadoTokenDefinitions idPrefix={tornadoTokenPrefix} /> : null}
        </defs>
        {match(twistIdentifier)
          .with("volcano", () => (
            <>
              <TwistHexTile
                terrain="gold"
                theme={theme}
                clipPathIdentifier={hexClipIdentifier}
                horizontalPosition={-56}
                verticalPosition={8}
              />
              <TwistHexTile
                terrain="grain"
                theme={theme}
                clipPathIdentifier={hexClipIdentifier}
                horizontalPosition={56}
                verticalPosition={8}
              />
              <TwistHexTile
                terrain="volcano"
                theme={theme}
                clipPathIdentifier={hexClipIdentifier}
                horizontalPosition={0}
                verticalPosition={-8}
                scale={0.68}
              />
              <circle cx="0" cy="-8" r="14" fill="#fff7e2" stroke="#bb6549" strokeWidth="2.4" />
              <text x="0" y="-3" textAnchor="middle" fill="#a23b1d" fontSize="14" fontWeight="800">
                6
              </text>
              <g transform="translate(46 18)">
                <circle r="11" fill="#b85d47" stroke="#fff7e2" strokeWidth="2" />
                <path d="M-4.5 4V-1L0-5l4.5 4v5Z" fill="#fff7e2" />
              </g>
              <g transform="translate(-48 -18)">
                <rect x="-15" y="-10" width="30" height="18" rx="9" fill="#fdf6dc" stroke="#b58a2d" strokeWidth="1.5" />
                <text x="0" y="3" textAnchor="middle" fill="#845516" fontSize="9.5" fontWeight="800">
                  +GOLD
                </text>
              </g>
            </>
          ))
          .with("custom", () => (
            <>
              <TwistHexTile
                terrain="wood"
                theme={theme}
                clipPathIdentifier={hexClipIdentifier}
                horizontalPosition={-56}
                verticalPosition={10}
              />
              <TwistHexTile
                terrain="ore"
                theme={theme}
                clipPathIdentifier={hexClipIdentifier}
                horizontalPosition={56}
                verticalPosition={10}
              />
              <TwistHexTile
                terrain="brick"
                theme={theme}
                clipPathIdentifier={hexClipIdentifier}
                horizontalPosition={0}
                verticalPosition={-4}
                scale={0.66}
              />
              <g transform="translate(0 15) scale(0.7)">
                <TornadoToken idPrefix={tornadoTokenPrefix} surface="land" active />
              </g>
              <g transform="translate(64 -26)">
                <circle r="16" fill="#fff5f2" stroke="#8a2f22" strokeWidth="1.8" />
                <path d="M2 -9 -5 1h5.5L-3 9 6 -1H0.5Z" fill="#8a2f22" />
              </g>
            </>
          ))
          .with("fog", () => (
            <>
              <TwistHexTile
                terrain="fog"
                theme={theme}
                clipPathIdentifier={hexClipIdentifier}
                horizontalPosition={-56}
                verticalPosition={-6}
              />
              <TwistHexTile
                terrain="fog"
                theme={theme}
                clipPathIdentifier={hexClipIdentifier}
                horizontalPosition={56}
                verticalPosition={-6}
              />
              <TwistHexTile
                terrain="gold"
                theme={theme}
                clipPathIdentifier={hexClipIdentifier}
                horizontalPosition={0}
                verticalPosition={10}
                scale={0.66}
              />
              <circle cx="0" cy="10" r="14" fill="#fff7e2" stroke="#477c91" strokeWidth="2.2" />
              <text x="0" y="15" textAnchor="middle" fill="#253b36" fontSize="13" fontWeight="800">
                8
              </text>
              <g transform="translate(-56 -6)">
                <circle r="13" fill="#fffdf7" fillOpacity="0.88" stroke={theme.terrain.fog.ink} strokeWidth="1.5" />
                <text x="0" y="5" textAnchor="middle" fill={theme.terrain.fog.ink} fontSize="14" fontWeight="800">
                  ?
                </text>
              </g>
              <g transform="translate(56 26)">
                <rect x="-18" y="-10" width="36" height="20" rx="10" fill="#253b36" stroke="#fff7e2" strokeWidth="1.5" />
                <text x="0" y="3.5" textAnchor="middle" fill="#ffffff" fontSize="10" fontWeight="800">
                  3:1
                </text>
              </g>
            </>
          ))
          .with("seafarers", () => (
            <>
              <TwistHexTile
                terrain="wool"
                theme={theme}
                clipPathIdentifier={hexClipIdentifier}
                horizontalPosition={-58}
                verticalPosition={-6}
              />
              <TwistHexTile
                terrain="gold"
                theme={theme}
                clipPathIdentifier={hexClipIdentifier}
                horizontalPosition={58}
                verticalPosition={-6}
              />
              <TwistHexTile
                terrain="sea"
                theme={theme}
                clipPathIdentifier={hexClipIdentifier}
                horizontalPosition={0}
                verticalPosition={10}
                scale={0.66}
              />
              <g transform="translate(0 10) scale(0.88)">
                <path d={SHIP_SILHOUETTE_PATH} fill="#477c91" stroke="#fff7e2" strokeWidth="2.2" strokeLinejoin="round" />
              </g>
              <g transform="translate(58 -36)">
                <rect x="-22" y="-10" width="44" height="20" rx="10" fill="#fdf6dc" stroke="#b58a2d" strokeWidth="1.6" />
                <text x="0" y="3.5" textAnchor="middle" fill="#845516" fontSize="10" fontWeight="800">
                  +2 VP
                </text>
              </g>
            </>
          ))
          .exhaustive()}
      </svg>
    </div>
  );
}

export function LandingPage({
  boardThemeId,
  onChangeTheme,
  onEnterApp,
}: LandingPageProperties) {
  const { language } = useLanguage();
  const translateText = useTranslation(landingTranslations);
  const twistPreviewPrefix = useId().replace(/:/g, "");
  const boardTheme = BOARD_THEMES[boardThemeId];

  const heroBoard = useMemo(() => createPopulatedHeroBoard(), []);
  const heroRobberTileId = useMemo(
    () => heroBoard.tiles.find(tile => tile.terrain === "desert")?.id,
    [heroBoard],
  );

  const [installPromptEvent, setInstallPromptEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [installStatus, setInstallStatus] = useState<InstallStatus>("manual");

  useEffect(() => {
    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPromptEvent(event as BeforeInstallPromptEvent);
      setInstallStatus("prompt-ready");
    };
    const handleAppInstalled = () => {
      setInstallPromptEvent(null);
      setInstallStatus("installed");
    };
    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, []);

  async function handleInstallClick() {
    if (!installPromptEvent) return;
    await installPromptEvent.prompt();
    const choice = await installPromptEvent.userChoice;
    if (choice.outcome === "accepted") {
      setInstallStatus("installed");
      setInstallPromptEvent(null);
    }
  }

  return (
    <BoardThemeContext value={boardTheme}>
      <div className="landing-shell" data-theme={boardThemeId}>
        <header className="landing-header">
          <div className="landing-container flex items-center justify-between gap-2 sm:gap-4">
            <a
              href="/"
              className="min-w-0 shrink-0 rounded-lg max-[380px]:[&>span]:gap-1.5 max-[380px]:[&>span>svg]:h-7 max-[380px]:[&>span>svg]:w-7 max-[380px]:[&>span>span]:text-xl"
            >
              <Logo />
            </a>
            <nav
              aria-label={translateText("Primary navigation")}
              className="hidden items-center gap-4 whitespace-nowrap md:flex lg:gap-6"
            >
              <a href="#scenarios" className="text-sm font-medium text-ink/80 transition-colors hover:text-ink">
                {translateText("Twists & Scenarios")}
              </a>
              <a href="#shared-table" className="text-sm font-medium text-ink/80 transition-colors hover:text-ink">
                {translateText("Shared Table")}
              </a>
              <a href="#play-anywhere" className="text-sm font-medium text-ink/80 transition-colors hover:text-ink">
                {translateText("Play Anywhere")}
              </a>
            </nav>
            <div className="flex min-w-0 shrink-0 items-center gap-2">
              <div className="w-[106px] sm:w-[126px] [&_select]:pl-7.5 [&_select]:pr-6 sm:[&_select]:pl-9 sm:[&_select]:pr-8 [&_svg:first-child]:left-2.5 sm:[&_svg:first-child]:left-3 [&_svg:last-child]:right-2 sm:[&_svg:last-child]:right-2.5">
                <LanguageSelector />
              </div>
              <button
                type="button"
                className="button-primary landing-header-cta shrink-0 px-3 sm:px-4"
                onClick={onEnterApp}
              >
                {translateText("Play Now")}
              </button>
            </div>
          </div>
        </header>

        <main className="landing-main">
          <section className="landing-hero" aria-labelledby="landing-hero-heading">
            <div className="landing-container landing-hero-grid">
              <div className="min-w-0 space-y-5">
                <p className="eyebrow inline-flex max-w-full items-center gap-2 rounded-2xl border border-line bg-white/80 px-3 py-1.5 leading-snug text-ink/85 sm:rounded-full">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-clay" aria-hidden="true" />
                  <span>{translateText("100% Free · No Sign-Up · All 8 Scenarios Unlocked")}</span>
                </p>
                <h1
                  id="landing-hero-heading"
                  className="font-serif text-[2rem] leading-[1.1] font-semibold tracking-tight text-ink sm:text-[2.75rem] lg:text-[3.15rem]"
                >
                  {translateText("One shared table. Private phones. Every expansion free.")}
                </h1>
                <p className="max-w-xl text-base leading-relaxed text-ink/80 sm:text-lg">
                  {translateText("Put a laptop or tablet in the center of the table while friends scan a QR code for private hands—or play solo offline across 8 scenarios with Volcano Islands, Full-Map Fog, Sabotage, and Tornadoes.")}
                </p>
                <div className="flex flex-col gap-3 pt-1 sm:flex-row sm:flex-wrap sm:items-center">
                  <button
                    type="button"
                    className="button-primary w-full sm:w-auto"
                    onClick={onEnterApp}
                  >
                    <span>{translateText("Play Now — Free in Browser")}</span>
                    <ArrowRightIcon className="h-4 w-4 shrink-0" />
                  </button>
                  <a
                    href="/?multiplayer=1"
                    className="button-secondary w-full sm:w-auto"
                  >
                    <QrCodeIcon className="h-4 w-4 shrink-0" />
                    <span>{translateText("Host Shared Table")}</span>
                  </a>
                </div>
                <ul
                  aria-label={translateText("Highlights")}
                  className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 text-xs font-medium text-muted sm:text-sm"
                >
                  {FRICTION_REDUCERS.map(item => (
                    <li key={item} className="inline-flex items-center gap-1.5">
                      <CheckIcon className="h-3.5 w-3.5 shrink-0 text-clay" />
                      <span>{translateText(item)}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="landing-preview-card panel min-w-0 p-3 sm:p-4">
                <div className="mb-2 flex items-center justify-between gap-2 px-1">
                  <span className="eyebrow">{translateText("Shared table")}</span>
                  <span className="truncate text-xs font-semibold text-ink/85">
                    {getThemeName(boardTheme, language)}
                  </span>
                </div>
                <div className="landing-hero-composite">
                  <div
                    className="landing-board-stage"
                    aria-label={translateText("Interactive theme preview")}
                  >
                    <Board
                      board={heroBoard}
                      players={[...HERO_PREVIEW_PLAYERS]}
                      robberTileId={heroRobberTileId}
                      interactive={false}
                      compact
                      fit
                    />
                  </div>
                  <aside
                    className="landing-phone-hand"
                    data-theme={boardThemeId}
                    aria-label={translateText("Private phone hand preview")}
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-line/80 pb-1.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: HERO_PREVIEW_PLAYERS[0]!.color }}
                        />
                        <span className="truncate text-[11px] font-bold text-ink">
                          {translateText("Private phone hand")}
                        </span>
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-moss px-1.5 py-0.5 text-[10px] font-semibold text-ink">
                        <QrCodeIcon className="h-3 w-3 shrink-0 text-clay" />
                        <span>{translateText("QR join")}</span>
                      </span>
                    </div>
                    <div className="mt-2 grid grid-cols-5 gap-1">
                      {RESOURCES.map(resource => (
                        <div
                          key={resource}
                          title={resourceName(language, resource)}
                          className="flex min-w-0 flex-col items-center rounded-lg border border-black/10 px-1 py-1 text-white shadow-xs"
                          style={{ backgroundColor: boardTheme.resources[resource] }}
                        >
                          <ResourceIcon resource={resource} compact className="h-4 w-4 shrink-0" />
                          <span className="mt-0.5 text-[11px] leading-none font-bold tabular-nums">
                            {HERO_PHONE_HAND_COUNTS[resource]}
                          </span>
                        </div>
                      ))}
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-2 text-[10px] font-semibold text-muted">
                      <span className="flex items-center gap-1.5">
                        <span className="rounded bg-ink/8 px-1.5 py-0.5 text-ink">{translateText("Trade")}</span>
                        <span className="rounded bg-ink/8 px-1.5 py-0.5 text-ink">{translateText("Build")}</span>
                      </span>
                      <span className="truncate">{translateText("Secret hand")}</span>
                    </div>
                  </aside>
                </div>
                <div className="mt-3 border-t border-line/80 pt-3">
                  <p className="eyebrow mb-2 px-1">{translateText("Try 6 handcrafted board themes")}</p>
                  <div
                    role="group"
                    aria-label={translateText("Choose a board theme")}
                    className="grid grid-cols-2 gap-1.5 sm:grid-cols-3"
                  >
                    {BOARD_THEME_ORDER.map(themeIdentifier => {
                      const candidateTheme = BOARD_THEMES[themeIdentifier];
                      const isSelected = boardThemeId === themeIdentifier;
                      return (
                        <button
                          key={themeIdentifier}
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => onChangeTheme(themeIdentifier)}
                          className={`landing-theme-button flex min-h-11 min-w-0 items-center gap-2 rounded-xl border px-2.5 py-2 text-left text-xs font-semibold transition-colors ${
                            isSelected
                              ? "border-ink bg-ink text-white"
                              : "border-line bg-white/75 text-ink hover:bg-moss"
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className="h-4 w-4 shrink-0 rounded-full border border-black/15"
                            style={{
                              background: `linear-gradient(135deg, ${candidateTheme.sea[1]} 0%, ${candidateTheme.terrain.wood.fill} 55%, ${candidateTheme.terrain.grain.fill} 100%)`,
                            }}
                          />
                          <span className="truncate">{getThemeName(candidateTheme, language)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          </section>

          <section
            id="scenarios"
            className="landing-section"
            aria-labelledby="landing-scenarios-heading"
          >
            <div className="landing-container space-y-7">
              <div className="max-w-2xl space-y-2">
                <p className="eyebrow">{translateText("Free Expansions & Wild Twists")}</p>
                <h2
                  id="landing-scenarios-heading"
                  className="font-serif text-2xl font-semibold tracking-tight text-ink sm:text-3xl"
                >
                  {translateText("Far beyond the classic island—all unlocked for free")}
                </h2>
                <p className="text-sm leading-relaxed text-ink/75 sm:text-base">
                  {translateText("Skip paywalled lobbies. Catania pairs classic hexagonal trading with volatile volcanoes, blind exploration, custom-built worlds, and maritime fleets.")}
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {TWIST_SPOTLIGHTS.map(twist => (
                  <article
                    key={twist.identifier}
                    className="landing-twist-card panel flex min-w-0 flex-col gap-3.5 bg-white/70 p-4 sm:p-5"
                  >
                    <TwistSpotlightPreview
                      twistIdentifier={twist.identifier}
                      theme={boardTheme}
                      identifierPrefix={twistPreviewPrefix}
                    />
                    <div className="space-y-2">
                      <p className="eyebrow text-clay">{translateText(twist.badge)}</p>
                      <h3 className="font-serif text-xl font-semibold leading-snug text-ink">
                        {translateText(twist.title)}
                      </h3>
                      <p className="text-sm leading-relaxed text-ink/80">
                        {translateText(twist.description)}
                      </p>
                    </div>
                    <ul className="mt-auto space-y-1.5 border-t border-line/70 pt-3 text-xs font-medium text-ink/85">
                      {twist.highlights.map(highlight => (
                        <li key={highlight} className="flex items-start gap-2">
                          <CheckIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-clay" />
                          <span>{translateText(highlight)}</span>
                        </li>
                      ))}
                    </ul>
                  </article>
                ))}
              </div>

              <div className="panel space-y-4 bg-moss/65 p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-bold uppercase tracking-[0.14em] text-ink/80">
                    {translateText("All 8 scenarios included free")}
                  </p>
                  <span className="rounded-full border border-clay/30 bg-white/80 px-2.5 py-0.5 text-[11px] font-bold text-clay">
                    {translateText("All 8 free")}
                  </span>
                </div>
                <ul className="flex flex-wrap gap-2" aria-label={translateText("All 8 scenarios included free")}>
                  {ALL_SCENARIO_LABELS.map(scenarioLabel => (
                    <li
                      key={scenarioLabel}
                      className="rounded-full border border-line bg-white/85 px-3 py-1 text-xs font-semibold text-ink"
                    >
                      {translateText(scenarioLabel)}
                    </li>
                  ))}
                </ul>
                <div className="flex flex-col gap-3 border-t border-line/80 pt-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 items-start gap-3">
                    <span className="landing-icon-badge shrink-0" aria-hidden="true">
                      <MapFoldIcon className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 space-y-0.5">
                      <h3 className="font-serif text-base font-semibold text-ink">
                        {translateText("Replayable map codes")}
                      </h3>
                      <p className="text-xs leading-relaxed text-ink/80 sm:text-sm">
                        {translateText("Every island generates a short 8-character code and direct link (even Custom World rules) so your table can rematch on the exact same layout.")}
                      </p>
                    </div>
                  </div>
                  <span
                    aria-hidden="true"
                    className="inline-flex shrink-0 self-start rounded-lg border border-line bg-paper px-3 py-1.5 font-mono text-xs font-bold tracking-[0.18em] text-ink sm:self-center"
                  >
                    {HERO_MAP_SEED}
                  </span>
                </div>
              </div>
            </div>
          </section>

          <section
            id="shared-table"
            className="landing-section"
            aria-labelledby="landing-shared-table-heading"
          >
            <div className="landing-container space-y-7">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
                <div className="max-w-2xl space-y-2">
                  <p className="eyebrow">{translateText("Shared-Board Tabletop Multiplayer")}</p>
                  <h2
                    id="landing-shared-table-heading"
                    className="font-serif text-2xl font-semibold tracking-tight text-ink sm:text-3xl"
                  >
                    {translateText("Turn any laptop or tablet into the board. Keep hands on phones.")}
                  </h2>
                  <p className="text-sm leading-relaxed text-ink/75 sm:text-base">
                    {translateText("Built for living rooms and game nights—no cramped split screens, no passing cards over the table, and zero accounts required.")}
                  </p>
                </div>
                <a href="/?multiplayer=1" className="button-secondary shrink-0 self-start sm:self-auto">
                  <QrCodeIcon className="h-4 w-4 shrink-0" />
                  <span>{translateText("Host Shared Table")}</span>
                </a>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                {SHARED_TABLE_STEPS.map(step => (
                  <article key={step.number} className="panel flex min-w-0 flex-col gap-3 bg-white/70 p-5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="landing-step-badge font-mono text-xs font-bold">{step.number}</span>
                      {step.number === "02" ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-clay">
                          <CheckIcon className="h-3.5 w-3.5 shrink-0" />
                          <span>{translateText("Mid-game phone rejoin via QR code")}</span>
                        </span>
                      ) : null}
                    </div>
                    <h3 className="font-serif text-lg font-semibold text-ink">
                      {translateText(step.title)}
                    </h3>
                    <p className="text-sm leading-relaxed text-ink/75">
                      {translateText(step.description)}
                    </p>
                  </article>
                ))}
              </div>

              <div className="space-y-3">
                <p className="eyebrow">{translateText("Prefer solo or single-device?")}</p>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <article className="panel flex min-w-0 items-start gap-3.5 bg-white/60 p-4 sm:p-5">
                    <span className="landing-icon-badge shrink-0" aria-hidden="true">
                      <RobotIcon className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 space-y-1">
                      <h3 className="font-serif text-base font-semibold text-ink sm:text-lg">
                        {translateText("Solo vs Smart Local AI")}
                      </h3>
                      <p className="text-sm leading-relaxed text-ink/75">
                        {translateText("Play 3- or 4-player matches anytime against on-device AI opponents that build routes, counter trades, sail fog seas, and play development cards.")}
                      </p>
                    </div>
                  </article>
                  <article className="panel flex min-w-0 items-start gap-3.5 bg-white/60 p-4 sm:p-5">
                    <span className="landing-icon-badge shrink-0" aria-hidden="true">
                      <PassDeviceIcon className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 space-y-1">
                      <h3 className="font-serif text-base font-semibold text-ink sm:text-lg">
                        {translateText("Pass & Play Offline")}
                      </h3>
                      <p className="text-sm leading-relaxed text-ink/75">
                        {translateText("Share one phone or tablet with built-in privacy handoff screens between turns. Great for flights, trains, and off-grid trips.")}
                      </p>
                    </div>
                  </article>
                </div>
              </div>
            </div>
          </section>

          <section
            id="play-anywhere"
            className="landing-section"
            aria-labelledby="landing-anywhere-heading"
          >
            <div className="landing-container space-y-6">
              <div className="max-w-2xl space-y-2">
                <p className="eyebrow">{translateText("Free, Offline & Everywhere")}</p>
                <h2
                  id="landing-anywhere-heading"
                  className="font-serif text-2xl font-semibold tracking-tight text-ink sm:text-3xl"
                >
                  {translateText("Instant browser play with offline PWA and mobile app support")}
                </h2>
                <p className="text-sm leading-relaxed text-ink/75 sm:text-base">
                  {translateText("Start in seconds on any screen—no app store wait, no logins, and no paywalled expansions.")}
                </p>
              </div>

              <div className="landing-anywhere-bar panel grid grid-cols-1 divide-y divide-line bg-white/70 md:grid-cols-3 md:divide-x md:divide-y-0">
                <div className="flex min-w-0 flex-col justify-between gap-4 p-5">
                  <div className="space-y-2">
                    <span className="landing-icon-badge" aria-hidden="true">
                      <GlobeIcon className="h-5 w-5" />
                    </span>
                    <h3 className="font-serif text-lg font-semibold text-ink">
                      {translateText("Instant Browser Play")}
                    </h3>
                    <p className="text-sm leading-relaxed text-ink/75">
                      {translateText("Open Catania on desktop, tablet, or phone and place your first settlement in under a minute.")}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="button-secondary w-full"
                    onClick={onEnterApp}
                  >
                    {translateText("Play Now")}
                  </button>
                </div>

                <div className="flex min-w-0 flex-col justify-between gap-4 p-5">
                  <div className="space-y-2">
                    <span className="landing-icon-badge" aria-hidden="true">
                      <SingleDeviceIcon className="h-5 w-5" />
                    </span>
                    <h3 className="font-serif text-lg font-semibold text-ink">
                      {translateText("Offline PWA Install")}
                    </h3>
                    <p className="text-sm leading-relaxed text-ink/75">
                      {translateText("Install straight from your browser so cached boards and solo play launch without internet access.")}
                    </p>
                  </div>
                  {match(installStatus)
                    .with("prompt-ready", () => (
                      <button
                        type="button"
                        className="button-primary w-full"
                        onClick={() => void handleInstallClick()}
                      >
                        {translateText("Install App")}
                      </button>
                    ))
                    .with("installed", () => (
                      <p className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-line bg-moss/75 px-3 py-2 text-xs font-semibold text-ink">
                        <CheckIcon className="h-4 w-4 shrink-0 text-clay" />
                        <span>{translateText("Installed on this device")}</span>
                      </p>
                    ))
                    .with("manual", () => (
                      <p className="rounded-xl border border-line/80 bg-paper/80 px-3 py-2.5 text-xs leading-relaxed text-muted">
                        {translateText("To install, use your browser's Add to Home Screen or Install App menu.")}
                      </p>
                    ))
                    .exhaustive()}
                </div>

                <div className="flex min-w-0 flex-col justify-between gap-4 p-5">
                  <div className="space-y-2">
                    <span className="landing-icon-badge" aria-hidden="true">
                      <VibrateIcon className="h-5 w-5" />
                    </span>
                    <h3 className="font-serif text-lg font-semibold text-ink">
                      {translateText("iOS & Android Mobile App")}
                    </h3>
                    <p className="text-sm leading-relaxed text-ink/75">
                      {translateText("Native turn & trade haptics, a built-in camera QR scanner for shared tables, and an offline-first bundle.")}
                    </p>
                  </div>
                  <ul className="space-y-1.5 text-xs font-medium text-ink/80">
                    <li className="flex items-center gap-2">
                      <CheckIcon className="h-3.5 w-3.5 shrink-0 text-clay" />
                      <span>{translateText("Native turn & trade haptics")}</span>
                    </li>
                    <li className="flex items-center gap-2">
                      <CheckIcon className="h-3.5 w-3.5 shrink-0 text-clay" />
                      <span>{translateText("Built-in camera QR scanner")}</span>
                    </li>
                    <li className="flex items-center gap-2">
                      <CheckIcon className="h-3.5 w-3.5 shrink-0 text-clay" />
                      <span>{translateText("Full offline bundle")}</span>
                    </li>
                  </ul>
                </div>
              </div>
            </div>
          </section>

          <section className="landing-section" aria-labelledby="landing-cta-heading">
            <div className="landing-container">
              <div className="landing-cta-banner panel flex flex-col gap-5 p-6 sm:p-8 md:flex-row md:items-center md:justify-between">
                <div className="max-w-xl space-y-2">
                  <h2
                    id="landing-cta-heading"
                    className="font-serif text-2xl font-semibold tracking-tight text-ink sm:text-3xl"
                  >
                    {translateText("Ready for your next game night?")}
                  </h2>
                  <p className="text-sm leading-relaxed text-ink/80 sm:text-base">
                    {translateText("Open a solo match in seconds or launch a shared table for your group. Free forever, with every scenario and theme unlocked.")}
                  </p>
                </div>
                <div className="flex flex-col gap-2.5 sm:flex-row sm:shrink-0">
                  <button
                    type="button"
                    className="button-primary w-full sm:w-auto"
                    onClick={onEnterApp}
                  >
                    <span>{translateText("Play Now — Free in Browser")}</span>
                    <ArrowRightIcon className="h-4 w-4 shrink-0" />
                  </button>
                  <a href="/?multiplayer=1" className="button-secondary w-full sm:w-auto">
                    <QrCodeIcon className="h-4 w-4 shrink-0" />
                    <span>{translateText("Host Shared Table")}</span>
                  </a>
                </div>
              </div>
            </div>
          </section>
        </main>

        <footer className="landing-footer">
          <div className="landing-container flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <Logo />
              <p className="text-xs text-muted">
                {translateText("A Little Island, Endless Possibilities")}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <nav
                aria-label={translateText("Footer navigation")}
                className="flex items-center gap-4 text-xs font-medium text-ink/80 sm:text-sm"
              >
                <a href="/privacy.html" className="underline-offset-4 hover:text-ink hover:underline">
                  {translateText("Privacy")}
                </a>
                <a href="/support.html" className="underline-offset-4 hover:text-ink hover:underline">
                  {translateText("Support")}
                </a>
              </nav>
              <div className="w-[126px]">
                <LanguageSelector />
              </div>
            </div>
          </div>
        </footer>
      </div>
    </BoardThemeContext>
  );
}
