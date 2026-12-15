import { z } from "zod";
import { EngineUnloadInputSchema } from "./engine.ts";
import { EditInputSchema, GenerateInputSchema, SIZES } from "./inputs.ts";

export const RESOURCE_SCHEME = "abliterato";
export const SERVER_NAME = "abliterato";
export const SERVER_TITLE = "Abliterato";

export type JsonSchema = Record<string, unknown>;

/** The tool's arguments as JSON Schema: input shape, no `$schema`, and no unknown properties. */
export function toInputSchema(schema: z.ZodObject): JsonSchema {
  const { $schema: _schema, ...json } = z.toJSONSchema(schema, { io: "input" });
  return { ...json, additionalProperties: false };
}

function withArgs<S extends z.ZodObject>(args: S): { args: S; inputSchema: JsonSchema } {
  return { args, inputSchema: toInputSchema(args) };
}

export const WAIT_MAX_S = 900;
export const POLL_MAX_S = 120;
export const PREVIEW_MAX_IMAGES = 4;
export const PREVIEW_DEFAULT_SIZE = 768;

const waitArgs = {
  wait: z
    .boolean()
    .default(true)
    .describe("Block until the job finishes (progress notifications are sent). false = return the job id at once."),
  timeout_s: z
    .int()
    .min(10)
    .max(WAIT_MAX_S)
    .default(WAIT_MAX_S)
    .describe("Longest wait before returning the still-running job with timed_out: true."),
  include_preview: z
    .boolean()
    .default(false)
    .describe(`Append up to ${PREVIEW_MAX_IMAGES} downscaled JPEG previews of the results to the response.`),
};

export const GenerateImageArgsSchema = GenerateInputSchema.extend(waitArgs).strict();
export const EditImageArgsSchema = EditInputSchema.extend(waitArgs).strict();
export const GetJobArgsSchema = z
  .object({
    job_id: z.string().optional().describe("Omit to list the active job and the last ten."),
    timeout_s: z
      .int()
      .min(0)
      .max(POLL_MAX_S)
      .default(0)
      .describe("With job_id: long-poll until the state or image count changes, up to this many seconds."),
  })
  .strict();
export const CancelJobArgsSchema = z.object({ job_id: z.string() }).strict();
export const ListRunsArgsSchema = z
  .object({
    limit: z.int().min(1).max(100).default(20),
    before: z.string().optional().describe("Return runs older than this run id."),
  })
  .strict();
export const GetRunArgsSchema = z.object({ run_id: z.string() }).strict();
export const GetImageArgsSchema = z
  .object({
    run_id: z.string(),
    file: z.string().describe("Image name inside the run, e.g. seed_7.png."),
    max_size: z
      .int()
      .min(64)
      .max(2048)
      .default(PREVIEW_DEFAULT_SIZE)
      .describe("Longest side of the returned image; the file on disk is untouched."),
    format: z.enum(["jpeg", "png"]).default("jpeg"),
  })
  .strict();
const noArguments = z.object({}).strict();

export const mcpTools = [
  {
    name: "generate_image",
    title: "Generate images",
    description:
      `Make one or more images from a text prompt locally, offline. Sizes: ${SIZES.join(", ")}. ` +
      "Images are saved under outputs/<run_id>/ as PNG; " +
      "the result lists their paths, REST URLs and resource URIs. If this call times out the job keeps running: call get_job.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    ...withArgs(GenerateImageArgsSchema),
  },
  {
    name: "edit_image",
    title: "Edit images",
    description:
      "Edit local images with an instruction (same model, no extra weights): add or remove things, restyle, change backgrounds, " +
      "combine up to 10 references, inpaint with a mask, or batch-edit a folder. Inputs are absolute local paths. " +
      "If this call times out the job keeps running: call get_job.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    ...withArgs(EditImageArgsSchema),
  },
  {
    name: "get_job",
    title: "Get a job",
    description:
      "Return a job's state, progress and images so far. With timeout_s it waits for a change. Without job_id it returns " +
      "the active job and recent ones, which is how to recover after a call timed out.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    ...withArgs(GetJobArgsSchema),
  },
  {
    name: "cancel_job",
    title: "Cancel a job",
    description:
      "Stop a queued or running job. The engine finishes the image it is on (up to a minute in fast mode, longer in hq) " +
      "before it is free again; images already written stay in the run folder.",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    ...withArgs(CancelJobArgsSchema),
  },
  {
    name: "list_runs",
    title: "List runs",
    description:
      "Newest runs first from outputs/, each with its prompt, settings and images (the desktop app's library).",
    annotations: { readOnlyHint: true, openWorldHint: false },
    ...withArgs(ListRunsArgsSchema),
  },
  {
    name: "get_run",
    title: "Get a run",
    description: "One run's prompt, settings, seeds, timings, failures and images.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    ...withArgs(GetRunArgsSchema),
  },
  {
    name: "get_image",
    title: "Get an image",
    description:
      "Return an output image as inline image content, downscaled to max_size (default 768, JPEG) so it fits a conversation. " +
      "Use format png with a large max_size only when you need the exact pixels.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    ...withArgs(GetImageArgsSchema),
  },
  {
    name: "engine_status",
    title: "Engine status",
    description:
      "Whether the model daemon is running, busy or has the weights loaded. Not required before generating: a run starts " +
      "the daemon when needed (first load adds about 10-15 s).",
    annotations: { readOnlyHint: true, openWorldHint: false },
    ...withArgs(noArguments),
  },
  {
    name: "engine_load",
    title: "Keep the model loaded",
    description:
      "Start the Apple silicon daemon so the next runs skip the model load. CPU builds load on demand. On Apple silicon the weights are loaded by the first run and held for " +
      "15 idle minutes (about 25-40 GB of unified memory).",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    ...withArgs(noArguments),
  },
  {
    name: "engine_unload",
    title: "Unload the model",
    description: "Stop the daemon and free its memory. Refused while a job is running unless force is true.",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    ...withArgs(EngineUnloadInputSchema.strict()),
  },
] as const;

export type McpTool = (typeof mcpTools)[number];
export type McpToolName = McpTool["name"];

/** What `tools/list` advertises: the Zod schema stays server-side. */
export function advertisedTool(tool: McpTool): {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  annotations: McpTool["annotations"];
} {
  const { args: _args, ...rest } = tool;
  return rest;
}

export const INSTRUCTIONS = `Abliterato makes and edits images locally with an uncensored, offline model. Images are written to outputs/<run_id>/ under the Abliterato home folder.

How to work:
- generate_image with a prompt (and size) is enough. The default waits for the result and streams progress. For CPU inference, hq or many images use wait: false, then get_job with timeout_s to poll.
- Results list absolute paths, REST URLs and resource URIs. Use get_image (downscaled JPEG by default) to look at a result; prefer it over reading the resource, which returns the full PNG.
- edit_image edits existing files by absolute path; say what to keep. A folder input edits every image inside it.
- uncensored: true adds the uncensored LoRA; images are then softer in fast mode (scale 0.5), best with quality hq.
- If a call times out, the job is still running: get_job without arguments shows it.
- engine_status/engine_load/engine_unload manage the Apple silicon daemon. The portable engine releases memory when the job finishes.`;
