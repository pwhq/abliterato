import { APP_INSTALL_PROMPT, CLAUDE_MCP_COMMAND, INSTALL_PROMPT } from "./content";
import { CodeBlock } from "../components/CodeBlock";
import { SplitLink } from "../components/SplitLink";

export function ForAgents(): React.JSX.Element {
  return (
    <section id="agents" className="install-strip ruled-band" aria-labelledby="agents-title" data-reveal="">
      <div className="strip-copy">
        <h2 id="agents-title">Connect another assistant</h2>
        <p>Abliterato connects to your other agents seamlessly via MCP.</p>
      </div>
      <SplitLink
        href="/agents"
        label="Agent Setup Guide"
        toggleLabel="Commands and messages to copy"
        popoverId="agent-commands"
      >
        <div
          id="agent-commands"
          popover="auto"
          className="control-popover agent-commands"
          role="region"
          aria-labelledby="agent-commands-title"
        >
          <h3 id="agent-commands-title" className="font-mono text-caption font-semibold">
            Commands and messages to copy
          </h3>
          <CodeBlock title="Ask your agent to install Abliterato" code={APP_INSTALL_PROMPT} />
          <CodeBlock title="Connect Claude Code" code={CLAUDE_MCP_COMMAND} />
          <CodeBlock title="Ask another agent to connect" code={INSTALL_PROMPT} />
        </div>
      </SplitLink>
    </section>
  );
}
