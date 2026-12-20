# Catania

A free, open-source Catan-style tabletop game built with Bun, React 19,
TypeScript, and Tailwind CSS v4. Play offline solo against AI, pass-and-play
on one device, or turn any TV, tablet, or laptop into a shared board with
private phone hands over peer-to-peer WebRTC—with zero accounts, zero paywalls,
and no game backend. All illustrations and assets are local.

![Catania gameplay showing volcano eruption, tornado destruction, and blessed settlements](docs/gameplay.gif)

## What Makes Catania Different

### Living-Room Shared Board + Private Phones (Zero Backend)

- **True tabletop multiplayer:** Host the shared board on a big screen while
  3–4 players scan a QR code (phone camera or in-app scanner; in-app scanning
  needs HTTPS) to hold private hands, hidden victory points, trades, and theft
  notices on their own phones.
- **No accounts, servers, or databases:** Direct encrypted WebRTC data channels
  (PeerJS Cloud signaling + Google STUN) push compact state deltas with
  automatic resync. The host can fill open seats with AI, adjust the victory
  target from **3 to 13 VP**, reset the game, return everyone to the lobby with
  the same island and roster, or reopen the QR code mid-game so a lost or
  disconnected phone can reclaim its seat.
- **Live table awareness:** Shared boards display a live **2–12 dice-roll
  histogram**, turn-by-turn activity pills, award callouts, and private
  robbery, sabotage, and trade receipts that never leak stolen cards publicly.
- **Offline single-device, PWA, and native mobile apps:** Play solo vs. AI or
  pass-and-play without a network, install Catania as an offline progressive web
  app, or build the bundled Expo iOS & Android app ([`mobile/`](mobile/)) with
  native haptics, camera QR scanning, offline personal-hotspot / local Wi-Fi
  multiplayer hosting, and Universal/App Links.

### Dynamic Disasters, Sabotage & Tactical Counterplay

- **Erupting Volcanoes** (*Volcano Islands* & *Custom World*): Volcano hexes
  are off-limits to the robber and tornado. Rolling a volcano's number erupts
  one matching volcano, launching curved lava streams at 1–3 random corners—destroying
  settlements (sparing a player's last building) and connected roads while
  downgrading cities (struck corners yield no gold even if spared or blessed)—while
  surviving corners and any other matching volcanoes on that roll harvest
  **double gold** (`2` per settlement, `4` per city). Uncovering a fog-hidden
  volcano grants **2 gold choices**.
- **Roaming Tornado** (*Custom World*): Spawns on a random resource or gold hex
  and walks one hex on every rolled `7` (avoiding volcanoes, the robber, and the
  pirate, and prioritizing unexplored tiles). It blocks production, building,
  city upgrades, and ship movement on its hex, downgrades cities, and shatters
  settlements, roads, and ships into spiraling debris while sparing a player's
  last building. Under fog, keep it hidden or turn on **Reveal tornado
  location** to track it without exposing the terrain underneath.
- **Expanded Disaster Development Deck:** Disaster scenarios add new tactical
  cards beyond the base 25-card deck:
  - **Blessing** (2 cards): Grants permanent immunity against volcano eruptions
    and tornadoes for the rest of the game (opponent Sabotage still applies),
    wrapping your settlements and cities in luminous crystal sanctuary domes
    with winged-star finials and a gold seat badge.
  - **Calm the storm** (1 card when tornado is enabled): Permanently banishes
    the tornado from the board.
  - **Golden alchemy** (1 card per volcano hex): Permanently transforms any
    revealed volcano into a gold hex while preserving its number token.
- **Comeback & Aggression Awards:** Suffering 3+ disaster losses claims
  **Disaster Survivor (+3 VP)** (spared last settlements and blessed pieces do
  not count). With **Sabotage** enabled in Custom World, pay 1 of each resource
  after rolling to destroy an opponent road, ship, or non-last settlement—or
  downgrade a city—with animated destruction; 3+ sabotages claim **Master
  Saboteur (+2 VP)**.

### 8 Playable Scenarios & Full 42-Hex Custom World Designer

- Choose **Original** (10 VP), **Seafarers** (*Heading for New Shores*, 13 VP),
  **Four Islands** (12 VP), **Fog Islands** (12 VP), **Foggy World** (12 VP),
  **Mystery World** (12 VP), **Volcano Islands** (12 VP), or **Custom World**
  (12 VP). Seafarers scenarios include ships and once-per-turn ship movement,
  the pirate, gold fields, island bonuses, and full-map reveal on victory in fog
  games.
- **Foggy World & Mystery World** hide all 42 tiles under fog with cell-first
  setup, fixed per-cell discoveries, and nine harbors that dynamically appear on
  revealed coastlines (Mystery World also randomizes terrain counts each map).
- **Custom World** gives you steppers for all 9 terrain types (wood, brick, wool,
  grain, ore, gold, volcano, desert, and sea) plus **Fog**, **Sabotage**,
  **Tornado**, and **Reveal tornado location** toggles—producing either one
  connected island or a fully fogged world.
- **Shareable Map Codes & Replayable Profiles:** Every board generates an
  8-character **map code** (and Custom World deep-link URL) to replay the exact
  island later. Local per-device player profiles track lifetime games, wins,
  points, and **Game history** with one-click **Replay map**, displaying the
  winner's totals on the shared board when a game ends.

### Auction Trading, Offline AI & Tabletop Polish

- **Request-first trading:** Beyond classic **Exact offer** and **Bank & ports**
  trades (with live affordability previews), **Request cards** lets you ask for
  what you need and compare competing `You give / You receive` quotes from
  humans and computers side by side.
- **Zero-cloud heuristic AI:** Local computer opponents play every scenario—
  including Seafarers ships, blind fog exploration (never peeking at hidden
  tiles), gold picks, robber/pirate targeting, and active trade requests.
- **6 Local Themes & Bilingual EN/JA:** Switch live between *Illustrated Island*,
  *Mediterranean Ceramic*, *Carved Wooden Tabletop*, *Pixel-Art Kingdom*, *Space
  Frontier*, and *Underwater Colonies*, automatically synced to connected
  phones. Choose **English** or **日本語** independently on every device,
  including rules help, activity logs, and errors.
- **Accessible, Responsive UX:** Optional turn-start and incoming-trade haptics,
  keyboard-accessible board placement, blocked-corner indicators, fill-with-water
  toggle, and viewport-locked layouts from narrow `320px` phones and unfolded
  foldables to desktop screens.
- **Mathematically verified rules & protocol:** Backed by a four-tier formal
  verification suite—`fast-check` property and differential tests, Quint model
  checking with TypeScript trace replay, Z3 SMT proofs, and machine-checked
  Lean 4 proofs ([`formal/DISCOVERED_BUGS.md`](formal/DISCOVERED_BUGS.md)).

## Quick Start

Install dependencies, then start the development server:

```bash
bun install
bun run dev
```

Open the URL printed by Bun (normally `http://localhost:3000`). Use
`PORT=3001 bun run dev` to choose another port.

When running over SSH and opening the app from another computer, restart the
development server with the SSH computer's DNS hostname:

```bash
HOST=your-server-hostname bun run dev
```

Open `http://your-server-hostname:3000` in your browser. `HOST` binds the server
to that hostname's network address and lets Bun accept that hostname without
disabling its development-server host checks. Without `HOST`, the default
listening behavior is unchanged. Only expose the development server on trusted
networks.

Player profiles and game identifiers work on plain-HTTP network addresses even
when `crypto.randomUUID` is unavailable; they use `crypto.getRandomValues` instead.
Camera scanning still requires HTTPS.

## Language

The initial language follows the first supported language in your browser's
preferences: Japanese (`ja`, including `ja-JP`) or English (`en`, including regional
variants). If neither is listed, the interface uses English.

Use **Game > Language** to choose **English / 日本語** wherever the Game menu is
available. Other screens keep the selector in the header. Close any open dialog
to access these controls.
A manual choice is saved under `catania.language` in `localStorage` and overrides
browser preferences on later visits. Invalid saved values are ignored. When storage
is blocked, switching still works for the current visit and the next visit uses the
browser locale again. Automatic detection does not save an override.

Language is independent of the game: switching preserves the board, current turn,
private hand, and multiplayer connection. Each multiplayer device chooses its own
language, including for activity and errors. Player-entered names are not translated.
New computer names use the language selected when they are added; existing names
stay unchanged when switching languages.
Documentation uses the English control names.

## Build And Deploy

`bun run build` produces a static browser bundle in `dist/`, including the
`public/` progressive-web-app files (manifest, service worker, and icons).
`bun run start` runs a production-mode source server through Bun; it does not
serve `dist/`. To preview a build locally, run
`PORT=4180 bun run scripts/serve-dist.ts` after building.

For Vercel, import the repository. [`vercel.json`](vercel.json) configures the
build command and output directory; no application backend or secrets are needed.
For multiplayer, open the deployed HTTPS URL before generating invitations.
See the [multiplayer guide](docs/multiplayer.md) for setup and network requirements.

## Mobile Apps (iOS & Android via EAS)

The [`mobile/`](mobile/) directory contains an Expo app (`co.timx.catania`) that
embeds an offline bundle of the Catania web app inside a native WebView with native
haptics (`expo-haptics`), native camera QR scanning (`expo-camera`), an embedded
local HTTP/WebSocket server and client (`mobile/modules/catania-local-server/`) for
offline personal-hotspot or local Wi-Fi multiplayer without internet, and deep
linking (`catania://` and `https://catania.timx.co/`). The website build and
deployment are unchanged.

To refresh the embedded offline bundle from `src/` and start an EAS cloud build:

```bash
bun run mobile:bundle
cd mobile
eas build --platform ios --profile production
eas submit --platform ios --latest
eas build --platform android --profile production
eas submit --platform android --latest
```

Convenience scripts are also available from the repository root:
`bun run mobile:build:ios`, `bun run mobile:build:ios:simulator`,
`bun run mobile:submit:ios`, `bun run mobile:build:android`,
`bun run mobile:submit:android`, and `bun run mobile:submit:all`. Run
`bun run scripts/generate-icons.ts` to regenerate both PWA and mobile app icons
(`mobile/assets/`). Static App Store policy pages live at
[`public/privacy.html`](public/privacy.html) and
[`public/support.html`](public/support.html), and Universal Links / Android App
Links domain verification files live at
[`public/.well-known/apple-app-site-association`](public/.well-known/apple-app-site-association)
and [`public/.well-known/assetlinks.json`](public/.well-known/assetlinks.json).

Automated mobile builds and store submissions are configured in
[`.github/workflows/mobile-release.yml`](.github/workflows/mobile-release.yml).
Releases are started manually from **Actions → Mobile Release → Run workflow**,
choosing a version `bump` (`patch`, `minor`, or `major`) and a `platform`
(`all`, `ios`, or `android`). The workflow runs on the self-hosted runner
(`[self-hosted, linux, catania]`), rebuilds `mobile/generated/webBundle.ts` with
`bun run mobile:bundle`, bumps the version in `package.json`,
`mobile/package.json`, and `expo.version` in `mobile/app.json`, commits
`release: vX.Y.Z`, pushes the commit and a `vX.Y.Z` tag to the selected branch,
and then runs
`eas build --profile production --auto-submit-with-profile=production --non-interactive`.
The workflow requires the `EXPO_TOKEN` GitHub Actions secret (it fails if unset
rather than falling back to a local `~/.expo` login), permission for
`GITHUB_TOKEN` to push to the release branch, and non-interactive App Store
Connect API key and Google Play Service Account credentials configured in EAS.
`mobile/eas.json` (`appVersionSource: "remote"` and `autoIncrement: true`)
automatically increments iOS `buildNumber` and Android `versionCode`, and
submits Android production builds directly to Google Play's closed testing
(`alpha`) track with `releaseStatus: "completed"`.

## Verify

```bash
bun run test
bun run test:formal
bun run verify:smt
bun run verify:quint
bun run verify:lean
bun run typecheck
bun run build
bun run test:browser
bun run test:browser:pwa
```

Browser tests require Chromium: `bunx playwright install chromium`.
See the [testing guide](docs/testing.md) for test ports, formal verification tiers,
and manual checks.

## Limitations

- Games live in memory. Refreshing or closing the single-device game or multiplayer
  host loses the game; there is no saved-game recovery.
- Seafarers supports Heading for New Shores, Four Islands, Fog Islands, the fog
  worlds, Volcano Islands, and Custom World. Each uses the same randomized 42-hex
  scenario layout
  for three- and four-player tables. Custom World fills that frame with the terrain
  counts you configure (42 tiles total, at least 8 land), either as one visible
  connected island or fully hidden under fog. Other scenarios are not included.
- Browser/PWA multiplayer targets devices on the same local network, including
  Ethernet and Wi-Fi together. It uses PeerJS Cloud signaling and Google STUN
  address discovery, requires internet access, and has no relay fallback. The
  native iOS and Android apps add an embedded local HTTP/WebSocket server for
  offline personal-hotspot and local Wi-Fi rooms (requiring a fresh native EAS
  build; browser guests without the app can join by opening the host's
  `http://<lan-ip>:<port>/` link on the same hotspot or Wi-Fi).
- Single-device handoff hides cards on screen, but the shared browser holds all hands.

## Documentation

- [Gameplay guide](docs/gameplay.md): setup, controls, trading, cards, themes, and AI.
- [Multiplayer guide](docs/multiplayer.md): hosting, joining, privacy, and reconnection.
- [Testing guide](docs/testing.md): automated checks and manual verification.
- [Architecture](docs/architecture.md): implementation and historical design proposals.
- [Requirements](docs/requirements.md): current scope and original product plans.
