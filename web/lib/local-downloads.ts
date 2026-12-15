import path from "node:path";
import { requireDownloadSession, type CheckSession } from "./auth";
import { recordDownload, type DownloadCounter } from "./download-count";
import pkg from "../../app/package.json";
import { archiveFilename, platformKeys } from "../src/shared/archives";
import type { DownloadCatalog } from "../src/site/release";

// Mounted only by the loopback development server. A production build never copies app/dist.
export function localDownloadRoutes(
  directory = path.resolve(import.meta.dir, "../../app/dist/local-downloads"),
  counter?: DownloadCounter,
  check?: CheckSession,
): Record<string, (request: Request) => Promise<Response>> {
  const url = (name: string): string => `/local-downloads/${name}`;
  const routes: Record<string, (request: Request) => Promise<Response>> = {
    "/__data/local-downloads.json": async () => {
      const catalog: DownloadCatalog = {};
      for (const target of platformKeys) {
        const name = archiveFilename(target, pkg.version),
          file = Bun.file(path.join(directory, name));
        if ((await file.exists()) && file.size > 0) {
          catalog[target] = { url: url(name), size: file.size, version: pkg.version, local: true };
        }
      }
      return Response.json(catalog, { headers: { "Cache-Control": "no-store" } });
    },
  };
  for (const target of platformKeys) {
    const name = archiveFilename(target, pkg.version);
    routes[url(name)] = async (request) => {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
      }
      const file = Bun.file(path.join(directory, name));
      if (!(await file.exists()) || !file.size) {
        return new Response("No local build for this platform.", { status: 404 });
      }
      const denied = await requireDownloadSession(request, check);
      if (denied) {
        return denied;
      }
      await recordDownload(request, counter);
      return new Response(file, {
        headers: {
          "Content-Type": file.type || "application/octet-stream",
          "Content-Disposition": `attachment; filename="${name}"`,
          "Cache-Control": "private, no-store",
          Vary: "Cookie",
        },
      });
    };
  }
  return routes;
}
