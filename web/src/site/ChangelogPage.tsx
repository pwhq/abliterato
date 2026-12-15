import { formatDate } from "./release";
import history from "../../public/changelog.json";
import { DocPage } from "../components/DocPage";

export function ChangelogPage(): React.JSX.Element {
  return (
    <DocPage
      sections={history.map((entry) => ({
        title: `App v${entry.version}`,
        lede: (
          <time dateTime={entry.date} className="font-mono text-caption">
            {formatDate(entry.date)}
          </time>
        ),
        body: (
          <ul>
            {entry.changes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        ),
      }))}
    >
      <h1>Changelog</h1>
      <p>
        What changed in each app release. <a href="/changelog.json">View as JSON</a>.
      </p>
    </DocPage>
  );
}
