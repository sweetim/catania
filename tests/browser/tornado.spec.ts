import type { Page, TestInfo } from "@playwright/test";
import { adjacentTiles, createBoard, isResource, seededRandom, underlyingTerrain } from "../../src/game/board";
import { applyAction, createGame, legalRoadEdges, legalRobberOrPirateTiles, legalSettlementVertices } from "../../src/game/engine";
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

/** Starts a three-human Custom World game whose first settlements sit on alternating corners of the tornado's starting hex. */
async function startTornadoGame(page: Page) {
  const config = tornadoConfig();
  await page.goto(deepLink(config));
  const setupTab = page.getByRole("button", { name: "Setup", exact: true });
  if (await setupTab.isVisible()) await setupTab.click();
  await page.getByRole("combobox", { name: "Human players", exact: true }).selectOption("3");

  const board = createBoard(seededRandom(TORNADO_MAP_CODE), "custom-world", config);
  let state = createGame(PROFILES, lcgFromSeed(RANDOM_SEED), board, "custom-world", 12, config);
  const tornadoCorners = board.tiles.find(tile => tile.id === state.tornadoTileId)!.vertexIds;
  const firstCornerByPlayer = new Map(state.players.map((player, index) => [player.id, tornadoCorners[index * 2]!]));

  await seedBrowserRandom(page, RANDOM_SEED);
  await page.getByRole("button", { name: "Let's settle in", exact: true }).click();

  while (state.phase.type.startsWith("setup")) {
    await revealHand(page);
    await showView(page, "board");
    const actor = state.activePlayerId;
    const isFirstPlacement = state.setupIndex < state.players.length;
    const legalVertices = legalSettlementVertices(state, actor);
    const plannedCorner = isFirstPlacement ? firstCornerByPlayer.get(actor) : undefined;
    const vertexId = plannedCorner && legalVertices.includes(plannedCorner)
      ? plannedCorner
      : legalVertices.find(id => !tornadoCorners.includes(id)) ?? legalVertices[0]!;
    await page.getByRole("button", { name: `Place settlement at ${vertexId}`, exact: true }).click();
    await page.getByRole("button", { name: "Confirm placement", exact: true }).click();
    state = applyAction(state, actor, { type: "place-settlement", vertexId });

    const legalRoads = legalRoadEdges(state, actor);
    const edgeId = (isFirstPlacement
      ? legalRoads.find(id => board.edges.find(candidate => candidate.id === id)!.vertexIds.every(id => tornadoCorners.includes(id)))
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
  return { board, state, tornadoCorners, setState(next: GameState) { state = next; } };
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

  // Pick seven-producing dice whose third random draw sends the tornado to a land hex.
  const reachable = adjacentTiles(game.board, startTile).filter(tile =>
    underlyingTerrain(game.board, tile) !== "volcano" && tile.id !== game.state.robberTileId && tile.id !== game.state.pirateTileId);
  const dice = ([[1, 6], [2, 5], [3, 4], [4, 3], [5, 2], [6, 1]] as [number, number][]).find(([first]) => {
    const landing = reachable[Math.floor(((first! - 0.5) / 6) * reachable.length)];
    return landing !== undefined && (isResource(landing.terrain) || landing.terrain === "gold");
  })!;
  const rolled = applyAction(game.state, game.state.activePlayerId, { type: "roll" }, cyclingRandom(dice.map(die => (die - 0.5) / 6)));
  expect(rolled.dice).toEqual(dice);
  const destination = game.board.tiles.find(tile => tile.id === rolled.tornadoTileId)!;
  expect(destination.id).not.toBe(startTile.id);
  expect(adjacentTiles(game.board, startTile).map(tile => tile.id)).toContain(destination.id);
  expect(isResource(destination.terrain) || destination.terrain === "gold").toBe(true);
  const destroyedVertexId = destination.vertexIds.find(id => game.tornadoCorners.filter((_, index) => index % 2 === 0).includes(id))!;
  const victim = game.state.players.find(player => game.state.board.vertices.find(vertex => vertex.id === destroyedVertexId)!.building?.playerId === player.id)!;

  await revealHand(page);
  await showView(page, "hand");
  await chooseDice(page, dice);
  await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
  await expect(token).toHaveAttribute("data-tornado-tile", destination.id);
  await expect(token).toHaveAttribute("data-tornado-motion", "moving");
  await page.screenshot({ path: testInfo.outputPath("tornado-moving.png") });
  await expect(surface.locator("svg g[data-tornado-burst]")).not.toHaveCount(0);
  await expect(surface.locator('svg g[data-tornado-burst="settlement"]')).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath("tornado-destruction.png") });
  await expect(token).toHaveAttribute("data-tornado-motion", "idle");
  await expect(surface.locator("svg g[data-tornado-burst]")).toHaveCount(0);
  await expect(page.getByRole("img", { name: `${victim.name}'s settlement at ${destroyedVertexId}`, exact: true })).toHaveCount(0);
  await expect(surface.getByRole("img", { name: /^(Alex|Sam|Jordan)'s settlement at vertex-/ })).toHaveCount(5);
  await expect(surface.locator("svg g[data-sabotage-burst]")).toHaveCount(0);

  await showView(page, "board");
  const robberTargets = legalRobberOrPirateTiles(rolled).filter(id => rolled.board.tiles.find(tile => tile.id === id)!.terrain !== "sea");
  expect(robberTargets).not.toContain(destination.id);
  await expect(page.getByRole("button", { name: /^Move robber to / })).toHaveCount(robberTargets.length);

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
