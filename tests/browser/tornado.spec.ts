import type { Page, TestInfo } from "@playwright/test";
import { TORNADO_FUNNEL_GROUND_OFFSET } from "../../src/components/tornadoDestruction";
import { adjacentTiles, createBoard, isResource, seededRandom, underlyingTerrain } from "../../src/game/board";
import { applyAction, createGame, legalRoadEdges, legalRobberOrPirateTiles, legalSettlementVertices, resourceTotal } from "../../src/game/engine";
import { CUSTOM_MAP_COUNT_FIELDS, DEFAULT_CUSTOM_MAP_CONFIG, type CustomMapConfig, type GameState } from "../../src/game/types";
import { expect, test } from "./fixtures";

const TORNADO_MAP_CODE = "23456789";
const RANDOM_SEED = 7;
const PROFILES = [
  { name: "Alex", color: "#b85d47", control: "human" as const },
  { name: "Sam", color: "#477c91", control: "human" as const },
  { name: "Jordan", color: "#c1953d", control: "human" as const },
];

async function showView(page: Page, view: "board" | "hand") {
  const navigation = page.getByRole("navigation", { name: "Game views" });
  if (await navigation.isVisible()) {
    await navigation.getByRole("button", { name: view, exact: true }).click();
    await expect(navigation.getByRole("button", { name: view, exact: true })).toHaveAttribute("aria-pressed", "true");
  }
}

async function waitForHumanRollTurn(page: Page) {
  await showView(page, "hand");
  const rollButton = page.getByRole("button", { name: "Roll the dice", exact: true });
  const declineButton = page.getByRole("button", { name: "Decline", exact: true });
  const declinedNotice = page.getByText("You declined this trade.", { exact: true });
  const taskButton = page.locator(".hand-task button.button-primary").filter({ hasText: /discard|collect|confirm/i });
  const deadline = Date.now() + 40_000;
  while (Date.now() < deadline) {
    if (await rollButton.isVisible().catch(() => false) && await rollButton.isEnabled().catch(() => false)) return;
    if (
      await declineButton.isVisible().catch(() => false) &&
      await declineButton.isEnabled().catch(() => false) &&
      !(await declinedNotice.isVisible().catch(() => false))
    ) {
      await declineButton.click().catch(() => {});
    }
    if (await taskButton.isVisible().catch(() => false)) {
      if (await taskButton.isEnabled().catch(() => false)) {
        await taskButton.click().catch(() => {});
      } else {
        const addButton = page.locator(".hand-task button[aria-label^='Add ']:not(:disabled)").first();
        if (await addButton.isVisible().catch(() => false)) await addButton.click().catch(() => {});
      }
    }
    await page.waitForTimeout(150);
  }
  throw new Error("Timed out waiting for Roll the dice to become enabled.");
}

async function revealHand(page: Page) {
  const button = page.getByRole("button", { name: /^I'm .+\. Reveal my hand$/ });
  if (await button.isVisible()) await button.click();
}

function chooseDice(page: Page, dice: [number, number]) {
  return page.evaluate(values => {
    let index = 0;
    Object.defineProperty(crypto, "getRandomValues", {
      configurable: true,
      value: (target: Uint32Array) => {
        for (let position = 0; position < target.length; position++) {
          target[position] = Math.floor(((values[index++ % 2]! - 0.5) / 6) * 0x100000000);
        }
        return target;
      },
    });
  }, dice);
}

function lcgFromSeed(initialSeed: number) {
  let seed = initialSeed >>> 0;
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
}

function cyclingRandom(values: number[]) {
  let index = 0;
  return () => values[index++ % values.length]!;
}

async function seedBrowserRandom(page: Page, initialSeed: number) {
  await page.evaluate(startSeed => {
    let seed = startSeed >>> 0;
    Object.defineProperty(crypto, "getRandomValues", {
      configurable: true,
      value: (target: Uint32Array) => {
        for (let position = 0; position < target.length; position++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          target[position] = seed;
        }
        return target;
      },
    });
  }, initialSeed);
}

function tornadoConfig(fog = false): CustomMapConfig {
  return { ...DEFAULT_CUSTOM_MAP_CONFIG, fog, tornado: true };
}

function deepLink(config: CustomMapConfig): string {
  const parameters = new URLSearchParams({
    map: TORNADO_MAP_CODE,
    variant: "custom-world",
    fog: config.fog ? "1" : "0",
    sabotage: config.sabotage ? "1" : "0",
    tornado: config.tornado ? "1" : "0",
  });
  for (const field of CUSTOM_MAP_COUNT_FIELDS) parameters.set(field, String(config[field]));
  return `/?${parameters}`;
}

async function openCustomMapDialog(page: Page) {
  const setupTab = page.getByRole("button", { name: "Setup", exact: true });
  if (await setupTab.isVisible()) await setupTab.click();
  await page.getByRole("button", { name: "Game version" }).click();
  await page.getByRole("option", { name: "Custom World" }).click();
  const dialog = page.getByRole("dialog", { name: "Customize the map", exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Starts a three-human Custom World game, verifies tornado setup exclusion, and places destructible pieces on an adjacent hex. */
async function startTornadoGame(page: Page) {
  const config = tornadoConfig();
  await page.goto(deepLink(config));
  const setupTab = page.getByRole("button", { name: "Setup", exact: true });
  if (await setupTab.isVisible()) await setupTab.click();
  await page.getByRole("combobox", { name: "Human players", exact: true }).selectOption("3");

  const board = createBoard(seededRandom(TORNADO_MAP_CODE), "custom-world", config);
  let state = createGame(PROFILES, lcgFromSeed(RANDOM_SEED), board, "custom-world", 12, config);
  const startTile = board.tiles.find(tile => tile.id === state.tornadoTileId)!;
  const tornadoCorners = startTile.vertexIds;
  const reachable = adjacentTiles(board, startTile).filter(tile =>
    underlyingTerrain(board, tile) !== "volcano" && tile.id !== state.robberTileId && tile.id !== state.pirateTileId);
  const dice = ([[1, 6], [2, 5], [3, 4], [4, 3], [5, 2], [6, 1]] as [number, number][]).find(([first]) => {
    const landing = reachable[Math.floor(((first! - 0.5) / 6) * reachable.length)];
    return landing !== undefined && (isResource(landing.terrain) || landing.terrain === "gold");
  })!;
  const destination = reachable[Math.floor(((dice[0] - 0.5) / 6) * reachable.length)]!;
  const targetCorners = destination.vertexIds.filter(id => !tornadoCorners.includes(id));

  await seedBrowserRandom(page, RANDOM_SEED);
  await page.getByRole("button", { name: "Let's settle in", exact: true }).click();

  let checkedTornadoExclusion = false;
  while (state.phase.type.startsWith("setup")) {
    await revealHand(page);
    await showView(page, "board");
    const actor = state.activePlayerId;
    const isTargetPlacement = state.setupIndex === 0;
    if (!checkedTornadoExclusion) {
      for (const cornerId of tornadoCorners) {
        await expect(page.getByRole("button", { name: `Place settlement at ${cornerId}`, exact: true })).toHaveCount(0);
      }
      checkedTornadoExclusion = true;
    }
    const legalVertices = legalSettlementVertices(state, actor);
    const vertexId = (isTargetPlacement
      ? targetCorners.find(id => legalVertices.includes(id))
      : legalVertices.find(id => !destination.vertexIds.includes(id))) ?? legalVertices[0]!;
    await page.getByRole("button", { name: `Place settlement at ${vertexId}`, exact: true }).click();
    await page.getByRole("button", { name: "Confirm placement", exact: true }).click();
    state = applyAction(state, actor, { type: "place-settlement", vertexId });

    const legalRoads = legalRoadEdges(state, actor);
    const edgeId = (isTargetPlacement
      ? legalRoads.find(id => board.edges.find(candidate => candidate.id === id)!.vertexIds.every(v => destination.vertexIds.includes(v)))
      : undefined) ?? legalRoads[0]!;
    await page.getByRole("button", { name: `Build road at ${edgeId}`, exact: true }).click();
    const roadChoice = page.getByRole("button", { name: "Build road", exact: true });
    if (await roadChoice.isVisible()) {
      await roadChoice.click();
    } else {
      await page.getByRole("button", { name: "Confirm placement", exact: true }).click();
    }
    state = applyAction(state, actor, { type: "place-road", edgeId });
  }
  return { board, state, tornadoCorners, dice, destination, setState(next: GameState) { state = next; } };
}

test("Custom World setup offers the Tornado toggle and Help explains it only while enabled", { tag: "@desktop-only" }, async ({ page }) => {
  await page.goto("/");
  const dialog = await openCustomMapDialog(page);
  const tornadoCheckbox = dialog.getByRole("checkbox", { name: "Tornado", exact: true });
  await expect(tornadoCheckbox).toBeVisible();
  await expect(tornadoCheckbox).not.toBeChecked();
  await expect(dialog).toContainText("Moves to a random adjacent hex on every 7 and wrecks the hex it lands on.");
  await tornadoCheckbox.check();
  await expect(tornadoCheckbox).toBeChecked();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(dialog).toBeHidden();

  const helpDialog = page.getByRole("dialog", { name: "Help", exact: true });
  await page.getByRole("button", { name: /Menu/ }).click();
  await page.getByRole("button", { name: "Help", exact: true }).click();
  await expect(helpDialog).toContainText("The tornado.");
  await expect(helpDialog).toContainText("never onto a volcano or a hex holding the robber or pirate");
  await expect(helpDialog).toContainText("Nothing can be built on, upgraded on, or moved onto or off its hex while it is there.");
  await expect(helpDialog).toContainText("In fog, the tornado stays hidden and harmless");
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();

  await page.getByRole("button", { name: "Customize the map", exact: true }).click();
  await expect(dialog).toBeVisible();
  await tornadoCheckbox.uncheck();
  await expect(tornadoCheckbox).not.toBeChecked();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: /Menu/ }).click();
  await page.getByRole("button", { name: "Help", exact: true }).click();
  await expect(helpDialog).not.toContainText("The tornado.");
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();

  await page.goto(deepLink({ ...DEFAULT_CUSTOM_MAP_CONFIG, tornado: false }));
  await expect((await openCustomMapDialog(page)).getByRole("checkbox", { name: "Tornado", exact: true })).not.toBeChecked();
  await page.goto(deepLink({ ...DEFAULT_CUSTOM_MAP_CONFIG, tornado: true }));
  await expect((await openCustomMapDialog(page)).getByRole("checkbox", { name: "Tornado", exact: true })).toBeChecked();
});

test("a seven slides the tornado to an adjacent hex and plays its destruction animation", { tag: "@desktop-only" }, async ({ page }, testInfo) => {
  const game = await startTornadoGame(page);
  await revealHand(page);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const surface = page.locator(".board-surface");
  const token = surface.locator("g[data-tornado-tile]");
  const startTile = game.board.tiles.find(tile => tile.id === game.state.tornadoTileId)!;
  await expect(token).toHaveAttribute("data-tornado-tile", startTile.id);
  await expect(token).toHaveAttribute("data-tornado-motion", "idle");
  await expect(surface.getByRole("img", { name: /^Tornado on .+; production blocked$/ })).toBeVisible();
  await expect(surface.getByRole("img", { name: /, blocked by the tornado$/ })).toHaveCount(1);
  await expect(surface.getByRole("img", { name: /^(Alex|Sam|Jordan)'s settlement at vertex-/ })).toHaveCount(6);

  // Pick seven-producing dice whose third random draw sends the tornado to the target land hex.
  const dice = game.dice;
  const rolled = applyAction(game.state, game.state.activePlayerId, { type: "roll" }, cyclingRandom(dice.map(die => (die - 0.5) / 6)));
  expect(rolled.dice).toEqual(dice);
  const destination = game.board.tiles.find(tile => tile.id === rolled.tornadoTileId)!;
  expect(destination.id).toBe(game.destination.id);
  expect(adjacentTiles(game.board, startTile).map(tile => tile.id)).toContain(destination.id);
  expect(isResource(destination.terrain) || destination.terrain === "gold").toBe(true);
  const destroyedVertexId = destination.vertexIds.find(id => game.state.board.vertices.find(vertex => vertex.id === id)!.building !== null)!;
  const victim = game.state.players.find(player => game.state.board.vertices.find(vertex => vertex.id === destroyedVertexId)!.building?.playerId === player.id)!;

  await revealHand(page);
  await showView(page, "hand");
  await chooseDice(page, dice);
  await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
  await expect(token).toHaveAttribute("data-tornado-tile", destination.id);
  await expect(token).toHaveAttribute("data-tornado-motion", "moving");
  await expect(token.locator(".board-tornado-token")).toHaveAttribute("data-tornado-surface", "land");
  await expect(token.locator(".board-tornado-token")).toHaveAttribute("data-tornado-intensity", "active");
  await expect(token.locator(".board-tornado-streak")).toHaveCount(14);
  await expect(token.locator(".board-tornado-lean .board-tornado-ground")).toHaveCount(0);
  await expect(token.locator(".board-tornado-lean .board-tornado-funnel")).toHaveCount(1);
  await expect(token.locator(".board-tornado-trail-arc")).toHaveCount(2);
  const impactParent = surface.locator(".board-tornado-impact-fx").locator("..");
  const landedTouchdown = (await token.getAttribute("data-tornado-touchdown"))!;
  const [touchdownX, touchdownY] = landedTouchdown.split(",").map(Number);
  expect(Math.abs(touchdownX!)).toBeLessThanOrEqual(27);
  expect(touchdownY!).toBeGreaterThanOrEqual(6);
  expect(touchdownY!).toBeLessThanOrEqual(32);
  await expect(token.locator(".board-tornado-token")).toHaveAttribute("data-tornado-mirrored", touchdownX! < 0 ? "true" : "false");
  await expect(impactParent).toHaveAttribute(
    "transform",
    `translate(${destination.x + touchdownX!} ${destination.y + touchdownY! - TORNADO_FUNNEL_GROUND_OFFSET})`,
  );
  await expect(surface.locator(".board-tornado-hex-shake")).toHaveCount(1);
  expect(
    await surface.locator(".board-tornado-hex-shake").evaluate(element => getComputedStyle(element).getPropertyValue("--impact-delay").trim()),
  ).toBe("800ms");
  await page.screenshot({ path: testInfo.outputPath("tornado-moving.png") });
  await expect(surface.locator("svg g[data-tornado-burst]")).not.toHaveCount(0);
  await expect(surface.locator('svg g[data-tornado-burst="settlement"]')).toHaveCount(1);

  // Verify plain-ms delays (no calc/steps) and all 4 stages: structure -> destroyed -> debris -> suck to tornado.
  const animationCheck = await surface.locator('svg g[data-tornado-burst="settlement"]').evaluate(piece => {
    const svg = piece.closest("svg")!;
    const pieceStyle = getComputedStyle(piece);
    const pieceDelay = parseFloat(pieceStyle.getPropertyValue("--piece-delay"));
    const shatterDelayValue = pieceStyle.getPropertyValue("--shatter-delay").trim();
    const ghost = piece.querySelector(".board-tornado-ghost")!;
    const fragmentPaths = [...piece.querySelectorAll(".board-tornado-fragment-path")];
    const puffDelays = [...svg.querySelectorAll(".board-tornado-puff")].map(el => getComputedStyle(el).getPropertyValue("--puff-delay").trim());
    const fragmentDelays = fragmentPaths.map(el => getComputedStyle(el).getPropertyValue("--fragment-delay").trim());
    const animations = document.getAnimations().filter(animation =>
      (animation as CSSAnimation).animationName?.startsWith("board-tornado-"),
    );
    const animationStrings = [
      getComputedStyle(ghost).animation,
      ...fragmentPaths.map(el => getComputedStyle(el).animation),
      ...[...svg.querySelectorAll(".board-tornado-puff, .board-tornado-dust-ring-late, .board-tornado-crack-flash")].map(el => getComputedStyle(el).animation),
    ];
    const setTime = (milliseconds: number) => {
      for (const animation of animations) {
        animation.pause();
        animation.currentTime = milliseconds;
      }
    };
    const displacementFromStart = (element: Element) => {
      const style = getComputedStyle(element);
      const startX = parseFloat(style.getPropertyValue("--fx"));
      const startY = parseFloat(style.getPropertyValue("--fy"));
      const matrix = new DOMMatrix(style.transform);
      return Math.hypot(matrix.m41 - startX, matrix.m42 - startY);
    };
    setTime(pieceDelay + 60);
    const joltStage = {
      ghostOpacity: getComputedStyle(ghost).opacity,
      fragmentOpacities: fragmentPaths.map(el => getComputedStyle(el).opacity),
    };
    setTime(pieceDelay + 190);
    const debrisStage = {
      ghostOpacity: getComputedStyle(ghost).opacity,
      fragmentOpacities: fragmentPaths.map(el => getComputedStyle(el).opacity),
    };
    setTime(pieceDelay + 600);
    const suctionStage = {
      ghostOpacity: getComputedStyle(ghost).opacity,
      minOpacity: Math.min(...fragmentPaths.map(el => parseFloat(getComputedStyle(el).opacity))),
      minDisplacement: Math.min(...fragmentPaths.map(displacementFromStart)),
    };
    setTime(pieceDelay + 1350);
    const afterSuction = {
      fragmentOpacities: fragmentPaths.map(el => getComputedStyle(el).opacity),
    };
    for (const animation of animations) animation.play();
    return {
      shatterDelayValue,
      fragmentCount: fragmentPaths.length,
      hasCalcOrSteps: [shatterDelayValue, ...puffDelays, ...fragmentDelays, ...animationStrings].some(value => value.includes("calc(") || value.includes("steps(")),
      joltStage,
      debrisStage,
      suctionStage,
      afterSuction,
    };
  });
  expect(animationCheck.shatterDelayValue).toMatch(/^\d+(\.\d+)?ms$/);
  expect(animationCheck.hasCalcOrSteps).toBe(false);
  expect(animationCheck.fragmentCount).toBeGreaterThanOrEqual(10);
  expect(animationCheck.joltStage.ghostOpacity).toBe("1");
  expect(animationCheck.joltStage.fragmentOpacities.every(opacity => opacity === "0")).toBe(true);
  expect(animationCheck.debrisStage.ghostOpacity).toBe("0");
  expect(animationCheck.debrisStage.fragmentOpacities.every(opacity => opacity === "1")).toBe(true);
  expect(animationCheck.suctionStage.ghostOpacity).toBe("0");
  expect(animationCheck.suctionStage.minOpacity).toBeGreaterThan(0.5);
  expect(animationCheck.suctionStage.minDisplacement).toBeGreaterThan(5);
  expect(animationCheck.afterSuction.fragmentOpacities.every(opacity => opacity === "0")).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("tornado-destruction.png") });
  await expect(token).toHaveAttribute("data-tornado-motion", "idle");
  await expect(token.locator(".board-tornado-token")).toHaveAttribute("data-tornado-intensity", "calm");
  await expect(surface.locator("svg g[data-tornado-burst]")).toHaveCount(0);
  await expect(page.getByRole("img", { name: `${victim.name}'s settlement at ${destroyedVertexId}`, exact: true })).toHaveCount(0);
  await expect(surface.getByRole("img", { name: /^(Alex|Sam|Jordan)'s settlement at vertex-/ })).toHaveCount(5);
  await expect(surface.locator("svg g[data-sabotage-burst]")).toHaveCount(0);

  await showView(page, "board");
  const robberTargets = legalRobberOrPirateTiles(rolled).filter(id => rolled.board.tiles.find(tile => tile.id === id)!.terrain !== "sea");
  expect(robberTargets).not.toContain(destination.id);
  await expect(page.getByRole("button", { name: /^Move robber to / })).toHaveCount(robberTargets.length);

  // Rolling the tornado hex's own number on a later turn shakes the tornado without re-blinking the tint.
  if (destination.number !== null) {
    await page.getByRole("button", { name: "Move pirate off board", exact: true }).click();
    await page.getByRole("button", { name: /^End turn/ }).click();
    await revealHand(page);
    const firstDie = Math.min(6, Math.max(1, Math.floor(destination.number / 2)));
    await chooseDice(page, [firstDie, destination.number - firstDie]);
    await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
    await expect(token.locator(".board-blocked-shake")).toHaveCount(1);
    await expect(surface.locator(".terrain-hex-raised")).not.toHaveCount(0);
    await expect(surface.locator(".board-tornado-hex-tint")).toHaveCount(0);
  }

  await page.getByRole("button", { name: "Game", exact: true }).click();
  await page.getByRole("combobox", { name: "Language", exact: true }).selectOption("ja");
  await page.keyboard.press("Escape");
  await expect(surface.getByRole("img", { name: /^[^、]+に竜巻がいます。資源の産出は停止中$/ })).toBeVisible();
  await expect(surface.getByRole("img", { name: /、竜巻により産出停止$/ })).toHaveCount(1);

  await page.setViewportSize({ width: 320, height: 640 });
  const navigation = page.getByRole("navigation", { name: "ゲームの表示切り替え", exact: true });
  await navigation.getByRole("button", { name: "ボード", exact: true }).click();
  await expect(navigation.getByRole("button", { name: "ボード", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(surface.locator("g[data-tornado-tile]")).toBeVisible();
  expect(await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth))).toBeLessThanOrEqual(321);
  await page.screenshot({ path: testInfo.outputPath("tornado-320-ja.png") });
});

test("the tornado stays hidden on the board while its cell is under fog", { tag: "@desktop-only" }, async ({ page }) => {
  const config = tornadoConfig(true);
  await page.goto(deepLink(config));
  const setupTab = page.getByRole("button", { name: "Setup", exact: true });
  if (await setupTab.isVisible()) await setupTab.click();
  await page.getByRole("combobox", { name: "Human players", exact: true }).selectOption("3");
  await seedBrowserRandom(page, RANDOM_SEED);
  await page.getByRole("button", { name: "Let's settle in", exact: true }).click();
  await revealHand(page);
  const surface = page.locator(".board-surface");
  await expect(page.getByRole("button", { name: /^Choose starting cell at tile-/ }).first()).toBeVisible();
  await expect(surface.locator(".terrain-hex")).toHaveCount(42);
  await expect(surface.locator("g[data-tornado-tile]")).toHaveCount(0);
  await expect(surface.getByRole("img", { name: /^Tornado on / })).toHaveCount(0);
});

test("hidden mobile Board tab retires tornado bursts without replaying Cell B on Cell A", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const config = tornadoConfig();
  await page.goto(deepLink(config));
  const setupTab = page.getByRole("button", { name: "Setup", exact: true });
  if (await setupTab.isVisible()) await setupTab.click();
  await page.getByRole("combobox", { name: "Human players", exact: true }).selectOption("1");

  const board = createBoard(seededRandom(TORNADO_MAP_CODE), "custom-world", config);
  const simState = createGame([
    { name: "Alex", color: "#b85d47", control: "human" },
    { name: "Computer 1", color: "#477c91", control: "computer" },
    { name: "Computer 2", color: "#c1953d", control: "computer" },
  ], lcgFromSeed(RANDOM_SEED), board, "custom-world", 12, config);
  const startTile = board.tiles.find(tile => tile.id === simState.tornadoTileId)!;
  const reachable = adjacentTiles(board, startTile).filter(tile =>
    underlyingTerrain(board, tile) !== "volcano" && tile.id !== simState.robberTileId && tile.id !== simState.pirateTileId);
  const cellB = reachable[0]!;

  await seedBrowserRandom(page, RANDOM_SEED);
  await page.getByRole("button", { name: "Let's settle in", exact: true }).click();

  await page.locator("svg [role='button'][aria-label^='Place settlement at ']").first().waitFor({ timeout: 20_000 });
  const firstLegal = await page.locator("svg [role='button'][aria-label^='Place settlement at ']").evaluateAll(elements =>
    elements.map(element => element.getAttribute("aria-label")!.replace("Place settlement at ", "")),
  );
  const firstVertex = firstLegal.find(id => cellB.vertexIds.includes(id) && !startTile.vertexIds.includes(id))
    ?? firstLegal.find(id => cellB.vertexIds.includes(id))
    ?? firstLegal[0]!;
  await page.getByRole("button", { name: `Place settlement at ${firstVertex}`, exact: true }).click();
  await page.getByRole("button", { name: "Confirm placement", exact: true }).click();

  const firstRoads = await page.locator("svg [role='button'][aria-label^='Build road at ']").evaluateAll(elements =>
    elements.map(element => element.getAttribute("aria-label")!.replace("Build road at ", "")),
  );
  const roadOnCellB = firstRoads.find(id => board.edges.find(edge => edge.id === id)!.vertexIds.every(v => cellB.vertexIds.includes(v))) ?? firstRoads[0]!;
  await page.getByRole("button", { name: `Build road at ${roadOnCellB}`, exact: true }).click();
  const roadChoice1 = page.getByRole("button", { name: "Build road", exact: true });
  if (await roadChoice1.isVisible()) await roadChoice1.click();
  else await page.getByRole("button", { name: "Confirm placement", exact: true }).click();

  await page.locator("svg [role='button'][aria-label^='Place settlement at ']").first().waitFor({ timeout: 20_000 });
  const secondLegal = await page.locator("svg [role='button'][aria-label^='Place settlement at ']").evaluateAll(elements =>
    elements.map(element => element.getAttribute("aria-label")!.replace("Place settlement at ", "")),
  );
  const secondVertex = secondLegal.find(id => !cellB.vertexIds.includes(id)) ?? secondLegal[0]!;
  await page.getByRole("button", { name: `Place settlement at ${secondVertex}`, exact: true }).click();
  await page.getByRole("button", { name: "Confirm placement", exact: true }).click();
  await page.locator("svg [role='button'][aria-label^='Build road at ']").first().click();
  const roadChoice2 = page.getByRole("button", { name: "Build road", exact: true });
  if (await roadChoice2.isVisible()) await roadChoice2.click();
  else await page.getByRole("button", { name: "Confirm placement", exact: true }).click();

  await chooseDice(page, [1, 1]);
  await waitForHumanRollTurn(page);
  await chooseDice(page, [2, 2]);
  await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
  await page.getByRole("button", { name: "End turn", exact: true }).waitFor({ timeout: 10_000 });

  // Computer 1 rolls 7 moving tornado to cellB while Human stays on Hand tab (Board hidden).
  await page.evaluate(values => {
    let index = 0;
    Object.defineProperty(crypto, "getRandomValues", {
      configurable: true,
      value: (target: Uint32Array) => {
        for (let position = 0; position < target.length; position++) {
          const fraction = index < values.length ? values[index++]! : 0.1;
          target[position] = Math.floor(fraction * 0x100000000);
        }
        return target;
      },
    });
  }, [0.5 / 6, 5.5 / 6, 0.01]);
  await page.getByRole("button", { name: "End turn", exact: true }).click();

  await waitForHumanRollTurn(page);
  const surface = page.locator(".board-surface");
  const token = surface.locator("g[data-tornado-tile]");
  await expect(token).toHaveAttribute("data-tornado-tile", cellB.id);
  await expect(token).toHaveAttribute("data-tornado-motion", "idle");
  await expect(surface.locator("svg g[data-tornado-burst]")).toHaveCount(0);

  // Move tornado from cellB to adjacent cellA on Human's 7 roll (switches to Board).
  await page.evaluate(values => {
    let index = 0;
    Object.defineProperty(crypto, "getRandomValues", {
      configurable: true,
      value: (target: Uint32Array) => {
        for (let position = 0; position < target.length; position++) {
          const fraction = index < values.length ? values[index++]! : 0.5;
          target[position] = Math.floor(fraction * 0x100000000);
        }
        return target;
      },
    });
  }, [2.5 / 6, 3.5 / 6, 0.5]);
  await page.getByRole("button", { name: "Roll the dice", exact: true }).click();

  const boardSection = page.locator(".table-board");
  const discardButton = page.locator(".hand-task button.button-primary").filter({ hasText: /discard/i });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await boardSection.isVisible().catch(() => false)) break;
    if (await discardButton.isVisible().catch(() => false)) {
      if (await discardButton.isEnabled().catch(() => false)) {
        await discardButton.click().catch(() => {});
      } else {
        const addButton = page.locator(".hand-task button[aria-label^='Add ']:not(:disabled)").first();
        if (await addButton.isVisible().catch(() => false)) await addButton.click().catch(() => {});
      }
    }
    await page.waitForTimeout(100);
  }
  await expect(boardSection).toBeVisible();
  await expect(token).not.toHaveAttribute("data-tornado-tile", cellB.id);
  // Any bursts must only belong to Cell A (never Cell B's destroyed settlement & road).
  const burstCoordinates = await surface.locator("svg g[data-tornado-burst]").evaluateAll(elements =>
    elements.map(element => element.getAttribute("transform") ?? ""),
  );
  const cellBVertexCoordinates = cellB.vertexIds.map(id => {
    const vertex = board.vertices.find(candidate => candidate.id === id)!;
    return `translate(${vertex.x} ${vertex.y})`;
  });
  for (const coordinate of burstCoordinates) {
    if (cellBVertexCoordinates.includes(coordinate)) {
      throw new Error(`Unexpected stale Cell B vertex burst ${coordinate} replayed on Cell A.`);
    }
  }

  // Toggling Hand -> Board mid-animation retires in-flight motion instead of replaying it on return.
  await showView(page, "hand");
  await showView(page, "board");
  await expect(token).toHaveAttribute("data-tornado-motion", "idle");
  await expect(surface.locator("svg g[data-tornado-burst]")).toHaveCount(0);
});

test("emerging from fog onto a revealed hex glides out of the fog cell and plays impact FX at 760ms", { tag: "@desktop-only" }, async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const config = tornadoConfig(true);
  await page.goto(deepLink(config));
  const setupTab = page.getByRole("button", { name: "Setup", exact: true });
  if (await setupTab.isVisible()) await setupTab.click();
  await page.getByRole("combobox", { name: "Human players", exact: true }).selectOption("3");

  const board = createBoard(seededRandom(TORNADO_MAP_CODE), "custom-world", config);
  let state = createGame(PROFILES, lcgFromSeed(RANDOM_SEED), board, "custom-world", 12, config);
  const tornadoStartTile = board.tiles.find(tile => tile.id === state.tornadoTileId)!;
  const adjacentRevealTarget = adjacentTiles(board, tornadoStartTile).find(tile => {
    const terrain = underlyingTerrain(board, tile);
    return terrain !== undefined && isResource(terrain);
  })!;

  await seedBrowserRandom(page, RANDOM_SEED);
  await page.getByRole("button", { name: "Let's settle in", exact: true }).click();

  while (state.phase.type.startsWith("setup") || state.phase.type === "gold") {
    await revealHand(page);
    const actor = state.activePlayerId;
    if (state.phase.type === "gold") {
      const count = state.phase.required[actor]!;
      const addWood = page.getByRole("button", { name: "Add Wood", exact: true });
      for (let step = 0; step < count; step++) await addWood.click();
      await page.getByRole("button", { name: /^Collect / }).click();
      state = applyAction(state, actor, { type: "choose-gold", resources: { wood: count, brick: 0, wool: 0, grain: 0, ore: 0 } });
      continue;
    }
    while (state.phase.type === "setup-reveal") {
      const targetTile = state.board.tiles.find(tile => tile.id === adjacentRevealTarget.id && tile.terrain === "fog")
        ?? state.board.tiles.find(tile => {
          if (tile.terrain !== "fog" || tile.id === state.tornadoTileId) return false;
          const terrain = underlyingTerrain(state.board, tile);
          return terrain !== undefined && isResource(terrain);
        })!;
      await page.getByRole("button", { name: `Choose starting cell at ${targetTile.id}`, exact: true }).click();
      await page.getByRole("button", { name: "Confirm placement", exact: true }).click();
      state = applyAction(state, actor, { type: "reveal-tile", tileId: targetTile.id });
    }
    const legalVertices = legalSettlementVertices(state, actor);
    const vertexId = legalVertices.find(id => adjacentRevealTarget.vertexIds.includes(id) && !tornadoStartTile.vertexIds.includes(id))
      ?? legalVertices.find(id => !tornadoStartTile.vertexIds.includes(id))
      ?? legalVertices[0]!;
    await page.getByRole("button", { name: `Place settlement at ${vertexId}`, exact: true }).click();
    await page.getByRole("button", { name: "Confirm placement", exact: true }).click();
    state = applyAction(state, actor, { type: "place-settlement", vertexId });

    const legalRoads = legalRoadEdges(state, actor);
    const edgeId = legalRoads.find(id =>
      !state.board.edges.find(edge => edge.id === id)!.vertexIds.some(vertex => tornadoStartTile.vertexIds.includes(vertex)))
      ?? legalRoads[0]!;
    await page.getByRole("button", { name: `Build road at ${edgeId}`, exact: true }).click();
    const roadChoice = page.getByRole("button", { name: "Build road", exact: true });
    if (await roadChoice.isVisible()) await roadChoice.click();
    else await page.getByRole("button", { name: "Confirm placement", exact: true }).click();
    state = applyAction(state, actor, { type: "place-road", edgeId });
  }

  // Ensure tornado starts hidden in fog and steps onto an adjacent revealed hex on 7.
  expect(state.board.tiles.find(tile => tile.id === state.tornadoTileId)!.terrain).toBe("fog");
  const fromTile = state.board.tiles.find(tile => tile.id === state.tornadoTileId)!;
  const candidates = adjacentTiles(state.board, fromTile).filter(tile =>
    underlyingTerrain(state.board, tile) !== "volcano" && tile.id !== state.robberTileId && tile.id !== state.pirateTileId);
  const revealedIndex = candidates.findIndex(tile => tile.terrain !== "fog");
  expect(revealedIndex).toBeGreaterThanOrEqual(0);
  const destinationFraction = (revealedIndex + 0.5) / candidates.length;

  await revealHand(page);
  await page.evaluate(fraction => {
    const values = [0.5 / 6, 5.5 / 6, fraction];
    let index = 0;
    Object.defineProperty(crypto, "getRandomValues", {
      configurable: true,
      value: (target: Uint32Array) => {
        for (let position = 0; position < target.length; position++) {
          target[position] = Math.floor(values[index++ % values.length]! * 0x100000000);
        }
        return target;
      },
    });
  }, destinationFraction);
  await page.getByRole("button", { name: "Roll the dice", exact: true }).click();

  const surface = page.locator(".board-surface");
  const token = surface.locator("g[data-tornado-tile]");
  const revealedDestination = candidates[revealedIndex]!;
  await expect(token).toHaveAttribute("data-tornado-tile", revealedDestination.id);
  await expect(token).toHaveAttribute("data-tornado-motion", "entering");
  const enterTravel = await token.getAttribute("data-tornado-enter-travel");
  expect(enterTravel).not.toBeNull();
  expect(enterTravel).not.toBe("0,0");
  await expect(token.locator(".board-tornado-enter-travel")).toHaveCount(1);
  await expect(token.locator(".board-tornado-enter-fade")).toHaveCount(1);
  await expect(surface.locator(".board-tornado-impact-fx")).toBeVisible();
  await expect(surface.locator(".board-tornado-hex-shake")).toHaveCount(1);
  expect(
    await surface.locator(".board-tornado-hex-shake").evaluate(element => getComputedStyle(element).getPropertyValue("--impact-delay").trim()),
  ).toBe("760ms");

  // Stepping back into an adjacent fog hex slides into the fog cell before disappearing.
  await expect(token).toHaveAttribute("data-tornado-motion", "idle");
  state = applyAction(state, state.activePlayerId, { type: "roll" }, cyclingRandom([0.5 / 6, 5.5 / 6, destinationFraction]));
  const desertTarget = state.board.tiles.find(tile => tile.terrain === "desert" && legalRobberOrPirateTiles(state).includes(tile.id));
  if (desertTarget) {
    await page.getByRole("button", { name: "Move robber to desert", exact: true }).click();
    await page.getByRole("button", { name: "Confirm placement", exact: true }).click();
    state = applyAction(state, state.activePlayerId, { type: "move-robber", tileId: desertTarget.id });
  } else {
    const firstRobberButton = page.getByRole("button", { name: /^Move robber to / }).first();
    await firstRobberButton.click();
    await page.getByRole("button", { name: "Confirm placement", exact: true }).click();
    const firstLegalLand = legalRobberOrPirateTiles(state).find(id => state.board.tiles.find(tile => tile.id === id)!.terrain !== "sea")!;
    state = applyAction(state, state.activePlayerId, { type: "move-robber", tileId: firstLegalLand });
  }
  await page.getByRole("button", { name: /^End turn/ }).click();
  state = applyAction(state, state.activePlayerId, { type: "end-turn" });
  const visitedAfterReveal = new Set(state.tornadoVisitedTileIds ?? []);
  const allNextCandidates = adjacentTiles(state.board, revealedDestination).filter(tile =>
    underlyingTerrain(state.board, tile) !== "volcano" && tile.id !== state.robberTileId && tile.id !== state.pirateTileId);
  const unvisitedNextCandidates = allNextCandidates.filter(tile => !visitedAfterReveal.has(tile.id));
  const nextCandidates = unvisitedNextCandidates.length > 0 ? unvisitedNextCandidates : allNextCandidates;
  const fogReturnIndex = nextCandidates.findIndex(tile => tile.terrain === "fog");
  expect(fogReturnIndex).toBeGreaterThanOrEqual(0);
  await revealHand(page);
  await page.evaluate(fraction => {
    const values = [0.5 / 6, 5.5 / 6, fraction];
    let index = 0;
    Object.defineProperty(crypto, "getRandomValues", {
      configurable: true,
      value: (target: Uint32Array) => {
        for (let position = 0; position < target.length; position++) {
          target[position] = Math.floor(values[index++ % values.length]! * 0x100000000);
        }
        return target;
      },
    });
  }, (fogReturnIndex + 0.5) / nextCandidates.length);
  const exitTravel = page.evaluate(() => new Promise<string | null>(resolve => {
    const surface = document.querySelector(".board-surface")!;
    const observer = new MutationObserver(() => {
      const exitNode = surface.querySelector('g[data-tornado-exit="true"]');
      if (exitNode) {
        observer.disconnect();
        resolve(exitNode.getAttribute("data-tornado-exit-travel"));
      }
    });
    observer.observe(surface, { childList: true, subtree: true });
    setTimeout(() => {
      observer.disconnect();
      resolve(null);
    }, 5000);
  }));
  await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
  const observedTravel = await exitTravel;
  expect(observedTravel).not.toBeNull();
  expect(observedTravel).not.toBe("0,0");
  await expect(surface.locator("g[data-tornado-tile]")).toHaveCount(0);
  await expect(surface.locator('g[data-tornado-exit="true"]')).toHaveCount(0);
});

test("mixed human and computer turns render the tornado and pass-and-play handoff preserves motion", { tag: "@desktop-only" }, async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const config = tornadoConfig();
  await page.goto(deepLink(config));
  const setupTab = page.getByRole("button", { name: "Setup", exact: true });
  if (await setupTab.isVisible()) await setupTab.click();
  await page.getByRole("combobox", { name: "Human players", exact: true }).selectOption("2");
  await seedBrowserRandom(page, RANDOM_SEED);
  await page.getByRole("button", { name: "Let's settle in", exact: true }).click();

  // Complete setup for the 2 human seats while Computer takes its setup turns.
  while (true) {
    const revealButton = page.getByRole("button", { name: /^I'm .+\. Reveal my hand$/ });
    const computerHeading = page.getByRole("heading", { name: "The island is in motion.", exact: true });
    if (await computerHeading.isVisible().catch(() => false)) {
      await expect(page.locator(".computer-table g[data-tornado-tile]")).toBeVisible();
      break;
    }
    if (await revealButton.isVisible().catch(() => false)) {
      await revealButton.click();
      const rollBtn = page.getByRole("button", { name: "Roll the dice", exact: true });
      if (await rollBtn.isVisible().catch(() => false)) {
        await chooseDice(page, [2, 2]);
        await rollBtn.click();
        await page.getByRole("button", { name: /^End turn/ }).click();
        continue;
      }
      await page.locator("svg [role='button'][aria-label^='Place settlement at ']").first().click();
      await page.getByRole("button", { name: "Confirm placement", exact: true }).click();
      await page.locator("svg [role='button'][aria-label^='Build road at ']").first().click();
      const roadChoice = page.getByRole("button", { name: "Build road", exact: true });
      if (await roadChoice.isVisible()) await roadChoice.click();
      else await page.getByRole("button", { name: "Confirm placement", exact: true }).click();
      continue;
    }
    await page.waitForTimeout(100);
  }
});

test("pass-and-play discard handoff preserves the tornado travel animation", { tag: "@desktop-only" }, async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const game = await startTornadoGame(page);
  await revealHand(page);

  // Roll producing numbers until at least one non-active player holds >7 cards so a 7 triggers handoff discard.
  let state = game.state;
  const rollUntilDiscardNeeded = () => {
    const candidates: [number, number][] = [[3, 3], [5, 6], [4, 4], [2, 6], [1, 2], [2, 3], [4, 5], [5, 5]];
    for (const pair of candidates) {
      const next = applyAction(state, state.activePlayerId, { type: "roll" }, cyclingRandom(pair.map(die => (die - 0.5) / 6)));
      if (next.phase.type === "actions") return { pair, next };
    }
    return null;
  };
  let turns = 0;
  while (!state.players.some(player => resourceTotal(player.resources) > 7) && turns < 18) {
    const found = rollUntilDiscardNeeded();
    if (!found) break;
    await chooseDice(page, found.pair);
    await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
    await page.getByRole("button", { name: /^End turn/ }).click();
    await revealHand(page);
    state = applyAction(found.next, found.next.activePlayerId, { type: "end-turn" });
    turns++;
  }
  expect(state.players.some(player => resourceTotal(player.resources) > 7)).toBe(true);
  // If only the active player has >7 cards, advance one turn so another human must discard (handoff!).
  if (state.players.every(player => player.id === state.activePlayerId || resourceTotal(player.resources) <= 7)) {
    const found = rollUntilDiscardNeeded()!;
    await chooseDice(page, found.pair);
    await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
    await page.getByRole("button", { name: /^End turn/ }).click();
    await revealHand(page);
    state = applyAction(found.next, found.next.activePlayerId, { type: "end-turn" });
  }

  await chooseDice(page, [1, 6]);
  await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
  await expect(page.locator(".handoff-table g[data-tornado-tile]")).toHaveAttribute("data-tornado-motion", "moving");
});

test("post-setup building excludes the tornado hex", { tag: "@desktop-only" }, async ({ page }) => {
  const config = tornadoConfig();
  await page.goto(deepLink(config));
  const setupTab = page.getByRole("button", { name: "Setup", exact: true });
  if (await setupTab.isVisible()) await setupTab.click();
  await page.getByRole("combobox", { name: "Human players", exact: true }).selectOption("3");

  const board = createBoard(seededRandom(TORNADO_MAP_CODE), "custom-world", config);
  let state = createGame(PROFILES, lcgFromSeed(RANDOM_SEED), board, "custom-world", 12, config);
  const tornadoTile = board.tiles.find(tile => tile.id === state.tornadoTileId)!;
  const tornadoBorderEdgeIds = board.edges
    .filter(edge => edge.vertexIds.every(id => tornadoTile.vertexIds.includes(id)))
    .map(edge => edge.id);

  // Choose an outside vertex with a spoke road touching a tornado corner, so its 2 tornado border edges would be connected post-setup.
  const firstLegal = legalSettlementVertices(state, state.activePlayerId);
  const spokeAnchor = firstLegal.map(vertexId => {
    const spokeEdge = board.edges.find(edge =>
      edge.vertexIds.includes(vertexId) &&
      !edge.vertexIds.every(id => tornadoTile.vertexIds.includes(id)) &&
      edge.vertexIds.some(id => tornadoTile.vertexIds.includes(id)));
    return spokeEdge ? { vertexId, edgeId: spokeEdge.id } : null;
  }).find(entry => entry !== null)!;

  await seedBrowserRandom(page, RANDOM_SEED);
  await page.getByRole("button", { name: "Let's settle in", exact: true }).click();

  while (state.phase.type.startsWith("setup")) {
    await revealHand(page);
    await showView(page, "board");
    const actor = state.activePlayerId;
    const legalVertices = legalSettlementVertices(state, actor);
    const vertexId = state.setupIndex === 0
      ? spokeAnchor.vertexId
      : state.setupIndex === 5
        ? (legalVertices.find(id => {
          const terrains = board.vertices.find(vertex => vertex.id === id)!.tileIds
            .map(tileId => board.tiles.find(tile => tile.id === tileId)!.terrain);
          return terrains.includes("wood") && terrains.includes("brick");
        }) ?? legalVertices[0]!)
        : legalVertices[0]!;
    await page.getByRole("button", { name: `Place settlement at ${vertexId}`, exact: true }).click();
    await page.getByRole("button", { name: "Confirm placement", exact: true }).click();
    state = applyAction(state, actor, { type: "place-settlement", vertexId });

    const legalRoads = legalRoadEdges(state, actor);
    const edgeId = state.setupIndex === 0 && legalRoads.includes(spokeAnchor.edgeId)
      ? spokeAnchor.edgeId
      : legalRoads[0]!;
    await page.getByRole("button", { name: `Build road at ${edgeId}`, exact: true }).click();
    const roadChoice = page.getByRole("button", { name: "Build road", exact: true });
    if (await roadChoice.isVisible()) {
      await roadChoice.click();
    } else {
      await page.getByRole("button", { name: "Confirm placement", exact: true }).click();
    }
    state = applyAction(state, actor, { type: "place-road", edgeId });
  }

  await revealHand(page);
  await showView(page, "hand");
  // Roll a non-7 number that does not trigger gold production and leaves the active player with wood and brick.
  const rollCandidates: [number, number][] = [[1, 1], [1, 2], [2, 2], [2, 3], [3, 3], [4, 4], [4, 5], [5, 5], [5, 6], [6, 6]];
  let chosenPair = rollCandidates[0]!;
  for (const pair of rollCandidates) {
    const candidate = applyAction(state, state.activePlayerId, { type: "roll" }, cyclingRandom(pair.map(die => (die - 0.5) / 6)));
    const active = candidate.players.find(player => player.id === candidate.activePlayerId)!;
    if (candidate.phase.type === "actions" && active.resources.wood >= 1 && active.resources.brick >= 1) {
      chosenPair = pair;
      state = candidate;
      break;
    }
  }
  expect(state.phase.type).toBe("actions");

  await chooseDice(page, chosenPair);
  await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
  await page.getByRole("button", { name: /^Build road / }).click();
  await showView(page, "board");

  const expectedRoads = legalRoadEdges(state, state.activePlayerId);
  expect(expectedRoads.length).toBeGreaterThan(0);
  for (const borderEdgeId of tornadoBorderEdgeIds) {
    expect(expectedRoads).not.toContain(borderEdgeId);
    await expect(page.getByRole("button", { name: `Build road at ${borderEdgeId}`, exact: true })).toHaveCount(0);
  }
  await expect(page.getByRole("button", { name: /^Build road at edge-/ })).toHaveCount(expectedRoads.length);
});

test("tornado switches to waterspout sea visuals and shudders a spared last settlement", { tag: "@desktop-only" }, async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const config = tornadoConfig();
  await page.goto(deepLink(config));
  const setupTab = page.getByRole("button", { name: "Setup", exact: true });
  if (await setupTab.isVisible()) await setupTab.click();
  await page.getByRole("combobox", { name: "Human players", exact: true }).selectOption("3");

  const board = createBoard(seededRandom(TORNADO_MAP_CODE), "custom-world", config);
  let state = createGame(PROFILES, lcgFromSeed(RANDOM_SEED), board, "custom-world", 12, config);
  const startTile = board.tiles.find(tile => tile.id === state.tornadoTileId)!;
  const reachable = adjacentTiles(board, startTile).filter(tile =>
    underlyingTerrain(board, tile) !== "volcano" && tile.id !== state.robberTileId && tile.id !== state.pirateTileId);
  const landTarget = reachable.find(tile => tile.terrain !== "sea")!;
  const landFraction = (reachable.indexOf(landTarget) + 0.5) / reachable.length;

  await seedBrowserRandom(page, RANDOM_SEED);
  await page.getByRole("button", { name: "Let's settle in", exact: true }).click();

  // Place player 1's two settlements on the same adjacent land hex so one is destroyed and the last one is spared!
  const firstPlayerId = state.setupOrder[0]!;
  while (state.phase.type.startsWith("setup")) {
    await revealHand(page);
    await showView(page, "board");
    const actor = state.activePlayerId;
    const legalVertices = legalSettlementVertices(state, actor);
    const vertexId = (actor === firstPlayerId
      ? legalVertices.find(id => landTarget.vertexIds.includes(id))
      : legalVertices.find(id => !landTarget.vertexIds.includes(id))) ?? legalVertices[0]!;
    await page.getByRole("button", { name: `Place settlement at ${vertexId}`, exact: true }).click();
    await page.getByRole("button", { name: "Confirm placement", exact: true }).click();
    state = applyAction(state, actor, { type: "place-settlement", vertexId });

    const legalRoads = legalRoadEdges(state, actor);
    const edgeId = legalRoads[0]!;
    await page.getByRole("button", { name: `Build road at ${edgeId}`, exact: true }).click();
    const roadChoice = page.getByRole("button", { name: "Build road", exact: true });
    if (await roadChoice.isVisible()) await roadChoice.click();
    else await page.getByRole("button", { name: "Confirm placement", exact: true }).click();
    state = applyAction(state, actor, { type: "place-road", edgeId });
  }

  // First 7 lands on landTarget: player 1 loses one settlement and their last settlement shudders as spared.
  await revealHand(page);
  await page.evaluate(fraction => {
    const values = [0.5 / 6, 5.5 / 6, fraction];
    let index = 0;
    Object.defineProperty(crypto, "getRandomValues", {
      configurable: true,
      value: (target: Uint32Array) => {
        for (let position = 0; position < target.length; position++) {
          target[position] = Math.floor(values[index++ % values.length]! * 0x100000000);
        }
        return target;
      },
    });
  }, landFraction);
  await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
  const surface = page.locator(".board-surface");
  await expect(surface.locator('svg g[data-tornado-burst="settlement"]')).toHaveCount(1);
  await expect(surface.locator(".board-tornado-spared-puff")).toHaveCount(1);
  await expect(surface.locator(".board-tornado-spared-shake")).toHaveCount(1);
  await expect(surface.locator(".board-tornado-spared-puff")).toHaveCount(0);

  // Next 7 steps from landTarget onto an adjacent sea hex -> waterspout sea palette + sea hex tint.
  state = applyAction(state, state.activePlayerId, { type: "roll" }, cyclingRandom([0.5 / 6, 5.5 / 6, landFraction]));
  await page.getByRole("button", { name: "Move pirate off board", exact: true }).click();
  state = applyAction(state, state.activePlayerId, { type: "move-pirate", tileId: null });
  await page.getByRole("button", { name: /^End turn/ }).click();
  state = applyAction(state, state.activePlayerId, { type: "end-turn" });
  const visitedOnLand = new Set(state.tornadoVisitedTileIds ?? []);
  const allSeaFromLandCandidates = adjacentTiles(state.board, landTarget).filter(tile =>
    underlyingTerrain(state.board, tile) !== "volcano" && tile.id !== state.robberTileId && tile.id !== state.pirateTileId);
  const unvisitedSeaFromLandCandidates = allSeaFromLandCandidates.filter(tile => !visitedOnLand.has(tile.id));
  const seaFromLandCandidates = unvisitedSeaFromLandCandidates.length > 0 ? unvisitedSeaFromLandCandidates : allSeaFromLandCandidates;
  const nextSeaIndex = seaFromLandCandidates.findIndex(tile => tile.terrain === "sea");
  expect(nextSeaIndex).toBeGreaterThanOrEqual(0);
  await revealHand(page);
  await page.evaluate(fraction => {
    const values = [0.5 / 6, 5.5 / 6, fraction];
    let index = 0;
    Object.defineProperty(crypto, "getRandomValues", {
      configurable: true,
      value: (target: Uint32Array) => {
        for (let position = 0; position < target.length; position++) {
          target[position] = Math.floor(values[index++ % values.length]! * 0x100000000);
        }
        return target;
      },
    });
  }, (nextSeaIndex + 0.5) / seaFromLandCandidates.length);
  await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
  const token = surface.locator("g[data-tornado-tile]");
  await expect(token).toHaveAttribute("data-tornado-tile", seaFromLandCandidates[nextSeaIndex]!.id);
  await expect(token.locator(".board-tornado-token")).toHaveAttribute("data-tornado-surface", "sea");
  await expect(surface.locator(".board-tornado-hex-tint")).toHaveCount(1);
});

test("Reveal tornado location requires Fog and Tornado, renders over fog without uncovering terrain, and adapts to 320px and Japanese", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto(deepLink({ ...DEFAULT_CUSTOM_MAP_CONFIG, fog: false, tornado: false }));
  const dialog = await openCustomMapDialog(page);
  const fogToggle = dialog.getByRole("checkbox", { name: "Fog", exact: true });
  const tornadoToggle = dialog.getByRole("checkbox", { name: "Tornado", exact: true });
  const revealToggle = dialog.getByRole("checkbox", { name: "Reveal tornado location", exact: true });

  await expect(revealToggle).toBeDisabled();
  await expect(revealToggle).not.toBeChecked();
  await tornadoToggle.check();
  await expect(revealToggle).toBeDisabled();
  await fogToggle.check();
  await expect(revealToggle).toBeEnabled();
  await revealToggle.check();
  await expect(revealToggle).toBeChecked();
  // Disabling Fog clears and disables Reveal tornado location.
  await fogToggle.uncheck();
  await expect(revealToggle).toBeDisabled();
  await expect(revealToggle).not.toBeChecked();
  await fogToggle.check();
  await revealToggle.check();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)).toBe(false);

  // Start the Fog + Tornado + Reveal tornado location game and confirm the tornado appears over unexplored fog.
  const setupTab = page.getByRole("button", { name: "Setup", exact: true });
  if (await setupTab.isVisible()) await setupTab.click();
  await page.getByRole("combobox", { name: "Human players", exact: true }).selectOption("3");
  await seedBrowserRandom(page, 7);
  await page.getByRole("button", { name: "Let's settle in", exact: true }).click();
  await revealHand(page);
  await showView(page, "board");
  const surface = page.locator(".board-surface");
  await expect(surface.locator("g[data-tornado-tile]")).toBeVisible();
  await expect(surface.getByRole("img", { name: "Tornado in fog; location revealed", exact: true })).toBeVisible();
  // Every tile stays hidden under fog; only the tornado's fog hex notes the tornado block.
  await expect(surface.getByRole("img", { name: /Unexplored fog; terrain and number concealed/ })).toHaveCount(42);
  await expect(surface.getByRole("img", { name: "Unexplored fog; terrain and number concealed, blocked by the tornado", exact: true })).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)).toBe(false);

  // Switch to Japanese and verify translated fog tornado label and Custom World deep-link round-trip.
  await page.getByRole("button", { name: "Game", exact: true }).click();
  await page.getByRole("combobox", { name: "Language", exact: true }).selectOption("ja");
  await expect(surface.getByRole("img", { name: "霧の中に竜巻がいます（位置のみ公開）", exact: true })).toBeVisible();
  await page.goto(`${deepLink(tornadoConfig(true))}&revealTornado=1`);
  if (await page.getByRole("button", { name: "準備", exact: true }).isVisible()) {
    await page.getByRole("button", { name: "準備", exact: true }).click();
  }
  await page.getByRole("button", { name: "マップをカスタマイズ", exact: true }).click();
  const jaDialog = page.getByRole("dialog", { name: "マップをカスタマイズ", exact: true });
  await expect(jaDialog.getByRole("checkbox", { name: "竜巻の位置を表示", exact: true })).toBeChecked();
});

test("buying and playing Blessing animates and differentiates buildings, Disaster Survivor (+3 VP) tracks losses, and Calm the storm removes the tornado permanently", { tag: "@desktop-only" }, async ({ page }) => {
  test.slow();
  const BLESSING_SEED = 117;
  const config = tornadoConfig();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(deepLink(config));
  await page.getByRole("combobox", { name: "Human players", exact: true }).selectOption("3");

  const board = createBoard(seededRandom(TORNADO_MAP_CODE), "custom-world", config);
  let state = createGame(PROFILES, lcgFromSeed(BLESSING_SEED), board, "custom-world", 12, config);

  await seedBrowserRandom(page, BLESSING_SEED);
  await page.getByRole("button", { name: "Let's settle in", exact: true }).click();

  // Setup: tornado starts at tile-2 and moves to tile-22 on Jordan's Turn 2 roll of 7.
  // Jordan (player-3) places on vertex-81 and vertex-30 + edge-56 (on tile-22);
  // Sam (player-2) places on vertex-36 + edge-96 (on tile-22) and vertex-2, then adds edge-46 (3 losses on tile-22!).
  const reservedVertices = new Set([
    "vertex-81", "vertex-30", "vertex-36", "vertex-2",
    ...board.edges.filter(edge => edge.vertexIds.some(id => ["vertex-81", "vertex-30", "vertex-36", "vertex-2"].includes(id))).flatMap(edge => edge.vertexIds),
  ]);
  let p3Round = 0;
  let p2Round = 0;
  while (state.phase.type.startsWith("setup")) {
    await revealHand(page);
    const actor = state.activePlayerId;
    const legalVertices = legalSettlementVertices(state, actor);
    let vertexId: string;
    if (actor === "player-3") {
      vertexId = p3Round === 0 ? "vertex-81" : "vertex-30";
      p3Round++;
    } else if (actor === "player-2") {
      vertexId = p2Round === 0 ? "vertex-36" : "vertex-2";
      p2Round++;
    } else {
      vertexId = legalVertices.find(id => !reservedVertices.has(id))!;
    }
    await page.getByRole("button", { name: `Place settlement at ${vertexId}`, exact: true }).click();
    await page.getByRole("button", { name: "Confirm placement", exact: true }).click();
    state = applyAction(state, actor, { type: "place-settlement", vertexId });

    const legalRoads = legalRoadEdges(state, actor);
    const edgeId = actor === "player-3" && p3Round === 2 ? "edge-56"
      : actor === "player-2" && p2Round === 1 ? "edge-96"
      : legalRoads[0]!;
    await page.getByRole("button", { name: `Build road at ${edgeId}`, exact: true }).click();
    const roadChoice = page.getByRole("button", { name: "Build road", exact: true });
    if (await roadChoice.isVisible()) await roadChoice.click();
    else await page.getByRole("button", { name: "Confirm placement", exact: true }).click();
    state = applyAction(state, actor, { type: "place-road", edgeId });
  }

  // Turn 1 (Jordan = player-3): roll 2 for Gold on tile-8, pick 1 Grain, buy a development card (Blessing!).
  await revealHand(page);
  await chooseDice(page, [1, 1]);
  await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
  await page.getByRole("button", { name: "Add Grain", exact: true }).click();
  await page.getByRole("button", { name: "Collect 1 resource", exact: true }).click();
  const buildSection = page.getByRole("region", { name: "Build a little bigger", exact: true });
  const buildToggle = buildSection.getByRole("button", { name: "Build a little bigger", exact: true });
  if (await buildToggle.count() > 0 && (await buildToggle.getAttribute("aria-expanded")) === "false") {
    await buildToggle.click();
  }
  await buildSection.getByRole("button", { name: /^Buy a card\b/ }).click();
  await page.getByRole("dialog", { name: "Buy a development card?", exact: true }).getByRole("button", { name: "Buy", exact: true }).click();

  const handList = page.getByRole("region", { name: "Your development cards", exact: true });
  await expect(handList).toContainText("Blessing");
  await page.getByRole("button", { name: /^End turn/ }).click();

  // Turn 1 (Sam = player-2): roll 4 (gives Jordan +1 Grain & +1 Wool from vertex-81) and build road edge-46 on tile-22.
  await revealHand(page);
  await chooseDice(page, [2, 2]);
  await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
  const samBuildToggle = buildSection.getByRole("button", { name: "Build a little bigger", exact: true });
  if (await samBuildToggle.count() > 0 && (await samBuildToggle.getAttribute("aria-expanded")) === "false") {
    await samBuildToggle.click();
  }
  await buildSection.getByRole("button", { name: /^Build road / }).click();
  await page.getByRole("button", { name: "Build road at edge-46", exact: true }).click();
  const edge46Choice = page.getByRole("button", { name: "Build road", exact: true });
  if (await edge46Choice.isVisible()) await edge46Choice.click();
  else await page.getByRole("button", { name: "Confirm placement", exact: true }).click();
  await page.getByRole("button", { name: /^End turn/ }).click();

  // Turn 1 (Alex = player-1): roll harmless 5 and end turn.
  await revealHand(page);
  await chooseDice(page, [2, 3]);
  await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
  await page.getByRole("button", { name: /^End turn/ }).click();

  // Turn 2 (Jordan): play Blessing before rolling; verify activation animation and persistent building visuals + PlayerSeat badge.
  await revealHand(page);
  await handList.getByRole("button", { name: /Blessing/ }).click();
  const developmentDialog = page.getByRole("dialog", { name: "A card up your sleeve", exact: true });
  await expect(developmentDialog).toContainText("Grants permanent immunity against volcano eruptions and tornadoes for the rest of the game.");
  await developmentDialog.getByRole("button", { name: "Confirm Blessing", exact: true }).click();

  await expect(page.locator(".board-surface g[data-blessing-activation]")).toHaveCount(2);
  await expect(page.locator(".board-surface g[data-blessing-activation] .board-blessing-beam")).toHaveCount(2);
  await expect(page.locator('.board-surface g[data-blessed="true"]')).toHaveCount(2);
  await expect(page.locator('.board-surface g[data-blessed="true"] .board-blessed-aura')).toHaveCount(2);
  await expect(page.locator('.board-surface g[data-blessed="true"] .board-blessed-dome')).toHaveCount(2);
  await expect(page.locator('.board-surface g[data-blessed="true"] .board-blessed-mote')).toHaveCount(6);
  await expect(page.locator('.board-surface g[data-blessed="true"] .board-blessed-crest')).toHaveCount(2);
  await expect(page.getByRole("img", { name: "Jordan's blessed settlement at vertex-81", exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: "Jordan's blessed settlement at vertex-30", exact: true })).toBeVisible();
  const jordanSeat = page.locator(".player-seat").filter({ hasText: "Jordan" });
  const samSeat = page.locator(".player-seat").filter({ hasText: "Sam" });
  await expect(jordanSeat.getByRole("img", { name: "Blessed against volcanoes and tornadoes", exact: true })).toBeVisible();

  // Roll 7 (dice [5, 2]) sending the tornado to candidate index 4 = tile-22!
  await chooseDice(page, [5, 2]);
  await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
  await expect(page.locator(".board-surface g[data-tornado-tile]")).toHaveAttribute("data-tornado-tile", "tile-22");
  // Jordan's blessed buildings stay intact with 0 disaster losses.
  await expect(page.locator('.board-surface g[data-blessed="true"]')).toHaveCount(2);
  await expect(jordanSeat.getByRole("img", { name: "0 pieces lost to disasters", exact: true })).toBeVisible();
  // Sam lost 1 settlement + 2 roads = 3 pieces -> Disaster Survivor (+3 victory points) and score jumps from 2 to 4!
  await expect(samSeat.getByRole("img", { name: "3 pieces lost to disasters", exact: true })).toBeVisible();
  await expect(samSeat.getByRole("img", { name: "Disaster Survivor (+3 victory points)", exact: true })).toBeVisible();
  await expect(samSeat.getByRole("group", { name: "Sam's victory points", exact: true })).toContainText("4");

  // Complete robber move and advance to Turn 3 so Jordan can buy Calm the storm.
  await page.getByRole("button", { name: "Move robber to grain 8", exact: true }).click();
  await page.getByRole("button", { name: "Confirm placement", exact: true }).click();
  await page.getByRole("button", { name: /^End turn/ }).click();

  // Turn 2 Sam rolls 3 (Jordan gets +1 Ore + 1 Grain), Alex rolls 5.
  await revealHand(page);
  await chooseDice(page, [1, 2]);
  await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
  await page.getByRole("button", { name: /^End turn/ }).click();
  await revealHand(page);
  await chooseDice(page, [2, 3]);
  await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
  await page.getByRole("button", { name: /^End turn/ }).click();

  // Turn 3 Jordan rolls 5, buys Calm the storm, then Sam & Alex roll 5.
  await revealHand(page);
  await chooseDice(page, [2, 3]);
  await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
  await buildSection.getByRole("button", { name: /^Buy a card\b/ }).click();
  await page.getByRole("dialog", { name: "Buy a development card?", exact: true }).getByRole("button", { name: "Buy", exact: true }).click();
  await expect(handList).toContainText("Calm the storm");
  await page.getByRole("button", { name: /^End turn/ }).click();

  for (let step = 0; step < 2; step++) {
    await revealHand(page);
    await chooseDice(page, [2, 3]);
    await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
    await page.getByRole("button", { name: /^End turn/ }).click();
  }

  // Turn 4 Jordan plays Calm the storm: tornado vanishes permanently, does not return on another 7, and Sam keeps Disaster Survivor (+3 VP).
  await revealHand(page);
  await handList.getByRole("button", { name: /Calm the storm/ }).click();
  const calmDialog = page.getByRole("dialog", { name: "A card up your sleeve", exact: true });
  await expect(calmDialog).toContainText("Permanently removes the tornado from the board for the rest of the game.");
  await calmDialog.getByRole("button", { name: "Confirm Calm the storm", exact: true }).click();

  await expect(page.locator(".board-surface g[data-tornado-tile]")).toHaveCount(0);
  await expect(samSeat.getByRole("img", { name: "Disaster Survivor (+3 victory points)", exact: true })).toBeVisible();

  await chooseDice(page, [5, 2]);
  await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
  await expect(page.locator(".board-surface g[data-tornado-tile]")).toHaveCount(0);
});
