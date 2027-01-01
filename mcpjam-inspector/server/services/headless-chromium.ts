/**
 * One headless Chromium for the server's static renders: the conformance
 * share card and the evaluation report PDF. It is launched on demand and
 * closed after a few idle minutes, since both are drawn rarely.
 *
 * No dependency of its own. The hosted image already installs Chromium for
 * widget rendering (the Dockerfile's "Bake in Chromium" step, and
 * `mcp-app-browser-harness.ts`), through the `playwright` package we ship.
 * Where Chromium is not installed (npx and desktop installs) this gives no
 * browser, and each caller says what that means for it. It never installs
 * Chromium: a request must not start a download.
 */
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type { Browser, BrowserContext } from "playwright";
import { fontFaceRule } from "@/shared/print-html";
import { isChromiumInstalled } from "../utils/browser-rendering-setup.js";

const BROWSER_IDLE_MS = 5 * 60_000;

let browserPromise: Promise<Browser | null> | null = null;
let activeRenders = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

// Same resolution as the widget harness: the runtime `playwright` package,
// else `playwright-core` (present transitively). In the desktop app too, once
// Chromium is installed; without it, renders still get null.
async function loadChromium() {
  try {
    return (await import("playwright")).chromium;
  } catch {
    return (await import("playwright-core")).chromium;
  }
}

/** One browser for the process, launched on demand; null without Chromium. */
function getBrowser(): Promise<Browser | null> {
  if (browserPromise) return browserPromise;
  const launching = (async () => {
    if (!(await isChromiumInstalled())) return null;
    const chromium = await loadChromium();
    // The same flags the widget harness launches with: containers run as
    // root and have a small /dev/shm.
    return chromium.launch({
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
      ],
    });
  })();
  browserPromise = launching;
  // Forget this browser when it goes away, but only if it is still the
  // current one: a closed browser must not drop its replacement.
  const forget = () => {
    if (browserPromise === launching) browserPromise = null;
  };
  launching.then((browser) => browser?.on("disconnected", forget), forget);
  return launching;
}

/**
 * Runs `draw` in a fresh context that runs no JavaScript and aborts every
 * request: what it draws carries its fonts and images inline, and may hold
 * text from servers and web pages that must not load anything. Resolves to
 * null where there is no Chromium.
 */
export async function withStaticPage<T>(
  viewport: { width: number; height: number } | null,
  draw: (context: BrowserContext) => Promise<T>,
): Promise<T | null> {
  activeRenders += 1;
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  try {
    const browser = await getBrowser();
    if (!browser) return null;
    const context = await browser.newContext({
      ...(viewport ? { viewport } : {}),
      javaScriptEnabled: false,
    });
    try {
      await context.route("**/*", (route) => route.abort());
      return await draw(context);
    } finally {
      await context.close();
    }
  } finally {
    activeRenders -= 1;
    if (activeRenders === 0) {
      idleTimer = setTimeout(
        () => void closeHeadlessChromium(),
        BROWSER_IDLE_MS,
      );
      idleTimer.unref?.();
    }
  }
}

type FontFace = { family: string; weight: number; file: string };

const fontFaceCss = new Map<string, Promise<string>>();

async function readFontFaces(faces: readonly FontFace[]): Promise<string> {
  const require = createRequire(import.meta.url);
  const rules = await Promise.all(
    faces.map(async (face) => {
      const bytes = await readFile(require.resolve(face.file));
      return fontFaceRule(
        face,
        `data:font/woff2;base64,${bytes.toString("base64")}`,
      );
    }),
  );
  return rules.join("");
}

/**
 * `@font-face` rules for `faces` from their `@fontsource` packages, each file
 * inlined as a data URL, since the page may fetch nothing. Read once.
 */
export function inlineFontFaceCss(faces: readonly FontFace[]): Promise<string> {
  const key = faces.map((face) => face.file).join("|");
  let css = fontFaceCss.get(key);
  if (!css) {
    css = readFontFaces(faces).catch((error: unknown) => {
      // A failed read must not stick: the next render tries again.
      fontFaceCss.delete(key);
      throw error;
    });
    fontFaceCss.set(key, css);
  }
  return css;
}

/** Closes the browser this module launched, if any (idle, and tests). */
export async function closeHeadlessChromium(): Promise<void> {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  const pending = browserPromise;
  browserPromise = null;
  if (!pending) return;
  let browser: Browser | null;
  try {
    browser = await pending;
  } catch {
    // The launch failed, and that render already reported it: nothing to close.
    return;
  }
  await browser?.close();
}
