import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { specTypeSchemas } from "@modelcontextprotocol/server";
import { FIXTURE_PNG } from "./helpers.ts";
import { codeVersion } from "../src/lib/code-version.ts";
import { planEdit } from "../src/lib/edit-plan.ts";
import { installedHome, resolveHome } from "../src/lib/home.ts";
import { pngSize, sniffImage } from "../src/lib/png.ts";
import { isNoise, LineSplitter, parseLine } from "../src/lib/progress.ts";
import { newRunDir } from "../src/lib/run-dir.ts";
import { toolDefinitions } from "../src/mcp.ts";
import { isImageFile, isRunId } from "../src/shared/ids.ts";
import { cliArgsFor, EditInputSchema, GenerateInputSchema } from "../src/shared/inputs.ts";
import { mcpTools, toInputSchema } from "../src/shared/mcp-tools.ts";
import { buildOpenApi, operations, toolOperations } from "../src/shared/openapi.ts";

describe("progress parser", () => {
  test("recognises every engine line the desktop app recognises", () => {
    expect(parseLine("loaded model in 12.1s").map((e) => e.type)).toEqual(["log", "phase"]);
    expect(parseLine("batch: 3 edit(s), 2 pass(es) of up to 2 (auto)")).toContainEqual({
      type: "plan",
      total: 3,
      batch: 2,
    });
    expect(parseLine("batch: 6 edit(s), one at a time (auto)")).toContainEqual({ type: "plan", total: 6, batch: 1 });
    expect(parseLine(" 50%|█████     | 2/4 [00:20<00:20, 10.5s/it]")).toContainEqual({ type: "step", k: 2, n: 4 });
    expect(parseLine("[2/4] seed 8: 51.2s, peak 39.1 GB -> /x/seed_8.png")).toContainEqual({
      type: "progress",
      done: 2,
      total: 4,
      eta: null,
      failed: false,
      text: "seed 8: 51.2s, peak 39.1 GB -> /x/seed_8.png",
    });
    expect(parseLine("[1/6] photo.jpg: 72.8s, peak 27.1 GB, 72.8 s/img, ETA 6m04s")).toContainEqual(
      expect.objectContaining({ type: "progress", done: 1, total: 6, eta: "6m04s" }),
    );
    expect(parseLine("[3/6] broken.png: FAILED (unreadable)")).toContainEqual(
      expect.objectContaining({ type: "progress", failed: true }),
    );
    expect(parseLine("skipping bad.png: unreadable (cannot identify image file)").map((e) => e.type)).toEqual([
      "log",
      "error",
      "skip",
    ]);
    expect(parseLine("error: no images were produced").map((e) => e.type)).toEqual(["log", "error"]);
    expect(parseLine("Traceback (most recent call last):").map((e) => e.type)).toEqual(["log", "error"]);
    expect(parseLine("   ")).toEqual([]);
    expect(isNoise(" 25%|██        | 1/4 [00:10<00:30, 10.0s/it]")).toBe(true);
  });

  test("splits chunks on \\r and \\n and keeps the tail", () => {
    const splitter = new LineSplitter();
    expect(splitter.push("abimg: 1024x1024\r 25%|a| 1/4 [\r 50%|b| 2/4 [\nloaded")).toEqual([
      "abimg: 1024x1024",
      " 25%|a| 1/4 [",
      " 50%|b| 2/4 [",
    ]);
    expect(splitter.push(" model in 1s\n")).toEqual(["loaded model in 1s"]);
    expect(splitter.flush()).toBeNull();
  });
});

describe("run dirs and ids", () => {
  test("names run folders by timestamp and suffixes collisions", () => {
    const out = mkdtempSync(path.join(tmpdir(), "runs-"));
    const now = new Date(2026, 10, 4, 16, 29, 5);
    expect(path.basename(newRunDir(out, now))).toBe("20261104-162905");
    expect(path.basename(newRunDir(out, now))).toBe("20261104-162905-2");
    expect(path.basename(newRunDir(out, now))).toBe("20261104-162905-3");
    rmSync(out, { recursive: true, force: true });
  });

  test("validates run ids and image names", () => {
    expect(isRunId("20261104-162905")).toBe(true);
    expect(isRunId("20261104-162905-12")).toBe(true);
    expect(isRunId("../outputs")).toBe(false);
    expect(isRunId("20261104-162905/x")).toBe(false);
    expect(isImageFile("seed_7.png")).toBe(true);
    expect(isImageFile("my photo-2_edit.PNG")).toBe(true);
    expect(isImageFile("../run.json")).toBe(false);
    expect(isImageFile("a/b.png")).toBe(false);
    expect(isImageFile(".hidden.png")).toBe(false);
    expect(isImageFile("run.json")).toBe(false);
  });
});

describe("inputs", () => {
  test("defaults and bounds", () => {
    const g = GenerateInputSchema.parse({ prompt: "  a fox  " });
    expect(g).toEqual({ prompt: "a fox", quality: "fast", count: 1, uncensored: false, size: "1024x1024" });
    expect(GenerateInputSchema.safeParse({ prompt: "x", size: "2048x2048" }).success).toBe(false);
    expect(GenerateInputSchema.safeParse({ prompt: "x", count: 17 }).success).toBe(false);
    expect(GenerateInputSchema.safeParse({ prompt: "" }).success).toBe(false);
    expect(EditInputSchema.safeParse({ prompt: "x", inputs: [] }).success).toBe(false);
    expect(EditInputSchema.parse({ prompt: "x", inputs: ["/a.png"] }).res).toBe(1024);
  });

  test("builds the same CLI arguments as the desktop app", () => {
    expect(cliArgsFor("generate", GenerateInputSchema.parse({ prompt: "p" }))).toEqual(["--size", "1024x1024"]);
    expect(
      cliArgsFor(
        "generate",
        GenerateInputSchema.parse({ prompt: "p", size: "768x768", quality: "hq", count: 4, seed: 7, uncensored: true }),
      ),
    ).toEqual(["--size", "768x768", "--hq", "-n", "4", "-S", "7", "-u"]);
    expect(cliArgsFor("generate", GenerateInputSchema.parse({ prompt: "p", uncensored: 0.7 }))).toEqual([
      "--size",
      "1024x1024",
      "-u",
      "0.7",
    ]);
    expect(
      cliArgsFor(
        "edit",
        EditInputSchema.parse({
          prompt: "p",
          inputs: ["/a.png", "/b.png"],
          combine: "each",
          recursive: true,
          res: 768,
        }),
        {
          each: true,
        },
      ),
    ).toEqual(["edit", "/a.png", "/b.png", "--each", "-r", "--res", "768"]);
    expect(
      cliArgsFor("edit", EditInputSchema.parse({ prompt: "p", inputs: ["/a.png"], strength: 0.7, mask: "/m.png" })),
    ).toEqual(["edit", "/a.png", "--res", "1024", "--strength", "0.7", "--mask", "/m.png"]);
  });

  test("plans edits from real paths", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "edit-"));
    mkdirSync(path.join(dir, "sub"));
    for (const name of ["a.png", "b.jpg", "sub/c.webp", ".hidden.png", "notes.txt"]) {
      writeFileSync(path.join(dir, name), "x");
    }
    const folder = planEdit(EditInputSchema.parse({ prompt: "p", inputs: [dir] }));
    expect(folder.success && folder.data.sources.map((s) => path.basename(s))).toEqual(["a.png", "b.jpg"]);
    const deep = planEdit(EditInputSchema.parse({ prompt: "p", inputs: [dir], recursive: true, count: 2 }));
    expect(deep.success && deep.data.expected).toBe(6);
    const refs = planEdit(
      EditInputSchema.parse({ prompt: "p", inputs: [path.join(dir, "a.png"), path.join(dir, "b.jpg")] }),
    );
    expect(refs.success && [refs.data.each, refs.data.expected]).toEqual([false, 1]);
    const each = planEdit(
      EditInputSchema.parse({
        prompt: "p",
        inputs: [path.join(dir, "a.png"), path.join(dir, "b.jpg")],
        combine: "each",
      }),
    );
    expect(each.success && [each.data.each, each.data.expected]).toEqual([true, 2]);
    const relative = planEdit(EditInputSchema.parse({ prompt: "p", inputs: ["a.png"] }));
    expect(relative.success).toBe(false);
    const missing = planEdit(EditInputSchema.parse({ prompt: "p", inputs: [path.join(dir, "nope.png")] }));
    expect(!missing.success && missing.error.fields).toEqual({ "inputs.0": expect.stringContaining("not found") });
    const text = planEdit(EditInputSchema.parse({ prompt: "p", inputs: [path.join(dir, "notes.txt")] }));
    expect(text.success).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("png + code version + home", () => {
  test("reads the IHDR size and sniffs formats", async () => {
    expect(pngSize(FIXTURE_PNG)).toEqual([64, 64]);
    expect(pngSize("/nonexistent.png")).toBeNull();
    expect(sniffImage(new Uint8Array(await Bun.file(FIXTURE_PNG).arrayBuffer()))).toBe("image/png");
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImage(new TextEncoder().encode("hello world, not an image"))).toBeNull();
  });

  test("hashes lib/*.py like the engine", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lib-"));
    writeFileSync(path.join(dir, "b.py"), "b");
    writeFileSync(path.join(dir, "a.py"), "a");
    writeFileSync(path.join(dir, "README.md"), "ignored");
    const v = codeVersion(dir);
    expect(v).toMatch(/^[0-9a-f]{12}$/);
    writeFileSync(path.join(dir, "a.py"), "changed");
    expect(codeVersion(dir)).not.toBe(v);
    expect(codeVersion("/nonexistent")).toBeNull();
    rmSync(dir, { recursive: true, force: true });
  });

  test("resolves ABIMG_HOME from the environment", () => {
    const home = mkdtempSync(path.join(tmpdir(), "home-"));
    writeFileSync(
      path.join(home, "runtime.json"),
      JSON.stringify({ cli: "/opt/engine/abimg", lib: "/opt/engine/lib", home }),
    );
    const resolved = resolveHome({ ABIMG_HOME: home }, "/nowhere");
    expect(resolved).toMatchObject({ home, source: "env", cli: "/opt/engine/abimg", lib: "/opt/engine/lib" });
    expect(resolved.outputs).toBe(path.join(home, "outputs"));
    expect(resolved.socket).toBe(path.join(home, ".abimg.sock"));
    expect(resolveHome({ ABIMG_HOME: home, ABIMG_SOCK: "/tmp/x.sock" }, "/nowhere").socket).toBe("/tmp/x.sock");
    expect(() => resolveHome({ ABIMG_HOME: "/nonexistent-home" }, "/nowhere")).toThrow(/no engine/);
    // The desktop app can keep its files elsewhere; the default folder then only holds the pointer to them.
    const standard = mkdtempSync(path.join(tmpdir(), "abl-standard-"));
    const moved = mkdtempSync(path.join(tmpdir(), "abl-moved-"));
    try {
      expect(installedHome(standard)).toBe(standard);
      writeFileSync(path.join(standard, "location.json"), JSON.stringify({ home: moved }));
      expect(installedHome(standard)).toBe(moved);
      writeFileSync(path.join(standard, "location.json"), JSON.stringify({ home: path.join(moved, "unplugged") }));
      expect(installedHome(standard)).toBe(standard);
    } finally {
      rmSync(standard, { recursive: true, force: true });
      rmSync(moved, { recursive: true, force: true });
    }
    rmSync(home, { recursive: true, force: true });
  });
});

describe("tool and API contracts", () => {
  test("every tool passes the SDK's Tool schema and names its REST twin", () => {
    for (const tool of toolDefinitions) {
      const checked = specTypeSchemas.Tool["~standard"].validate(tool);
      expect("issues" in checked ? checked.issues : undefined).toBeUndefined();
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
    }
    const ids = new Set(operations.map((o) => o.operationId));
    for (const tool of mcpTools) {
      for (const op of toolOperations[tool.name]) {
        expect(ids.has(op)).toBe(true);
      }
    }
    for (const op of operations) {
      if (op.mcpTool) {
        expect(toolOperations[op.mcpTool]).toContain(op.operationId);
      }
    }
  });

  test("input schemas are JSON Schema with defaults", () => {
    const schema = toInputSchema(GenerateInputSchema) as {
      properties: Record<string, { default?: unknown; enum?: string[] }>;
      required?: string[];
    };
    expect(schema.required).toEqual(["prompt"]);
    expect(schema.properties.size?.default).toBe("1024x1024");
    expect(schema.properties.size?.enum).toContain("768x1344");
  });

  test("openapi document is stable", () => {
    const doc = buildOpenApi("http://127.0.0.1:4848");
    expect(doc).toMatchSnapshot();
  });
});
