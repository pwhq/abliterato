import path from "node:path";
import { createApp } from "./app.ts";
import { readConfig } from "./config.ts";
import { uiAssets } from "./lib/ui-assets.ts";
import { createServices } from "./services.ts";

const config = readConfig();
process.on("uncaughtException", (error) => console.error(`[abliterato] uncaught: ${error.stack ?? error}`));
process.on("unhandledRejection", (error) => console.error(`[abliterato] unhandled rejection: ${String(error)}`));

const services = createServices();
// The index page shows the mark at 32 px, the size this cut of it is drawn for.
const app = createApp(services, config, { markPng: path.join(uiAssets, "mark@2x.png") });

const server = Bun.serve({
  hostname: config.bind,
  port: config.port,
  idleTimeout: 255,
  maxRequestBodySize: 64 * 1024 * 1024,
  fetch: (request) => app.fetch(request),
});

const origin = `http://${config.bind.includes(":") ? `[${config.bind}]` : config.bind}:${server.port}`;
console.log(`Abliterato server ${services.version}`);
console.log(`  ${origin}  (MCP: ${origin}/mcp, REST: ${origin}/openapi.json)`);
console.log(`  home ${services.home.home} (${services.home.source}), engine ${services.command.join(" ")}`);
if (config.token) {
  console.log("  bearer token required");
}

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) {
    return;
  }
  closing = true;
  console.log(`\n${signal}: stopping (cancelling the running job if any)`);
  await services.jobs.shutdown();
  await app.close();
  await server.stop(true);
  process.exit(0);
}
process.on("SIGINT", () => shutdown("SIGINT").catch(() => process.exit(1)));
process.on("SIGTERM", () => shutdown("SIGTERM").catch(() => process.exit(1)));
