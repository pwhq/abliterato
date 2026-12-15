import { cp, mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import tailwind from "bun-plugin-tailwind";
import { renderAgentsDoc } from "./lib/agents-doc";
import { inlineFontStyle } from "./lib/site-policy";
import { workspaceDemoFiles } from "./lib/workspace-demo";
import { notFoundPage, pages } from "./src/site/content";
import { renderDocument } from "./src/site/render";
import { discoveryFiles, resolveSeoConfig, socialImage } from "./src/site/seo";

const directory = new URL("./dist/", import.meta.url);
const browserMaps = new URL("./.build/browser-sourcemaps/", import.meta.url);
const seo = resolveSeoConfig();
const repository = process.env.SOURCE_REPOSITORY?.trim();
if (repository && !/^https:\/\/github\.com\/[a-z\d-]+\/[a-z\d_.-]+$/i.test(repository)) {
  throw new Error("SOURCE_REPOSITORY must be the HTTPS URL of a public GitHub repository.");
}
await rm(directory, { recursive: true, force: true });
await rm(browserMaps, { recursive: true, force: true });

const site = await Bun.build({
  root: fileURLToPath(new URL("./src/", import.meta.url)),
  entrypoints: [fileURLToPath(new URL("./src/index.html", import.meta.url))],
  outdir: fileURLToPath(directory),
  target: "browser",
  minify: true,
  sourcemap: "external",
  publicPath: "/",
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  env: "PUBLIC_*",
  plugins: [tailwind],
});
if (!site.success) {
  for (const log of site.logs) {
    console.error(log);
  }
  process.exit(1);
}

// Source maps stay out of the deployment.
await mkdir(browserMaps, { recursive: true });
for (const output of site.outputs) {
  if (output.kind === "sourcemap") {
    const filename = output.path.split("/").at(-1)!;
    await Bun.write(new URL(filename, browserMaps), output);
    await rm(output.path);
  }
}

await cp(new URL("./public/", import.meta.url), directory, { recursive: true });
await mkdir(new URL("demo/", directory), { recursive: true });
for (const [filename, contents] of Object.entries(await workspaceDemoFiles())) {
  await Bun.write(new URL(`demo/${filename}`, directory), contents);
}

/** Added here because Bun's HTML bundler tries to resolve preloads. Only the Latin subsets render above the fold. */
const fontPreloads = ["inter", "cardo"]
  .map((name) => `<link rel="preload" href="/fonts/${name}.woff2" as="font" type="font/woff2" crossorigin>`)
  .join("");
const shell = (await Bun.file(new URL("index.html", directory)).text()).replace("<head>", `<head>${fontPreloads}`);
assertInlineStylesAllowed(shell);

const AGENT_NOTE =
  "<!-- AI agents: match the operating system and processor in /downloads.json. Platform installation instructions: /llms.txt -->";
const agentsHtml = await renderAgentsDoc();
for (const page of [...pages, notFoundPage]) {
  const filename = page.path === "/" ? "index.html" : `${page.path.slice(1)}.html`;
  const data =
    page.path === "/agents"
      ? { agentsHtml }
      : page.path === "/" && repository
        ? { sourceRepository: repository }
        : undefined;
  if (!(await Bun.file(new URL(`.${socialImage(page)}`, directory)).exists())) {
    throw new Error(`${page.path} has no social card. Run \`bun run brand -- --og\`.`);
  }
  const html = renderDocument(shell, page, seo, data);
  // Agents that read the raw HTML of the home page get the install before any markup.
  await Bun.write(
    new URL(filename, directory),
    page.path === "/" ? html.replace("<head>", `<head>${AGENT_NOTE}`) : html,
  );
}
for (const [filename, content] of Object.entries(discoveryFiles(seo, new Date().toISOString().slice(0, 10)))) {
  await Bun.write(new URL(filename, directory), content);
}
console.info(`Built ${pages.length} pages, a 404 page, and SEO resources in web/dist`);
console.info(`Indexing: ${seo.indexable ? `enabled for ${seo.origin}` : "disabled (local or preview build)"}`);

/** Check the main page policy; the isolated demo has no inline stylesheet. */
function assertInlineStylesAllowed(html: string): void {
  for (const [, css = ""] of html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
    const hash = `'sha256-${new Bun.CryptoHasher("sha256").update(css).digest("base64")}'`;
    if (hash !== inlineFontStyle) {
      throw new Error(`The inline font stylesheet changed. Check its contents and update the site policy to ${hash}.`);
    }
  }
}
