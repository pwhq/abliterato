import { timingSafeEqual } from "node:crypto";
import { hostHeaderValidationResponse, localhostAllowedHostnames, validateOriginHeader } from "@modelcontextprotocol/server";
import { fail, type DomainError, type DomainResult } from "../shared/result.ts";

export const JSON_MAX_BYTES = 2 * 1024 * 1024;

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

export function errorResponse(error: DomainError, headers: Record<string, string> = {}): Response {
  return json({ error: error.message, ...(error.fields ? { fields: error.fields } : {}) }, error.status, headers);
}

export function fromResult<T>(result: DomainResult<T>, status = 200, headers: Record<string, string> = {}): Response {
  return result.success ? json(result.data, status, headers) : errorResponse(result.error, headers);
}

export function methodNotAllowed(allow: string[]): Response {
  return json({ error: `Use ${allow.join(", ")}.` }, 405, { allow: allow.join(", ") });
}

export function notFound(): Response {
  return json({ error: "Not found" }, 404);
}

/** Parses a JSON body up to JSON_MAX_BYTES; a missing body counts as `{}`. */
export async function boundedJson(request: Request): Promise<DomainResult<unknown>> {
  const type = request.headers.get("content-type") ?? "";
  if (type && !/^application\/json\b/i.test(type)) {
    return fail(415, "Send application/json.");
  }
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > JSON_MAX_BYTES) {
    return fail(413, `The body is over ${JSON_MAX_BYTES} bytes.`);
  }
  const text = await request.text();
  if (text.length > JSON_MAX_BYTES) {
    return fail(413, `The body is over ${JSON_MAX_BYTES} bytes.`);
  }
  if (!text.trim()) {
    return { success: true, data: {} };
  }
  try {
    return { success: true, data: JSON.parse(text) as unknown };
  } catch {
    return fail(400, "The body is not valid JSON.");
  }
}

export interface Guards {
  allowedHosts: string[];
  token: string | null;
  /** Paths that never need the bearer token. */
  publicPaths: Set<string>;
}

export function allowedHostsFor(bind: string, extra: string[]): string[] {
  const hosts = new Set(localhostAllowedHostnames());
  if (bind && bind !== "0.0.0.0" && bind !== "::") {
    hosts.add(bind.includes(":") && !bind.startsWith("[") ? `[${bind}]` : bind);
  }
  for (const host of extra) {
    if (host.trim()) {
      hosts.add(host.trim());
    }
  }
  return [...hosts];
}

/** Host allowlist, Origin allowlist (no CORS ever), and the optional bearer token, in that order. */
export function guard(request: Request, guards: Guards): Response | null {
  const refusedHost = hostHeaderValidationResponse(request, guards.allowedHosts);
  if (refusedHost) {
    return json({ error: "Host header is not allowed." }, 403);
  }
  const origin = request.headers.get("origin");
  if (origin !== null) {
    const check = validateOriginHeader(origin, guards.allowedHosts);
    if (!check.ok) {
      return json({ error: "Cross-origin requests are refused." }, 403);
    }
  }
  if (request.method === "OPTIONS") {
    return json({ error: "Cross-origin requests are refused." }, 403);
  }
  if (guards.token !== null && !guards.publicPaths.has(new URL(request.url).pathname)) {
    const header = request.headers.get("authorization") ?? "";
    const presented = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const a = Buffer.from(presented);
    const b = Buffer.from(guards.token);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return json({ error: "A bearer token is required." }, 401, { "www-authenticate": 'Bearer realm="abliterato"' });
    }
  }
  return null;
}
