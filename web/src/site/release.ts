import published from "../../public/downloads.json";
import { archivePath, platformKeys, type Platform } from "../shared/archives";
import { compareVersions, parseVersion } from "../shared/version";
export { platformKeys, type Platform } from "../shared/archives";

export const platforms = {
  "windows-x64": "Windows (x64)",
  "linux-x64": "Linux (x64)",
  "macos-arm64": "macOS (Apple silicon)",
} as const satisfies Record<Platform, string>;
export type Release = (typeof published)["macos-arm64"];
export const downloads: Partial<Record<Platform, Release>> = published;
export const publishedPlatforms = platformKeys.filter((platform) => downloads[platform]);
export const release = Object.values(published).reduce((latest, build) =>
  compareVersions(build.version, latest.version) > 0 ? build : latest,
);
export const osNames = {
  "windows-x64": "Windows",
  "linux-x64": "Linux",
  "macos-arm64": "macOS (Apple silicon)",
} as const;
export const downloadChoices = "/#downloads";

export interface Download {
  url: string;
  size: number;
  version: string;
  local?: true;
}
export type DownloadCatalog = Partial<Record<Platform, Download>>;

/** Published archives use the site's counted URL; development files are served by the loopback server. */
export function downloadUrl(platform: Platform, build: Download): string {
  // Published URLs are immutable, including the ZIP and tarball from earlier releases.
  return build.local
    ? build.url
    : downloads[platform]?.version === build.version
      ? downloads[platform]!.url
      : archivePath(platform, build.version);
}

/** Unrecognized, mobile and explicitly incompatible architectures get the chooser, never another OS's file. */
export function preferredPlatform(
  platform: string,
  agent: string,
  touchPoints: number,
  catalog: DownloadCatalog,
  architecture = "",
): Platform | undefined {
  if (/Android|CrOS|iPhone|iPad|iPod/i.test(agent) || (/^Mac/.test(platform) && touchPoints > 1)) {
    return;
  }
  if (
    /^Win/.test(platform) &&
    !/arm/i.test(architecture) &&
    !/ARM|Windows NT [^;)]+; (?:x86|Win32)(?:[;)])/i.test(agent) &&
    catalog["windows-x64"]
  ) {
    return "windows-x64";
  }
  if (/^Linux x86_64$/i.test(platform) && catalog["linux-x64"]) {
    return "linux-x64";
  }
  // MacIntel and the macOS user-agent string do not distinguish Intel from Apple silicon.
  if (/^Mac/.test(platform) && /arm/i.test(architecture || platform) && catalog["macos-arm64"]) {
    return "macos-arm64";
  }
  return;
}

/** Conversation and background-task support starts in Abliterato 2.0. */
export function includesWorkspace(version: string): boolean {
  return (parseVersion(version)?.[0] ?? 0) >= 2;
}

export function formatSize(bytes: number | null): string | null {
  if (bytes === null) {
    return null;
  }
  const mb = bytes / 1e6;
  return mb >= 1000 ? `${(mb / 1000).toFixed(2)} GB` : `${Math.round(mb)} MB`;
}

export function formatDate(iso: string | null): string | null {
  if (!iso) {
    return null;
  }
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
}
