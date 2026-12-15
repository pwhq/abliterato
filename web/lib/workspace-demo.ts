import { readFile } from "node:fs/promises";
import path from "node:path";

/** Ship the public renderer and sample host only. Electron, preload and the engine never enter this bundle. */
export async function workspaceDemoFiles(): Promise<Record<string, string>> {
  const app = path.resolve(import.meta.dir, "../../app");
  const renderer = path.join(app, "src/renderer");
  const html = await readFile(path.join(renderer, "index.html"), "utf8");
  const body = html.slice(html.indexOf("<body>"));
  const styles = await Promise.all(
    [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map(async ([, file]) => {
      let css = await readFile(path.join(file!.startsWith("assets/") ? app : renderer, file!), "utf8");
      for (const [, font] of css.matchAll(/url\("assets\/fonts\/([^"/]+\.woff2)"\)/g)) {
        const bytes = await readFile(path.join(app, "assets/fonts", font!));
        css = css.replace(`assets/fonts/${font}`, `data:font/woff2;base64,${bytes.toString("base64")}`);
      }
      return css;
    }),
  );
  const script = await Bun.build({
    entrypoints: [path.resolve(import.meta.dir, "../demo/entry.js")],
    target: "browser",
    format: "iife",
    minify: true,
    env: "disable",
  });
  if (!script.success || script.outputs.length !== 1) {
    throw new Error(`Could not bundle the demo renderer: ${script.logs.join("\n")}`);
  }
  const policy =
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  const demoBody = body.replaceAll('src="assets/mark.svg"', 'src="mark.svg"');
  const demoStyle = await readFile(path.resolve(import.meta.dir, "../demo/screen.css"), "utf8");
  return {
    "workspace.html": `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta http-equiv="Content-Security-Policy" content="${policy}"><title>Abliterato interactive demo</title><link rel="stylesheet" href="workspace.css"><script defer src="workspace.js"></script></head>${demoBody}`,
    "workspace.css": [...styles, demoStyle].join("\n"),
    "workspace.js": await script.outputs[0]!.text(),
    "mark.svg": await readFile(path.join(app, "assets/mark.svg"), "utf8"),
  };
}
