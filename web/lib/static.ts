import { demoPolicy, pagePolicy } from "./site-policy";

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  ico: "image/x-icon",
  woff2: "font/woff2",
  map: "application/json",
};

export function contentTypeOf(filename: string): string {
  const ext = filename.split(".").at(-1)?.toLowerCase() ?? "";
  return TYPES[ext] ?? "application/octet-stream";
}

function safeJoin(directory: URL, pathname: string): URL | null {
  try {
    const decoded = decodeURIComponent(pathname);
    if (decoded.includes("\\") || decoded.includes("\0") || decoded.split("/").includes("..")) {
      return null;
    }
    const target = new URL(`.${decoded}`, directory);
    return target.protocol === directory.protocol && target.host === directory.host && target.pathname.startsWith(directory.pathname) ? target : null;
  } catch {
    return null;
  }
}

/** With clean URLs `/agents` is `agents.html` and missing paths return `404.html`. */
export async function serveStatic(request: Request, directory: URL, cleanUrls = false): Promise<Response> {
  const { pathname } = new URL(request.url);
  const candidates = [pathname];
  if (cleanUrls) {
    if (pathname === "/") {
      candidates.unshift("/index.html");
    } else if (!pathname.includes(".")) {
      candidates.unshift(`${pathname.replace(/\/$/, "")}.html`, `${pathname.replace(/\/$/, "")}/index.html`);
    }
  }
  for (const candidate of candidates) {
    const target = safeJoin(directory, candidate);
    if (!target) {
      continue;
    }
    const file = Bun.file(target);
    if (await file.exists()) {
      const headers: Record<string, string> = { "Content-Type": contentTypeOf(target.pathname) };
      if (cleanUrls && target.pathname.endsWith(".html")) {
        headers["Content-Security-Policy"] = pathname.startsWith("/demo/") ? demoPolicy : pagePolicy;
      }
      if (/\/chunk-[\w-]+\.\w+$/.test(target.pathname) || target.pathname.includes("/fonts/")) {
        headers["Cache-Control"] = "public, max-age=31536000, immutable";
      }
      return new Response(file, { headers });
    }
  }
  const notFound = Bun.file(new URL("404.html", directory));
  if (await notFound.exists()) {
    return new Response(notFound, { status: 404, headers: { "Content-Type": TYPES.html!, "Content-Security-Policy": pagePolicy } });
  }
  return new Response("Not found", { status: 404 });
}
