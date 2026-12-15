import type { ReactNode } from "react";
import { Section } from "../components/Section";

interface Question {
  readonly q: string;
  readonly a: ReactNode;
}

export const questions: Question[] = [
  {
    q: "What can I hand off to my agent?",
    a: (
      <p>
        Ask a question, compare two drafts, or turn project notes into a plan. Give the agent access to a folder or a
        running app when it needs to act. You can also make pictures or schedule work to repeat in the background.
      </p>
    ),
  },
  {
    q: "What does “unrestricted” mean?",
    a: (
      <p>
        You can choose a local model that’s been changed to refuse fewer requests. There’s no hosted service deciding
        which words you can use. You still choose which folders and apps your agent can access, and it asks before
        changing a file or acting in an app.
      </p>
    ),
  },
  {
    q: "What can an agent change on my computer?",
    a: (
      <p>
        You choose which folder and running app a chat can use. Your agent can propose an edit, move a file, enter text
        in an app, or press a button. It shows you the proposed action so you can approve or decline it.
      </p>
    ),
  },
  {
    q: "Is it free? Can I use it for work?",
    a: (
      <p>
        The app is free. Its image model, Qwen-Image-2.1, is for personal use and research only. The{" "}
        <a
          href="https://huggingface.co/Qwen/Qwen-Image-2.1/blob/main/LICENSE"
          className="text-accent underline underline-offset-4"
        >
          Qwen Research License
        </a>{" "}
        does not allow commercial use.
      </p>
    ),
  },
  {
    q: "What if the app won’t open?",
    a: (
      <>
        <p>
          If your download is a ZIP or tar.gz, extract the whole archive first. Keep Abliterato and the resources folder
          together. On Linux, launch it from a desktop session.
        </p>
        <p>
          On macOS, if the system can’t verify a copy you downloaded from this site, click Done. In System Settings,
          open Privacy &amp; Security and choose Open Anyway next to Abliterato.
        </p>
      </>
    ),
  },
  {
    q: "Can I leave a task running?",
    a: (
      <p>
        Yes. Turn on background work to close the window while a task runs. You can schedule a task once, hourly, daily
        or weekly. Keep the computer awake and Abliterato running; open the chat to see the results or review a proposed
        change.
      </p>
    ),
  },
  {
    q: "Does my work leave my computer?",
    a: (
      <p>
        The desktop agent runs locally. It doesn’t send Paraworks your chats, files, images or task history. If you
        connect an external assistant or an app that syncs to the cloud, that service’s privacy rules apply. See{" "}
        <a href="/privacy" className="text-accent hover:underline hover:underline-offset-4">
          what stays on your computer
        </a>
        .
      </p>
    ),
  },
  {
    q: "Why is the download so big?",
    a: (
      <p>
        The app and its model files are separate downloads. Setup installs about 13 GB of model files on x64 builds or
        35 GB on Apple silicon. With the models on your computer, you can run the agent offline.
      </p>
    ),
  },
  {
    q: "Can I connect another assistant?",
    a: (
      <p>
        Yes. An external assistant can use Abliterato’s local MCP server to generate, edit and retrieve pictures. The{" "}
        <a href="/agents" className="text-accent hover:underline hover:underline-offset-4">
          agent setup guide
        </a>{" "}
        explains what you need and how to connect Claude Code, Codex, Cursor and other assistants.
      </p>
    ),
  },
];

export function Faq(): React.JSX.Element {
  return (
    <Section id="faq" title="Common questions" layout="reference">
      <div className="divide-y divide-line border-y border-line">
        {questions.map((item) => (
          <details key={item.q} className="faq-item group py-1">
            <summary className="flex items-center justify-between gap-6 py-4 text-body font-medium text-ink">
              <span>{item.q}</span>
              <svg
                aria-hidden="true"
                viewBox="0 0 20 20"
                className="size-5 shrink-0 text-ink-subtle transition-transform duration-200 ease-out group-open:rotate-180"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m5 7.5 5 5 5-5" />
              </svg>
            </summary>
            <div className="space-y-3 pb-6 text-body text-ink-muted [&_code]:rounded-(--ui-radius) [&_code]:bg-code [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-caption [&_code]:text-ink">
              {item.a}
            </div>
          </details>
        ))}
      </div>
    </Section>
  );
}
