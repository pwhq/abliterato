import { describe, expect, test } from "bun:test";
import { pages } from "../src/site/content";
import { downloads, downloadUrl, osNames, publishedPlatforms, includesWorkspace } from "../src/site/release";
import { allPages, discoveryFiles, renderHead, SOCIAL_IMAGE, socialImage, type SeoConfig } from "../src/site/seo";
import { renderStructuredData } from "../src/site/structured-data";

const live: SeoConfig = { origin: "https://abliterato.com", indexable: true };
const local: SeoConfig = { origin: "", indexable: false };
const home = pages[0]!;

function graphOf(html: string): { "@type": string; [key: string]: unknown }[] {
  const json = /<script type="application\/ld\+json">([\s\S]*)<\/script>/.exec(html)?.[1] ?? "";
  return (JSON.parse(json) as { "@graph": { "@type": string }[] })["@graph"];
}

describe("seo", () => {
  test("the agent positioning does not advertise a workspace in a legacy download", () => {
    expect(renderHead(home, live)).toContain("Abliterato: Uncensored AI on Your Computer");
    expect(includesWorkspace("1.0.1")).toBe(false);
    expect(includesWorkspace("1.1.0")).toBe(false);
    expect(includesWorkspace("2.0.0")).toBe(true);
    expect(includesWorkspace("invalid")).toBe(false);
  });
  test("every indexed page has a unique title and a description that fits a search result", () => {
    const titles = pages.map((page) => /<title>(.*?)<\/title>/.exec(renderHead(page, live))?.[1]);
    expect(new Set(titles).size).toBe(pages.length);
    for (const page of pages) {
      const head = renderHead(page, live);
      const description = /<meta name="description" content="(.*?)">/.exec(head)?.[1] ?? "";
      expect(description.length).toBeGreaterThan(50);
      expect(description.length).toBeLessThanOrEqual(165);
      expect(head).toContain(
        `<link rel="canonical" href="https://abliterato.com${page.path === "/" ? "/" : page.path}">`,
      );
      expect(head).toContain(page.index ? "index, follow, max-image-preview:large" : "noindex, follow");
      expect(head).toContain("twitter:image:alt");
    }
  });

  test("every page, the 404 included, has its own rendered social card at the advertised size", async () => {
    const cards = new Set<string>();
    for (const page of allPages) {
      const image = socialImage(page);
      const head = renderHead(page, live);
      expect(head).toContain(`<meta property="og:image" content="https://abliterato.com${image}">`);
      expect(head).toContain(`<meta name="twitter:image" content="https://abliterato.com${image}">`);
      expect(head).toContain(`<meta property="og:image:alt" content="Abliterato: ${page.card.headline}`);
      // Run `bun run brand -- --og` after adding a page or changing a card's words.
      const png = Buffer.from(await Bun.file(new URL(`../public${image}`, import.meta.url)).arrayBuffer());
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([SOCIAL_IMAGE.width, SOCIAL_IMAGE.height]);
      cards.add(Bun.hash(png).toString());
      expect(page.card.headline.length).toBeLessThanOrEqual(36);
    }
    expect(cards.size).toBe(allPages.length);
  });

  test("a local or preview build is not indexable and carries no structured data", () => {
    expect(renderHead(home, local)).toContain('<meta name="robots" content="noindex, follow">');
    expect(renderStructuredData(home, local)).toBe("");
    expect(discoveryFiles(local)["robots.txt"]).toContain("Disallow: /");
  });

  test("the home page describes the app, its price and its questions", () => {
    const graph = graphOf(renderStructuredData(home, live));
    expect(graph.map((node) => node["@type"])).toEqual([
      "Organization",
      "WebSite",
      "SoftwareApplication",
      "WebPage",
      "BreadcrumbList",
      "FAQPage",
    ]);
    const app = graph[2] as unknown as { offers: { price: string }; downloadUrl: string[]; operatingSystem: string[] };
    expect(app.offers.price).toBe("0");
    expect(app.downloadUrl).toEqual(
      publishedPlatforms.map((p) => new URL(downloadUrl(p, downloads[p]!), live.origin).href),
    );
    expect(app.operatingSystem).toEqual([...new Set(publishedPlatforms.map((p) => osNames[p]))]);
    const faq = graph[5] as unknown as { mainEntity: { acceptedAnswer: { text: string } }[] };
    expect(faq.mainEntity.length).toBeGreaterThan(4);
    for (const item of faq.mainEntity) {
      expect(item.acceptedAnswer.text).not.toMatch(/[<>]|&amp;/);
      expect(item.acceptedAnswer.text.length).toBeGreaterThan(40);
    }
  });

  test("inner pages get a two-step breadcrumb and no FAQ", () => {
    const graph = graphOf(renderStructuredData(pages[1]!, live));
    expect(graph.some((node) => node["@type"] === "FAQPage")).toBe(false);
    const crumbs = graph.find((node) => node["@type"] === "BreadcrumbList") as unknown as {
      itemListElement: unknown[];
    };
    expect(crumbs.itemListElement).toHaveLength(2);
  });

  test("the sitemap lists every indexed page with a date, and the manifest is valid", () => {
    const files = discoveryFiles(live, "2026-12-07");
    for (const page of pages.filter((page) => page.index)) {
      expect(files["sitemap.xml"]).toContain(
        `<loc>https://abliterato.com${page.path === "/" ? "/" : page.path}</loc><lastmod>2026-12-07</lastmod>`,
      );
    }
    expect(files["robots.txt"]).toContain("Sitemap: https://abliterato.com/sitemap.xml");
    expect((JSON.parse(files["site.webmanifest"]!) as { icons: unknown[] }).icons).toHaveLength(4);
  });
});
