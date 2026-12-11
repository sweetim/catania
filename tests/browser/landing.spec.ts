import { expect, test, type Page } from "@playwright/test";

const ENGLISH_TITLE = "Catania — Free Shared-Board Catan-Style Strategy Game Online";
const JAPANESE_TITLE = "Catania — 無料の共有ボード＆全8シナリオ対応カタン風戦略ゲーム";
const HERO_HEADING_ENGLISH = "One shared table. Private phones. Every expansion free.";
const HERO_HEADING_JAPANESE = "1つの共有ボード。各自のスマホに手札。全拡張が無料。";

type StructuredDataSchema = {
  "@context": string;
  "@type": string[];
  name: string;
  url: string;
  isAccessibleForFree: boolean;
  inLanguage: string[];
  offers: {
    "@type": string;
    price: string;
    priceCurrency: string;
  };
};

async function expectNoHorizontalOverflow(page: Page) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    .toBe(true);
}

test("first-time visitor sees the landing page with dual-pillar hero, populated board, private phone hand, and twists", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));

  await page.goto("/");

  await expect(page.locator(".landing-shell")).toBeVisible();
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.locator("h1")).toHaveText(HERO_HEADING_ENGLISH);
  await expect(page.getByRole("button", { name: "Play Now — Free in Browser", exact: true }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Host Shared Table", exact: true }).first()).toBeVisible();

  const boardStage = page.locator(".landing-board-stage");
  await expect(boardStage).toBeVisible();
  await expect(boardStage.locator(".terrain-hex")).toHaveCount(19);
  expect(await boardStage.locator('[role="img"][aria-label*="city"], [role="img"][aria-label*="settlement"]').count()).toBeGreaterThanOrEqual(6);
  expect(await boardStage.locator('[role="img"][aria-label*="road"]').count()).toBeGreaterThanOrEqual(6);

  const phoneHand = page.locator(".landing-phone-hand");
  await expect(phoneHand).toBeVisible();
  await expect(phoneHand).toHaveAttribute("data-theme", "illustrated");
  await expect(phoneHand).toContainText("Private phone hand");
  await expect(phoneHand).toContainText("QR join");

  const scenariosSection = page.locator("#scenarios");
  await expect(scenariosSection.locator(".landing-twist-card")).toHaveCount(4);
  for (const scenarioName of [
    "Original",
    "Heading for New Shores",
    "Four Islands",
    "Fog Islands",
    "Foggy World",
    "Mystery World",
    "Volcano Islands",
    "Custom World",
  ]) {
    await expect(scenariosSection).toContainText(scenarioName);
  }

  const sharedTableSection = page.locator("#shared-table");
  await expect(sharedTableSection).toContainText("Open the Shared Board");
  await expect(sharedTableSection).toContainText("Friends Scan the QR Code");
  await expect(sharedTableSection).toContainText("Private Hands, Live Table");

  expect(pageErrors).toEqual([]);
});

test("switching board themes in the hero preview updates both the board and private phone hand cleanly", async ({ page }) => {
  await page.goto("/");

  const landingShell = page.locator(".landing-shell");
  const phoneHand = page.locator(".landing-phone-hand");
  const themeGroup = page.getByRole("group", { name: "Choose a board theme", exact: true });
  const illustratedButton = themeGroup.getByRole("button", { name: "Illustrated Island", exact: true });
  const spaceButton = themeGroup.getByRole("button", { name: "Space Frontier", exact: true });
  const underwaterButton = themeGroup.getByRole("button", { name: "Underwater Colonies", exact: true });

  await expect(themeGroup.getByRole("button")).toHaveCount(6);
  await expect(landingShell).toHaveAttribute("data-theme", "illustrated");
  await expect(phoneHand).toHaveAttribute("data-theme", "illustrated");
  await expect(illustratedButton).toHaveAttribute("aria-pressed", "true");

  await spaceButton.click();
  await expect(landingShell).toHaveAttribute("data-theme", "space");
  await expect(phoneHand).toHaveAttribute("data-theme", "space");
  await expect(spaceButton).toHaveAttribute("aria-pressed", "true");
  await expect(illustratedButton).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".landing-preview-card")).toContainText("Space Frontier");
  await expect(page.locator(".landing-board-stage .terrain-hex")).toHaveCount(19);

  await underwaterButton.click();
  await expect(landingShell).toHaveAttribute("data-theme", "underwater");
  await expect(phoneHand).toHaveAttribute("data-theme", "underwater");
  await expect(underwaterButton).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".landing-board-stage .terrain-hex")).toHaveCount(19);
});

test("switching between English and Japanese updates landing copy and SEO metadata", async ({ page }) => {
  await page.goto("/");

  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page).toHaveTitle(ENGLISH_TITLE);
  await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", /Host a shared-board table with QR private phone hands/);
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", ENGLISH_TITLE);
  await expect(page.locator('meta[property="og:locale"]')).toHaveAttribute("content", "en_US");

  await page.locator("header").getByRole("combobox", { name: "Language", exact: true }).selectOption("ja");

  await expect(page.locator("html")).toHaveAttribute("lang", "ja");
  await expect(page.locator("h1")).toHaveText(HERO_HEADING_JAPANESE);
  await expect(page.getByRole("button", { name: "今すぐブラウザーで無料プレイ", exact: true }).first()).toBeVisible();
  await expect(page).toHaveTitle(JAPANESE_TITLE);
  await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", /QRコードで手札を分ける共有ボード対戦/);
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", JAPANESE_TITLE);
  await expect(page.locator('meta[property="og:locale"]')).toHaveAttribute("content", "ja_JP");

  await page.locator("header").getByRole("combobox", { name: "言語", exact: true }).selectOption("en");

  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator("h1")).toHaveText(HERO_HEADING_ENGLISH);
  await expect(page).toHaveTitle(ENGLISH_TITLE);
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", ENGLISH_TITLE);
  await expect(page.locator('meta[property="og:locale"]')).toHaveAttribute("content", "en_US");
});

test("exposes complete SEO tags, valid JSON-LD, robots.txt, and sitemap.xml", { tag: "@desktop-only" }, async ({ page, request }) => {
  await page.goto("/");

  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://catania.timx.co/");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "index, follow");
  await expect(page.locator('meta[property="og:type"]')).toHaveAttribute("content", "website");
  await expect(page.locator('meta[property="og:site_name"]')).toHaveAttribute("content", "Catania");
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", ENGLISH_TITLE);
  await expect(page.locator('meta[property="og:description"]')).toHaveAttribute("content", /Host a shared-board table with QR private phone hands/);
  await expect(page.locator('meta[property="og:url"]')).toHaveAttribute("content", "https://catania.timx.co/");
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute("content", "https://catania.timx.co/icons/icon-512.png");
  await expect(page.locator('meta[property="og:locale"]')).toHaveAttribute("content", "en_US");
  await expect(page.locator('meta[property="og:locale:alternate"]')).toHaveAttribute("content", "ja_JP");
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute("content", "summary");
  await expect(page.locator('meta[name="twitter:title"]')).toHaveAttribute("content", ENGLISH_TITLE);
  await expect(page.locator('meta[name="twitter:description"]')).toHaveAttribute("content", /Host a shared-board table with QR private phone hands/);
  await expect(page.locator('meta[name="twitter:image"]')).toHaveAttribute("content", "https://catania.timx.co/icons/icon-512.png");

  const structuredDataText = await page.locator('script[type="application/ld+json"]').textContent();
  expect(structuredDataText).toBeTruthy();
  const structuredData = JSON.parse(structuredDataText!) as StructuredDataSchema;
  expect(structuredData["@context"]).toBe("https://schema.org");
  expect(structuredData["@type"]).toEqual(expect.arrayContaining(["WebApplication", "VideoGame"]));
  expect(structuredData.name).toBe("Catania");
  expect(structuredData.isAccessibleForFree).toBe(true);
  expect(structuredData.inLanguage).toEqual(expect.arrayContaining(["en", "ja"]));
  expect(structuredData.offers.price).toBe("0");

  const robotsResponse = await request.get("/robots.txt");
  expect(robotsResponse.status()).toBe(200);
  expect(robotsResponse.headers()["content-type"]).toContain("text/plain");
  const robotsText = await robotsResponse.text();
  expect(robotsText).toContain("Allow: /");
  expect(robotsText).toContain("Sitemap: https://catania.timx.co/sitemap.xml");

  const sitemapResponse = await request.get("/sitemap.xml");
  expect(sitemapResponse.status()).toBe(200);
  expect(sitemapResponse.headers()["content-type"]).toContain("xml");
  const sitemapText = await sitemapResponse.text();
  expect(sitemapText).toContain("<loc>https://catania.timx.co/</loc>");
  expect(sitemapText).toContain("<loc>https://catania.timx.co/privacy.html</loc>");
  expect(sitemapText).toContain("<loc>https://catania.timx.co/support.html</loc>");
});

test("clicking the primary Play Now CTA enters ProfileGate in-place without reload", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".landing-shell")).toBeVisible();

  await page.evaluate(() => {
    (window as unknown as { __cataniaInPlaceCheck?: boolean }).__cataniaInPlaceCheck = true;
  });

  await page.getByRole("button", { name: "Play Now — Free in Browser", exact: true }).first().click();

  await expect(page.locator(".landing-shell")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Your player profile", exact: true })).toBeVisible();
  const preservedWindowState = await page.evaluate(
    () => (window as unknown as { __cataniaInPlaceCheck?: boolean }).__cataniaInPlaceCheck === true,
  );
  expect(preservedWindowState).toBe(true);
});

test.describe("landing page bypasses", () => {
  test("returning player with saved profile skips the landing page", { tag: "@desktop-only" }, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        "catania.profiles",
        JSON.stringify([{ id: "returning-player", name: "Alex", games: 1, wins: 1, totalPoints: 10, lastRecordedGameId: null }]),
      );
      localStorage.setItem("catania.profile.active", "returning-player");
    });
    await page.goto("/");

    await expect(page.locator(".landing-shell")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Let's settle in", exact: true })).toBeVisible();
  });

  test("replay map URL skips the landing page", { tag: "@desktop-only" }, async ({ page }) => {
    await page.goto("/?map=CATANIA1&variant=original");

    await expect(page.locator(".landing-shell")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Your player profile", exact: true })).toBeVisible();
  });

  test("multiplayer URL skips the landing page", { tag: "@desktop-only" }, async ({ page }) => {
    await page.routeWebSocket(/\/peerjs\?/, () => {});
    await page.goto("/?multiplayer=1");

    await expect(page.locator(".landing-shell")).toHaveCount(0);
    await expect(page.locator("h1")).not.toHaveText(HERO_HEADING_ENGLISH);
  });

  test("?play=1 skips the landing page", { tag: "@desktop-only" }, async ({ page }) => {
    await page.goto("/?play=1");

    await expect(page.locator(".landing-shell")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Your player profile", exact: true })).toBeVisible();
  });

  test("/play skips the landing page", { tag: "@desktop-only" }, async ({ page }) => {
    await page.goto("/play");

    await expect(page.locator(".landing-shell")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Your player profile", exact: true })).toBeVisible();
  });

  test("native mobile WebView skips the landing page", { tag: "@desktop-only" }, async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as {
        __CATANIA_NATIVE_APP__?: boolean;
        ReactNativeWebView?: { postMessage: (message: string) => void };
      }).__CATANIA_NATIVE_APP__ = true;
      (window as unknown as {
        ReactNativeWebView?: { postMessage: (message: string) => void };
      }).ReactNativeWebView = { postMessage: () => {} };
    });
    await page.goto("/");

    await expect(page.locator(".landing-shell")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Your player profile", exact: true })).toBeVisible();
  });

  test("standalone installed PWA skips the landing page", { tag: "@desktop-only" }, async ({ page }) => {
    await page.addInitScript(() => {
      const originalMatchMedia = window.matchMedia.bind(window);
      window.matchMedia = (query: string) => {
        if (query === "(display-mode: standalone)") {
          return {
            matches: true,
            media: query,
            onchange: null,
            addListener: () => {},
            removeListener: () => {},
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => false,
          } as MediaQueryList;
        }
        return originalMatchMedia(query);
      };
    });
    await page.goto("/");

    await expect(page.locator(".landing-shell")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Your player profile", exact: true })).toBeVisible();
  });
});

for (const layout of [
  { label: "desktop 1440x900", width: 1440, height: 900, language: "en" },
  { label: "desktop 1280x800", width: 1280, height: 800, language: "en" },
  { label: "narrow mobile 320x568 (en)", width: 320, height: 568, language: "en" },
  { label: "narrow mobile 320x568 (ja)", width: 320, height: 568, language: "ja" },
] as const) {
  test(`landing page has no horizontal overflow and visible primary CTA at ${layout.label}`, { tag: "@desktop-only" }, async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: layout.width, height: layout.height },
      locale: layout.language === "ja" ? "ja-JP" : "en-US",
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    try {
      const page = await context.newPage();
      await page.goto("/");

      await expect(page.locator(".landing-shell")).toBeVisible();
      const buttonLabel = layout.language === "ja"
        ? "今すぐブラウザーで無料プレイ"
        : "Play Now — Free in Browser";
      const primaryCallToAction = page.getByRole("button", { name: buttonLabel, exact: true }).first();
      await expect(primaryCallToAction).toBeVisible();
      const buttonBox = await primaryCallToAction.boundingBox();
      expect(buttonBox).not.toBeNull();
      expect(buttonBox!.x).toBeGreaterThanOrEqual(0);
      expect(buttonBox!.x + buttonBox!.width).toBeLessThanOrEqual(layout.width + 1);

      await expectNoHorizontalOverflow(page);
    } finally {
      await context.close();
    }
  });
}
