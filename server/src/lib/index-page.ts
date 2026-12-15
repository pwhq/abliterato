import { readFileSync } from "node:fs";
import path from "node:path";
import type { Home } from "./home.ts";
import { uiAssets } from "./ui-assets.ts";

const designTokens = readFileSync(path.join(uiAssets, "design-tokens.css"), "utf8");

const escape = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);

export function indexHtml(origin: string, home: Home, version: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Abliterato</title>
<link rel="icon" href="/mark.png">
<style>
  @font-face { font-family: 'Cardo'; src: url('/fonts/cardo.woff2') format('woff2'); font-weight: 400; font-display: swap; }
  ${designTokens}
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.5 var(--ui-sans); color: var(--ui-ink); background: var(--ui-canvas); }
  main { max-width: 48rem; min-height: 100vh; margin: 0 auto; padding: 0 clamp(16px, 4vw, 32px) 32px; border-inline: 1px solid var(--ui-line); background: var(--ui-surface); }
  .brand { display: flex; align-items: center; gap: 8px; height: 56px; margin-bottom: 32px; border-bottom: 1px solid var(--ui-line); }
  .brand img { width: 32px; height: 32px; }
  .brand h1 { margin: 0; font: 400 24px/1 var(--ui-serif); letter-spacing: -0.01em; }
  p { margin: 0 0 16px; overflow-wrap: anywhere; } .muted { color: var(--ui-muted); }
  code, pre { font: var(--ui-meta)/1.5 var(--ui-mono); background: var(--ui-bar); }
  code { padding: 2px 4px; border-radius: var(--ui-radius); overflow-wrap: anywhere; }
  pre { padding: 16px; border: 1px solid var(--ui-line); overflow-x: auto; }
  ul { padding-left: 20px; } li { margin: 4px 0; }
  a { color: var(--ui-accent); text-underline-offset: .2em; }
  :focus-visible { outline: 2px solid var(--ui-accent); outline-offset: 2px; }
</style>
</head>
<body>
<main>
  <div class="brand"><img src="/mark.png" alt=""><h1>Abliterato</h1></div>
  <p>Local, offline image generation and editing. This server exposes the engine on this computer to agents and scripts.</p>
  <p class="muted">Version ${escape(version)} · home <code>${escape(home.home)}</code> · images land in <code>${escape(home.outputs)}</code></p>
  <ul>
    <li>MCP (Streamable HTTP): <code>POST ${escape(origin)}/mcp</code></li>
    <li>REST: <a href="/openapi.json">/openapi.json</a>, <a href="/v1/health">/v1/health</a>, <a href="/v1/engine">/v1/engine</a>, <a href="/v1/runs">/v1/runs</a></li>
  </ul>
  <p>Connect Claude Code:</p>
  <pre>claude mcp add --transport http abliterato ${escape(origin)}/mcp</pre>
  <p>Generate from a shell:</p>
  <pre>curl -s -X POST ${escape(origin)}/v1/generate \\
  -H 'content-type: application/json' \\
  -d '{"prompt":"a red fox in snow, photo","size":"768x768"}'</pre>
  <p class="muted">This server makes no outbound requests. The server answers only on ${escape(origin)}.</p>
  <p class="muted">Created by <a href="https://paraworks.co">Paraworks LLC</a>. Support: <a href="mailto:support@paraworks.co">support@paraworks.co</a>.</p>
</main>
</body>
</html>
`;
}
