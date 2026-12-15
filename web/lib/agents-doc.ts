import { marked } from "marked";

const DOC = new URL("../../docs/agents.md", import.meta.url);
const PLACEHOLDER = `# Abliterato for agents

Guide coming soon. In the meantime, run \`bun run server\` in the Abliterato checkout and add
\`http://127.0.0.1:4848/mcp\` to your agent as a Streamable HTTP MCP server.
`;

/** docs/agents.md rendered to HTML. The repo doc is the single source; the site never keeps its own copy. */
export async function renderAgentsDoc(): Promise<string> {
  const file = Bun.file(DOC);
  let markdown: string;
  if (await file.exists()) {
    markdown = await file.text();
  } else {
    // The server workstream owns docs/agents.md; a missing file gets a placeholder but is never overwritten.
    markdown = PLACEHOLDER;
    await Bun.write(DOC, PLACEHOLDER);
  }
  return marked.parse(markdown, { gfm: true, async: false });
}
