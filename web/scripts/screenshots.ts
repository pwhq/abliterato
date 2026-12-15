// Full-page screenshots of the built site at desktop and phone widths, for a visual check.
//   bun web/scripts/screenshots.ts [outDir] [baseUrl]
// Starts the preview server itself when no baseUrl is given.

import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { serveStatic } from "../lib/static";

const outDir = process.argv[2] ?? path.join(import.meta.dir, "..", ".build", "screenshots");
let baseUrl = process.argv[3];
let server: ReturnType<typeof Bun.serve> | undefined;
if (!baseUrl) {
  const directory = new URL("../dist/", import.meta.url);
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => serveStatic(request, directory, true) });
  baseUrl = server.url.toString().replace(/\/$/, "");
}
await mkdir(outDir, { recursive: true });

const browser = await chromium.launch();
const viewports = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "phone", width: 390, height: 844 },
];
for (const scheme of ["light", "dark"] as const) {
  for (const viewport of viewports) {
    for (const page of ["/", "/agents", "/privacy"]) {
      const tab = await browser.newPage({ viewport, colorScheme: scheme, deviceScaleFactor: 1 });
      await tab.goto(`${baseUrl}${page}`, { waitUntil: "networkidle" });
      await tab.evaluate(() => document.fonts.ready);
      await tab.waitForTimeout(1300);
      if (page === "/") {
        await tab.screenshot({ path: path.join(outDir, `home-fold-${viewport.name}-${scheme}.png`) });
      }
      // Scroll through so lazily loaded images are in the full-page capture.
      await tab.evaluate(async () => {
        for (let y = 0; y < document.documentElement.scrollHeight; y += 600) {
          window.scrollTo(0, y);
          await new Promise((resolve) => setTimeout(resolve, 60));
        }
        window.scrollTo(0, 0);
      });
      await tab.waitForLoadState("networkidle");
      await tab.waitForTimeout(1000);
      const scrollWidth = await tab.evaluate(() => document.documentElement.scrollWidth);
      if (scrollWidth > viewport.width) {
        console.warn(`${page} at ${viewport.name}/${scheme}: horizontal overflow (${scrollWidth} > ${viewport.width})`);
      }
      const file = path.join(outDir, `${page === "/" ? "home" : page.slice(1)}-${viewport.name}-${scheme}.png`);
      await tab.screenshot({ path: file, fullPage: true });
      console.log(file);
      await tab.close();
    }
  }
}
await browser.close();
await server?.stop(true);
