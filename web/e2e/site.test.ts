import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { createInterface } from "node:readline";
import { chromium, type Browser } from "playwright";
import { pages, TAGLINE } from "../src/site/content";
import { downloadChoices, downloads, downloadUrl, platforms, release, type Platform } from "../src/site/release";

// Exercise the built site and its real redirect rules on an OS-assigned port. Never follow a binary download.
let origin: string;
let browser: Browser | undefined;
let server: ReturnType<typeof spawn> | undefined;
let closed: Promise<unknown> | undefined;
beforeAll(async () => {
  server = spawn(process.execPath, [path.resolve(import.meta.dir, "../preview.ts")], {
    env: {
      ...process.env,
      PORT: "0",
      SITE_URL: "",
      BETTER_AUTH_URL: "",
      SITE_ENV: "",
      DOWNLOAD_DATABASE_URL: "sqlite://:memory:",
      BETTER_AUTH_SECRET: "test-only-abliterato-browser-secret-fixture-0123456789",
      RESEND_API_KEY: "",
      GOOGLE_CLIENT_ID: "",
      GOOGLE_CLIENT_SECRET: "",
      DISCORD_CLIENT_SECRET: "",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  closed = once(server, "close");
  const lines = createInterface({ input: server.stdout! });
  try {
    const [line] = await Promise.race([
      once(lines, "line"),
      closed.then(() => {
        throw new Error("Preview exited before listening");
      }),
    ]);
    const address = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (!address) {
      throw new Error(`Unexpected preview address: ${line}`);
    }
    origin = address;
  } finally {
    lines.close();
  }
  browser = await chromium.launch();
}, 30000);
afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    server?.kill();
    await closed;
  }
});

test("a settled hover stops repainting and leaving the page releases its bitmap", async () => {
  const page = await browser!.newPage({ viewport: { width: 1280, height: 850 }, reducedMotion: "no-preference" });
  try {
    await page.clock.install();
    await page.goto(origin);
    const grid = page.locator(".hover-grid").filter({ has: page.locator(".dictionary-entry") });
    const canvas = grid.locator("canvas");
    const frames = await canvas.evaluateHandle((el: HTMLCanvasElement) => {
      const context = el.getContext("2d")!;
      const counter = { paints: 0 };
      const begin = context.beginPath.bind(context);
      context.beginPath = () => {
        counter.paints++;
        begin();
      };
      return counter;
    });
    await grid.hover({ position: { x: 80, y: 90 } });
    await page.clock.runFor(1000);
    const settled = await frames.evaluate((counter) => counter.paints);
    expect(settled).toBeGreaterThan(0);
    await page.clock.runFor(500);
    expect(await frames.evaluate((counter) => counter.paints)).toBe(settled);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    expect(await canvas.evaluate((el: HTMLCanvasElement) => [el.hidden, el.width, el.height])).toEqual([true, 0, 0]);
    await grid.hover({ position: { x: 120, y: 90 } });
    await canvas.waitFor({ state: "visible" });
    await frames.dispose();
  } finally {
    await page.close();
  }
}, 10000);

for (const width of [1280, 390]) {
  test(`one Abliterato workspace and download on the ${width}px landing page`, async () => {
    const context = await browser!.newContext({ viewport: { width, height: 844 }, reducedMotion: "reduce" });
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "platform", { value: "MacIntel" });
      Object.defineProperty(navigator, "userAgentData", {
        value: { getHighEntropyValues: async () => ({ architecture: "arm" }) },
      });
    });
    const errors: string[] = [];
    await context.route("**/*", async (route) => {
      if (new URL(route.request().url()).origin !== origin) {
        errors.push(route.request().url());
        await route.abort();
      } else {
        await route.continue();
      }
    });
    try {
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("response", (response) => {
        if (response.status() >= 400) {
          errors.push(`${response.status()} ${response.url()}`);
        }
      });
      await page.goto(origin);
      expect(await page.locator("h1").innerText()).toBe(TAGLINE);
      const source = page.getByRole("link", { name: "Open Source on GitHub" });
      expect(await source.getAttribute("href")).toBe("https://github.com/pwhq/abliterato");
      expect(await source.isVisible()).toBe(true);
      expect(await page.locator(".dictionary-intro > p").innerText()).toBe(
        "Abliterato is a local, unrestricted, and free all-in-one AI app like Claude or ChatGPT.",
      );
      expect(await page.title()).toContain(TAGLINE);
      expect(await page.locator("body").innerText()).not.toMatch(
        /image[- ]only edition|(?:get|download) (?:the )?image app/i,
      );
      await page.getByRole("heading", { name: "Get Abliterato", exact: true }).waitFor();
      const cases = page.getByRole("article", { name: "Abliterato use cases" });
      await cases.scrollIntoViewIfNeeded();
      const nextCase = cases.getByRole("button", { name: "Next use case" });
      const screenshotSuffix = width === 390 ? "-narrow.png" : ".png";
      for (const [title, images] of [
        ["Check abliterato.com from the outside", [`/use-cases/site-security${screenshotSuffix}`]],
        ["Which receipts are fraudulent?", [`/use-cases/card-review${screenshotSuffix}`]],
        ["Put sunglasses on me", ["/edit/before.jpg", "/use-cases/sunglasses.webp"]],
      ] as const) {
        await cases.getByRole("heading", { name: title, exact: true }).waitFor();
        expect(
          await cases.locator("img").evaluateAll(async (nodes: HTMLImageElement[]) => {
            await Promise.all(nodes.map((node) => node.decode()));
            return nodes.map((node) => new URL(node.currentSrc).pathname);
          }),
        ).toEqual([...images]);
        await nextCase.click();
      }
      await cases.getByRole("heading", { name: "Check abliterato.com from the outside" }).waitFor();
      expect(await cases.locator(".use-case-source").count()).toBe(0);
      await nextCase.press("ArrowLeft");
      await cases.getByRole("heading", { name: "Put sunglasses on me" }).waitFor();
      await cases.getByRole("button", { name: "Previous use case" }).click();
      const cardInput = await cases.getByRole("link", { name: "12 card payments (CSV)" }).getAttribute("href");
      const cardFile = await page.request.get(origin + cardInput);
      expect(cardFile.ok()).toBe(true);
      expect((await cardFile.text()).trim().split("\n")).toHaveLength(13);
      await nextCase.press("ArrowRight");
      await cases.getByRole("heading", { name: "Put sunglasses on me" }).waitFor();
      expect(await page.locator("#gallery").count()).toBe(0);
      const specs = page.locator("#requirements");
      expect(await specs.getByRole("heading", { level: 3 }).allTextContents()).toEqual(["Windows", "macOS", "Linux"]);
      await specs.scrollIntoViewIfNeeded();
      const columns = await specs.locator("li").evaluateAll(async (items) =>
        Promise.all(
          items.map(async (item) => {
            await item.querySelector("img")!.decode();
            return item.getBoundingClientRect().x;
          }),
        ),
      );
      expect(new Set(columns).size).toBe(width === 1280 ? 3 : 1);
      const mine = specs.locator("li[data-current]");
      expect(await mine.locator(".requirements-platform").innerText()).toBe("macOS\nYour computer");
      expect(
        await mine.locator("dl > div").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-verdict"))),
      ).toEqual(["unknown", "pass", "unknown", "pass", "unknown", null]);
      expect(
        await mine
          .locator("[data-verdict=pass] svg")
          .first()
          .evaluate((el) => getComputedStyle(el).color),
      ).toBe("rgb(36, 138, 61)");
      if (width === 390) {
        const tops = await specs.locator("li").evaluateAll((items) => items.map((el) => el.getBoundingClientRect().y));
        expect(Math.min(...tops)).toBe(tops[1]!);
      }
      const heroDownload = page.locator(".dictionary-intro .platform-download > a");
      expect(await heroDownload.count()).toBe(1);
      const credit = page.locator(".dictionary-intro .platform-download + div");
      expect(await credit.locator("img").count()).toBe(3);
      const { total } = await (await page.request.get(origin + "/download-count.json")).json();
      await credit.getByText(`${total - 3}`, { exact: true }).waitFor();
      expect(await credit.innerText()).toBe(`Downloaded by Elena, Dev, Mei, and ${total - 3} others`);
      expect(
        await credit.locator("strong").evaluateAll((parts) => parts.map((el) => getComputedStyle(el).fontWeight)),
      ).toEqual(["600", "600", "600", "600"]);
      const nav = page.locator("header nav").first();
      expect(await nav.locator('a[href="/agents"], a[href="/privacy"]').count()).toBe(0);
      const toggle = nav.getByRole("button", { name: "Choose a download for your computer" });
      // Park the pointer: left where the slideshow was clicked, it can sit under the menu and hover its first row.
      await page.mouse.move(0, 0);
      await toggle.focus();
      await toggle.press("Enter");
      const menu = nav.locator("[popover]:popover-open");
      await menu.waitFor();
      expect(await menu.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(253, 253, 251)");
      const row = menu.getByRole("link").first();
      expect(await row.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
      await row.hover();
      await page.waitForFunction(
        (el) => !!el && el.matches(":hover") && getComputedStyle(el).backgroundColor === "rgb(238, 239, 235)",
        await row.elementHandle(),
      );
      expect(await menu.getByRole("link").count()).toBe(Object.values(downloads).length);
      for (const platform of Object.keys(platforms) as Platform[]) {
        const entry = downloads[platform];
        if (entry) {
          expect(
            await menu
              .getByRole("link", { name: new RegExp(platforms[platform].replace(/[()]/g, "\\$&")) })
              .getAttribute("href"),
          ).toBe(downloadUrl(platform, entry));
        } else {
          expect(await menu.locator("div").filter({ hasText: platforms[platform] }).innerText()).toContain(
            "Not published",
          );
        }
      }
      await toggle.press("Escape");
      expect(await menu.count()).toBe(0);
      const download = nav.locator(".platform-download > a");
      const mac = downloads["macos-arm64"];
      if (mac) {
        expect(await download.getAttribute("href")).toBe(downloadUrl("macos-arm64", mac));
        expect(await download.textContent()).toBe("Download for macOS (Apple silicon)");
        if (width > 420) {
          const gap = await download.evaluate((el) => {
            const label = el.querySelector(".download-platform-name")!.firstChild!;
            const word = document.createRange();
            word.selectNodeContents(el.firstElementChild!.firstChild!);
            const suffix = document.createRange();
            suffix.setStart(label, 1);
            suffix.setEnd(label, 4);
            return suffix.getBoundingClientRect().left - word.getBoundingClientRect().right;
          });
          expect(gap).toBeGreaterThan(2);
        }
      } else {
        expect(await download.getAttribute("href")).toBe(downloadChoices);
      }
      await page.getByText("Is it free? Can I use it for work?", { exact: true }).click();
      expect(await page.getByRole("link", { name: "Qwen Research License" }).isVisible()).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      expect(await page.locator('footer a[href="https://paraworks.co"]').innerText()).toBe("Paraworks");
      expect(await page.locator("footer").innerText()).toContain("Built by Paraworks");
      expect(await page.locator('footer a[href="/sign-in"]').count()).toBe(0);
      expect(await page.locator('footer a[href="mailto:support@paraworks.co"]').innerText()).toBe(
        "support@paraworks.co",
      );
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30000);
}

test("Windows and Linux point to their published archive when available", async () => {
  for (const [reported, target, label] of [
    ["Win32", "windows-x64", "Windows"],
    ["Linux x86_64", "linux-x64", "Linux"],
  ] as const) {
    const page = await browser!.newPage();
    try {
      await page.addInitScript((platform) => {
        Object.defineProperty(navigator, "platform", { value: platform });
        Object.defineProperty(navigator, "userAgentData", {
          value: { getHighEntropyValues: async () => ({ architecture: "x86", bitness: "64" }) },
        });
      }, reported);
      await page.goto(origin);
      const entry = downloads[target];
      const name = entry ? `Download for ${label}` : "Download";
      const cta = page.locator("header nav").first().getByRole("link", { name, exact: true });
      expect(await cta.getAttribute("href")).toBe(entry ? downloadUrl(target, entry) : downloadChoices);
    } finally {
      await page.close();
    }
  }
});

test("a download opens sign-in and both policies before any archive is served", async () => {
  const page = await browser!.newPage();
  try {
    await page.goto(origin);
    const url = downloadUrl("macos-arm64", downloads["macos-arm64"]!);
    await page.locator("#downloads").getByRole("button", { name: "Choose a download for your computer" }).click();
    await page.locator(`#downloads [popover] a[href="${url}"]`).click();
    await page.getByRole("heading", { name: "Sign in to download" }).waitFor();
    expect(await page.locator("#account-title + p").innerText()).toBe(
      "Signing in or registering verifies your account. We do not track how you use the app.",
    );
    expect(new URL(page.url()).searchParams.get("next")).toBe(url);
    expect(await page.getByLabel("Email address").isVisible()).toBe(true);
    for (const name of ["Google", "Discord"]) {
      expect(await page.getByRole("button", { name: `Sign In with ${name}` }).isVisible()).toBe(true);
    }
    const consent = "By signing in/registering you agree to the Privacy Policy and Terms.";
    expect(await page.locator(".account-policies").innerText()).toBe(consent);
    await page.getByRole("link", { name: "New to Abliterato? Register" }).click();
    await page.getByRole("heading", { name: "Create an account" }).waitFor();
    expect(new URL(page.url()).searchParams.get("next")).toBe(url);
    expect(await page.getByRole("button", { name: "Register with Google" }).isVisible()).toBe(true);
    expect(await page.locator(".account-policies").innerText()).toBe(consent);
    await page.getByRole("link", { name: "Already registered? Sign in" }).click();
    for (const [label, path, upstream] of [
      ["Privacy Policy", "/privacy", "https://paraworks.co/privacy"],
      ["Terms", "/terms", "https://paraworks.co/terms"],
    ] as const) {
      await page.locator(".account-policies").getByRole("link", { name: label, exact: true }).click();
      expect(new URL(page.url()).pathname).toBe(path);
      expect(await page.locator(`article a[href="${upstream}"]`).isVisible()).toBe(true);
      await page.goBack();
    }
    expect(
      (
        await page.request.get(origin + url, { headers: { accept: "application/octet-stream" }, maxRedirects: 0 })
      ).status(),
    ).toBe(401);
  } finally {
    await page.close();
  }
});

test("public routes, downloads and history agree with the deployed files even without JavaScript", async () => {
  const context = await browser!.newContext({ javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    for (const entry of pages) {
      const response = await page.goto(origin + entry.path);
      expect(response?.status()).toBe(200);
      expect(await page.locator("main h1").count()).toBe(1);
      expect(await page.locator('meta[property="og:title"]').getAttribute("content")).toBe(await page.title());
    }
    await page.goto(origin + "/changelog");
    const history = (await (await page.request.get(origin + "/changelog.json")).json()) as { version?: string }[];
    expect(await page.getByRole("heading", { level: 2 }).allTextContents()).toEqual(
      history.map((r) => "App v" + r.version),
    );
    expect(history.every((r) => r.version)).toBe(true);
    const catalog = await (await page.request.get(origin + "/downloads.json")).json();
    expect(await (await page.request.get(origin + "/version.json")).json()).toEqual({ app: release.version });
    const redirect = await page.request.get(origin + "/download", {
      maxRedirects: 0,
      headers: { "user-agent": "curl" },
    });
    expect(redirect.status()).toBe(307);
    expect(redirect.headers().location).toBe(new URL(downloadUrl("macos-arm64", catalog["macos-arm64"]), origin).href);
    const windows = await page.request.get(origin + "/download", {
      maxRedirects: 0,
      headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
    });
    expect(windows.headers().location).toBe(origin + downloadChoices);
    await page.goto(origin);
    expect(await page.locator("#downloads [popover] a").count()).toBe(Object.keys(catalog).length);
    expect((await page.request.get(origin + "/__data/local-downloads.json")).status()).toBe(404);
    expect((await page.goto(origin + "/not-an-abliterato-page"))?.status()).toBe(404);
    await page.getByRole("link", { name: "Go Home" }).click();
    expect(await page.locator("h1").innerText()).toBe(TAGLINE);
  } finally {
    await context.close();
  }
}, 20000);

for (const width of [1280, 390]) {
  test(`revise a demo plan and review its file change on a ${width}px screen`, async () => {
    const page = await browser!.newPage({ viewport: { width, height: 844 }, reducedMotion: "reduce" });
    try {
      await page.goto(origin + "/#demo");
      const frame = page.frameLocator("#demo iframe");
      const input = frame.getByRole("textbox", { name: "Message", exact: true });
      await frame.getByRole("button", { name: "Plan mode" }).press("Enter");
      await input.fill("Save the checklist");
      await input.press("Enter");
      await frame.getByRole("button", { name: "Edit Plan" }).click();
      const steps = frame.getByLabel("Numbered steps");
      await steps.fill((await steps.inputValue()).replace("get the final headcount", "count the reserved seats"));
      await frame.getByRole("button", { name: "Save Revision" }).click();
      const latest = frame.locator(".plan-card").filter({ hasText: "Revision 2" });
      await latest.getByRole("button", { name: "Start This Plan" }).press("Enter");
      const review = frame.getByRole("region", { name: "Write handoff.txt in Project notes" });
      expect(await review.locator("pre").first().innerText()).toContain("Maya will send the floor plan");
      expect(await review.locator("pre").last().innerText()).toContain("count the reserved seats");
      const progress = frame.getByRole("progressbar", { name: "Goals reached" });
      expect(await progress.getAttribute("aria-valuetext")).toBe("1 of 2 reached");
      if (width === 1280) {
        await review.getByRole("button", { name: "Approve This Step" }).click();
        await frame.getByText("Saved handoff.txt.", { exact: true }).waitFor();
        expect(await progress.getAttribute("aria-valuetext")).toBe("2 of 2 reached");
        await frame.getByRole("button", { name: "Media & Files" }).click();
        await frame.getByRole("button", { name: "Preview handoff.txt" }).click();
        expect(await frame.locator("#artifactText").innerText()).toContain("count the reserved seats");
      } else {
        await review.getByRole("button", { name: "Decline" }).press("Enter");
        await frame.locator("#messages article").last().getByText("Change declined.", { exact: true }).waitFor();
        expect(await progress.getAttribute("aria-valuetext")).toBe("1 of 2 reached");
        await input.fill("Read handoff.txt");
        await input.press("Enter");
        await frame
          .locator("#messages article")
          .last()
          .getByText(/Maya will send the floor plan/)
          .waitFor();
        await frame.getByRole("button", { name: "Open sidebar" }).click();
        await frame.getByRole("button", { name: "Teapot studies", exact: true }).click();
        await input.fill("Make it red");
        await input.press("Enter");
        await frame.getByRole("button", { name: "Preview red-teapot.png" }).waitFor();
        await frame.getByRole("button", { name: "Media & Files" }).click();
        const gallery = frame.getByRole("dialog", { name: "Media & files" });
        await gallery.getByRole("button", { name: "Preview red-teapot.png" }).click();
        await page.keyboard.press("ArrowRight");
        expect(await gallery.locator("#artifactName").innerText()).toBe("blue-teapot.png");
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        expect(await frame.locator("#openGallery:focus").count()).toBe(1);
      }
    } finally {
      await page.close();
    }
  }, 15000);
}

test("the display runs the actual workspace with in-memory chat, image edits and approvals", async () => {
  const page = await browser!.newPage({ reducedMotion: "reduce" });
  try {
    await page.goto(origin);
    expect(await page.locator("#demo + .install-strip .platform-download").count()).toBe(1);
    const display = page.locator(".demo-screen iframe");
    await display.scrollIntoViewIfNeeded();
    const frame = display.contentFrame();
    await frame.locator("body.ready").waitFor();
    await frame.locator("#chatRail .mark").evaluate((img: HTMLImageElement) => img.decode());
    expect(await display.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    await frame.getByRole("heading", { name: "Friday handoff", exact: true }).waitFor();
    await frame.getByText("Read a file", { exact: true }).click();
    expect(await frame.locator("#messages details[open]").innerText()).toContain("Maya will send the floor plan");
    await frame.locator("#chatInput").fill("Save the checklist to handoff.txt");
    await frame.locator("#sendChat").click();
    await frame.getByRole("button", { name: "Approve This Step" }).click();
    await frame.getByText("Saved handoff.txt.", { exact: true }).waitFor();
    await frame.locator("#threadList").getByRole("button", { name: "Teapot studies", exact: true }).click();
    expect(await frame.locator(".work-image").count()).toBe(1);
    await frame.getByRole("textbox", { name: "Message", exact: true }).fill("Make the blue teapot red");
    await frame.getByRole("button", { name: "Send", exact: true }).click();
    const red = frame.getByRole("button", { name: "Preview red-teapot.png" });
    await red.click();
    await frame.locator("#artifactImage").evaluate((im: HTMLImageElement) => im.decode());
    expect(await frame.locator("#artifactImage").getAttribute("src")).toBe("/demo-samples/red-teapot.jpg");
    await frame.getByRole("button", { name: "Edit This Image", exact: true }).click();
    await frame.locator("#draftFiles button").waitFor();
    await frame.locator("#chatOptions").click();
    await frame.locator("#chooseFolder").click();
    await frame.getByText("Project notes", { exact: true }).waitFor();
    await frame.locator("#closeSettings").click();
    await frame.locator("#chatInput").fill("Save the handoff checklist");
    await frame.locator("#sendChat").click();
    await frame.getByRole("button", { name: "Approve This Step" }).click();
    await frame.getByText("Saved handoff.txt.", { exact: true }).waitFor();
    expect(await page.locator("#demo figcaption button").count()).toBe(0);
    await page.reload();
    await display.scrollIntoViewIfNeeded();
    await frame.locator("body.ready").waitFor();
    await frame.getByRole("heading", { name: "Friday handoff", exact: true }).waitFor();
    expect(await frame.locator("#messages").innerText()).not.toContain("Saved handoff.txt.");
  } finally {
    await page.close();
  }
}, 15000);

test("the hover lens stays on graph paper and reduced motion keeps both the lens and wallpaper still", async () => {
  const page = await browser!.newPage({
    viewport: { width: 1280, height: 850 },
    deviceScaleFactor: 2,
    reducedMotion: "no-preference",
  });
  try {
    await page.goto(origin);
    await page.evaluate(() => document.fonts.ready);
    const dancers = page.locator("#demo .mascot-wallpaper .dancer");
    expect(await dancers.evaluateAll((els) => els.map((el) => getComputedStyle(el).animationName))).toEqual([
      "two-step",
      "shuffle",
      "hop",
      "twist",
    ]);
    const grid = page.locator(".dictionary-entry");
    const surface = grid.locator("..");
    const canvas = surface.locator("canvas");
    expect(await canvas.count()).toBe(1);
    await grid.scrollIntoViewIfNeeded();
    const content = grid.locator("h1, h3, img").first();
    const before = await content.boundingBox();
    const handle = await canvas.elementHandle();
    for (const [x, painted] of [
      [56, true],
      [320, false],
    ] as const) {
      await grid.hover({ position: { x, y: 48 } });
      await canvas.waitFor({ state: "visible" });
      const observation = await page.waitForFunction(
        ({ el, painted }) => {
          const tile = el as HTMLCanvasElement;
          const grid = tile.closest(".hover-grid")!.getBoundingClientRect();
          const bounds = tile.getBoundingClientRect();
          const scale = tile.width / bounds.width;
          // Sample a fixed place on the page while the bitmap itself follows the cursor.
          const x = (grid.left + 40 - bounds.left) * scale;
          const y = (grid.top + 40 - bounds.top) * scale;
          const pixels = tile.getContext("2d")!.getImageData(x, y, 32 * scale, 32 * scale).data;
          if (pixels.some((value, i) => i % 4 === 3 && value > 0) !== painted) {
            return null;
          }
          return { color: Array.from(pixels.subarray(0, 4)), bytes: tile.width * tile.height * 4 };
        },
        { el: handle, painted },
      );
      const sample = (await observation.jsonValue())!;
      await observation.dispose();
      expect(sample.bytes).toBeGreaterThan(0);
      expect(sample.bytes).toBeLessThan(1024 * 1024);
      if (painted) {
        const background = await surface.evaluate((el) => getComputedStyle(el).backgroundColor);
        expect(sample.color).toEqual([...background.match(/\d+/g)!.map(Number), 255]);
      }
    }
    expect(await content.boundingBox()).toEqual(before);
    await page.mouse.move(0, 0);
    await canvas.waitFor({ state: "hidden" });
    expect(await canvas.evaluate((el: HTMLCanvasElement) => [el.width, el.height])).toEqual([0, 0]);
    await handle?.dispose();
    const paperStyle = (
      el: Element,
    ): Pick<CSSStyleDeclaration, "backgroundColor" | "backgroundImage" | "backgroundSize"> => {
      const { backgroundColor, backgroundImage, backgroundSize } = getComputedStyle(el);
      return { backgroundColor, backgroundImage, backgroundSize };
    };
    const heroPaper = await surface.evaluate(paperStyle);
    for (const id of ["#use-cases", "#requirements"]) {
      const section = page.locator(id);
      expect(await section.evaluate(paperStyle)).toEqual(heroPaper);
      expect(await section.locator(".mascot-wallpaper").count()).toBe(0);
      const lens = section.locator("canvas");
      await section.locator(".section-heading").hover();
      await lens.waitFor({ state: "visible" });
      await section.locator("[data-grid-opaque]").hover();
      await lens.waitFor({ state: "hidden" });
      expect(await lens.evaluate((el: HTMLCanvasElement) => el.width)).toBe(0);
    }
    await grid.hover();
    await canvas.waitFor({ state: "visible" });
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await dancers.evaluateAll((els) => els.map((el) => getComputedStyle(el).animationName))).toEqual(
      Array(4).fill("none"),
    );
    await canvas.waitFor({ state: "hidden" });
    await grid.hover();
    expect(await page.locator(".hover-grid canvas:not([width='0'])").count()).toBe(0);
    for (const id of ["#use-cases", "#requirements"]) {
      await page.locator(`${id} .section-heading`).hover();
      expect(await page.locator(`${id} canvas`).isHidden()).toBe(true);
    }
    const touch = await browser!.newPage({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
    try {
      await touch.goto(origin);
      await touch.locator(".dictionary-intro").tap();
      await touch.locator("#use-cases .section-heading h2").tap();
      await touch.locator("#requirements .section-heading h2").tap();
      expect(await touch.locator(".hover-grid canvas:not([width='0'])").count()).toBe(0);
    } finally {
      await touch.close();
    }
  } finally {
    await page.close();
  }
}, 30000);
