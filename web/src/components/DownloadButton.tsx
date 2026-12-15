import { createContext, useContext, useEffect, useId, useState, type ReactNode } from "react";
import { SplitLink } from "./SplitLink";
import { compareVersions } from "../shared/version";
import {
  downloads,
  downloadChoices,
  downloadUrl,
  formatSize,
  osNames,
  platformKeys,
  platforms,
  preferredPlatform,
  release,
  type DownloadCatalog,
  type Platform,
} from "../site/release";
import { cn } from "../utils/cn";

const DownloadContext = createContext<{ catalog: DownloadCatalog; preferred?: Platform }>({ catalog: downloads });

export function useDownloadVersion(): string {
  const { catalog } = useContext(DownloadContext);
  return Object.values(catalog).reduce(
    (latest, file) => (compareVersions(file.version, latest) > 0 ? file.version : latest),
    release.version,
  );
}

export function DownloadProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [catalog, setCatalog] = useState<DownloadCatalog>(downloads);
  const [client, setClient] = useState<Navigator>();
  const [architecture, setArchitecture] = useState("");
  useEffect(() => {
    setClient(navigator);
    const controller = new AbortController();
    const hints = (
      navigator as Navigator & {
        userAgentData?: { getHighEntropyValues?: (keys: string[]) => Promise<{ architecture?: string }> };
      }
    ).userAgentData;
    void hints
      ?.getHighEntropyValues?.(["architecture"])
      .then((values) => {
        if (!controller.signal.aborted) {
          setArchitecture(values.architecture ?? "");
        }
      })
      .catch(() => {});
    if (!import.meta.hot) {
      return () => controller.abort();
    }
    void fetch("/__data/local-downloads.json", { signal: controller.signal })
      .then(async (response) => {
        if (response.ok) {
          setCatalog({ ...downloads, ...(await response.json()) });
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);
  const preferred =
    client && preferredPlatform(client.platform, client.userAgent, client.maxTouchPoints, catalog, architecture);
  return <DownloadContext.Provider value={{ catalog, preferred }}>{children}</DownloadContext.Provider>;
}

export function PlatformDownload({ className }: { className?: string }): React.JSX.Element {
  const menuId = useId();
  const { catalog, preferred } = useContext(DownloadContext);
  const match = preferred && catalog[preferred];
  return (
    <SplitLink
      className={cn("platform-download", className)}
      href={preferred && match ? downloadUrl(preferred, match) : downloadChoices}
      label={<>Download{preferred && <span className="download-platform-name">{` for ${osNames[preferred]}`}</span>}</>}
      toggleLabel="Choose a download for your computer"
      popoverId={menuId}
    >
      <div id={menuId} popover="auto" className="control-popover platform-list" aria-label="Downloads by computer">
        <p>Choose your computer</p>
        <DownloadRows />
      </div>
    </SplitLink>
  );
}

export function DownloadRows(): React.JSX.Element {
  const { catalog } = useContext(DownloadContext);
  return (
    <>
      {platformKeys.map((platform) => {
        const build = catalog[platform];
        return build ? (
          <a key={platform} href={downloadUrl(platform, build)}>
            {platforms[platform]}{" "}
            <span>
              v{build.version} · {formatSize(build.size)}
            </span>
          </a>
        ) : (
          <div key={platform}>
            {platforms[platform]} <span>Not published</span>
          </div>
        );
      })}
    </>
  );
}
