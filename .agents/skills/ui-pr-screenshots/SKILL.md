---
name: ui-pr-screenshots
description: >-
  Capture deterministic before-and-after UI screenshots across desktop, tablet,
  mobile, and localized layouts using Playwright, with optional animated GIFs
  for interaction changes. Publish assets to an orphan Git branch for clean
  GitHub PR comparison tables. Use when asked for before/after UI screenshots,
  animated GIFs in a PR, or responsive layout comparisons.
---

# UI PR Before/After Screenshots and GIFs

Produce identical-state before/after UI screenshots across responsive layouts
and optionally record before/after GIFs for interactions. Embed both in a
GitHub pull request without adding binary `.png` or `.gif` files to the feature
branch or `master`.

## Steps

1. **Capture "before" screenshots before editing code**:
   - Write a temporary script in the scratch directory (not inside the repo)
     that starts the app server (`NODE_ENV=production PORT=<port>`) and drives
     Playwright Chromium (`reducedMotion: "reduce"`, `serviceWorkers: "block"`,
     falling back to `/usr/bin/chromium` if Playwright's browser cache is absent).
   - In `context.addInitScript`, seed `catania.profiles` /
     `catania.profile.active` in `localStorage` to bypass the profile gate and
     override `crypto.getRandomValues` with a fixed-seed PRNG so `generateMapSeed()`
     rebuilds the exact same island in both `"before"` and `"after"` runs.
   - Capture viewport screenshots (`fullPage: false`) across key layouts:
     desktop (`1440×900`, `en-US` and `ja-JP`), laptop (`1024×768`), tablet
     (`768×1024`), mobile (`390×844`), and compact mobile (`320×568`).
   - If GIFs are requested or motion is central to the change, also record the
     interaction before editing. Follow [Recording GIFs](#recording-gifs).

2. **Implement, verify, and capture "after" screenshots**:
   - Create the feature branch, apply changes, and run typecheck, unit tests,
     build, and impacted Playwright specs.
   - Re-run the identical screenshot script with `"after"` and visually inspect
     all captured PNGs before committing.
   - If recording GIFs, repeat the same interaction for `"after"` and inspect
     both animations before publishing.

3. **Commit cleanly with repository author identity**:
   - Check `git config user.email`; if unset, pass `-c user.name=<name> -c user.email=<email>`
     matching `git log -1 --format="%an <%ae>"` to `git commit` and `git commit-tree`
     instead of mutating global git config.

4. **Publish assets to an orphan ref and open the PR**:
   - Write the PNG and GIF blobs into git using plumbing (`git hash-object -w`,
     `git mktree`, `git commit-tree`, `git update-ref refs/heads/pr-assets/<branch> <sha>`)
     so the feature branch contains zero binary image files.
   - Push both `<branch>` and `pr-assets/<branch>` to `origin`.
   - Pass `--body-file` to `gh pr create` with a Markdown `Layout | Before | After`
     table embedding `https://github.com/<owner>/<repo>/blob/pr-assets/<branch>/<file>.png?raw=true`.
     Add a labeled interaction row embedding the corresponding `.gif?raw=true`
     URLs when GIFs are available.

## Recording GIFs

- Record one short clip per affected interaction on a representative viewport,
  not the full screenshot matrix. Use the same seed, viewport, locale, motion
  preference, and scripted actions before and after. Keep reduced motion for
  the PNGs; use `reducedMotion: "no-preference"` in both recording runs if
  demonstrating animation.
- In a separate Playwright context, set `recordVideo: { dir: scratchDirectory,
  size: viewport }`. Keep the `page.video()` handle, close the context to
  finalize the WebM, then save it with `video.saveAs()` in the scratch directory.
- Use a full FFmpeg installation (not Playwright's bundled recorder). For
  example, from the scratch directory:

  ```sh
  ffmpeg -i before-interaction.webm \
    -filter_complex "[0:v]fps=12,scale='min(720,iw)':-1:flags=lanczos,split[frames][paletteSource];[paletteSource]palettegen[palette];[frames][palette]paletteuse" \
    -loop 0 before-interaction.gif
  ```

  Repeat for `after-interaction.webm`. If a GIF is too large, shorten the
  recording or lower the frame rate or width without obscuring the interaction.
  If FFmpeg is unavailable, report the limitation and keep the PNG comparison.

## Validation

- Confirm `git diff --stat master..<branch>` lists only intended changes and
  no `.png` or `.gif` files.
- Confirm `git ls-tree --name-only pr-assets/<branch>` lists all expected before
  and after PNGs and any requested GIFs before creating the PR.
- Play each GIF to confirm it loops and shows the full interaction. Check that
  both GIFs render in the PR after publishing.
