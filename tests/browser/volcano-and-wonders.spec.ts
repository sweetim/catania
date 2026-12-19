import { createBoard, seededRandom } from "../../src/game/board";
import { applyAction, createGame, legalRoadEdges, legalSettlementVertices } from "../../src/game/engine";
import { expect, test } from "./fixtures";

const VOLCANO_PROFILES = [
  { name: "Alex", color: "#b85d47", control: "human" as const },
  { name: "Sam", color: "#477c91", control: "human" as const },
  { name: "Jordan", color: "#c1953d", control: "human" as const },
];

function lcgFromSeed(initialSeed: number) {
  let seed = initialSeed >>> 0;
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
}

test.describe("Volcano Islands and Custom World Volcanoes", () => {
  test("selects Volcano Islands, renders volcano hexes, and displays help in English and Japanese", async ({ page }) => {
    await page.goto("/?map=23456789&variant=volcano-islands");
    const islandTab = page.getByRole("button", { name: "Island", exact: true });
    const setupTab = page.getByRole("button", { name: "Setup", exact: true });
    if (await islandTab.isVisible()) await islandTab.click();
    await expect(page.locator(".volcano-artwork")).toHaveCount(3);

    if (await setupTab.isVisible()) await setupTab.click();
    const variantButton = page.getByRole("button", { name: "Game version" });
    await expect(variantButton).toContainText("Volcano Islands");

    await page.getByRole("button", { name: "Let's settle in" }).click();
    const navigation = page.getByRole("navigation", { name: "Game views" });
    if (await navigation.isVisible()) {
      await navigation.getByRole("button", { name: "board", exact: true }).click();
    }
    await expect(page.locator(".volcano-artwork")).toHaveCount(3);

    // Open Help and confirm Volcano Islands rules note robber exclusion, multi-corner strikes, road destruction, Blessing, and Disaster Survivor.
    await page.getByRole("button", { name: "Game", exact: true }).click();
    await page.getByRole("button", { name: "Help", exact: true }).click();
    await expect(page.getByText(/The robber cannot be placed on a volcano/).first()).toBeVisible();
    await expect(page.getByText(/strikes 1 to 3 random corners/).first()).toBeVisible();
    await expect(page.getByText(/destroying roads connected to struck corners/).first()).toBeVisible();
    await expect(page.getByText(/harvest double gold \(2 per settlement, 4 per city\)/).first()).toBeVisible();
    await expect(page.getByText(/There are 30 cards/).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "Blessing", exact: true })).toBeVisible();
    await expect(page.getByText(/2 in starting deck/).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "Golden alchemy", exact: true })).toBeVisible();
    await expect(page.getByText(/3 in starting deck/).first()).toBeVisible();
    await expect(page.getByText(/Disaster Survivor\./).first()).toBeVisible();
    await page.getByRole("button", { name: "Close dialog" }).click();

    // Switch to Japanese and verify translated help.
    await page.getByRole("button", { name: "Game", exact: true }).click();
    await page.getByRole("combobox", { name: "Language", exact: true }).selectOption("ja");
    await page.getByRole("button", { name: "ヘルプ", exact: true }).click();
    await expect(page.getByText(/盗賊は火山タイルには配置できません/).first()).toBeVisible();
    await expect(page.getByText(/ランダムな1〜3つの交差点に溶岩が流れます/).first()).toBeVisible();
    await expect(page.getByText(/当たった交差点につながる街道も破壊されます/).first()).toBeVisible();
    await expect(page.getByText(/開拓地2枚、都市4枚/).first()).toBeVisible();
    await expect(page.getByText(/全30枚/).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "祝福", exact: true })).toBeVisible();
    await expect(page.getByText(/開始時の山札に2枚/).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "火山黄金化", exact: true })).toBeVisible();
    await expect(page.getByText(/開始時の山札に3枚/).first()).toBeVisible();
    await expect(page.getByText(/災難の生存者/).first()).toBeVisible();
  });

  test("configures Volcano tiles in Custom World and omits Wonders from the variant selector", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 680 });
    await page.goto("/?map=23456789&variant=custom-world");

    const setupTab = page.getByRole("button", { name: "Setup", exact: true });
    if (await setupTab.isVisible()) await setupTab.click();

    await page.getByRole("button", { name: "Game version" }).click();
    await expect(page.getByRole("option", { name: "Volcano Islands" })).toBeVisible();
    await expect(page.getByRole("option", { name: "Wonders of Catania" })).toHaveCount(0);
    await page.getByRole("option", { name: "Custom World" }).click();

    // Decrease Sea by 2 and increase Volcano by 2 in Custom World.
    const dialog = page.getByRole("dialog", { name: "Customize the map", exact: true });
    await expect(dialog).toBeVisible();
    const decreaseSea = dialog.getByRole("button", { name: "Decrease Sea tiles" });
    const increaseVolcano = dialog.getByRole("button", { name: "Increase Volcano tiles" });
    await decreaseSea.click();
    await decreaseSea.click();
    await increaseVolcano.click();
    await increaseVolcano.click();
    await expect(dialog.locator('[data-terrain-segment="volcano"]')).toHaveCount(1);
    await dialog.getByRole("button", { name: "Done", exact: true }).click();
    await expect(dialog).toBeHidden();

    // Verify no horizontal overflow at 320px.
    const hasOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(hasOverflow).toBe(false);

    const islandTab = page.getByRole("button", { name: "Island", exact: true });
    if (await islandTab.isVisible()) await islandTab.click();
    await expect(page.locator(".volcano-artwork")).toHaveCount(2);
  });

  test("animates a curved crater-to-corner volcano eruption and fades out cleanly without lingering", async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.addInitScript(() => {
      // Return ~0.45 for single-Uint32 RNG draws so each die rolls 3 (total 6), guaranteeing an
      // eruption on Volcano Islands where outlying volcanoes always carry 6 and 8.
      const originalGetRandomValues = crypto.getRandomValues.bind(crypto);
      crypto.getRandomValues = ((array: ArrayBufferView) => {
        if (array instanceof Uint32Array && array.length === 1) {
          array[0] = 0x73333333;
          return array;
        }
        return originalGetRandomValues(array as Parameters<typeof crypto.getRandomValues>[0]);
      }) as typeof crypto.getRandomValues;
    });
    await page.goto("/?map=23456789&variant=volcano-islands");
    const setupTab = page.getByRole("button", { name: "Setup", exact: true });
    if (await setupTab.isVisible()) await setupTab.click();
    await page.getByRole("button", { name: "Let's settle in" }).click();

    const navigation = page.getByRole("navigation", { name: "Game views" });
    if (await navigation.isVisible()) {
      await navigation.getByRole("button", { name: "board", exact: true }).click();
    }

    // Complete both initial setup placements for the human player (bots place automatically).
    for (let round = 0; round < 2; round++) {
      await page.getByRole("button", { name: /^Place settlement at / }).first().click();
      const confirm = page.getByRole("button", { name: "Confirm" });
      if (await confirm.isVisible()) await confirm.click();
      await page.getByRole("button", { name: /^Build (road|ship) at / }).first().click();
      if (await confirm.isVisible()) await confirm.click();
    }

    const eruption = page.locator("[data-eruption-tile][data-eruption-strikes]");
    // Either a computer player rolls 6 first, or it becomes our turn to roll the dice.
    await expect.poll(async () => {
      if (await eruption.isVisible()) return "erupted";
      const rollButton = page.getByRole("button", { name: "Roll the dice" });
      if (await rollButton.isVisible() && await rollButton.isEnabled()) {
        await rollButton.click();
        return "rolled";
      }
      return "waiting";
    }, { timeout: 15000 }).not.toBe("waiting");

    await expect(eruption).toBeVisible();
    // With RNG returning ~0.45, strike count is 1 + floor(0.45 * 3) = 2 distinct corners.
    await expect(eruption).toHaveAttribute("data-eruption-strikes", "2");
    await expect(eruption.locator("[data-eruption-vertex]")).toHaveCount(2);
    await expect(eruption.locator("line")).toHaveCount(0);
    await expect(eruption.locator(".board-volcano-scorch")).toHaveCount(0);
    await expect(eruption.locator(".board-volcano-lava-body")).toHaveCount(2);
    await expect(eruption.locator(".board-volcano-lava-core")).toHaveCount(2);
    await expect(eruption.locator(".board-volcano-crater-flare")).toHaveCount(1);
    await expect(eruption.locator(".board-volcano-smoke")).toHaveCount(3);
    await expect(eruption.locator(".board-volcano-impact-pool")).toHaveCount(2);

    const lavaPaths = await eruption.locator(".board-volcano-lava-body").evaluateAll(
      elements => elements.map(element => element.getAttribute("d") ?? ""),
    );
    expect(lavaPaths).toHaveLength(2);
    for (const lavaPath of lavaPaths) {
      expect(lavaPath).toMatch(/^M [\d.-]+ [\d.-]+ C /);
    }

    // Capture mid-eruption frame and post-fade frame when CAPTURE_SCREENSHOTS is enabled.
    if (process.env.CAPTURE_SCREENSHOTS && testInfo.project.name === "desktop") {
      const box = await eruption.boundingBox();
      expect(box).not.toBeNull();
      const clip = {
        x: Math.max(0, box!.x - 42),
        y: Math.max(0, box!.y - 42),
        width: box!.width + 84,
        height: box!.height + 84,
      };
      await page.waitForTimeout(550);
      await page.screenshot({ path: "test-results/volcano-eruption-mid.png", clip });
      await page.waitForTimeout(2100);
      await page.screenshot({ path: "test-results/volcano-eruption-cooled.png", clip });
    } else {
      await page.waitForTimeout(2400);
    }

    // Verify the active eruption fades out completely with no lingering mark.
    const lavaOpacities = await eruption.locator(".board-volcano-lava-body").evaluateAll(
      elements => elements.map(element => Number.parseFloat(getComputedStyle(element).opacity)),
    );
    const poolOpacities = await eruption.locator(".board-volcano-impact-pool").evaluateAll(
      elements => elements.map(element => Number.parseFloat(getComputedStyle(element).opacity)),
    );
    expect(lavaOpacities).toEqual([0, 0]);
    expect(poolOpacities).toEqual([0, 0]);
  });

  test("buying and playing Golden alchemy turns a chosen volcano hex into gold and supports cancellation", { tag: "@desktop-only" }, async ({ page }) => {
    test.slow();
    const VOLCANO_SEED = 6;
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/?map=23456789&variant=volcano-islands");
    await page.getByRole("combobox", { name: "Human players", exact: true }).selectOption("3");

    const board = createBoard(seededRandom("23456789"), "volcano-islands");
    let state = createGame(VOLCANO_PROFILES, lcgFromSeed(VOLCANO_SEED), board, "volcano-islands", 12);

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
    }, VOLCANO_SEED);
    await page.getByRole("button", { name: "Let's settle in", exact: true }).click();

    const revealHand = async () => {
      const button = page.getByRole("button", { name: /^I'm .+\. Reveal my hand$/ });
      if (await button.isVisible()) await button.click();
    };
    const chooseDice = async (dice: [number, number]) => {
      await page.evaluate(values => {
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
    };

    const reservedTarget = new Set([
      "vertex-27",
      ...board.edges.filter(edge => edge.vertexIds.includes("vertex-27")).flatMap(edge => edge.vertexIds),
    ]);
    let p3Round = 0;
    while (state.phase.type.startsWith("setup")) {
      await revealHand();
      const actor = state.activePlayerId;
      const legalVertices = legalSettlementVertices(state, actor);
      const vertexId = actor === "player-3" && p3Round++ === 1
        ? "vertex-27"
        : legalVertices.find(id => !reservedTarget.has(id))!;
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

    // Turn 1 Jordan (player-3): starts with 1 wool + 1 grain + 1 ore from vertex-27, rolls harmless 3, buys Golden alchemy.
    await revealHand();
    await chooseDice([1, 2]);
    await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
    const buildSection = page.getByRole("region", { name: "Build a little bigger", exact: true });
    const buildToggle = buildSection.getByRole("button", { name: "Build a little bigger", exact: true });
    if (await buildToggle.count() > 0 && (await buildToggle.getAttribute("aria-expanded")) === "false") {
      await buildToggle.click();
    }
    await buildSection.getByRole("button", { name: /^Buy a card\b/ }).click();
    await page.getByRole("dialog", { name: "Buy a development card?", exact: true }).getByRole("button", { name: "Buy", exact: true }).click();

    const handList = page.getByRole("region", { name: "Your development cards", exact: true });
    await expect(handList).toContainText("Golden alchemy");
    await page.getByRole("button", { name: /^End turn/ }).click();

    for (let step = 0; step < 2; step++) {
      await revealHand();
      await chooseDice([1, 2]);
      await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
      await page.getByRole("button", { name: /^End turn/ }).click();
    }

    // Turn 2 Jordan: play Golden alchemy, test cancellation, then transform volcano 5 into gold.
    await revealHand();
    await handList.getByRole("button", { name: /Golden alchemy/ }).click();
    const developmentDialog = page.getByRole("dialog", { name: "A card up your sleeve", exact: true });
    await expect(developmentDialog).toContainText("Choose a revealed volcano hex on the board and permanently transform it into a gold hex.");
    await developmentDialog.getByRole("button", { name: "Confirm Golden alchemy", exact: true }).click();

    await expect(page.getByRole("button", { name: "Cancel Golden alchemy", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Cancel Golden alchemy", exact: true }).click();
    await expect(handList).toContainText("Golden alchemy");

    await handList.getByRole("button", { name: /Golden alchemy/ }).click();
    await page.getByRole("dialog", { name: "A card up your sleeve", exact: true }).getByRole("button", { name: "Confirm Golden alchemy", exact: true }).click();
    await expect(page.locator(".volcano-artwork")).toHaveCount(3);
    await page.getByRole("button", { name: "Turn volcano 5 into gold", exact: true }).click();
    await page.getByRole("button", { name: "Confirm placement", exact: true }).click();

    await expect(page.locator(".volcano-artwork")).toHaveCount(2);
    await expect(page.locator('.board-surface [aria-label*="Gold, gold, roll 5"]')).toHaveCount(1);
    await expect(handList).toHaveCount(0);
  });

  test("shows +2 volcano gold rewards on board and dice tray, explains struck corners, and fits EN/JA and 320px mobile", async ({ page, isMobile }) => {
    test.slow();
    const VOLCANO_SEED = 6;
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/?map=23456789&variant=volcano-islands");

    const setupTab = page.getByRole("button", { name: "Setup", exact: true });
    if (await setupTab.isVisible()) await setupTab.click();
    await page.getByRole("combobox", { name: "Human players", exact: true }).selectOption("3");

    const board = createBoard(seededRandom("23456789"), "volcano-islands");
    let state = createGame(VOLCANO_PROFILES, lcgFromSeed(VOLCANO_SEED), board, "volcano-islands", 12);
    const firstRollerId = state.players[0]!.id;
    const mainVolcano = board.tiles.find(tile => tile.terrain === "volcano" && tile.islandId === "main")!;
    const volcanoNumber = mainVolcano.number!;
    const matchingVolcanoes = board.tiles.filter(tile => tile.terrain === "volcano" && tile.number === volcanoNumber);
    const mainVolcanoIndex = matchingVolcanoes.findIndex(tile => tile.id === mainVolcano.id);
    const volcanoSelectionDraw = matchingVolcanoes.length > 1 ? [(mainVolcanoIndex + 0.5) / matchingVolcanoes.length] : [];
    const volcanoDice: [number, number] = volcanoNumber <= 7 ? [1, volcanoNumber - 1] : [volcanoNumber - 6, 6];
    const safeNumber = volcanoNumber === 12 ? 2 : 12;
    const safeDice: [number, number] = safeNumber === 12 ? [6, 6] : [1, 1];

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
    }, VOLCANO_SEED);
    await page.getByRole("button", { name: "Let's settle in", exact: true }).click();

    const navigation = page.getByRole("navigation", { name: "Game views" });
    const showView = async (view: "hand" | "board") => {
      if (await navigation.isVisible()) {
        await navigation.getByRole("button", { name: view, exact: true }).click();
      }
    };
    const revealHand = async () => {
      const button = page.getByRole("button", { name: /^I'm .+\. Reveal my hand$/ });
      if (await button.isVisible()) await button.click();
    };
    const queueDraws = async (draws: number[]) => {
      await page.evaluate(values => {
        let index = 0;
        Object.defineProperty(crypto, "getRandomValues", {
          configurable: true,
          value: (target: Uint32Array) => {
            for (let position = 0; position < target.length; position++) {
              const fraction = values[index++] ?? 0;
              target[position] = Math.floor(fraction * 0x100000000);
            }
            return target;
          },
        });
      }, draws);
    };

    const tilesById = new Map(board.tiles.map(tile => [tile.id, tile]));
    const verticesById = new Map(board.vertices.map(vertex => [vertex.id, vertex]));
    const targetCorner = mainVolcano.vertexIds.find(id =>
      verticesById.get(id)!.tileIds.every(tileId => tileId === mainVolcano.id || tilesById.get(tileId)!.number !== volcanoNumber),
    ) ?? mainVolcano.vertexIds[0]!;
    const targetCornerIndex = mainVolcano.vertexIds.indexOf(targetCorner);
    const missCornerIndex = (targetCornerIndex + 3) % mainVolcano.vertexIds.length;
    const reservedTarget = new Set([
      targetCorner,
      ...board.edges.filter(edge => edge.vertexIds.includes(targetCorner)).flatMap(edge => edge.vertexIds),
    ]);
    let firstRollerPlacements = 0;
    while (state.phase.type.startsWith("setup")) {
      await revealHand();
      await showView("board");
      const actor = state.activePlayerId;
      const legalVertices = legalSettlementVertices(state, actor);
      const vertexId = actor === firstRollerId && firstRollerPlacements++ === 0
        ? targetCorner
        : legalVertices.find(id =>
            !reservedTarget.has(id) &&
            !mainVolcano.vertexIds.includes(id) &&
            verticesById.get(id)!.tileIds.every(tileId => tilesById.get(tileId)!.number !== volcanoNumber),
          ) ??
          legalVertices.find(id => !reservedTarget.has(id) && !mainVolcano.vertexIds.includes(id)) ??
          legalVertices[0]!;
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

    // Turn 1: First roller rolls volcano number; strike hits empty corner while targetCorner survives -> +2 gold harvest chip & Gold +2 in dice tray.
    await revealHand();
    await showView("hand");
    await queueDraws([
      (volcanoDice[0] - 0.5) / 6,
      (volcanoDice[1] - 0.5) / 6,
      ...volcanoSelectionDraw,
      0 / 3,
      (missCornerIndex + 0.5) / mainVolcano.vertexIds.length,
    ]);
    await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
    await showView("board");
    await expect(page.locator(".board-harvest-chip", { hasText: "+2" }).first()).toBeVisible();
    await expect(page.getByRole("img", { name: new RegExp(`Volcano, volcano, roll ${volcanoNumber}.*produced resources this roll`) })).toBeVisible();
    await expect(page.locator(".board-harvest-chip")).toHaveCount(0);

    await showView("hand");
    const summary = page.getByRole("region", { name: "Roll result", exact: true });
    await expect(summary).toHaveAttribute("data-stage", "complete");
    await expect(summary.getByRole("listitem", { name: "Gold +2", exact: true })).toBeVisible();
    await expect(summary.getByText("You received no resources this roll.", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Choose 2 gold resources", exact: true })).toBeVisible();
    await expect(page.getByText("Pick any available resource cards from the bank.", { exact: true })).toBeVisible();

    if (isMobile) {
      await page.setViewportSize({ width: 320, height: 568 });
      const overflowEn = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      expect(overflowEn).toBe(false);
    }

    // Switch to Japanese and verify translated gold chip & instructions without overflow.
    await page.getByRole("button", { name: "Game", exact: true }).click();
    await page.getByRole("combobox", { name: "Language", exact: true }).selectOption("ja");
    await page.keyboard.press("Escape");
    const jaSummary = page.getByRole("region", { name: "サイコロの結果", exact: true });
    await expect(jaSummary.getByRole("listitem", { name: "金 +2", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "金鉱から資源を2枚選ぶ", exact: true })).toBeVisible();
    await expect(page.getByText("銀行にある好きな資源カードを選んでください。", { exact: true })).toBeVisible();
    if (isMobile) {
      const overflowJa = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      expect(overflowJa).toBe(false);
    }

    // Switch back to English, collect 2 gold cards, and cycle turns back to the first roller.
    await page.getByRole("button", { name: "ゲーム", exact: true }).click();
    await page.getByRole("combobox", { name: "言語", exact: true }).selectOption("en");
    await page.keyboard.press("Escape");
    const goldPicker = page.getByRole("region", { name: "Choose 2 gold resources", exact: true });
    await goldPicker.getByRole("button", { name: "Add Wood", exact: true }).click();
    await goldPicker.getByRole("button", { name: "Add Brick", exact: true }).click();
    await goldPicker.getByRole("button", { name: "Collect 2 resources", exact: true }).click();
    await page.getByRole("button", { name: /^End turn/ }).click();

    for (let step = 0; step < 2; step++) {
      await revealHand();
      await queueDraws([(safeDice[0] - 0.5) / 6, (safeDice[1] - 0.5) / 6]);
      await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
      await page.getByRole("button", { name: /^End turn/ }).click();
    }

    // Turn 2: First roller rolls volcano number again; lava strikes targetCorner directly -> explicit lava-struck message in dice tray.
    await revealHand();
    await showView("hand");
    await queueDraws([
      (volcanoDice[0] - 0.5) / 6,
      (volcanoDice[1] - 0.5) / 6,
      ...volcanoSelectionDraw,
      0 / 3,
      (targetCornerIndex + 0.5) / mainVolcano.vertexIds.length,
    ]);
    await page.getByRole("button", { name: "Roll the dice", exact: true }).click();
    await expect(summary).toHaveAttribute("data-stage", "complete");
    await expect(summary.getByText("Struck by lava — no gold produced.", { exact: true })).toBeVisible();
    await expect(summary.getByText("You received no resources this roll.", { exact: true })).toHaveCount(0);
    await expect(page.locator(".board-harvest-chip")).toHaveCount(0);

    await page.getByRole("button", { name: "Game", exact: true }).click();
    await page.getByRole("combobox", { name: "Language", exact: true }).selectOption("ja");
    await page.keyboard.press("Escape");
    await expect(jaSummary.getByText("溶岩が直撃したため、金は産出されませんでした。", { exact: true })).toBeVisible();
    if (isMobile) {
      const overflowStruck = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      expect(overflowStruck).toBe(false);
    }
  });
});
