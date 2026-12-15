import { renderToString } from "react-dom/server";
import type { SitePage } from "./content";
import { escapeHtml, renderHead, type SeoConfig } from "./seo";
import { renderStructuredData } from "./structured-data";
import { App, type PageData } from "../App";

/** Pre-renders one page into the built shell: head tags, the React tree, and the page's build-time data. */
export function renderDocument(shell: string, page: SitePage, config: SeoConfig, data?: PageData): string {
  if (!shell.includes('<div id="root"></div>') || !shell.includes("<title>")) {
    throw new Error("The HTML build must contain its <title> and an empty #root.");
  }
  const dataBlock = data
    ? `<script type="application/json" id="page-data">${JSON.stringify(data).replaceAll("</", "<\\/")}</script>`
    : "";
  const path = page.path === "/404" ? "/404" : page.path;
  return shell
    .replace(/<meta\s+name="robots"[^>]*>/, "")
    .replace(/<title>[\s\S]*?<\/title>/, () => renderHead(page, config) + renderStructuredData(page, config))
    .replace(
      '<div id="root"></div>',
      () =>
        `<div id="root" data-page-path="${escapeHtml(path)}">${renderToString(<App path={path} data={data} />)}</div>${dataBlock}`,
    );
}
