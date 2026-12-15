// Packaged clients need neither Bun nor access to the private checkout.
const args = process.argv.slice(2);
if (!args.length) {
  await import("./http.ts");
} else if (args.length === 1 && args[0] === "--stdio") {
  await import("./stdio.ts");
} else if (args.length === 1 && args[0] === "--help") {
  console.info("abliterato-server [--stdio]\nStart the local REST/MCP server, or speak MCP over stdio.");
} else {
  console.error("Usage: abliterato-server [--stdio]");
  process.exitCode = 2;
}
