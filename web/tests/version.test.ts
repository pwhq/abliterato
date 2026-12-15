import { describe, expect, test } from "bun:test";
import { compareVersions, formatVersion, parseVersion, publicReleaseNotes } from "../src/shared/version";

describe("version", () => {
  test("publishes only opted-in public notes from a private push", () => {
    const commit = {
      hash: "deadbee",
      subject: "internal reference",
      message:
        "internal reference\n\nChangelog: Added edit previews.\nPrivate context\nChangelog: Added edit previews.",
    };
    expect(publicReleaseNotes([commit.message])).toEqual(["Added edit previews."]);
    expect(publicReleaseNotes(["Private fix"])).toEqual(["Maintenance update."]);
  });
  test("parses plain and v-prefixed versions", () => {
    expect(parseVersion("1.2.3")).toEqual([1, 2, 3]);
    expect(parseVersion("v1.2.3")).toEqual([1, 2, 3]);
    expect(parseVersion("1.2")).toBeNull();
  });

  test("compares numerically, not lexically", () => {
    expect(compareVersions("1.0.10", "1.0.9")).toBeGreaterThan(0);
    expect(compareVersions("v1.1.0", "1.0.99")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
  });

  test("formats a display version", () => {
    expect(formatVersion("1.2.3")).toBe("v1.2.3");
  });
});
