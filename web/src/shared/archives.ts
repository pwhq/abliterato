const extensions = { "windows-x64": "exe", "linux-x64": "deb", "macos-arm64": "dmg" } as const;
export type Platform = keyof typeof extensions;
export const platformKeys = Object.keys(extensions) as Platform[];

// Release-host counts before the site began recording downloads: v1.0.0 (4), v1.0.1 (15).
export const historicalDownloads = 19;

export function archiveFilename(target: Platform, version: string): string {
  if (!Object.hasOwn(extensions, target) || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error("Expected a desktop platform and numeric major.minor.patch version");
  }
  return `Abliterato-${version}-${target}.${extensions[target]}`;
}

export function archivePath(target: Platform, version: string): string {
  return `/downloads/${archiveFilename(target, version)}`;
}
