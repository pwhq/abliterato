import {
  ProtocolError,
  ProtocolErrorCode,
  Server,
  specTypeSchemas,
  type CallToolResult,
  type ReadResourceResult,
  type Resource,
  type Tool,
} from "@modelcontextprotocol/server";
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
import type { Services } from "./services.ts";
import { isImageFile, isRunId } from "./shared/ids.ts";
import type { Job } from "./shared/job.ts";
import {
  advertisedTool,
  INSTRUCTIONS,
  mcpTools,
  PREVIEW_MAX_IMAGES,
  RESOURCE_SCHEME,
  SERVER_NAME,
  SERVER_TITLE,
  type McpTool,
  type McpToolName,
} from "./shared/mcp-tools.ts";
import { asRecord, fail, type DomainResult } from "./shared/result.ts";

export const toolDefinitions: Tool[] = mcpTools.map((tool) => advertisedTool(tool) as unknown as Tool);

/** Fails loudly at import time if a tool definition would not pass the SDK's own schema. */
for (const tool of toolDefinitions) {
  const checked = specTypeSchemas.Tool["~standard"].validate(tool);
  if ("issues" in checked && checked.issues) {
    throw new Error(`MCP tool ${tool.name} is invalid: ${JSON.stringify(checked.issues)}`);
  }
}

const TOOLS_LIST_TTL_MS = 10 * 60 * 1000;
export const MCP_ERROR_HELP =
  "If the engine is the problem, engine_status shows it; if a job is the problem, get_job without arguments lists recent jobs.";

export interface CallContext {
  report: ((progress: number, total: number, message: string) => void) | null;
  signal?: AbortSignal;
}

type ToolData = Job | Job[] | Record<string, unknown> | null;

function textResult(data: ToolData, extra: CallToolResult["content"] = []): CallToolResult {
  const text = JSON.stringify(data, null, 2);
  return {
    content: [{ type: "text", text }, ...extra],
    ...(data === null ? {} : { structuredContent: Array.isArray(data) ? { items: data } : { ...data } }),
  };
}

export function callToolResult<T extends ToolData>(
  result: DomainResult<T>,
  extra: CallToolResult["content"] = [],
): CallToolResult {
  if (result.success) {
    return textResult(result.data, extra);
  }
  const { message, fields } = result.error;
  const details = fields ? ` ${Object.values(fields).join(" ")}` : "";
  return {
    content: [
      { type: "text", text: `${message}${details}` },
      { type: "text", text: MCP_ERROR_HELP },
    ],
    isError: true,
  };
}

function jobProgress(job: Job): { progress: number; total: number; message: string } {
  const total = Math.max(job.expected, job.progress.total, 1);
  const fraction = job.progress.step && job.progress.step.n > 0 ? job.progress.step.k / job.progress.step.n : 0;
  const progress = Math.min(total, job.progress.done + fraction);
  const message =
    job.progress.text ?? (job.progress.phase === "waiting_for_engine" ? "waiting for the engine" : job.progress.phase);
  return { progress, total, message };
}

async function previewBlocks(services: Services, job: Job): Promise<CallToolResult["content"]> {
  const blocks: CallToolResult["content"] = [];
  for (const image of job.images.slice(0, PREVIEW_MAX_IMAGES)) {
    const made = await getImage(services, job.run_id, image.name, { max: 512, format: "jpeg" });
    if (made.success) {
      blocks.push({ type: "image", mimeType: made.data.mimeType, data: made.data.bytes.toString("base64") });
    }
  }
  return blocks;
}

async function runJobTool(
  services: Services,
  kind: "generate" | "edit",
  args: Record<string, unknown>,
  ctx: CallContext,
): Promise<CallToolResult> {
  const { wait, timeout_s, include_preview, ...input } = args as {
    wait: boolean;
    timeout_s: number;
    include_preview: boolean;
    [key: string]: unknown;
  };
  const submitted = submitJob(services, kind, input);
  if (!submitted.success || !wait) {
    return callToolResult(submitted);
  }
  const unsubscribe = ctx.report
    ? services.jobs.subscribe(submitted.data.id, (event) => {
        if (event.type === "progress" || event.type === "step" || event.type === "phase" || event.type === "image") {
          const current = services.jobs.get(submitted.data.id);
          if (current) {
            const { progress, total, message } = jobProgress(current);
            ctx.report?.(progress, total, message);
          }
        }
      })
    : () => {};
  try {
    const finished = await waitJob(services, submitted.data.id, { timeoutMs: timeout_s * 1000, signal: ctx.signal });
    if (!finished.success) {
      return callToolResult(finished);
    }
    const extra = include_preview ? await previewBlocks(services, finished.data) : [];
    return callToolResult(finished, extra);
  } finally {
    unsubscribe();
  }
}

export async function callTool(
  services: Services,
  name: McpToolName,
  args: Record<string, unknown>,
  ctx: CallContext,
): Promise<CallToolResult> {
  switch (name) {
    case "generate_image":
      return runJobTool(services, "generate", args, ctx);
    case "edit_image":
      return runJobTool(services, "edit", args, ctx);
    case "get_job": {
      const { job_id, timeout_s } = args as { job_id?: string; timeout_s: number };
      if (!job_id) {
        return textResult(services.jobs.recent());
      }
      const before = getJob(services, job_id);
      if (!before.success) {
        return callToolResult(before);
      }
      if (timeout_s === 0) {
        return callToolResult(before);
      }
      const { state, images } = before.data;
      const changed = (job: Job): boolean => job.state !== state || job.images.length !== images.length;
      return callToolResult(
        await waitJob(services, job_id, { timeoutMs: timeout_s * 1000, signal: ctx.signal, until: changed }),
      );
    }
    case "cancel_job":
      return callToolResult(cancelJob(services, String(args.job_id)));
    case "list_runs":
      return textResult(await listRuns(services, args as { limit: number; before?: string }));
    case "get_run":
      return callToolResult(await getRun(services, String(args.run_id)));
    case "get_image": {
      const { run_id, file, max_size, format } = args as {
        run_id: string;
        file: string;
        max_size: number;
        format: "jpeg" | "png";
      };
      const made = await getImage(services, run_id, file, { max: max_size, format });
      if (!made.success) {
        return callToolResult(made);
      }
      const meta = {
        run_id,
        file,
        path: made.data.source,
        mime_type: made.data.mimeType,
        downscaled: made.data.downscaled,
        width: made.data.width,
        height: made.data.height,
        bytes: made.data.bytes.length,
      };
      return {
        content: [
          { type: "text", text: JSON.stringify(meta, null, 2) },
          { type: "image", mimeType: made.data.mimeType, data: made.data.bytes.toString("base64") },
        ],
        structuredContent: meta,
      };
    }
    case "engine_status":
      return textResult(await engineStatus(services));
    case "engine_load":
      return callToolResult(await engineLoad(services));
    case "engine_unload":
      return callToolResult(await engineUnload(services, Boolean(args.force)));
  }
}

function runResource(run: { id: string; prompt: string; created: string; images: { name: string }[] }): Resource {
  return {
    uri: `${RESOURCE_SCHEME}://runs/${run.id}`,
    name: run.id,
    title: run.prompt.slice(0, 80) || run.id,
    description: `${run.images.length} image(s), ${run.created}`,
    mimeType: "application/json",
  };
}

async function readResource(services: Services, uri: string): Promise<ReadResourceResult> {
  const match = /^abliterato:\/\/runs\/([^/]+)(?:\/(.+))?$/.exec(uri);
  const runId = match?.[1] ? decodeURIComponent(match[1]) : "";
  const file = match?.[2] ? decodeURIComponent(match[2]) : null;
  if (!match || !isRunId(runId)) {
    throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown resource ${uri}`);
  }
  if (file === null) {
    const run = await getRun(services, runId);
    if (!run.success) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, run.error.message);
    }
    return { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(run.data, null, 2) }] };
  }
  if (!isImageFile(file)) {
    throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown resource ${uri}`);
  }
  const image = await getImage(services, runId, file, { max: 4096, format: "png" });
  if (!image.success) {
    throw new ProtocolError(ProtocolErrorCode.InvalidParams, image.error.message);
  }
  return { contents: [{ uri, mimeType: "image/png", blob: image.data.bytes.toString("base64") }] };
}

export function createMcp(services: Services): Server {
  const server = new Server(
    { name: SERVER_NAME, title: SERVER_TITLE, version: services.version },
    {
      capabilities: { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false } },
      instructions: INSTRUCTIONS,
      cacheHints: { "tools/list": { ttlMs: TOOLS_LIST_TTL_MS, cacheScope: "private" } },
    },
  );
  server.setRequestHandler("tools/list", () => ({ tools: toolDefinitions }));
  server.setRequestHandler("tools/call", async ({ params }, ctx) => {
    const tool: McpTool | undefined = mcpTools.find((item) => item.name === params.name);
    if (!tool) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown tool ${String(params.name)}`);
    }
    const valid = validate(tool.args, asRecord(params.arguments));
    if (!valid.success) {
      return callToolResult(fail(400, `${tool.name}: some arguments are invalid.`, valid.error.fields));
    }
    const token = ctx.mcpReq._meta?.progressToken;
    const report =
      token === undefined
        ? null
        : (progress: number, total: number, message: string): void => {
            ctx.mcpReq
              .notify({ method: "notifications/progress", params: { progressToken: token, progress, total, message } })
              .catch(() => {});
          };
    try {
      return await callTool(services, tool.name, valid.data as Record<string, unknown>, {
        report,
        signal: ctx.mcpReq.signal,
      });
    } catch (error) {
      if (error instanceof ProtocolError) {
        throw error;
      }
      return callToolResult(fail(503, `${tool.name} failed: ${(error as Error).message}`));
    }
  });
  server.setRequestHandler("resources/templates/list", () => ({
    resourceTemplates: [
      { uriTemplate: `${RESOURCE_SCHEME}://runs/{id}`, name: "run", title: "A run", mimeType: "application/json" },
      {
        uriTemplate: `${RESOURCE_SCHEME}://runs/{id}/{file}`,
        name: "image",
        title: "An output image (full-size PNG; prefer the get_image tool)",
        mimeType: "image/png",
      },
    ],
  }));
  server.setRequestHandler("resources/list", async () => ({
    resources: (await listRuns(services, { limit: 50 })).items.map(runResource),
  }));
  server.setRequestHandler("resources/read", ({ params }) => readResource(services, params.uri));
  return server;
}
