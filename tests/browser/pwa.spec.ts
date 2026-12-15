import { expect, test } from "@playwright/test";

type Manifest = {
  name: string;
  start_url: string;
  display: string;
  icons: Array<{ src: string; sizes: string; type: string; purpose: string }>;
};

test("serves the web app manifest, icons, and service worker", async ({ request }) => {
  const response = await request.get("/manifest.webmanifest");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("application/manifest+json");
  const manifest = (await response.json()) as Manifest;
  expect(manifest.name).toBe("Catania");
  expect(manifest.start_url).toBe("/");
  expect(manifest.display).toBe("standalone");
  const sizes = manifest.icons.map((icon) => icon.sizes);
  expect(sizes, "installable app icons").toContain("192x192");
  expect(sizes).toContain("512x512");

  for (const icon of manifest.icons) {
    const iconResponse = await request.get(icon.src);
    expect(iconResponse.status(), icon.src).toBe(200);
    expect(iconResponse.headers()["content-type"], icon.src).toContain("image/png");
  }

  const serviceWorker = await request.get("/sw.js");
  expect(serviceWorker.status()).toBe(200);
  expect(serviceWorker.headers()["content-type"]).toContain("javascript");
});

test("links the manifest and icons from the app shell", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/manifest.webmanifest");
  await expect(page.locator('link[rel="icon"][href="/favicon.svg"]')).toHaveCount(1);
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("href", "/apple-touch-icon.png");
  await expect(page).toHaveTitle(/Catania/);
});

test("registers the service worker and launches offline", async ({ page, context }) => {
  await page.goto("/");
  // A fresh device opens on the landing page; the offline check verifies the cached shell renders offline.
  await expect(page.getByRole("heading", { name: "One shared table. Private phones. Every expansion free.", exact: true })).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith("/sw.js") === true);
  // The registration hands the loaded asset URLs to the worker; wait until they are cached.
  await page.waitForFunction(async () => {
    const keys = await caches.keys();
    if (keys.length === 0) return false;
    const cache = await caches.open(keys[0]!);
    const requests = await cache.keys();
    return requests.some((request) => request.url.endsWith(".js")) && requests.some((request) => request.url.endsWith(".css"));
  });

  await context.setOffline(true);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "One shared table. Private phones. Every expansion free.", exact: true }),
    "cached shell renders offline",
  ).toBeVisible();
  await page.getByRole("button", { name: "Play Now — Free in Browser", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "Your player profile", exact: true })).toBeVisible();
});

test("sets immutable cache headers on hashed chunks and skips redundant asset fetches on repeat loads", async ({ page, request }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Your player profile" })).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith("/sw.js") === true);
  await page.waitForFunction(async () => {
    const cache = await caches.open("catania-v3");
    const requests = await cache.keys();
    return requests.some((request) => request.url.endsWith(".js")) && requests.some((request) => request.url.endsWith(".css"));
  });

  const cachedChunkPaths = await page.evaluate(async () => {
    const cache = await caches.open("catania-v3");
    const requests = await cache.keys();
    return requests
      .map((entry) => new URL(entry.url).pathname)
      .filter((pathname) => /^\/chunk-.*\.(js|css)$/.test(pathname));
  });
  expect(cachedChunkPaths.length).toBeGreaterThanOrEqual(2);
  for (const chunkPath of cachedChunkPaths) {
    const chunkResponse = await request.get(chunkPath);
    expect(chunkResponse.status()).toBe(200);
    expect(chunkResponse.headers()["cache-control"]).toContain("immutable");
    expect(chunkResponse.headers()["cache-control"]).toContain("max-age=31536000");
  }

  const assetRequestsOnReload: string[] = [];
  await page.route("**/*", (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith(".js") || pathname.endsWith(".css")) {
      assetRequestsOnReload.push(pathname);
    }
    return route.continue();
  });

  await page.reload();
  await expect(page.getByRole("heading", { name: "Your player profile" })).toBeVisible();
  await page.waitForTimeout(300);
  expect(assetRequestsOnReload.filter((pathname) => pathname !== "/sw.js")).toEqual([]);
});

test("serves static privacy policy and support pages in English and Japanese", async ({ page }) => {
  const privacyResponse = await page.goto("/privacy.html");
  expect(privacyResponse?.status()).toBe(200);
  expect(privacyResponse?.headers()["content-type"]).toContain("text/html");
  await expect(page.getByRole("heading", { name: "Privacy Policy (English)" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "プライバシーポリシー（日本語）" })).toBeVisible();

  const supportResponse = await page.goto("/support.html");
  expect(supportResponse?.status()).toBe(200);
  expect(supportResponse?.headers()["content-type"]).toContain("text/html");
  await expect(page.getByRole("heading", { name: "Support & FAQ (English)" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "サポート・よくある質問（日本語）" })).toBeVisible();
});

type AppleAppSiteAssociation = {
  applinks: {
    details: Array<{
      appIDs: string[];
      components: Array<Record<string, unknown>>;
    }>;
  };
};

type AndroidAssetLink = {
  relation: string[];
  target: {
    namespace: string;
    package_name: string;
    sha256_cert_fingerprints: string[];
  };
};

test("serves Universal Links and Android App Links association files as JSON", async ({ request }) => {
  const appleResponse = await request.get("/.well-known/apple-app-site-association");
  expect(appleResponse.status()).toBe(200);
  expect(appleResponse.headers()["content-type"]).toContain("application/json");
  const appleAssociation = (await appleResponse.json()) as AppleAppSiteAssociation;
  expect(appleAssociation.applinks.details[0]?.appIDs).toContain("GGZ6ZQ4MRD.co.timx.catania");
  expect(appleAssociation.applinks.details[0]?.components).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ "/": "/privacy.html", exclude: true }),
      expect.objectContaining({ "/": "/support.html", exclude: true }),
      expect.objectContaining({ "/": "/*" }),
    ]),
  );

  const androidResponse = await request.get("/.well-known/assetlinks.json");
  expect(androidResponse.status()).toBe(200);
  expect(androidResponse.headers()["content-type"]).toContain("application/json");
  const assetLinks = (await androidResponse.json()) as AndroidAssetLink[];
  expect(assetLinks[0]?.relation).toContain("delegate_permission/common.handle_all_urls");
  expect(assetLinks[0]?.target.namespace).toBe("android_app");
  expect(assetLinks[0]?.target.package_name).toBe("co.timx.catania");
  expect(assetLinks[0]?.target.sha256_cert_fingerprints).toEqual([
    "8A:BF:FF:E7:6F:2C:D3:23:CB:05:F1:5B:E3:79:FE:57:57:4E:D7:75:D1:59:19:BB:CC:04:70:20:A3:39:6B:0D",
    "8A:7A:A1:E5:8E:6D:03:BB:52:9C:5D:65:7E:31:30:D3:29:D3:54:D1:D0:9C:E2:BD:D5:2F:19:B9:23:B2:BB:B4",
    "03:F3:16:99:46:22:78:89:88:73:BC:33:BE:25:95:38:44:18:3F:51:B5:36:8C:EF:D2:64:FA:97:CD:90:B3:89",
    "20:6D:F0:A9:1E:86:CB:8C:46:AB:FC:07:A8:92:F9:FC:52:E7:C8:07:55:92:BE:17:58:8C:27:41:D4:5F:F9:57",
  ]);
});
