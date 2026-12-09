/**
 * Serves the production bundle in dist/ for local preview and the PWA browser tests.
 * Run `bun run build` first: `PORT=4180 bun run scripts/serve-dist.ts`.
 */
import path from "node:path";
import { serve } from "bun";

const dist = path.join(process.cwd(), "dist");

const server = serve({
  port: Number(process.env.PORT ?? 4180),
  routes: {
    "/*": async (request) => {
      const pathname = decodeURIComponent(new URL(request.url).pathname);
      const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      if (relative.includes("..")) return new Response(null, { status: 404 });
      const file = Bun.file(path.join(dist, relative));
      if (await file.exists()) {
        const headers: Record<string, string> =
          relative === "sw.js" || relative === "index.html"
            ? { "Cache-Control": "no-cache" }
            : /^chunk-.*\.(js|css|map)$/.test(relative)
              ? { "Cache-Control": "public, max-age=31536000, immutable" }
              : { "Cache-Control": "public, max-age=3600" };
        if (relative === ".well-known/apple-app-site-association" || relative === ".well-known/assetlinks.json") {
          headers["Content-Type"] = "application/json";
        }
        return new Response(file, { headers });
      }
      return new Response(Bun.file(path.join(dist, "index.html")), {
        headers: { "Cache-Control": "no-cache" },
      });
    },
  },
});

console.log(`Dist server running at ${server.url}`);
