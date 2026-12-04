/**
 * The local turn window's video, on a real Chromium page and the machine's
 * ffmpeg: what it keeps, frames dropped until claude.ai's account chrome is
 * hidden, the caps that stop it, and a failure that ends in a reason rather
 * than a throw.
 *
 * Evidence: fixture (a canned animated page), not a live vendor.
 */
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import sharp from "sharp";
import { WEB_CLIENT_SITES } from "@/shared/web-clients";
import { isChromiumInstalled } from "../../../browser-rendering-setup";
import { claudeWebPageModule } from "../claude-web";
import { createPlaywrightDriver } from "../playwright-driver";
import { startScreenRecording } from "../screen-recording";

function hasFfmpeg(): boolean {
  try {
    execFileSync(process.env.FFMPEG_PATH ?? "ffmpeg", ["-version"], {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

const ANIMATED = `<body style="margin:0"><div id="box" style="width:200px;height:200px;background:red"></div>
<script>let n=0;setInterval(()=>{n++;document.getElementById('box').style.background=n%2?'blue':'red';document.title=String(n)},50)</script></body>`;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const READY = (await isChromiumInstalled()) && hasFfmpeg();
describe.skipIf(!READY)("screen recording", { timeout: 60_000 }, () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => {
    await browser.close();
  });

  async function page(): Promise<Page> {
    const tab = await (
      await browser.newContext({ viewport: { width: 320, height: 240 } })
    ).newPage();
    await tab.setContent(ANIMATED);
    return tab;
  }

  it("records the page into an mp4 while frames may be kept", async () => {
    const tab = await page();
    const recording = startScreenRecording(tab, {
      keepFrame: async () => true,
    });
    await pause(1_200);
    const result = await recording.stop();
    if (!result.ok) throw new Error(result.reason);
    expect(result.video.mime).toBe("video/mp4");
    expect(result.video.bytes.subarray(4, 8).toString()).toBe("ftyp");
    expect(result.video.frames).toBeGreaterThan(1);
    expect(result.video.truncated).toBe(false);
    expect(await recording.stop()).toBe(result);
    await tab.context().close();
  });

  it("records on for its tail after the stop, to the very end", async () => {
    const tab = await page();
    const recording = startScreenRecording(tab, {
      keepFrame: async () => true,
      tailMs: 1_500,
    });
    await pause(500);
    const asked = Date.now();
    const result = await recording.stop();
    if (!result.ok) throw new Error(result.reason);
    expect(Date.now() - asked).toBeGreaterThanOrEqual(1_500);
    // The page still changing during the tail is in the video, up to the stop.
    expect(result.video.durationMs).toBeGreaterThanOrEqual(1_800);
    const seconds = Number(
      execFileSync(
        "ffprobe",
        [
          "-v",
          "error",
          "-show_entries",
          "format=duration",
          "-of",
          "csv=p=0",
          "-",
        ],
        { input: result.video.bytes },
      ).toString(),
    );
    expect(seconds).toBeGreaterThan(1.7);
    await tab.context().close();
  });

  it("keeps no frame of a page that may not be captured", async () => {
    const tab = await page();
    const result = await startScreenRecording(tab, {
      keepFrame: async () => false,
    }).stop();
    expect(result).toEqual({
      ok: false,
      reason: "No frame of the vendor's page could be recorded.",
    });
    await tab.context().close();
  });

  it("cuts frames while the page may not be captured, and keeps the rest", async () => {
    const tab = await page();
    let allowed = false;
    const recording = startScreenRecording(tab, {
      keepFrame: async () => allowed,
      tailMs: 0,
    });
    await pause(600);
    allowed = true;
    await pause(600);
    const result = await recording.stop();
    if (!result.ok) throw new Error(result.reason);
    // About 0.6 s kept of 1.2 s recorded.
    expect(result.video.durationMs).toBeLessThan(1_100);
    await tab.context().close();
  });

  it("hands each frame's drawn time to the check, which can cut the frames before a moment", async () => {
    const tab = await page();
    const seen: number[] = [];
    const safeFrom = Date.now() + 600;
    const recording = startScreenRecording(tab, {
      keepFrame: async (takenAt) => {
        seen.push(takenAt);
        return takenAt >= safeFrom;
      },
      tailMs: 0,
    });
    await pause(1_200);
    const result = await recording.stop();
    if (!result.ok) throw new Error(result.reason);
    expect(seen.some((takenAt) => takenAt < safeFrom)).toBe(true);
    expect(seen.every((takenAt) => Math.abs(takenAt - Date.now()) < 10_000)).toBe(true);
    expect(result.video.durationMs).toBeLessThan(1_100);
    await tab.context().close();
  });

  it("keeps no frame of claude.ai's sidebar: frames wait until the module has hidden it", async () => {
    const tab = await (await browser.newContext({ viewport: { width: 640, height: 240 } })).newPage();
    await tab.route("https://claude.ai/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<body style="margin:0;background:#fff">
          <nav style="position:fixed;left:0;top:0;bottom:0;width:200px;background:#f00;color:#fff">Recents: Secret chat title</nav>
          <main style="margin-left:220px">${ANIMATED}<div data-testid="chat-input">Reply</div></main></body>`,
      }),
    );
    await tab.goto("https://claude.ai/chat/11111111-2222-3333-4444-555555555555");
    const driver = await createPlaywrightDriver(tab, { sites: WEB_CLIENT_SITES.claude });
    const recording = driver.recordScreen!({
      keepFrame: (takenAt) => claudeWebPageModule.captureSafe(driver, { takenAt }),
      tailMs: 0,
    });
    await pause(1_500);
    const result = await recording.stop();
    if (!result.ok) throw new Error(result.reason);
    const first = execFileSync(
      process.env.FFMPEG_PATH ?? "ffmpeg",
      ["-v", "error", "-i", "pipe:0", "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "pipe:1"],
      { input: result.video.bytes },
    );
    // `stats` reads its input, so the sidebar is cut out first.
    const sidebar = await sharp(await sharp(first).extract({ left: 0, top: 0, width: 200, height: 240 }).toBuffer()).stats();
    // White, not the sidebar's red: the first kept frame was drawn after the sidebar was hidden.
    for (const channel of sidebar.channels.slice(0, 3)) expect(channel.mean).toBeGreaterThan(245);
    await tab.context().close();
  });

  it("stops itself at the duration and frame-size caps, and says so", async () => {
    for (const caps of [{ maxDurationMs: 300 }, { maxFrameBytes: 4_000 }]) {
      const tab = await page();
      const recording = startScreenRecording(tab, {
        keepFrame: async () => true,
        ...caps,
      });
      await pause(1_200);
      const result = await recording.stop();
      if (!result.ok) throw new Error(result.reason);
      expect(result.video.truncated).toBe(true);
      await tab.context().close();
    }
  });

  it("ends in a reason, not a throw, when ffmpeg is missing", async () => {
    const tab = await page();
    const result = await startScreenRecording(tab, {
      keepFrame: async () => true,
      ffmpeg: "/nonexistent/ffmpeg",
    }).stop();
    expect(result).toEqual({
      ok: false,
      reason: expect.stringContaining("ffmpeg isn't installed"),
    });
    await tab.context().close();
  });
});
