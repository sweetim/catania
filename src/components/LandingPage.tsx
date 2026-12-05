import { useEffect, useId, useMemo, useState } from "react";
import { match } from "ts-pattern";
import { createBoard, seededRandom } from "../game/board";
import type { Terrain } from "../game/types";
import { LanguageSelector, useLanguage, useTranslation } from "../localization";
import { BOARD_THEMES, BoardThemeContext, getThemeName, type BoardThemeId } from "../themes";
import { landingTranslations } from "../translations/landing";
import { Board } from "./Board";
import { Logo } from "./GameUi";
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

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

type InstallStatus = "manual" | "prompt-ready" | "installed";

type LandingPageProperties = {
  boardThemeId: BoardThemeId;
  onChangeTheme: (themeId: BoardThemeId) => void;
  onEnterApp: () => void;
};

type ScenarioHighlight = {
  identifier: string;
  title: keyof typeof landingTranslations;
  description: keyof typeof landingTranslations;
  terrain: Terrain;
};

const HERO_MAP_SEED = "CATANIA1";

const BOARD_THEME_ORDER: readonly BoardThemeId[] = [
  "illustrated",
  "ceramic",
  "wooden",
  "pixel",
  "space",
  "underwater",
];

const SCENARIO_HIGHLIGHTS: readonly ScenarioHighlight[] = [
  {
    identifier: "original",
    title: "Original",
    description: "Classic 19-hex island with coastal harbors, longest road, largest army, and a race to 10 victory points.",
    terrain: "wood",
  },
  {
    identifier: "seafarers",
    title: "Heading for New Shores",
    description: "Build ships across open sea, settle outlying islands for bonus points, and mine rich gold fields.",
    terrain: "gold",
  },
  {
    identifier: "four-islands",
    title: "Four Islands",
    description: "Start on any of four separate islands and sail between shores to claim expansion bonuses.",
    terrain: "wool",
  },
  {
    identifier: "fog-islands",
    title: "Fog Islands",
    description: "Sail into shrouded sea and land tiles—each newly revealed hex grants immediate discovery rewards.",
    terrain: "fog",
  },
  {
    identifier: "foggy-world",
    title: "Foggy World",
    description: "Begin blind on a fully hidden archipelago and uncover the entire world as your roads and ships expand.",
    terrain: "sea",
  },
  {
    identifier: "mystery-world",
    title: "Mystery World",
    description: "Every game rolls a fresh hidden terrain mix under the fog, so no two expeditions share the same balance.",
    terrain: "grain",
  },
  {
    identifier: "volcano-islands",
    title: "Volcano Islands",
    description: "Active volcanoes shower adjacent buildings with gold—until an eruption rains lava across nearby corners.",
    terrain: "volcano",
  },
  {
    identifier: "custom-world",
    title: "Custom World",
    description: "Set exact counts for every terrain, toggle full-map fog, and enable Sabotage or Tornado rules.",
    terrain: "ore",
  },
];

const FRICTION_REDUCERS: readonly (keyof typeof landingTranslations)[] = [
  "No sign-up",
  "Works offline",
  "1–4 players",
  "English & 日本語",
];

export function LandingPage({
  boardThemeId,
  onChangeTheme,
  onEnterApp,
}: LandingPageProperties) {
  const { language } = useLanguage();
  const translateText = useTranslation(landingTranslations);
  const scenarioHexClipPrefix = useId().replace(/:/g, "");
  const boardTheme = BOARD_THEMES[boardThemeId];

  const heroBoard = useMemo(
    () => createBoard(seededRandom(HERO_MAP_SEED), "original"),
    [],
  );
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
            <a href="/" className="min-w-0 shrink-0 rounded-lg max-[380px]:[&>span]:gap-1.5 max-[380px]:[&>span>svg]:h-7 max-[380px]:[&>span>svg]:w-7 max-[380px]:[&>span>span]:text-xl">
              <Logo />
            </a>
            <nav
              aria-label={translateText("Primary navigation")}
              className="hidden items-center gap-6 md:flex"
            >
              <a href="#features" className="text-sm font-medium text-ink/80 transition-colors hover:text-ink">
                {translateText("Features")}
              </a>
              <a href="#scenarios" className="text-sm font-medium text-ink/80 transition-colors hover:text-ink">
                {translateText("Scenarios")}
              </a>
              <a href="#play-anywhere" className="text-sm font-medium text-ink/80 transition-colors hover:text-ink">
                {translateText("Play Anywhere")}
              </a>
            </nav>
            <div className="flex min-w-0 shrink-0 items-center gap-2">
              <div className="w-[106px] sm:w-[126px]">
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
                <p className="eyebrow inline-flex items-center gap-2 rounded-full border border-line bg-white/75 px-3 py-1 text-ink/80">
                  <span className="h-1.5 w-1.5 rounded-full bg-clay" aria-hidden="true" />
                  {translateText("Free hexagonal strategy board game")}
                </p>
                <h1
                  id="landing-hero-heading"
                  className="font-serif text-[2rem] leading-[1.12] font-semibold tracking-tight text-ink sm:text-[2.75rem] lg:text-[3.25rem]"
                >
                  {translateText("Settle the island. Trade, sail, and outsmart the table.")}
                </h1>
                <p className="max-w-xl text-base leading-relaxed text-ink/80 sm:text-lg">
                  {translateText("Build roads and ships, trade resources, and claim victory across 8 replayable island scenarios. Play solo against smart AI, host a shared-table game with private phone hands, or pass and play offline.")}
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
                  <span className="eyebrow">{translateText("Live board preview")}</span>
                  <span className="truncate text-xs font-semibold text-ink/80">
                    {getThemeName(boardTheme, language)}
                  </span>
                </div>
                <div
                  className="landing-board-stage"
                  aria-label={translateText("Interactive theme preview")}
                >
                  <Board
                    board={heroBoard}
                    players={[]}
                    robberTileId={heroRobberTileId}
                    interactive={false}
                    compact
                    fit
                  />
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
            id="features"
            className="landing-section"
            aria-labelledby="landing-features-heading"
          >
            <div className="landing-container space-y-8">
              <div className="max-w-2xl space-y-2">
                <p className="eyebrow">{translateText("Play Your Way")}</p>
                <h2
                  id="landing-features-heading"
                  className="font-serif text-2xl font-semibold tracking-tight text-ink sm:text-3xl"
                >
                  {translateText("Three ways to gather around the island")}
                </h2>
                <p className="text-sm leading-relaxed text-ink/75 sm:text-base">
                  {translateText("Whether you have ten minutes alone or a whole evening with friends, Catania adapts to your table.")}
                </p>
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <article className="panel flex min-w-0 flex-col gap-3 bg-white/65 p-5">
                  <span className="landing-icon-badge" aria-hidden="true">
                    <RobotIcon className="h-5 w-5" />
                  </span>
                  <h3 className="font-serif text-lg font-semibold text-ink">
                    {translateText("Solo vs AI")}
                  </h3>
                  <p className="text-sm leading-relaxed text-ink/75">
                    {translateText("Launch a 3- or 4-player match in seconds against responsive computer opponents. Great for practicing builds or exploring new scenarios at your own pace.")}
                  </p>
                </article>
                <article className="panel flex min-w-0 flex-col gap-3 bg-white/65 p-5">
                  <span className="landing-icon-badge" aria-hidden="true">
                    <QrCodeIcon className="h-5 w-5" />
                  </span>
                  <h3 className="font-serif text-lg font-semibold text-ink">
                    {translateText("Shared-Board Multiplayer")}
                  </h3>
                  <p className="text-sm leading-relaxed text-ink/75">
                    {translateText("Place a laptop or tablet at the center of the table and let friends scan a QR code to hold private resource cards and trade offers on their own phones.")}
                  </p>
                </article>
                <article className="panel flex min-w-0 flex-col gap-3 bg-white/65 p-5">
                  <span className="landing-icon-badge" aria-hidden="true">
                    <PassDeviceIcon className="h-5 w-5" />
                  </span>
                  <h3 className="font-serif text-lg font-semibold text-ink">
                    {translateText("Pass & Play Offline")}
                  </h3>
                  <p className="text-sm leading-relaxed text-ink/75">
                    {translateText("Share a single phone or tablet with built-in privacy handoff screens between turns. Works completely offline on flights, trains, or anywhere without signal.")}
                  </p>
                </article>
              </div>
            </div>
          </section>

          <section
            id="scenarios"
            className="landing-section"
            aria-labelledby="landing-scenarios-heading"
          >
            <div className="landing-container space-y-8">
              <div className="max-w-2xl space-y-2">
                <p className="eyebrow">{translateText("8 Scenarios & Replayable Islands")}</p>
                <h2
                  id="landing-scenarios-heading"
                  className="font-serif text-2xl font-semibold tracking-tight text-ink sm:text-3xl"
                >
                  {translateText("From classic coastlines to uncharted fog and erupting volcanoes")}
                </h2>
                <p className="text-sm leading-relaxed text-ink/75 sm:text-base">
                  {translateText("Switch between eight distinct island rulesets, or customize every hex yourself. Every map generates a shareable code so you can replay the exact same island.")}
                </p>
              </div>
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
                {SCENARIO_HIGHLIGHTS.map(scenario => {
                  const clipPathIdentifier = `${scenarioHexClipPrefix}-${scenario.identifier}`;
                  return (
                    <article
                      key={scenario.identifier}
                      className="panel flex min-w-0 flex-col gap-3 bg-white/65 p-4"
                    >
                      <div className="flex items-center gap-3">
                        <svg
                          viewBox="-58 -64 116 128"
                          className="h-12 w-11 shrink-0"
                          aria-hidden="true"
                          focusable="false"
                        >
                          <defs>
                            <clipPath id={clipPathIdentifier}>
                              <path d={HEX_ARTWORK_CLIP_PATH} />
                            </clipPath>
                          </defs>
                          <polygon
                            points="0,-58 50,-29 50,29 0,58 -50,29 -50,-29"
                            fill={boardTheme.terrain[scenario.terrain].fill}
                            stroke={boardTheme.border}
                            strokeWidth="3.5"
                            strokeLinejoin="round"
                          />
                          <TerrainArtwork
                            terrain={scenario.terrain}
                            theme={boardTheme}
                            clipPathId={clipPathIdentifier}
                          />
                        </svg>
                        <h3 className="min-w-0 font-serif text-base font-semibold leading-snug text-ink">
                          {translateText(scenario.title)}
                        </h3>
                      </div>
                      <p className="text-xs leading-relaxed text-ink/75 sm:text-sm">
                        {translateText(scenario.description)}
                      </p>
                    </article>
                  );
                })}
              </div>
              <div className="panel flex flex-col gap-3 bg-moss/65 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="landing-icon-badge shrink-0" aria-hidden="true">
                    <MapFoldIcon className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 space-y-1">
                    <h3 className="font-serif text-base font-semibold text-ink">
                      {translateText("Replayable map codes")}
                    </h3>
                    <p className="text-xs leading-relaxed text-ink/80 sm:text-sm">
                      {translateText("Every island generates a short 8-character code and direct link. Share it with friends to settle the exact same terrain and numbers again.")}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </section>

          <section
            id="play-anywhere"
            className="landing-section"
            aria-labelledby="landing-anywhere-heading"
          >
            <div className="landing-container space-y-8">
              <div className="max-w-2xl space-y-2">
                <p className="eyebrow">{translateText("Play Anywhere")}</p>
                <h2
                  id="landing-anywhere-heading"
                  className="font-serif text-2xl font-semibold tracking-tight text-ink sm:text-3xl"
                >
                  {translateText("Web, offline PWA, and native mobile ready")}
                </h2>
                <p className="text-sm leading-relaxed text-ink/75 sm:text-base">
                  {translateText("Start immediately in any modern browser, install Catania to your home screen for offline play, or enjoy native mobile enhancements.")}
                </p>
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <article className="panel flex min-w-0 flex-col justify-between gap-4 bg-white/65 p-5">
                  <div className="space-y-3">
                    <span className="landing-icon-badge" aria-hidden="true">
                      <GlobeIcon className="h-5 w-5" />
                    </span>
                    <h3 className="font-serif text-lg font-semibold text-ink">
                      {translateText("Instant Browser Play")}
                    </h3>
                    <p className="text-sm leading-relaxed text-ink/75">
                      {translateText("No accounts, no app store wait, and no downloads required. Open Catania on desktop, tablet, or phone and start rolling dice in seconds.")}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="button-secondary w-full"
                    onClick={onEnterApp}
                  >
                    {translateText("Play Now")}
                  </button>
                </article>

                <article className="panel flex min-w-0 flex-col justify-between gap-4 bg-white/65 p-5">
                  <div className="space-y-3">
                    <span className="landing-icon-badge" aria-hidden="true">
                      <SingleDeviceIcon className="h-5 w-5" />
                    </span>
                    <h3 className="font-serif text-lg font-semibold text-ink">
                      {translateText("Offline PWA Install")}
                    </h3>
                    <p className="text-sm leading-relaxed text-ink/75">
                      {translateText("Install Catania directly from your browser as a standalone app with cached assets that launch even without an internet connection.")}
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
                </article>

                <article className="panel flex min-w-0 flex-col justify-between gap-4 bg-white/65 p-5">
                  <div className="space-y-3">
                    <span className="landing-icon-badge" aria-hidden="true">
                      <VibrateIcon className="h-5 w-5" />
                    </span>
                    <h3 className="font-serif text-lg font-semibold text-ink">
                      {translateText("iOS & Android Mobile App")}
                    </h3>
                    <p className="text-sm leading-relaxed text-ink/75">
                      {translateText("Built for tabletop comfort with native haptic turn alerts, a built-in camera QR scanner for shared tables, and an offline-first bundle.")}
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
                </article>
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
                    {translateText("Start Your First Island")}
                  </h2>
                  <p className="text-sm leading-relaxed text-ink/80 sm:text-base">
                    {translateText("Pick a name, choose a scenario, and place your first settlement in under a minute. Free forever, no account needed.")}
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
                    {translateText("Host Shared Table")}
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
