import { createMcpHandler, type McpHttpHandler } from "@modelcontextprotocol/server";
import type { Config } from "./config.ts";
import {
  allowedHostsFor,
  boundedJson,
  errorResponse,
  fromResult,
  guard,
  json,
  methodNotAllowed,
  notFound,
} from "./lib/http.ts";
import { indexHtml } from "./lib/index-page.ts";
import {
  cancelJob,
  engineLoad,
  engineStatus,
  engineUnload,
  getImage,
  getJob,
  getRun,
  listRuns,
  submitJob,
  validate,
  waitJob,
} from "./lib/ops.ts";
import { sseResponse } from "./lib/sse.ts";
import { uiAssets } from "./lib/ui-assets.ts";
import { stageUploads } from "./lib/uploads.ts";
import { createMcp } from "./mcp.ts";
import type { Services } from "./services.ts";
import { EngineUnloadInputSchema } from "./shared/engine.ts";
import { JobWaitQuerySchema } from "./shared/job.ts";
import { buildOpenApi } from "./shared/openapi.ts";
import { asRecord, fail } from "./shared/result.ts";
import { ListRunsQuerySchema } from "./shared/run.ts";

type Handler = (request: Request, params: string[]) => Promise<Response> | Response;

interface Route {
  pattern: RegExp;
  methods?: Record<string, Handler>;
  any?: Handler;
}

export interface App {
  fetch: (request: Request) => Promise<Response>;
  close: () => Promise<void>;
  mcp: McpHttpHandler;
}

const PUBLIC_PATHS = new Set(["/", "/mark.png", "/fonts/cardo.woff2", "/v1/health"]);

function queryOf(request: Request): Record<string, string> {
  return Object.fromEntries(new URL(request.url).searchParams.entries());
}

export function createApp(services: Services, config: Config, options: { markPng?: string } = {}): App {
  const guards = {
    allowedHosts: allowedHostsFor(config.bind, config.allowedHosts),
    token: config.token,
    publicPaths: PUBLIC_PATHS,
  };
  const mcp = createMcpHandler(() => createMcp(services), {
    legacy: "stateless",
    responseMode: "sse",
    keepAliveMs: 15_000,
    maxRequestBodySize: 2 * 1024 * 1024,
    onerror: (error) => console.error(`[mcp] ${error.message}`),
  });
  let openapiCache: { origin: string; body: string } | null = null;

  const submit = async (request: Request, kind: "generate" | "edit"): Promise<Response> => {
    const type = request.headers.get("content-type") ?? "";
    if (kind === "edit" && /^multipart\/form-data\b/i.test(type)) {
      let form: FormData;
      try {
        form = await request.formData();
      } catch {
        return errorResponse(fail(400, "The multipart body could not be read.").error);
      }
      let input: unknown = {};
      const raw = form.get("input");
      if (typeof raw === "string" && raw.trim()) {
        try {
          input = JSON.parse(raw);
        } catch {
          return errorResponse(fail(400, "The input part is not valid JSON.", { input: "Not valid JSON." }).error);
        }
      }
      const files = form.getAll("files").filter((f): f is File => f instanceof File);
      const staged = await stageUploads(files, services.home.tmp);
      if (!staged.success) {
        return errorResponse(staged.error);
      }
      const merged = {
        ...asRecord(input),
        inputs: [...staged.data.paths, ...((asRecord(input).inputs as string[] | undefined) ?? [])],
      };
      return fromResult(submitJob(services, kind, merged), 202);
    }
    const body = await boundedJson(request);
    if (!body.success) {
      return errorResponse(body.error);
    }
    return fromResult(submitJob(services, kind, body.data), 202);
  };

  const routes: Route[] = [
    {
      pattern: /^\/$/,
      methods: {
        GET: (request) =>
          new Response(indexHtml(new URL(request.url).origin, services.home, services.version), {
            headers: { "content-type": "text/html; charset=utf-8" },
          }),
      },
    },
    {
      pattern: /^\/fonts\/cardo\.woff2$/,
      methods: {
        GET: () =>
          new Response(Bun.file(`${uiAssets}/fonts/cardo.woff2`), {
            headers: { "content-type": "font/woff2", "cache-control": "public, max-age=86400" },
          }),
      },
    },
    {
      pattern: /^\/mark\.png$/,
      methods: {
        GET: async () => {
          const file = options.markPng ? Bun.file(options.markPng) : null;
          if (!file || !(await file.exists())) {
            return notFound();
          }
          return new Response(file, {
            headers: { "content-type": "image/png", "cache-control": "public, max-age=86400" },
          });
        },
      },
    },
    {
      pattern: /^\/v1\/health$/,
      methods: {
        GET: async () =>
          json({
            status: "ok",
            version: services.version,
            home: services.home.home,
            source: services.home.source,
            engine: { running: (await engineStatus(services)).running },
          }),
      },
    },
    {
      pattern: /^\/openapi\.json$/,
      methods: {
        GET: (request) => {
          const origin = new URL(request.url).origin;
          if (!openapiCache || openapiCache.origin !== origin) {
            openapiCache = { origin, body: JSON.stringify(buildOpenApi(origin), null, 2) };
          }
          return new Response(openapiCache.body, { headers: { "content-type": "application/json" } });
        },
      },
    },
    { pattern: /^\/v1\/generate$/, methods: { POST: (request) => submit(request, "generate") } },
    { pattern: /^\/v1\/edit$/, methods: { POST: (request) => submit(request, "edit") } },
    { pattern: /^\/v1\/jobs$/, methods: { GET: () => json({ items: services.jobs.list() }) } },
    {
      pattern: /^\/v1\/jobs\/([^/]+)$/,
      methods: {
        GET: async (request, [id]) => {
          const query = validate(JobWaitQuerySchema, queryOf(request));
          if (!query.success) {
            return errorResponse(query.error);
          }
          const jobId = decodeURIComponent(id ?? "");
          if (query.data.wait === 0) {
            return fromResult(getJob(services, jobId));
          }
          const before = getJob(services, jobId);
          if (!before.success) {
            return errorResponse(before.error);
          }
          const { state, images } = before.data;
          return fromResult(
            await waitJob(services, jobId, {
              timeoutMs: query.data.wait * 1000,
              signal: request.signal,
              until: (job) => job.state !== state || job.images.length !== images.length,
            }),
          );
        },
        DELETE: (_request, [id]) => fromResult(cancelJob(services, decodeURIComponent(id ?? ""))),
      },
    },
    {
      pattern: /^\/v1\/jobs\/([^/]+)\/events$/,
      methods: {
        GET: (request, [id]) => {
          const jobId = decodeURIComponent(id ?? "");
          const job = getJob(services, jobId);
          if (!job.success) {
            return errorResponse(job.error);
          }
          const last = request.headers.get("last-event-id");
          return sseResponse({
            snapshot: job.data,
            subscribe: (listener, afterSeq) => services.jobs.subscribe(jobId, listener, afterSeq),
            lastEventId: last !== null && /^\d+$/.test(last) ? Number(last) : undefined,
            signal: request.signal,
          });
        },
      },
    },
    {
      pattern: /^\/v1\/runs$/,
      methods: {
        GET: async (request) => {
          const query = validate(ListRunsQuerySchema, queryOf(request));
          return query.success ? json(await listRuns(services, query.data)) : errorResponse(query.error);
        },
      },
    },
    {
      pattern: /^\/v1\/runs\/([^/]+)$/,
      methods: { GET: async (_request, [id]) => fromResult(await getRun(services, decodeURIComponent(id ?? ""))) },
    },
    {
      pattern: /^\/v1\/runs\/([^/]+)\/images\/([^/]+)$/,
      methods: {
        GET: async (request, [id, file]) => {
          const query = queryOf(request);
          const w = query.w ? Number(query.w) : null;
          if (w !== null && (!Number.isInteger(w) || w < 64 || w > 2048)) {
            return errorResponse(
              fail(400, "w must be a whole number between 64 and 2048.", { w: "Out of range." }).error,
            );
          }
          const format = query.format === "jpeg" || query.format === "png" ? query.format : w ? "jpeg" : "png";
          const made = await getImage(services, decodeURIComponent(id ?? ""), decodeURIComponent(file ?? ""), {
            max: w ?? 1 << 20,
            format,
          });
          if (!made.success) {
            return errorResponse(made.error);
          }
          const info = await Bun.file(made.data.path).stat();
          const etag = `"${info.mtimeMs.toString(36)}-${info.size.toString(36)}"`;
          if (request.headers.get("if-none-match") === etag) {
            return new Response(null, { status: 304, headers: { etag } });
          }
          // Buffer is a Uint8Array; Bun's BodyInit typing wants the generic ArrayBuffer flavour.
          return new Response(made.data.bytes as unknown as BodyInit, {
            headers: { "content-type": made.data.mimeType, etag, "cache-control": "private, max-age=3600" },
          });
        },
      },
    },
    { pattern: /^\/v1\/engine$/, methods: { GET: async () => json(await engineStatus(services)) } },
    { pattern: /^\/v1\/engine\/load$/, methods: { POST: async () => fromResult(await engineLoad(services)) } },
    {
      pattern: /^\/v1\/engine\/unload$/,
      methods: {
        POST: async (request) => {
          const body = await boundedJson(request);
          if (!body.success) {
            return errorResponse(body.error);
          }
          const input = validate(EngineUnloadInputSchema, body.data);
          return input.success
            ? fromResult(await engineUnload(services, input.data.force))
            : errorResponse(input.error);
        },
      },
    },
    { pattern: /^\/mcp$/, any: (request) => mcp.fetch(request) },
  ];

  const fetch = async (request: Request): Promise<Response> => {
    const refused = guard(request, guards);
    if (refused) {
      return refused;
    }
    const pathname = new URL(request.url).pathname;
    for (const route of routes) {
      const match = route.pattern.exec(pathname);
      if (!match) {
        continue;
      }
      const params = match.slice(1);
      const method = request.method === "HEAD" ? "GET" : request.method;
      const handler = route.methods?.[method] ?? route.any;
      if (!handler) {
        return methodNotAllowed(Object.keys(route.methods ?? {}));
      }
      try {
        return await handler(request, params);
      } catch (error) {
        console.error(`[abliterato] ${request.method} ${pathname} failed: ${(error as Error).stack ?? error}`);
        return json({ error: "Something went wrong on the server." }, 500);
      }
    }
    return notFound();
  };

  return { fetch, close: () => mcp.close(), mcp };
}
