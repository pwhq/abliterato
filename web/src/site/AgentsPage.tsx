import { useEffect, useState } from "react";
import { APP_INSTALL_PROMPT } from "./content";
import { CopyField } from "../components/CopyField";
import { DocPage } from "../components/DocPage";

const assistants = [
  ["claude", "Claude Code"],
  ["codex", "Codex"],
  ["cursor", "Cursor"],
  ["gemini", "Gemini CLI"],
] as const;

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };

/** Rendered markdown has no wrappers, so the guide is cut at its h1 and h2 headings. */
function splitGuide(html: string) {
  const [lead = "", ...parts] = html.split(/<h2[^>]*>([\s\S]*?)<\/h2>/);
  const sections = [];
  for (let i = 0; i < parts.length; i += 2) {
    const title = parts[i]!.replace(/<[^>]+>/g, "").replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => entities[name]!);
    sections.push({ title, body: <div className="prose" dangerouslySetInnerHTML={{ __html: parts[i + 1]! }} /> });
  }
  const heading = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(lead);
  return {
    title: heading?.[1]?.replace(/<[^>]+>/g, "") ?? "Abliterato for agents",
    intro: heading ? lead.replace(heading[0], "") : lead,
    sections,
  };
}

/** The agents guide, rendered from docs/agents.md at build time. Without a build it is fetched from the dev server. */
export function AgentsPage({ html }: { html?: string }): React.JSX.Element {
  const [content, setContent] = useState(html);
  useEffect(() => {
    if (content !== undefined) {
      return;
    }
    let cancelled = false;
    void fetch("/__data/agents.json")
      .then((response) => response.json())
      .then((data: { agentsHtml: string }) => {
        if (!cancelled) {
          setContent(data.agentsHtml);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setContent("<p>The guide could not be loaded.</p>");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [content]);
  if (content === undefined) {
    return (
      <DocPage>
        <h1>Abliterato for agents</h1>
        <p className="text-ink-muted">Loading the guide.</p>
      </DocPage>
    );
  }
  const guide = splitGuide(content);
  return (
    <DocPage sections={guide.sections}>
      <h1>{guide.title}</h1>
      <div className="prose" dangerouslySetInnerHTML={{ __html: guide.intro }} />
      <figure>
        <CopyField text={APP_INSTALL_PROMPT} />
        <figcaption className="agent-prompt-hint">
          <span aria-hidden="true">
            {assistants.map(([icon]) => (
              <img key={icon} src={`/agent-icons/${icon}.svg`} alt="" width={16} height={16} />
            ))}
          </span>
          Paste into {assistants.map(([, name]) => name).join(", ")} or another assistant
        </figcaption>
      </figure>
    </DocPage>
  );
}
