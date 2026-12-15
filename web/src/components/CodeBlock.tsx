import { CopyButton } from "./CopyButton";

export function CodeBlock({ code, title }: { code: string; title: string }): React.JSX.Element {
  return (
    <figure className="border border-line bg-surface">
      <figcaption className="panel-bar justify-between gap-4 px-4 py-1">
        <span>{title}</span>
        <CopyButton text={code} />
      </figcaption>
      <pre className="p-4 text-caption text-ink">
        <code>{code}</code>
      </pre>
    </figure>
  );
}
