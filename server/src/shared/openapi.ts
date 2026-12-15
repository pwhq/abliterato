import { z } from "zod";
import { EngineStatusSchema, EngineUnloadInputSchema } from "./engine.ts";
import { EditInputSchema, GenerateInputSchema } from "./inputs.ts";
import { JobListSchema, JobSchema, JobWaitQuerySchema } from "./job.ts";
import { mcpTools, type McpToolName } from "./mcp-tools.ts";
import { ListRunsQuerySchema, RunListSchema, RunSchema } from "./run.ts";

type ResponseShape = z.ZodType | "png" | "sse" | "html";

interface Operation {
  operationId: string;
  method: "get" | "post" | "delete";
  path: string;
  summary: string;
  description?: string;
  params?: Record<string, string>;
  query?: z.ZodObject;
  body?: z.ZodObject;
  multipart?: boolean;
  responses: Record<number, ResponseShape>;
  mcpTool?: McpToolName;
}

const ErrorSchema = z.object({ error: z.string(), fields: z.record(z.string(), z.string()).optional() });
const HealthSchema = z.object({
  status: z.literal("ok"),
  version: z.string(),
  home: z.string(),
  source: z.string(),
  engine: z.object({ running: z.boolean() }),
});

const ImageQuerySchema = z.object({
  w: z.coerce.number().int().min(64).max(2048).optional().describe("Longest side of a downscaled copy."),
  format: z.enum(["jpeg", "png"]).optional().describe("Defaults to png for the original, jpeg when w is set."),
});

export const operations: Operation[] = [
  {
    operationId: "health",
    method: "get",
    path: "/v1/health",
    summary: "Liveness and where the engine lives.",
    responses: { 200: HealthSchema },
  },
  {
    operationId: "generate",
    method: "post",
    path: "/v1/generate",
    summary: "Queue a text-to-image job.",
    description: "Returns the job at once (202). Poll GET /v1/jobs/{id}?wait=… or stream /v1/jobs/{id}/events.",
    body: GenerateInputSchema,
    responses: { 202: JobSchema, 400: ErrorSchema, 413: ErrorSchema, 415: ErrorSchema },
    mcpTool: "generate_image",
  },
  {
    operationId: "edit",
    method: "post",
    path: "/v1/edit",
    summary: "Queue an image-editing job.",
    description:
      "JSON with absolute local paths, or multipart/form-data with an `input` JSON part (inputs may be omitted) and `files` parts that are staged for the engine.",
    body: EditInputSchema,
    multipart: true,
    responses: { 202: JobSchema, 400: ErrorSchema, 413: ErrorSchema, 415: ErrorSchema },
    mcpTool: "edit_image",
  },
  {
    operationId: "listJobs",
    method: "get",
    path: "/v1/jobs",
    summary: "Jobs this server process knows about.",
    responses: { 200: JobListSchema },
  },
  {
    operationId: "getJob",
    method: "get",
    path: "/v1/jobs/{id}",
    summary: "One job, optionally long-polling for a change.",
    params: { id: "Job id." },
    query: JobWaitQuerySchema,
    responses: { 200: JobSchema, 404: ErrorSchema },
    mcpTool: "get_job",
  },
  {
    operationId: "jobEvents",
    method: "get",
    path: "/v1/jobs/{id}/events",
    summary: "Server-sent events for a job: snapshot, phase, plan, step, progress, image, skip, error, log, end.",
    params: { id: "Job id." },
    responses: { 200: "sse", 404: ErrorSchema },
  },
  {
    operationId: "cancelJob",
    method: "delete",
    path: "/v1/jobs/{id}",
    summary: "Cancel a queued or running job.",
    params: { id: "Job id." },
    responses: { 200: JobSchema, 404: ErrorSchema, 409: ErrorSchema },
    mcpTool: "cancel_job",
  },
  {
    operationId: "listRuns",
    method: "get",
    path: "/v1/runs",
    summary: "Runs in outputs/, newest first.",
    query: ListRunsQuerySchema,
    responses: { 200: RunListSchema },
    mcpTool: "list_runs",
  },
  {
    operationId: "getRun",
    method: "get",
    path: "/v1/runs/{id}",
    summary: "One run with its images.",
    params: { id: "Run id (folder name)." },
    responses: { 200: RunSchema, 404: ErrorSchema },
    mcpTool: "get_run",
  },
  {
    operationId: "getImage",
    method: "get",
    path: "/v1/runs/{id}/images/{file}",
    summary: "An output image, or a downscaled copy with ?w=.",
    params: { id: "Run id.", file: "Image file name." },
    query: ImageQuerySchema,
    responses: { 200: "png", 304: "png", 404: ErrorSchema, 413: ErrorSchema },
    mcpTool: "get_image",
  },
  {
    operationId: "engineStatus",
    method: "get",
    path: "/v1/engine",
    summary: "Model daemon status.",
    responses: { 200: EngineStatusSchema },
    mcpTool: "engine_status",
  },
  {
    operationId: "engineLoad",
    method: "post",
    path: "/v1/engine/load",
    summary: "Start the daemon so runs skip the model load.",
    responses: { 200: EngineStatusSchema, 503: ErrorSchema },
    mcpTool: "engine_load",
  },
  {
    operationId: "engineUnload",
    method: "post",
    path: "/v1/engine/unload",
    summary: "Stop the daemon and free its memory.",
    body: EngineUnloadInputSchema,
    responses: { 200: EngineStatusSchema, 409: ErrorSchema },
    mcpTool: "engine_unload",
  },
];

/** Every MCP tool names its REST twin(s) here, so a tool cannot be added without one (or an explicit []). */
export const toolOperations: Record<McpToolName, string[]> = {
  generate_image: ["generate", "getJob"],
  edit_image: ["edit", "getJob"],
  get_job: ["getJob", "listJobs"],
  cancel_job: ["cancelJob"],
  list_runs: ["listRuns"],
  get_run: ["getRun"],
  get_image: ["getImage"],
  engine_status: ["engineStatus"],
  engine_load: ["engineLoad"],
  engine_unload: ["engineUnload"],
};

function schemaOf(schema: z.ZodType, io: "input" | "output"): Record<string, unknown> {
  const { $schema: _s, ...rest } = z.toJSONSchema(schema, { io });
  return rest;
}

function responseFor(shape: ResponseShape): Record<string, unknown> {
  if (shape === "png") {
    return {
      description: "Image bytes.",
      content: {
        "image/png": { schema: { type: "string", format: "binary" } },
        "image/jpeg": { schema: { type: "string", format: "binary" } },
      },
    };
  }
  if (shape === "sse") {
    return { description: "text/event-stream.", content: { "text/event-stream": { schema: { type: "string" } } } };
  }
  if (shape === "html") {
    return { description: "HTML.", content: { "text/html": { schema: { type: "string" } } } };
  }
  return { description: "JSON.", content: { "application/json": { schema: schemaOf(shape, "output") } } };
}

function queryParameters(schema: z.ZodObject): unknown[] {
  const json = schemaOf(schema, "input") as { properties?: Record<string, unknown>; required?: string[] };
  return Object.entries(json.properties ?? {}).map(([name, property]) => ({
    name,
    in: "query",
    required: json.required?.includes(name) ?? false,
    schema: property,
  }));
}

export function buildOpenApi(origin: string): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of operations) {
    const entry: Record<string, unknown> = {
      operationId: op.operationId,
      summary: op.summary,
      ...(op.description ? { description: op.description } : {}),
      ...(op.mcpTool ? { "x-mcp-tool": op.mcpTool } : {}),
      parameters: [
        ...Object.entries(op.params ?? {}).map(([name, description]) => ({
          name,
          in: "path",
          required: true,
          description,
          schema: { type: "string" },
        })),
        ...(op.query ? queryParameters(op.query) : []),
      ],
      responses: Object.fromEntries(
        Object.entries(op.responses).map(([status, shape]) => [status, responseFor(shape)]),
      ),
    };
    if (op.body) {
      const content: Record<string, unknown> = { "application/json": { schema: schemaOf(op.body, "input") } };
      if (op.multipart) {
        content["multipart/form-data"] = {
          schema: {
            type: "object",
            properties: {
              input: {
                type: "string",
                description: "JSON matching the application/json body; `inputs` may be omitted.",
              },
              files: { type: "array", items: { type: "string", format: "binary" } },
            },
          },
        };
      }
      entry.requestBody = { required: true, content };
    }
    paths[op.path] = { ...(paths[op.path] ?? {}), [op.method]: entry };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Abliterato",
      version: "1.0.0",
      description:
        "Local, offline image generation and editing. The same capabilities are exposed as MCP tools at POST /mcp; operations carry x-mcp-tool.",
    },
    servers: [{ url: origin }],
    paths,
    components: {
      schemas: {
        Job: schemaOf(JobSchema, "output"),
        Run: schemaOf(RunSchema, "output"),
        EngineStatus: schemaOf(EngineStatusSchema, "output"),
        Error: schemaOf(ErrorSchema, "output"),
      },
    },
    "x-mcp": { endpoint: `${origin}/mcp`, tools: mcpTools.map((t) => t.name), toolOperations },
  };
}
