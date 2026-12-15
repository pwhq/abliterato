import { useDownloadVersion } from "./DownloadButton";
import { Wordmark } from "./Wordmark";
import { formatVersion } from "../shared/version";
import { PUBLISHER_URL, SUPPORT_EMAIL, TAGLINE } from "../site/content";

export function Footer(): React.JSX.Element {
  const appVersion = useDownloadVersion();
  return (
    <footer className="ruled-band bg-surface" data-reveal="">
      <div className="px-(--site-gutter) py-10">
        <div className="flex flex-col gap-8 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-3">
            <a href="/" aria-label="Abliterato home" className="inline-block">
              <Wordmark />
            </a>
            <p className="max-w-[34ch] text-small text-ink-muted">{TAGLINE}</p>
          </div>
          <ul className="flex list-none flex-wrap gap-x-6 gap-y-2 font-mono text-caption text-ink-muted">
            <li>
              <a href="/agents" className="transition-colors hover:text-ink">
                For agents
              </a>
            </li>
            <li>
              <a href="/privacy" className="transition-colors hover:text-ink">
                Privacy
              </a>
            </li>
            <li>
              <a href="/terms" className="transition-colors hover:text-ink">
                Terms
              </a>
            </li>
            <li>
              <a href="/changelog" className="transition-colors hover:text-ink">
                Changelog
              </a>
            </li>
          </ul>
        </div>
        <p className="mt-10 max-w-[72ch] text-caption text-ink-subtle">
          Built by{" "}
          <a href={PUBLISHER_URL} className="underline">
            Paraworks
          </a>
          {" · "}
          <a href={`mailto:${SUPPORT_EMAIL}`} className="underline">
            {SUPPORT_EMAIL}
          </a>
        </p>
        <p className="mt-4 text-caption text-ink-subtle">App {formatVersion(appVersion)}</p>
      </div>
    </footer>
  );
}
