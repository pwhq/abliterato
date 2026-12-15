import { readEnv } from "./lib/env";
import { hostingRoutes } from "./lib/hosting";
import { serveStatic } from "./lib/static";

const DEFAULT_PORT = 3000;

const directory = new URL("./dist/", import.meta.url);
if (!(await Bun.file(new URL("index.html", directory)).exists())) {
  throw new Error("No production build found. Run `bun run build` first.");
}

const staticPage = (request: Request): Promise<Response> => serveStatic(request, directory, true);

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: readEnv().PORT ?? DEFAULT_PORT,
  development: false,
  routes: hostingRoutes(staticPage),
  fetch: staticPage,
});

console.info(`Abliterato (production preview): ${server.url}`);
