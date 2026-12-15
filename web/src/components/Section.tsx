import type { ReactNode } from "react";
import { HoverGrid } from "./HoverGrid";
import { cn } from "../utils/cn";

/** Exhibits span the rail. Reference material pairs a heading with a reading column. */
export function Section({
  id,
  title,
  lede,
  children,
  layout = "exhibit",
  graphPaper = false,
}: {
  id?: string;
  title: string;
  lede?: ReactNode;
  children?: ReactNode;
  layout?: "exhibit" | "reference";
  graphPaper?: boolean;
}): React.JSX.Element {
  return (
    <section
      id={id}
      className={cn("site-section ruled-band", graphPaper && "hover-grid")}
      data-layout={layout}
      data-reveal=""
    >
      {graphPaper && <HoverGrid />}
      <header className="section-heading">
        <h2 className="text-title">{title}</h2>
        {lede ? <p className="text-body text-ink-muted">{lede}</p> : null}
      </header>
      <div className="section-content">{children}</div>
    </section>
  );
}
