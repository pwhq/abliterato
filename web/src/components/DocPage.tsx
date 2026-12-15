import { Children, isValidElement, type ReactNode } from "react";
import { HoverGrid } from "./HoverGrid";
import { Layout } from "./Layout";
import { Section } from "./Section";

export interface DocSection {
  title: string;
  lede?: ReactNode;
  body: ReactNode;
}

function slug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * A document in the landing page's ruled sections. The h1 and what follows it open the page; each h2 among the
 * children starts a section, and `sections` adds ones that are built from data.
 */
export function DocPage({
  children,
  sections = [],
}: {
  children: ReactNode;
  sections?: DocSection[];
}): React.JSX.Element {
  let title: ReactNode;
  const intro: ReactNode[] = [];
  const grouped: (DocSection & { body: ReactNode[] })[] = [];
  for (const node of Children.toArray(children)) {
    const heading = isValidElement<{ children?: ReactNode }>(node) ? node : undefined;
    if (heading?.type === "h1") {
      title = heading.props.children;
    } else if (heading?.type === "h2") {
      grouped.push({ title: String(heading.props.children), body: [] });
    } else {
      (grouped.at(-1)?.body ?? intro).push(node);
    }
  }
  const all = [...grouped, ...sections];
  return (
    <Layout>
      <article>
        <header className="doc-header hover-grid" data-reveal="lead">
          <HoverGrid />
          <h1 className="workbench-title">{title}</h1>
          <div className="prose">{intro}</div>
        </header>
        {all.map((section, index) => {
          const id = slug(section.title);
          const unique = all.findIndex((other) => slug(other.title) === id) === index;
          return (
            <Section
              key={index}
              id={unique ? id : undefined}
              title={section.title}
              lede={section.lede}
              layout="reference"
            >
              <div className="prose">{section.body}</div>
            </Section>
          );
        })}
      </article>
    </Layout>
  );
}
