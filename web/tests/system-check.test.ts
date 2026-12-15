import { expect, test } from "bun:test";
import { checkSystem, type Client } from "../src/site/system-check";

const client = (platform: string, userAgent: string, more: Partial<Client> = {}): Client => ({
  platform,
  userAgent,
  maxTouchPoints: 0,
  ...more,
});

test("a requirement passes or fails only on what the browser reports; the rest stays unknown", () => {
  expect(
    checkSystem(
      client("MacIntel", "Macintosh; Intel Mac OS X 10_15_7", {
        architecture: "arm",
        platformVersion: "15.1.0",
        deviceMemory: 8,
      }),
    ),
  ).toEqual({
    system: "macos",
    verdicts: { OS: "pass", Processor: "pass", Memory: "unknown", Graphics: "pass", Storage: "unknown" },
  });
  expect(
    checkSystem(
      client("MacIntel", "Macintosh; Intel Mac OS X 10_15_7", { architecture: "x86", platformVersion: "13.6.0" }),
    )?.verdicts,
  ).toMatchObject({ OS: "fail", Processor: "fail", Graphics: "fail" });
  expect(checkSystem(client("MacIntel", "Macintosh; Intel Mac OS X 10_15_7"))?.verdicts).toMatchObject({
    OS: "unknown",
    Processor: "unknown",
    Graphics: "unknown",
  });

  expect(checkSystem(client("Win32", "Windows NT 10.0; Win64; x64", { deviceMemory: 4 }))).toEqual({
    system: "windows",
    verdicts: { OS: "pass", Processor: "pass", Memory: "fail", Graphics: "pass", Storage: "unknown" },
  });
  expect(checkSystem(client("Win32", "Windows NT 6.1; Win64; x64"))?.verdicts.OS).toBe("fail");
  expect(checkSystem(client("Win32", "Windows NT 10.0; Win64; x64", { architecture: "arm" }))?.verdicts.Processor).toBe(
    "fail",
  );
  expect(checkSystem(client("Win32", "Windows NT 10.0"))?.verdicts).toMatchObject({
    OS: "unknown",
    Processor: "unknown",
  });

  expect(checkSystem(client("Linux x86_64", "X11; Linux x86_64"))?.verdicts).toMatchObject({
    OS: "pass",
    Processor: "pass",
  });
  expect(checkSystem(client("Linux aarch64", "X11; Linux aarch64"))?.verdicts).toMatchObject({
    OS: "pass",
    Processor: "fail",
  });
  expect(checkSystem(client("Linux i686", "X11; Linux i686"))?.verdicts).toMatchObject({
    OS: "fail",
    Processor: "fail",
  });
});

test("phones, tablets and unrecognized systems are not checked", () => {
  expect(checkSystem(client("Linux armv8l", "Linux; Android 14"))).toBeUndefined();
  expect(checkSystem(client("MacIntel", "Macintosh", { maxTouchPoints: 5 }))).toBeUndefined();
  expect(checkSystem(client("iPhone", "iPhone; CPU iPhone OS 17_0"))).toBeUndefined();
  expect(checkSystem(client("FreeBSD amd64", "X11; FreeBSD amd64"))).toBeUndefined();
});
