import { DownloadProvider } from "./components/DownloadButton";
import { AgentsPage } from "./site/AgentsPage";
import { ChangelogPage } from "./site/ChangelogPage";
import { HomePage } from "./site/HomePage";
import { NotFoundPage } from "./site/NotFoundPage";
import { PrivacyPage } from "./site/PrivacyPage";
import { SignInPage } from "./site/SignInPage";
import { TermsPage } from "./site/TermsPage";

/** Build-time data a pre-rendered page embeds for hydration. */
export interface PageData {
  /** The agents guide, rendered from docs/agents.md. */
  readonly agentsHtml?: string;
  /** Present on the home page once the source repository is public. */
  readonly sourceRepository?: string;
}

function Page({ path, data }: { path: string; data?: PageData }): React.JSX.Element {
  switch (path) {
    case "/":
      return <HomePage sourceRepository={data?.sourceRepository} />;
    case "/agents":
      return <AgentsPage html={data?.agentsHtml} />;
    case "/changelog":
      return <ChangelogPage />;
    case "/privacy":
      return <PrivacyPage />;
    case "/sign-in":
      return <SignInPage />;
    case "/register":
      return <SignInPage register />;
    case "/terms":
      return <TermsPage />;
    default:
      return <NotFoundPage />;
  }
}

export function App(props: { path: string; data?: PageData }): React.JSX.Element {
  return (
    <DownloadProvider>
      <Page {...props} />
    </DownloadProvider>
  );
}
