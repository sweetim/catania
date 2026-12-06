---
name: pr-review-steps
description: Generates UI review mockups, deterministic before-and-after Playwright screenshots across desktop/tablet/mobile and en/ja locales, timing-accurate animated GIFs via Chrome DevTools Protocol screencasting and two-pass FFmpeg palette encoding, and publishes visual assets to an orphan pr-assets git branch for clean GitHub PR comparison tables.
---

# PR Review Steps & Visual Asset Publishing

Use this skill whenever preparing visual UI proposals or reviewing and publishing UI changes in a pull request:
- Multi-option static or animated HTML/SVG design mockups before coding
- Deterministic `Before` vs. `After` PNG screenshots across viewports and locales
- Live interaction or animation GIFs via CDP `Page.startScreencast` + FFmpeg palette encoding
- Publishing screenshots and GIFs to an orphan `refs/heads/pr-assets/<branch>` branch without polluting the code branch

## Helper Scripts

All reusable mechanics live in scripts inside this skill so you do not have to rewrite FFmpeg, CDP screencast, or git plumbing logic:

- [encode-gif.ts](./scripts/encode-gif.ts): Two-pass FFmpeg palette GIF encoder (`encode`, `trim`, `inspect` + keyframe PNG extraction) and importable TypeScript functions (`encodeGifFromFrames`, `trimGif`, `extractGifKeyframes`, `inspectGif`).
- [screencast-recorder.ts](./scripts/screencast-recorder.ts): Playwright helpers (`resolveChromiumExecutablePath`, `startScreencastRecorder`, `captureDeterministicGif`) for real-time CDP `Page.startScreencast` recording and deterministic `window.renderFrame(elapsedMilliseconds)` mockup capture.
- [publish-pr-assets.ts](./scripts/publish-pr-assets.ts): CLI that validates zero images are committed on the code branch, hashes `.png`/`.gif` assets to `refs/heads/pr-assets/<branch>` via git plumbing, optionally pushes with `--push`, and prints raw GitHub URLs + a Markdown `Before` / `After` table.

## Runtime & Workspace Conventions

1. **Bun & Typecheck in Sandboxed Shells:** When `mise` prompts for trust in non-interactive shells, invoke `./node_modules/bun/bin/bun.exe` and `./node_modules/@typescript/native-preview-linux-arm64/lib/tsgo` directly.
2. **Chromium Binary Fallback:** Always launch Chromium via `resolveChromiumExecutablePath()` from [screencast-recorder.ts](./scripts/screencast-recorder.ts) instead of editing `playwright.config.ts`. It checks `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`, Playwright's default browser binary, and falls back cleanly to `/usr/bin/chromium`.
3. **Never Commit Capture Artifacts to the Code Branch:** Store scratch capture scripts, PNGs, GIFs, and PR body files outside the git tree (for example in your conversation scratch directory). Never run bare `git add .` when temporary assets exist in the workspace.
4. **Git Operations Outside Sandbox:** Git index/object writes and pushes (`git checkout`, `git add`, `git commit`, `publish-pr-assets.ts`, `gh pr create`) may need elevated network/filesystem permission (`BypassSandbox: true`).

## Step 1 — Optional Design Mockups (Before Implementing Code)

For visual design proposals with multiple options or animation specs:
- Render self-contained HTML/SVG mockups in headless Chromium (`captureDeterministicGif` from [screencast-recorder.ts](./scripts/screencast-recorder.ts) stepping `window.renderFrame(elapsedMilliseconds)` for smooth fixed-fps loops, or standard `page.screenshot()` for board-scale + close-up pairs).
- Visually inspect the generated PNGs/GIFs before presenting options to the user.

## Step 2 — Deterministic Before & After Screenshots

To eliminate visual noise between `Before` (`origin/master` or PR base) and `After` (feature branch):
- **Isolated Servers & Ports:** Start `Before` (for example from a temporary `git worktree` of the base commit) and `After` on isolated ports matching `PLAYWRIGHT_PORT` / `PLAYWRIGHT_SIGNALING_PORT` conventions (`AGENTS.md`).
- **Fixed LocalStorage Profile & PRNG Seed:** Before navigating, call `context.addInitScript(...)` to:
  1. Seed `localStorage` keys `catania.profiles` and `catania.profile.active` with a fixed player name and UUID so avatars, player badges, and saved preferences match.
  2. Patch `crypto.getRandomValues` with a deterministic PRNG (such as Mulberry32) so randomized board layouts, harbors, tiles, and UI states stay reproducible.
- **Matrix Coverage:** Capture both `en-US` and `ja-JP` across key breakpoints using `fullPage: false`, `reducedMotion: "reduce"`, and `serviceWorkers: "block"`:
  - Desktop (`1440×900`, `en-US` and `ja-JP`)
  - Compact Desktop / Landscape Tablet (`1024×768`)
  - Tablet (`768×1024`)
  - Mobile (`390×844`) and Narrow Mobile (`320×568`)

## Step 3 — Live Interaction & Animation GIFs

Do not rely on Playwright `recordVideo` (Playwright's bundled `ffmpeg` may not be installed) or slow synchronous `page.screenshot()` loops.

1. **Record Real-Time Motion via CDP:**
   Import `resolveChromiumExecutablePath` and `startScreencastRecorder` from [screencast-recorder.ts](./scripts/screencast-recorder.ts). Start recording on the live page (with normal animations enabled, **not** `reducedMotion: "reduce"`), drive the interaction, wait for the visual settling period, and `await recorder.stop()`. It records `Page.startScreencast` JPEGs with `metadata.timestamp` intervals and encodes via [encode-gif.ts](./scripts/encode-gif.ts).
2. **Trim and Re-encode if Needed:**
   ```bash
   ./node_modules/bun/bin/bun.exe run .agents/skills/pr-review-steps/scripts/encode-gif.ts trim \
     --input /path/to/raw.gif \
     --output /path/to/final.gif \
     --start 0.5 --duration 4.0 --fps 15 --max-width 720
   ```
3. **Verify Loop Quality:**
   ```bash
   ./node_modules/bun/bin/bun.exe run .agents/skills/pr-review-steps/scripts/encode-gif.ts inspect \
     --input /path/to/final.gif \
     --extract-keyframes /tmp/gif-keyframes \
     --count 4
   ```
   Open the extracted keyframe PNGs to confirm the motion start, mid-peak animation, readability at target scale, and clean loop cadence.

## Step 4 — Publish Assets to Orphan `pr-assets/<branch>`

Name screenshots consistently (`before-<layout>.png` / `after-<layout>.png`, or `<layout>-before.png` / `<layout>-after.png`) so pairs align automatically in Markdown tables. Then run:

```bash
./node_modules/bun/bin/bun.exe run .agents/skills/pr-review-steps/scripts/publish-pr-assets.ts \
  --dir /path/to/assets-directory \
  --push
```

What this automates:
- Fails fast if on `master`/`main` (unless `--branch <feature-branch>` is explicitly supplied)
- Verifies zero `.png`/`.gif` files exist in `git diff --name-only <base>..HEAD` or the staging index
- Resolves repository author identity (`git config`, falling back to recent `git log`) and GitHub `owner/repository` from `origin`
- Hashes all `.png` and `.gif` files under `--dir` onto an orphan commit on `refs/heads/pr-assets/<branch>` using `git hash-object -w`, `git mktree`, `git commit-tree`, and `git update-ref` without touching the working tree
- Verifies `git ls-tree -r --name-only`, pushes to `origin` when `--push` is set, and prints immutable `raw.githubusercontent.com` URLs plus ready-to-paste `| Layout | Before | After |` Markdown rows

## Step 5 — Open & Verify the Pull Request

1. Write the full PR summary, verification steps, and asset Markdown table to a temporary `.md` file in your scratch directory.
2. Create or update the PR cleanly with a file body (avoid escaped `\n` in inline `--body` strings):
   ```bash
   gh pr create --title "<concise PR title>" --body-file /path/to/pr-body.md
   ```
3. Clean up any temporary scratch worktrees and confirm `git status` on your feature branch is clean before finishing.
