// Abliterato brand build: one source of truth for the mark, the app icon, favicons, the OG image and the DMG background.
//
//   bun run brand            renders everything into brand/dist and copies the deliverables into app/ and web/
//   bun run brand -- --icon  renders only the app icon (fast loop while tuning brand/icon.html)
//   bun run brand -- --mark  renders only the logo files; --og and --dmg do the same for the card and the disk image
//
// The mark is the mascot drawn in brand/mascot.ts, on a transparent ground; only the wordmark uses a font. Small sizes
// use its heavier optical cuts. The same paths become the animated figure in app/src/renderer/mascot-art.js.
// Only app icons set the mascot on the gradient squircle, a glass tile that Chromium rasterises from icon.html.

import { chmod, copyFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser } from "playwright";
import { mascotArt, mascotGlyph, type Detail, type Glyph } from "./mascot";
import { pages, TAGLINE } from "../web/src/site/content";
import { allPages, escapeHtml, SOCIAL_IMAGE, socialImage } from "../web/src/site/seo";

const BRAND = import.meta.dir;
const ROOT = path.resolve(BRAND, "..");
const DIST = path.join(BRAND, "dist");
const FONT = path.join(ROOT, "app", "assets", "fonts", "cardo.woff2"); // wordmark only (OG, DMG background)

const only = new Set(process.argv.slice(2).map((a) => a.replace(/^--/, "")));
const wants = (name: string): boolean => only.size === 0 || only.has(name);

/** Apple-style continuous-corner squircle as a closed SVG path on a w×h box. n≈5 matches the app-icon grid closely. */
function squirclePath(w: number, h: number, n = 5, steps = 720): string {
  const a = w / 2;
  const b = h / 2;
  const pts: string[] = [];
  for (let i = 0; i < steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    const c = Math.cos(t);
    const s = Math.sin(t);
    const x = a + Math.sign(c) * a * Math.abs(c) ** (2 / n);
    const y = b + Math.sign(s) * b * Math.abs(s) ** (2 / n);
    pts.push(`${x.toFixed(2)} ${y.toFixed(2)}`);
  }
  return `M${pts.join("L")}Z`;
}

/** How much of the app icon's height the mascot fills. Small icons let it stand a little taller. */
const COVER: Record<Detail, number> = { full: 0.72, medium: 0.74, small: 0.78, tiny: 0.84 };

/** Centres a glyph on a square of `size`, filling `cover` of its height. */
function place(glyph: Glyph, size: number, cover: number): string {
  const scale = (size * cover) / glyph.height;
  const x = (size - glyph.width * scale) / 2;
  const y = (size - glyph.height * scale) / 2;
  return `translate(${x.toFixed(2)} ${y.toFixed(2)}) scale(${scale.toFixed(5)})`;
}

/** The bare mascot centred on a transparent square, for favicons and other square slots. */
function squareSvg(detail: Detail, size = 1024): string {
  const glyph = mascotGlyph(detail);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">
  <g transform="${place(glyph, size, 1)}">${glyph.markup}</g>
</svg>
`;
}

/** The bare mascot on transparent in its own proportions, with `air` of its height as padding. */
function markSvg(glyph: Glyph, air = 0): string {
  const pad = glyph.height * air;
  const w = glyph.width + pad * 2;
  const h = glyph.height + pad * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w.toFixed(2)} ${h.toFixed(2)}" width="${w.toFixed(0)}" height="${h.toFixed(0)}">
  <g transform="translate(${pad.toFixed(2)} ${pad.toFixed(2)})">${glyph.markup}</g>
</svg>
`;
}

async function readTemplate(name: string, vars: Record<string, string>): Promise<string> {
  let html = await Bun.file(path.join(BRAND, name)).text();
  for (const [key, value] of Object.entries(vars)) {
    html = html.replaceAll(`{{${key}}}`, value);
  }
  return html;
}

async function render(
  browser: Browser,
  html: string,
  out: string,
  width: number,
  height: number,
  scale = 1,
  omitBackground = true,
): Promise<void> {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  await page.goto(`file://${path.join(DIST, "_render.html")}`);
  await page.setContent(html, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: out, omitBackground, type: "png", clip: { x: 0, y: 0, width, height } });
  await page.close();
}

async function sips(args: string[]): Promise<void> {
  const proc = Bun.spawn(["/usr/bin/sips", ...args], { stdout: "ignore", stderr: "pipe" });
  const code = await proc.exited;
  if (code !== 0) {
    throw new Error(`sips ${args.join(" ")} failed: ${await new Response(proc.stderr).text()}`);
  }
}

async function resize(src: string, out: string, px: number): Promise<void> {
  await copyFile(src, out);
  await sips(["-z", String(px), String(px), out]);
}

async function buildIcns(source: (px: number) => Promise<string>, out: string): Promise<void> {
  const set = path.join(DIST, "icon.iconset");
  await rm(set, { recursive: true, force: true });
  await mkdir(set, { recursive: true });
  const sizes: [string, number][] = [
    ["icon_16x16.png", 16],
    ["icon_16x16@2x.png", 32],
    ["icon_32x32.png", 32],
    ["icon_32x32@2x.png", 64],
    ["icon_128x128.png", 128],
    ["icon_128x128@2x.png", 256],
    ["icon_256x256.png", 256],
    ["icon_256x256@2x.png", 512],
    ["icon_512x512.png", 512],
    ["icon_512x512@2x.png", 1024],
  ];
  for (const [name, px] of sizes) {
    await resize(await source(px), path.join(set, name), px);
  }
  const proc = Bun.spawn(["/usr/bin/iconutil", "-c", "icns", set, "-o", out], { stderr: "pipe" });
  if ((await proc.exited) !== 0) {
    throw new Error(`iconutil failed: ${await new Response(proc.stderr).text()}`);
  }
}

async function main(): Promise<void> {
  await mkdir(DIST, { recursive: true });
  await Bun.write(path.join(DIST, "_render.html"), "<!doctype html><title>render</title>");
  await Bun.write(path.join(BRAND, "mark.svg"), markSvg(mascotGlyph("full"), 0.04));
  await Bun.write(
    path.join(ROOT, "app", "src", "renderer", "mascot-art.js"),
    `// Generated by \`bun run brand\` from brand/mascot.ts. Do not edit.\nexport const mascotArt = ${JSON.stringify(mascotArt(), null, 1)};\n`,
  );
  const vars = {
    SQUIRCLE: squirclePath(1024, 1024),
    FONT_URL: `data:font/woff2;base64,${Buffer.from(await Bun.file(FONT).arrayBuffer()).toString("base64")}`,
    TAGLINE,
  };

  const browser = await chromium.launch();
  // Each 1024 px master is rendered once and resized from there.
  const masters = new Map<string, Promise<string>>();
  const master = (out: string, html: () => Promise<string>): Promise<string> => {
    const made =
      masters.get(out) ??
      html()
        .then((page) => render(browser, page, out, 1024, 1024))
        .then(() => out);
    masters.set(out, made);
    return made;
  };
  // The app icon: the mascot on the glass squircle. `bleed` fills the canvas for platforms that add their own mask.
  const glass = (detail: Detail, bleed = false): Promise<string> =>
    master(path.join(DIST, `${bleed ? "tile" : "icon"}-${detail}.png`), () => {
      const glyph = mascotGlyph(detail);
      return readTemplate("icon.html", {
        ...vars,
        MASCOT_MARKUP: glyph.markup,
        MASCOT_XFORM: place(glyph, 1024, COVER[detail]),
        BLEED: bleed ? "1" : "0",
      });
    });
  // The logo everywhere else: the mascot alone, on a transparent square.
  const bare = (detail: Detail): Promise<string> =>
    master(path.join(DIST, `mark-${detail}.png`), async () => `<body style="margin:0">${squareSvg(detail)}`);
  // Pick the cut by how large a raster is usually shown, not by its pixel size.
  const cut = (px: number): Detail => (px <= 32 ? "tiny" : px <= 64 ? "small" : px <= 256 ? "medium" : "full");
  try {
    if (wants("icon")) {
      const icon = await glass("full");
      await mkdir(path.join(ROOT, "app", "build"), { recursive: true });
      await copyFile(icon, path.join(ROOT, "app", "build", "icon_1024.png"));
      await buildIcns((px) => glass(cut(px)), path.join(ROOT, "app", "build", "icon.icns"));
      // Windows takes the executable's icon from an .ico; Linux shows a PNG on the window and in the task switcher.
      const windows = path.join(DIST, "icon-256.png");
      await resize(await glass("medium"), windows, 256);
      await sips(["-s", "format", "ico", windows, "--out", path.join(ROOT, "app", "build", "icon.ico")]);
      await resize(await glass("medium"), path.join(ROOT, "app", "assets", "icon.png"), 512);
      const pub = path.join(ROOT, "web", "public");
      await mkdir(pub, { recursive: true });
      // Home-screen and install icons for the site.
      await resize(await glass("medium", true), path.join(pub, "apple-touch-icon.png"), 180);
      await resize(await glass("medium", true), path.join(pub, "icon-192.png"), 192);
      await resize(await glass("medium", true), path.join(pub, "icon-512.png"), 512);
      await copyFile(icon, path.join(pub, "icon-1024.png"));
      await resize(await glass("medium"), path.join(pub, "icon-256.png"), 256);
      console.log("icon: app/build/icon.{icns,ico}, app/build/icon_1024.png, app/assets/icon.png, web/public/icon-*");
    }
    if (wants("mark")) {
      const assets = path.join(ROOT, "app", "assets");
      const pub = path.join(ROOT, "web", "public");
      await mkdir(assets, { recursive: true });
      await mkdir(pub, { recursive: true });
      // Beside the wordmark: 36 px tall on the site, 24 px in the app.
      await Bun.write(path.join(pub, "mark.svg"), markSvg(mascotGlyph("small")));
      await Bun.write(path.join(assets, "mark.svg"), markSvg(mascotGlyph("tiny")));
      // A square for the tray (18 px) and the server's index page (32 px).
      await resize(await bare("tiny"), path.join(assets, "mark@2x.png"), 64);
      await Bun.write(path.join(pub, "favicon.svg"), squareSvg("tiny"));
      await resize(await bare("tiny"), path.join(pub, "favicon-16.png"), 16);
      await resize(await bare("tiny"), path.join(pub, "favicon-32.png"), 32);
      // Browsers ask for /favicon.ico when a page names no icon, as the development shell does.
      await sips(["-s", "format", "ico", path.join(pub, "favicon-32.png"), "--out", path.join(pub, "favicon.ico")]);
      console.log("mark: app/assets/mark*, web/public/mark.svg, web/public/favicon*");
    }
    if (wants("og")) {
      const pub = path.join(ROOT, "web", "public");
      await mkdir(pub, { recursive: true });
      // A card is usually seen at half size or less: the standing mascot is about 150 px tall, the wordmark's 30 px.
      const svg = (detail: Detail): string =>
        `data:image/svg+xml;base64,${Buffer.from(markSvg(mascotGlyph(detail))).toString("base64")}`;
      await rm(path.join(pub, "og"), { recursive: true, force: true });
      await mkdir(path.join(pub, "og"), { recursive: true });
      // One card per page, from the page's own headline, description and facts.
      for (const page of allPages) {
        const { headline, facts } = page.card;
        const card = await readTemplate("og.html", {
          ...vars,
          MARK_SVG: svg("small"),
          MASCOT_SVG: svg("medium"),
          ADDRESS: escapeHtml(`abliterato.com${page.path === "/" || !pages.includes(page) ? "" : page.path}`),
          HEADLINE: escapeHtml(headline),
          HEADLINE_SIZE: headline.length <= 16 ? "104" : headline.length <= 24 ? "92" : "80",
          DESCRIPTION: escapeHtml(page.description),
          FACTS: facts.map((fact) => `<span>${escapeHtml(fact)}</span>`).join(""),
        });
        const { width, height } = SOCIAL_IMAGE;
        await render(browser, card, path.join(pub, socialImage(page)), width, height, 1, false);
      }
      console.log(`og: web/public/og.png and ${allPages.length - 1} cards in web/public/og/`);
    }
    if (wants("pattern")) {
      // Freeze four poses from the desktop rig into one small repeating tile, with no runtime animation.
      const art = mascotArt();
      const poses = await Bun.file(path.join(ROOT, "app/src/renderer/mascot.css")).text();
      const tile = `<style>${poses}
        * { box-sizing: border-box; } body { margin:0; background:transparent; }
        .mascot { position:absolute; --mascot-size:48px; }
        .mascot * { animation-play-state:paused !important; }
        [data-state=greet] { left:14px; top:19px; transform:rotate(-10deg); }
        [data-state=greet] .m-hand { animation-delay:-180ms; }
        [data-state=greet] .m-dot { opacity:0; animation:none !important; }
        [data-state=greet] .m-arc { opacity:1; animation:none !important; }
        [data-state=thinking] { left:124px; top:14px; transform:rotate(9deg); }
        [data-state=sleeping] { left:60px; top:99px; transform:rotate(10deg); }
        [data-state=talking] { left:169px; top:103px; transform:rotate(-7deg); }
        [data-state=talking] .m-voice { opacity:1; } [data-state=talking] .m-smile { opacity:0; }
      </style>${art.defs}${["greet", "thinking", "sleeping", "talking"].map((mood) => `<span class="mascot" data-detail="small" data-state="${mood}">${art.rig.small}</span>`).join("")}`;
      await render(browser, tile, path.join(ROOT, "web/public/mascot-pattern.png"), 216, 168, 2, true);
    }
    if (wants("dmg")) {
      const out = path.join(ROOT, "app", "build");
      await mkdir(out, { recursive: true });
      const html = await readTemplate("dmg.html", vars);
      await render(browser, html, path.join(out, "dmg-background.png"), 660, 400, 1, false);
      await render(browser, html, path.join(out, "dmg-background@2x.png"), 660, 400, 2, false);
      console.log("dmg: app/build/dmg-background.png, app/build/dmg-background@2x.png");
    }
  } finally {
    await browser.close();
  }
  await chmod(path.join(BRAND, "mark.svg"), 0o644);
}

await main();
