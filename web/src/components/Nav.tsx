import { PlatformDownload } from "./DownloadButton";
import { Wordmark } from "./Wordmark";

export function Nav(): React.JSX.Element {
  return (
    <header className="site-header">
      <nav aria-label="Site" className="site-nav">
        <a href="/" aria-label="Abliterato home">
          <Wordmark />
        </a>
        <PlatformDownload className="ml-auto" />
      </nav>
    </header>
  );
}
