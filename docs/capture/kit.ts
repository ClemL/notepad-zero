/**
 * Helpers for the documentation images in docs/images: screenshots, and GIFs recorded from a real
 * browser session. Run with `npm run docs:images` (playwright.docs.config.ts); GIFs need ffmpeg on
 * the PATH (winget install Gyan.FFmpeg on Windows).
 */
import { expect, test, type Browser, type BrowserContextOptions, type Locator, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const IMAGES = path.resolve(__dirname, "../images");
fs.mkdirSync(IMAGES, { recursive: true });

export const DESKTOP = { width: 1440, height: 900 };
export const PHONE = { width: 425, height: 946 };

/**
 * Headless recordings draw no pointer, so a GIF of clicks would show things changing by themselves.
 * This draws one: a ring that follows the mouse and shrinks on press. CSSOM styles, not a style
 * attribute, so the app's Content-Security-Policy allows it.
 */
const POINTER = `(() => {
  const draw = () => {
    const ring = document.createElement("div");
    const s = ring.style;
    s.position = "fixed"; s.left = "0"; s.top = "0"; s.width = "22px"; s.height = "22px";
    s.margin = "-11px 0 0 -11px"; s.borderRadius = "50%"; s.zIndex = "2147483647"; s.pointerEvents = "none";
    s.border = "3px solid rgba(230, 70, 50, 0.95)"; s.background = "rgba(230, 70, 50, 0.25)";
    s.transition = "scale 120ms ease-out"; s.translate = "-60px -60px";
    document.documentElement.appendChild(ring);
    addEventListener("mousemove", (e) => { s.translate = e.clientX + "px " + e.clientY + "px"; }, true);
    addEventListener("mousedown", () => { s.scale = "0.6"; }, true);
    addEventListener("mouseup", () => { s.scale = "1"; }, true);
  };
  if (document.documentElement) draw(); else addEventListener("DOMContentLoaded", draw);
})();`;

/** Context options every capture shares: the project's base URL, light theme, no service worker. */
function contextOptions(extra: BrowserContextOptions = {}): BrowserContextOptions {
  const use = test.info().project.use;
  return {
    baseURL: use.baseURL,
    serviceWorkers: "block",
    colorScheme: "light",
    viewport: DESKTOP,
    deviceScaleFactor: 2,
    permissions: ["clipboard-read", "clipboard-write"],
    ...extra,
  };
}

/** A fresh page at desktop size and twice the pixel density, for screenshots people read. */
export async function openPage(browser: Browser, extra: BrowserContextOptions = {}): Promise<Page> {
  const context = await browser.newContext(contextOptions(extra));
  return context.newPage();
}

/** Saves a PNG of the page, or of one part of it. */
export async function shot(
  target: Page | Locator,
  name: string,
  options: { fullPage?: boolean; clip?: { x: number; y: number; width: number; height: number } } = {},
): Promise<void> {
  const file = path.join(IMAGES, `${name}.png`);
  if ("goto" in target) await target.screenshot({ path: file, fullPage: options.fullPage ?? false, clip: options.clip, animations: "disabled" });
  else await target.screenshot({ path: file, animations: "disabled" });
}

/** Moves the pointer to the middle of an element in visible steps, as a person would. */
export async function glide(page: Page, target: Locator, steps = 18): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error("glide: the element has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps });
}

/** Glides to an element, pauses so the eye can follow, and clicks it. */
export async function press(page: Page, target: Locator): Promise<void> {
  await glide(page, target);
  await page.waitForTimeout(250);
  await target.click();
  await page.waitForTimeout(500);
}

/** Types into the focused field at reading speed. */
export async function typeSlowly(page: Page, text: string, delay = 45): Promise<void> {
  await page.keyboard.type(text, { delay });
}

/**
 * Records `run` and saves it as docs/images/<name>.gif. `run` awaits `ready()` once the opening scene
 * is on screen; recording starts there, so page loads and set-up do not appear. Frames come from
 * Chrome's screencast, which sends one whenever the page changes; ffmpeg holds each for as long as
 * it stayed on screen.
 */
export async function recordGif(
  browser: Browser,
  name: string,
  run: (page: Page, ready: () => Promise<void>) => Promise<void>,
  options: { viewport?: { width: number; height: number }; width?: number; fps?: number; extra?: BrowserContextOptions } = {},
): Promise<void> {
  const viewport = options.viewport ?? { width: 1280, height: 800 };
  const context = await browser.newContext(contextOptions({ ...options.extra, viewport, deviceScaleFactor: 1 }));
  await context.addInitScript(POINTER);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const frames: { data: Buffer; at: number }[] = [];
  cdp.on("Page.screencastFrame", (frame) => {
    frames.push({ data: Buffer.from(frame.data, "base64"), at: frame.metadata.timestamp ?? Date.now() / 1000 });
    cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {});
  });
  await run(page, async () => {
    await cdp.send("Page.startScreencast", { format: "png", maxWidth: viewport.width, maxHeight: viewport.height, everyNthFrame: 1 });
  });
  await page.waitForTimeout(1200);
  await cdp.send("Page.stopScreencast");
  const ended = Date.now() / 1000;
  await context.close();
  if (frames.length === 0) throw new Error(`recordGif ${name}: no frames; did run() call ready()?`);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "docs-gif-"));
  const list: string[] = [];
  frames.forEach((frame, i) => {
    const file = path.join(dir, `${String(i).padStart(5, "0")}.png`);
    fs.writeFileSync(file, frame.data);
    const until = frames[i + 1]?.at ?? ended;
    list.push(`file '${file.replace(/\\/g, "/")}'`, `duration ${Math.max(0.02, until - frame.at).toFixed(3)}`);
  });
  // The concat demuxer ignores the last duration unless the last file is listed again.
  list.push(list.at(-2) ?? "");
  fs.writeFileSync(path.join(dir, "frames.txt"), list.join("\n"));
  const width = Math.min(options.width ?? 960, viewport.width);
  const fps = options.fps ?? 12;
  const filter =
    `fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];` +
    `[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`;
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", path.join(dir, "frames.txt"), "-vf", filter, "-loop", "0", path.join(IMAGES, `${name}.gif`)]);
  fs.rmSync(dir, { recursive: true, force: true });
}

export { expect };
