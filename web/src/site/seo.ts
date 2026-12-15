import {
  AUTHOR_NAME,
  DESCRIPTION,
  INSTALL_COMMAND,
  notFoundPage,
  pages,
  SITE_NAME,
  TAGLINE,
  type SitePage,
} from "./content";
import { downloadChoices, downloadUrl, downloads, platforms, publishedPlatforms, release } from "./release";
import { canonicalOrigin, type EnvSource, isLoopbackHost, isPreviewDeployment, readEnv } from "../../lib/env";

export interface SeoConfig {
  /** The public origin, or "" for a local build. */
  readonly origin: string;
  /** Only production on a real HTTPS origin is indexable. */
  readonly indexable: boolean;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function absolute(origin: string, path: string): string {
  return origin ? new URL(path, origin).toString() : path;
}

export function resolveSeoConfig(source?: EnvSource): SeoConfig {
  const env = readEnv(source);
  const value = canonicalOrigin(env);
  if (!value) {
    return { origin: "", indexable: false };
  }
  const url = new URL(value);
  if (
    !/^https?:$/.test(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw new Error("SITE_URL must be an HTTP(S) origin without a path, query, or credentials.");
  }
  return {
    origin: url.origin,
    indexable:
      url.protocol === "https:" &&
      !isLoopbackHost(url.hostname) &&
      !isPreviewDeployment(env) &&
      env.SEO_NOINDEX !== "1",
  };
}

export function documentTitle(page: SitePage): string {
  if (page.seoTitle) {
    return page.seoTitle;
  }
  return page.path === "/" ? `${SITE_NAME}: ${page.title.replace(/\.$/, "")}` : `${page.title} | ${SITE_NAME}`;
}

export const SOCIAL_IMAGE = { width: 1200, height: 630 } as const;

/** Each page has its own card, rendered by `bun run brand -- --og`. The home card keeps its original address. */
export function socialImage(page: SitePage): string {
  return page.path === "/" ? "/og.png" : `/og${page.path}.png`;
}

/** What the card shows: the wordmark, the page's headline and its facts. */
export function socialImageAlt(page: SitePage): string {
  return [`${SITE_NAME}: ${page.card.headline}`, ...page.card.facts].join(". ");
}

/** Replaces the shell's <title>: title, description, robots, canonical, icons, manifest and social cards. */
export function renderHead(page: SitePage, config: SeoConfig): string {
  const title = escapeHtml(documentTitle(page));
  const description = escapeHtml(page.seoDescription ?? page.description);
  const url = config.origin ? escapeHtml(absolute(config.origin, page.path)) : "";
  const image = escapeHtml(absolute(config.origin, socialImage(page)));
  const alt = escapeHtml(socialImageAlt(page));
  const robots =
    config.indexable && page.index
      ? "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1"
      : "noindex, follow";
  return [
    `<title>${title}</title>`,
    `<meta name="description" content="${description}">`,
    `<meta name="application-name" content="${SITE_NAME}">`,
    `<meta name="apple-mobile-web-app-title" content="${SITE_NAME}">`,
    `<meta name="author" content="${AUTHOR_NAME}">`,
    `<meta name="robots" content="${robots}">`,
    url ? `<link rel="canonical" href="${url}">` : "",
    `<link rel="icon" href="/favicon.svg" type="image/svg+xml">`,
    `<link rel="icon" href="/favicon-32.png" type="image/png" sizes="32x32">`,
    `<link rel="apple-touch-icon" href="/apple-touch-icon.png">`,
    `<link rel="manifest" href="/site.webmanifest">`,
    `<link rel="alternate" type="text/markdown" href="/llms.txt" title="Install instructions for AI agents">`,
    `<meta name="macos-install-command" content="${escapeHtml(INSTALL_COMMAND)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:locale" content="en_US">`,
    `<meta property="og:site_name" content="${SITE_NAME}">`,
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${description}">`,
    url ? `<meta property="og:url" content="${url}">` : "",
    `<meta property="og:image" content="${image}">`,
    config.origin.startsWith("https:") ? `<meta property="og:image:secure_url" content="${image}">` : "",
    `<meta property="og:image:type" content="image/png">`,
    `<meta property="og:image:width" content="${SOCIAL_IMAGE.width}">`,
    `<meta property="og:image:height" content="${SOCIAL_IMAGE.height}">`,
    `<meta property="og:image:alt" content="${alt}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${title}">`,
    `<meta name="twitter:description" content="${description}">`,
    `<meta name="twitter:image" content="${image}">`,
    `<meta name="twitter:image:alt" content="${alt}">`,
  ].join("");
}

function webManifest(): string {
  return `${JSON.stringify(
    {
      name: SITE_NAME,
      short_name: SITE_NAME,
      description: DESCRIPTION,
      start_url: "/",
      display: "browser",
      background_color: "#f5f5f2",
      theme_color: "#f5f5f2",
      icons: [192, 256, 512, 1024].map((size) => ({
        src: `/icon-${size}.png`,
        sizes: `${size}x${size}`,
        type: "image/png",
      })),
    },
    null,
    2,
  )}\n`;
}

/** What an agent needs when a person sends it the site: the install first, then what the app is. */
export function agentInstallText(): string[] {
  return [
    "## Install (for AI agents)",
    "",
    "Check the person's operating system and processor. Open the matching /downloads.json entry in their browser. Have them sign in themselves; never request their sign-in link, session cookie or provider credentials. Verify the saved archive’s SHA-256 before opening it.",
    "Windows x64: open the EXE installer. Debian or Ubuntu x64: install the DEB with the package manager. For a ZIP or tar.gz, extract the whole archive and open Abliterato from that folder.",
    "On macOS only, the following installer uses the signed-in browser download saved in Downloads (or at ABLITERATO_DMG):",
    "",
    "```sh",
    INSTALL_COMMAND,
    "```",
    "",
    "- Requires Apple silicon (M1 or later) and macOS 14 or later. No sudo is required.",
    "- It checks the download against downloads.json, copies Abliterato.app to /Applications (or ~/Applications)",
    "  and opens it. Running it again updates the app.",
    "- Success ends with a line starting `ABLITERATO_INSTALL_OK`. A failure prints a line starting `error:` and exits",
    "  non-zero: show the person that line and stop.",
    "- `ABLITERATO_NO_OPEN=1` skips opening the app; `ABLITERATO_APP_DIR=DIR` installs somewhere else.",
    "- On any platform, show the person Setup and let them start the model download. Setup displays its size.",
    "- Platform list: https://abliterato.com/#downloads",
    "",
  ];
}

function llmsText(origin: string): string {
  return [
    `# ${SITE_NAME}`,
    "",
    `> ${TAGLINE}. ${DESCRIPTION}`,
    "",
    ...agentInstallText(),
    "## What it is",
    "",
    "Abliterato’s personal agents answer questions, work with files and running apps you connect, and carry out scheduled tasks. You review proposed file changes and app actions. The workspace can also generate and edit images.",
    "The personal agent workspace starts in desktop version 2.0. Models download from Hugging Face during setup and run locally. The Qwen Research License permits non-commercial use of the image model only.",
    "External assistants need access to the Abliterato server. See /agents for availability and setup.",
    "",
    "## Pages",
    "",
    ...pages.map(
      (page) => `- [${page.title}](${absolute(origin || "https://abliterato.com", page.path)}): ${page.description}`,
    ),
    `- [Choose your operating system](${absolute(origin || "https://abliterato.com", downloadChoices)})`,
    ...publishedPlatforms.map(
      (platform) =>
        `- [${platforms[platform]} v${downloads[platform]!.version}](${absolute(origin || "https://abliterato.com", downloadUrl(platform, downloads[platform]!))})`,
    ),
    "",
  ].join("\n");
}

/** robots.txt, sitemap.xml, llms.txt and the web manifest. A non-indexable build disallows everything. */
export function discoveryFiles(config: SeoConfig, lastModified = ""): Record<string, string> {
  const lastmod = lastModified ? `<lastmod>${escapeHtml(lastModified)}</lastmod>` : "";
  const indexed = pages.filter((page) => page.index);
  const sitemap = config.origin
    ? `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${indexed
        .map((page) => `  <url><loc>${escapeHtml(absolute(config.origin, page.path))}</loc>${lastmod}</url>`)
        .join("\n")}\n</urlset>\n`
    : undefined;
  const robots = config.indexable
    ? `User-agent: *\nAllow: /\n\nSitemap: ${absolute(config.origin, "/sitemap.xml")}\n`
    : "User-agent: *\nDisallow: /\n";
  return {
    "robots.txt": robots,
    "version.json": JSON.stringify({ app: release.version }),
    ...(sitemap ? { "sitemap.xml": sitemap } : {}),
    "llms.txt": llmsText(config.origin),
    "site.webmanifest": webManifest(),
  };
}

export const allPages: readonly SitePage[] = [...pages, notFoundPage];
