import index from "./index.html";
import { renderAgentsDoc } from "../lib/agents-doc";
import { readEnv } from "../lib/env";
import { hostingRoutes } from "../lib/hosting";
import { localDownloadRoutes } from "../lib/local-downloads";
import { contentTypeOf, serveStatic } from "../lib/static";
import { workspaceDemoFiles } from "../lib/workspace-demo";
import { pages } from "./site/content";
import { discoveryFiles } from "./site/seo";

const DEFAULT_PORT = 3000;

const discoveryRoutes = Object.fromEntries(
  Object.entries(discoveryFiles({ origin: "", indexable: false })).map(([filename, content]) => [
    `/${filename}`,
    () => new Response(content, { headers: { "Content-Type": contentTypeOf(filename) } }),
  ]),
);

const publicDirectory = new URL("../public/", import.meta.url);
// The desktop renderer is outside Bun's site HMR graph. Refresh its bundle on a new demo visit in development.
let demoFiles: Promise<Record<string, string>>;
const demoRoutes = Object.fromEntries(
  ["workspace.html", "workspace.js", "workspace.css", "mark.svg"].map((name) => [
    `/demo/${name}`,
    async () => {
      if (name === "workspace.html" || !demoFiles) {
        demoFiles = workspaceDemoFiles();
      }
      return new Response((await demoFiles)[name], {
        headers: { "Content-Type": contentTypeOf(name), "Cache-Control": "no-store" },
      });
    },
  ]),
);
const publicFiles = Object.fromEntries(
  [...new Bun.Glob("**/*").scanSync({ cwd: publicDirectory.pathname, onlyFiles: true, dot: false })].map((path) => [
    `/${path}`,
    (request: Request) => serveStatic(request, publicDirectory),
  ]),
);

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: readEnv().PORT ?? DEFAULT_PORT,
  routes: {
    ...publicFiles,
    ...demoRoutes,
    ...localDownloadRoutes(),
    ...discoveryRoutes,
    ...hostingRoutes((request) => serveStatic(request, publicDirectory)),
    /** Without a build, the agents page fetches its rendered guide from here. */
    "/__data/agents.json": async () =>
      Response.json({ agentsHtml: await renderAgentsDoc() }, { headers: { "Cache-Control": "no-store" } }),
    ...Object.fromEntries(pages.map((page) => [page.path, index])),
  },
  fetch: (request) => serveStatic(request, publicDirectory),
  development: { hmr: readEnv().DEV_HMR !== "0", console: true },
});

console.info(`Abliterato: http://localhost:${server.port}`);
