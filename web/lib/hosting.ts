import path from "node:path";
import { accountEndpoint, requireDownloadSession, type CheckSession } from "./auth";
import { downloadCountResponse, recordDownload, type DownloadCounter } from "./download-count";
import { downloadChoices, downloads, publishedPlatforms } from "../src/site/release";

const archives = new Map(publishedPlatforms.map((platform) => {
  const build = downloads[platform]!;
  return [build.url, build];
}));

/** Serve only an entry in the public catalog, from archives supplied by this site's operator. */
export async function serveArchive(request: Request, directory = process.env.ARCHIVE_DIRECTORY, check?: CheckSession, counter?: DownloadCounter): Promise<Response> {
  const pathname = new URL(request.url).pathname;
  const archive = archives.get(pathname);
  const headers = { "Cache-Control": "private, no-store", Vary: "Cookie", "Referrer-Policy": "no-referrer" };
  if (!archive) {
    return new Response(null, { status: 404, headers });
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { ...headers, Allow: "GET, HEAD" } });
  }
  const denied = await requireDownloadSession(request, check);
  if (denied) {
    return denied;
  }
  const name = path.posix.basename(pathname);
  const file = directory ? Bun.file(path.join(directory, name)) : undefined;
  if (!file || !(await file.exists()) || file.size !== archive.size) {
    return new Response("This archive is not installed on this server.", { status: 503, headers });
  }
  await recordDownload(request, counter);
  return new Response(request.method === "HEAD" ? null : file, {
    headers: { ...headers, "Content-Type": "application/octet-stream", "Content-Length": String(file.size), "Content-Disposition": `attachment; filename="${name}"` },
  });
}

export function hostingRoutes(staticPage: (request: Request) => Promise<Response>): Record<string, (request: Request) => Promise<Response>> {
  return {
    "/api/auth/*": accountEndpoint,
    "/api/register/*": accountEndpoint,
    "/download-count.json": downloadCountResponse,
    ...Object.fromEntries([...archives.keys()].map(url => [url, (request: Request) => serveArchive(request)])),
    "/download": async (request) => {
      const ua = request.headers.get("user-agent") ?? "";
      const destination = /Windows|Linux|Macintosh|Android|iPhone|iPad|CrOS/.test(ua) ? downloadChoices : downloads["macos-arm64"]?.url ?? downloadChoices;
      return Response.redirect(new URL(destination, request.url), 307);
    },
    "/": async (request) => {
      const accept = request.headers.get("accept") ?? "";
      return !accept.includes("text/html") && /text\/(markdown|plain)/.test(accept)
        ? Response.redirect(new URL("/llms.txt", request.url), 307)
        : staticPage(request);
    },
  };
}
