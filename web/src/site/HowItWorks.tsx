import { Section } from "../components/Section";

const steps = [
  {
    title: "Open the app",
    body: "Choose your platform and sign in to download. Open the Windows installer or install the Linux DEB with your package manager. If you downloaded a ZIP or tar.gz, extract it and open Abliterato from that folder. On macOS, open the DMG and drag Abliterato to Applications.",
  },
  {
    title: "Download the model once",
    body: "Setup shows how much space the model needs. Start the download when you’re ready. You can pause it and pick up where you left off.",
  },
  {
    title: "Give your agent a task",
    body: "Start a chat with what you want done. Attach a text file and ask for the key points, or connect a project folder and ask your agent to draft the next steps.",
  },
];

export function HowItWorks(): React.JSX.Element {
  return (
    <Section id="get-started" title="Get started" layout="reference">
      <ol className="divide-y divide-line" data-reveal="">
        {steps.map((step, index) => (
          <li key={step.title} className="grid grid-cols-[2rem_1fr] gap-4 py-4">
            <span aria-hidden="true" className="pt-1 font-mono text-caption text-ink-muted">
              [{index + 1}]
            </span>
            <div>
              <h3 className="text-subtitle">{step.title}</h3>
              <p className="mt-2 text-body text-ink-muted">{step.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </Section>
  );
}
