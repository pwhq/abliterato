import { Fragment } from "react";
import { DESCRIPTION, TAGLINE } from "./content";
import { DownloadCount } from "./DownloadCount";
import { ProductDemo } from "./ProductDemo";
import { PlatformDownload } from "../components/DownloadButton";
import { HoverGrid } from "../components/HoverGrid";

export function Hero({ sourceRepository }: { sourceRepository?: string }): React.JSX.Element {
  return (
    <section className="workbench">
      <div className="hover-grid">
        <HoverGrid />
        <header className="dictionary-entry">
          <div className="dictionary-intro">
            <h1 className="workbench-title title-rise">
              {TAGLINE.split(" ").map((word, index) => (
                <Fragment key={index}>
                  {index > 0 && " "}
                  <span>{word}</span>
                </Fragment>
              ))}
            </h1>
            <p>{DESCRIPTION}</p>
            <PlatformDownload className="mt-8 max-w-full self-start [&>a]:shrink" />
            <DownloadCount />
            {sourceRepository && (
              <a className="control mt-3 gap-2 self-start" href={sourceRepository}>
                <span aria-hidden="true" className="font-mono">
                  &lt;/&gt;
                </span>
                Open Source on GitHub
              </a>
            )}
          </div>
          <div className="dictionary-entry-text">
            <p className="dictionary-term">
              <dfn>abliteration</dfn>
            </p>
            <p className="dictionary-pronunciation">
              <span>ab-lit-er-AY-shun</span>
              <i>noun</i>
            </p>
            <p>A change to an AI model that makes it less likely to refuse a request.</p>
          </div>
        </header>
      </div>
      <section className="install-strip ruled-band" aria-labelledby="offline-title" data-reveal="">
        <div className="strip-copy">
          <h2 id="offline-title">Runs offline after setup</h2>
          <p>The app doesn’t ask you to sign in, track what you do or send crash reports.</p>
        </div>
        <a href="/privacy" className="control gap-2">
          <svg
            aria-hidden="true"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinejoin="round"
          >
            <rect x="4" y="11" width="16" height="10" rx="1" />
            <path d="M8 11V7a4 4 0 0 1 8 0v4" />
          </svg>
          Read the Privacy Policy
        </a>
      </section>
      <ProductDemo />
      <div className="install-strip ruled-band" data-reveal="">
        <span>One app. Your work stays on your computer.</span>
        <PlatformDownload className="max-w-full [&>a]:shrink" />
      </div>
    </section>
  );
}
