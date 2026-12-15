import { z } from "zod";

/** Output sizes the engine's 4-step mode is tuned for (the same list the desktop app offers). */
export const SIZES = ["1024x1024", "768x768", "1152x864", "864x1152", "1344x768", "768x1344"] as const;
export type Size = (typeof SIZES)[number];

export const PROMPT_MAX = 4000;
export const COUNT_MAX = 16;
export const INPUTS_MAX = 10;

/** The uncensored DiT LoRA: `true` lets the engine pick the scale (0.5 fast, 1.0 hq), a number sets it. */
export const UncensoredSchema = z
  .union([z.boolean(), z.number().min(0).max(2)])
  .default(false)
  .describe("Add the uncensored LoRA. true = engine default scale (0.5 fast, 1.0 hq); a number 0-2 sets the scale.");

const common = {
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(PROMPT_MAX)
    .describe("What to make, or for edits, what to change and what to keep."),
  quality: z
    .enum(["fast", "hq"])
    .default("fast")
    .describe("fast = 4-step Lightning; hq = 40 steps. Inference time depends on the hardware."),
  count: z.int().min(1).max(COUNT_MAX).default(1).describe("Images per prompt (seeds run consecutively)."),
  seed: z.int().min(0).max(2_147_483_647).optional().describe("First seed; omitted = random."),
  uncensored: UncensoredSchema,
};

export const GenerateInputSchema = z.object({
  ...common,
  size: z.enum(SIZES).default("1024x1024").describe("Output size in pixels."),
});
export type GenerateInput = z.infer<typeof GenerateInputSchema>;

export const EditInputSchema = z.object({
  ...common,
  inputs: z
    .array(z.string().min(1))
    .min(1)
    .max(INPUTS_MAX)
    .describe(
      "Absolute local paths: image files and/or folders. A folder = one edit per image inside it; files next to a folder are extra references for every edit; files only = one multi-reference edit unless combine is 'each'.",
    ),
  combine: z
    .enum(["references", "each"])
    .default("references")
    .describe(
      "With several files: 'references' = one edit using all of them (first is the source), 'each' = edit every file separately.",
    ),
  recursive: z.boolean().default(false).describe("Include images in subfolders of folder inputs."),
  res: z.literal([768, 1024]).default(1024).describe("Pixel budget for the output (768 is about twice as fast)."),
  strength: z.number().min(0.05).max(1).default(1).describe("How far from the source to go; below 1 keeps more of it."),
  mask: z.string().optional().describe("Absolute path of an inpaint mask: white = repaint, black = keep."),
});
export type EditInput = z.infer<typeof EditInputSchema>;

export type JobKind = "generate" | "edit";

/**
 * CLI arguments for an input, in the same order the desktop app builds them (app/src/main.js buildJob).
 * The runner appends `-o <runDir>/ -- <prompt>`. `each` must be decided by the caller from the resolved inputs
 * (`combine === "each"` and more than one file).
 */
export function cliArgsFor(
  kind: JobKind,
  input: GenerateInput | EditInput,
  options: { each?: boolean } = {},
): string[] {
  const args: string[] = [];
  if (kind === "edit") {
    const edit = input as EditInput;
    args.push("edit", ...edit.inputs);
    if (options.each) {
      args.push("--each");
    }
    if (edit.recursive) {
      args.push("-r");
    }
    args.push("--res", String(edit.res));
    if (edit.strength !== 1) {
      args.push("--strength", String(edit.strength));
    }
    if (edit.mask) {
      args.push("--mask", edit.mask);
    }
  } else {
    args.push("--size", (input as GenerateInput).size);
  }
  if (input.quality === "hq") {
    args.push("--hq");
  }
  if (input.count > 1) {
    args.push("-n", String(input.count));
  }
  if (input.seed !== undefined) {
    args.push("-S", String(input.seed));
  }
  if (input.uncensored === true) {
    args.push("-u");
  } else if (typeof input.uncensored === "number") {
    args.push("-u", String(input.uncensored));
  }
  return args;
}

/** Rough wall-clock expectation per image, for agents deciding whether to wait (M4 Pro 48 GB, measured). */
export function secondsPerImage(kind: JobKind, input: GenerateInput | EditInput): number {
  if (input.quality === "hq") {
    return 450;
  }
  if (kind === "edit") {
    return (input as EditInput).res === 768 ? 45 : 75;
  }
  const [w, h] = (input as GenerateInput).size.split("x").map(Number);
  return (w ?? 1024) * (h ?? 1024) <= 768 * 768 ? 25 : 50;
}
