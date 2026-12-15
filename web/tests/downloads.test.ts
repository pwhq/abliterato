import { SQL } from "bun";
import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pkg from "../../app/package.json";
import { DownloadCounter } from "../lib/download-count";
import { serveArchive } from "../lib/hosting";
import { localDownloadRoutes } from "../lib/local-downloads";
import { archiveFilename, historicalDownloads } from "../src/shared/archives";
import { downloads, preferredPlatform, type DownloadCatalog } from "../src/site/release";

test("a source checkout protects official download links without a configured archive server", async () => {
  const url = new URL(downloads["macos-arm64"]!.url, "http://localhost");
  const request = new Request(url, { headers: { accept: "text/html" } });
  const denied = await serveArchive(request, "", async () => false);
  expect(denied.status).toBe(303);
  expect(new URL(denied.headers.get("location")!, url).searchParams.get("next")).toBe(url.pathname);
  expect((await serveArchive(request, "", async () => true)).status).toBe(503);
  expect((await serveArchive(new Request(new URL("/downloads/unknown", url)), "", async () => true)).status).toBe(404);
});

test("matching desktop builds are preferred; mobile, ARM and missing builds have a chooser", () => {
  const entry = { size: 1, url: "/fixture", version: "2.0.0" };
  const all: DownloadCatalog = { "windows-x64": entry, "linux-x64": entry, "macos-arm64": entry };
  expect(preferredPlatform("Win32", "Windows NT 10.0; Win64; x64", 0, all)).toBe("windows-x64");
  expect(preferredPlatform("Linux x86_64", "Linux", 0, all)).toBe("linux-x64");
  for (const [os, agent, touch] of [
    ["Linux x86_64", "Android", 1],
    ["Linux aarch64", "Linux", 0],
    ["Win32", "Windows ARM64", 0],
    ["MacIntel", "Macintosh", 5],
  ] as const) {
    expect(preferredPlatform(os, agent, touch, all)).toBeUndefined();
  }
  expect(preferredPlatform("Win32", "Windows", 0, { "macos-arm64": entry })).toBeUndefined();
  expect(preferredPlatform("MacIntel", "Macintosh", 0, all)).toBeUndefined();
  expect(preferredPlatform("MacIntel", "Macintosh", 0, all, "x86")).toBeUndefined();
  expect(preferredPlatform("MacIntel", "Macintosh", 0, all, "arm")).toBe("macos-arm64");
});

test("loopback catalog serves the exact versioned file only when a candidate exists", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "abl-downloads-"));
  const db = new SQL("sqlite://:memory:");
  const counter = new DownloadCounter(db);
  try {
    const routes = localDownloadRoutes(dir, counter, async () => true);
    const list = () =>
      routes["/__data/local-downloads.json"]!(new Request("http://localhost/__data/local-downloads.json"));
    const retired = `Abliterato-${pkg.version}-macos-x64.dmg`;
    await writeFile(path.join(dir, retired), "retired fixture");
    expect(routes["/local-downloads/" + retired]).toBeUndefined();
    expect(await (await list()).json()).toEqual({});
    for (const target of ["windows-x64", "linux-x64"] as const) {
      const name = archiveFilename(target, pkg.version);
      const route = `/local-downloads/${name}`;
      const get = (init?: RequestInit) => routes[route]!(new Request(`http://localhost${route}`, init));
      expect((await get()).status).toBe(404);
      await writeFile(path.join(dir, name), "test archive");
      const anonymous = localDownloadRoutes(dir, counter)[route]!;
      expect(
        (await anonymous(new Request(`http://localhost${route}`, { headers: { accept: "text/html" } }))).status,
      ).toBe(303);
      expect(
        (await anonymous(new Request(`http://localhost${route}`, { headers: { range: "bytes=0-1" } }))).status,
      ).toBe(401);
      expect((await (await list()).json())[target]).toEqual({
        version: pkg.version,
        local: true,
        size: 12,
        url: "/local-downloads/" + name,
      });
      const response = await get();
      expect(response.headers.get("content-disposition")).toBe(`attachment; filename="${name}"`);
      expect(await response.text()).toBe("test archive");
      expect((await get({ method: "POST" })).status).toBe(405);
      await get({ method: "HEAD" });
      await get({ headers: { range: "bytes=5-" } });
    }
    expect(await counter.total()).toBe(historicalDownloads + 2);
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("concurrent archive starts are not lost or reseeded after reopening the database", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "abl-counter-"));
  const url = `sqlite://${path.join(folder, "downloads.sqlite")}`;
  try {
    const db = new SQL(url);
    try {
      const counter = new DownloadCounter(db);
      await Promise.all(Array.from({ length: 25 }, () => counter.increment()));
    } finally {
      await db.close();
    }
    const reopened = new SQL(url);
    try {
      expect(await new DownloadCounter(reopened).total()).toBe(historicalDownloads + 25);
    } finally {
      await reopened.close();
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
