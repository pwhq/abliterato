type Parts = readonly [number, number, number];

/** "1.2.3" or "v1.2.3" as numbers; null for anything else. */
export function parseVersion(version: string): Parts | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Negative when a is older, positive when newer, 0 when equal. Unparseable versions compare equal to everything. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) {
    return 0;
  }
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

/** How the site shows a desktop app version. */
export const formatVersion = (version: string): string => `v${version.replace(/^v/, "")}`;

/** Private commit messages, hashes, and author details must not become public release notes by default. */
export function publicReleaseNotes(messages: readonly string[]): string[] {
  const notes = new Set<string>();
  for (const message of messages) {
    for (const match of message.matchAll(/^Changelog:[ \t]*(\S[^\r\n]*)$/gim)) {
      notes.add(match[1]!.trim());
    }
  }
  return notes.size ? [...notes] : ["Maintenance update."];
}
