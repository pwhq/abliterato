// MCP over stdio for clients that spawn a process (Claude Desktop, Codex, Cursor's command form).
// stdout is the protocol channel: everything human-readable goes to stderr.
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createMcp } from "./mcp.ts";
import { createServices } from "./services.ts";

process.on("uncaughtException", (error) => console.error(`[abliterato] uncaught: ${error.stack ?? error}`));
process.on("unhandledRejection", (error) => console.error(`[abliterato] unhandled rejection: ${String(error)}`));

const services = createServices();
console.error(`Abliterato MCP (stdio) ${services.version}: home ${services.home.home} (${services.home.source})`);

const handle = serveStdio(() => createMcp(services), {
  onerror: (error) => console.error(`[mcp] ${error.message}`),
});

async function shutdown(): Promise<void> {
  await services.jobs.shutdown();
  await handle.close();
  process.exit(0);
}
process.on("SIGINT", () => shutdown().catch(() => process.exit(1)));
process.on("SIGTERM", () => shutdown().catch(() => process.exit(1)));
