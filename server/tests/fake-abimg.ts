// A stand-in for the `abimg` CLI: same flags, same stderr lines, tiny PNG outputs, no models.
// Knobs: FAKE_ABIMG_DELAY_MS (per image, default 120), FAKE_ABIMG_LOAD_MS (default 40),
// FAKE_ABIMG_FAIL=none|one-unreadable|crash|no-images, FAKE_ABIMG_SLOW_SIGTERM=1 (finish the current image after SIGTERM).
import { copyFileSync, existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const FIXTURE = process.env.FAKE_ABIMG_FIXTURE ?? path.join(import.meta.dir, "fixtures", "tiny.png");
const DELAY = Number(process.env.FAKE_ABIMG_DELAY_MS ?? 120);
const LOAD = Number(process.env.FAKE_ABIMG_LOAD_MS ?? 40);
const FAIL = process.env.FAKE_ABIMG_FAIL ?? "none";
const SLOW_SIGTERM = process.env.FAKE_ABIMG_SLOW_SIGTERM === "1";
const IMG_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".heic", ".heif", ".bmp", ".tif", ".tiff"]);

const err = (line: string): void => {
  process.stderr.write(`${line}\n`);
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

let terminated = false;
process.on("SIGTERM", () => {
  terminated = true;
  if (!SLOW_SIGTERM) {
    process.exit(143);
  }
});

interface Args {
  edit: boolean;
  inputs: string[];
  size: string;
  hq: boolean;
  n: number;
  seed: number | null;
  uncensored: number | null;
  res: number;
  each: boolean;
  recursive: boolean;
  out: string | null;
  prompt: string;
  rest: string[];
}

function parse(argv: string[]): Args {
  const a: Args = {
    edit: false,
    inputs: [],
    size: "1024x1024",
    hq: false,
    n: 1,
    seed: null,
    uncensored: null,
    res: 1024,
    each: false,
    recursive: false,
    out: null,
    prompt: "",
    rest: [],
  };
  let i = 0;
  if (argv[0] === "edit") {
    a.edit = true;
    i = 1;
  }
  for (; i < argv.length; i++) {
    const x = argv[i] ?? "";
    const next = (): string => argv[++i] ?? "";
    if (x === "--") {
      a.prompt = argv.slice(i + 1).join(" ");
      break;
    } else if (x === "--size") {
      a.size = next();
    } else if (x === "--hq") {
      a.hq = true;
    } else if (x === "-n") {
      a.n = Number(next());
    } else if (x === "-S") {
      a.seed = Number(next());
    } else if (x === "-u") {
      const peek = argv[i + 1] ?? "";
      a.uncensored = /^\d/.test(peek) ? Number(next()) : -1;
    } else if (x === "--res") {
      a.res = Number(next());
    } else if (x === "--strength" || x === "--mask") {
      a.rest.push(x, next());
    } else if (x === "--each") {
      a.each = true;
    } else if (x === "-r") {
      a.recursive = true;
    } else if (x === "-o") {
      a.out = next();
    } else if (!x.startsWith("-") && a.edit) {
      a.inputs.push(x);
    } else {
      a.rest.push(x);
    }
  }
  return a;
}

function listImages(dir: string, recursive: boolean): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name))) {
    if (entry.name.startsWith(".")) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isFile() && IMG_EXT.has(path.extname(entry.name).toLowerCase())) {
      out.push(full);
    } else if (recursive && entry.isDirectory()) {
      out.push(...listImages(full, true));
    }
  }
  return out;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  if (argv[0] === "serve") {
    console.log("daemon started");
    return 0;
  }
  if (argv[0] === "status" || argv[0] === "stop") {
    console.log("no daemon running");
    return 0;
  }
  const a = parse(argv);
  if (!a.prompt) {
    err("usage: abimg PROMPT [options]");
    return 2;
  }
  if (!a.out) {
    err("error: fake abimg needs -o");
    return 2;
  }
  const runDir = a.out.replace(/\/$/, "");
  const seed = a.seed ?? 42;
  const seeds = Array.from({ length: a.n }, (_, k) => seed + k);
  const mode = a.hq ? "hq" : "fast";

  let items: { source: string | null; out: string; seed: number }[] = [];
  if (a.edit) {
    const dirs = a.inputs.filter((p) => existsSync(p) && statSync(p).isDirectory());
    const files = a.inputs.filter((p) => !dirs.includes(p));
    let sources = dirs.flatMap((d) => listImages(d, a.recursive));
    if (a.each || (dirs.length === 0 && files.length === 1)) {
      sources = sources.concat(a.each ? files : files.slice(0, 1));
    } else if (dirs.length === 0) {
      sources = files.slice(0, 1);
    }
    const seen: Record<string, number> = {};
    for (const source of [...new Set(sources)]) {
      const base = path.parse(source).name;
      const k = (seen[base] = (seen[base] ?? 0) + 1);
      const stem = k === 1 ? `${base}_edit` : `${base}-${k}_edit`;
      for (const s of seeds) {
        items.push({ source, out: path.join(runDir, a.n > 1 ? `${stem}_seed_${s}.png` : `${stem}.png`), seed: s });
      }
    }
    err(
      `abimg: batch edit of ${new Set(sources).size} image(s) @~${a.res}², mode ${mode}, seed(s) ${seeds.join(" ")}, q=8`,
    );
    err(`batch: ${items.length} edit(s), one at a time (auto)`);
  } else {
    items = seeds.map((s) => ({ source: null, out: path.join(runDir, `seed_${s}.png`), seed: s }));
    err(
      `abimg: ${a.size}, mode ${mode}, seed(s) ${seeds.join(" ")}, q=8${a.uncensored !== null ? `, uncensored-lora ${a.uncensored}` : ""}`,
    );
  }

  if (FAIL === "no-images") {
    err("error: no images were produced");
    return 1;
  }
  await sleep(LOAD);
  err("loaded model in 0.3s");
  const records: Record<string, unknown>[] = [];
  const failures: Record<string, unknown>[] = [];
  const steps = a.hq ? 8 : 4;
  for (const [index, item] of items.entries()) {
    if (terminated && !SLOW_SIGTERM) {
      break;
    }
    const unreadable = FAIL === "one-unreadable" && index === items.length - 1 && item.source;
    if (unreadable) {
      err(`skipping ${path.basename(item.source ?? "")}: unreadable (not an image)`);
      failures.push({ source: item.source, error: "unreadable (not an image)" });
      continue;
    }
    for (let k = 1; k <= steps; k++) {
      await sleep(DELAY / steps);
      const bar = "█".repeat(k) + " ".repeat(steps - k);
      process.stderr.write(
        `\r${String(Math.round((k / steps) * 100)).padStart(3)}%|${bar}| ${k}/${steps} [00:00<00:00,  9.0it/s]`,
      );
    }
    process.stderr.write("\n");
    copyFileSync(FIXTURE, item.out);
    const seconds = DELAY / 1000;
    if (a.edit) {
      err(
        `[${index + 1}/${items.length}] ${path.basename(item.source ?? "")}: ${seconds}s, peak 1.0 GB, ${seconds} s/img, ETA ${Math.round(((items.length - index - 1) * DELAY) / 1000)}s`,
      );
      records.push({
        source: item.source,
        references: [],
        out: item.out,
        seed: item.seed,
        size: [64, 64],
        seconds,
        peak_gb: 1,
      });
    } else {
      err(`[${index + 1}/${items.length}] seed ${item.seed}: ${seconds}s, peak 1.0 GB -> ${item.out}`);
      records.push({ seed: item.seed, out: item.out, seconds, peak_gb: 1 });
    }
    if (FAIL === "crash" && index === 0) {
      err("Traceback (most recent call last):");
      err('  File "abimg_cli.py", line 1, in <module>');
      err("RuntimeError: boom");
      err("error: RuntimeError: boom");
      writeRunJson(runDir, a, mode, seeds, records, failures);
      return 1;
    }
    if (terminated && SLOW_SIGTERM) {
      break; // the daemon finishes the image it is on, then the client is gone
    }
  }
  writeRunJson(runDir, a, mode, seeds, records, failures);
  err(`abimg: run folder ${runDir}`);
  if (terminated) {
    return 143;
  }
  for (const r of records) {
    console.log(String(r.out));
  }
  return records.length ? 0 : 1;
}

function writeRunJson(
  runDir: string,
  a: Args,
  mode: string,
  seeds: number[],
  records: Record<string, unknown>[],
  failures: Record<string, unknown>[],
): void {
  writeFileSync(
    path.join(runDir, "run.json"),
    JSON.stringify(
      {
        abimg_version: 2,
        created: new Date().toISOString().slice(0, 19),
        command: ["abimg", ...process.argv.slice(2)],
        kind: a.edit ? "edit" : "generate",
        prompt: a.prompt,
        settings: {
          mode,
          steps: a.hq ? 40 : 4,
          scheduler: "lightning_v2rl",
          quantize: 8,
          loras: [],
          model: "fake",
          ...(a.edit ? { res: a.res } : { width: 64, height: 64 }),
        },
        seeds,
        sources: a.edit ? [...new Set(records.map((r) => r.source))] : [],
        reference_images: [],
        results: records,
        failures,
        timings: { total_s: 0.1, images_ok: records.length, s_per_image: 0.1, load_s: 0.3 },
        offline: true,
      },
      null,
      2,
    ),
  );
}

process.exit(await main());
