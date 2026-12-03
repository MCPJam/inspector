/**
 * A video of a local web client turn's own window, for an eval's evidence.
 *
 * Ported from CLI-37's live-browser recorder (MCPJam/mcpjam-backend#2361): a
 * CDP screencast of the Playwright page, each frame kept only while the page
 * is one the module lets be captured (`keepFrame`, the module's
 * `captureSafe`), then one ffmpeg encode at the end. Not Playwright's
 * `recordVideo`, which records from the context's creation: the sign-in and
 * connector pages would be in the file.
 *
 * Frames are checked one at a time: the browser sends the next only after the
 * last is acknowledged, so a slow check slows the frame rate rather than
 * queueing frames it hasn't checked. A frame whose page navigated while it
 * was checked is dropped, and so is one the browser sent without the time it
 * was drawn: a check can only clear a frame drawn after the page was safe
 * (the account's chrome hidden before it, `account-chrome.ts`). The recording stops itself at a duration and a size
 * cap and says so (`truncated`); a failure ends in a reason, never a throw.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { CDPSession, Page } from "playwright";
import { logger } from "../../logger.js";

const execute = promisify(execFile);

/** Under the evidence upload's 64 MiB ceiling, like browserd's recordings. */
export const MAX_SCREEN_VIDEO_BYTES = 60 * 1024 * 1024;
const MAX_DURATION_MS = 10 * 60_000;
const MAX_FRAME_BYTES = 400 * 1024 * 1024;
/**
 * How long the recording runs on after it's asked to stop, so what the page
 * does last (an App drawing after the reply, a step's effect) is in it.
 */
const TAIL_MS = 2_000;

export type ScreenVideo = {
  bytes: Buffer;
  mime: "video/mp4";
  durationMs: number;
  /** Frames kept, after those on pages that may not be captured were cut. */
  frames: number;
  /** A cap stopped the recording before the turn did. */
  truncated: boolean;
};

export type ScreenRecordingResult =
  { ok: true; video: ScreenVideo } | { ok: false; reason: string };

export type ScreenRecordingOptions = {
  /** Whether a frame the browser drew at `takenAt` (ms since epoch) may be kept. */
  keepFrame: (takenAt: number) => Promise<boolean>;
  maxDurationMs?: number;
  maxFrameBytes?: number;
  tailMs?: number;
  maxVideoBytes?: number;
  ffmpeg?: string;
};

export interface ScreenRecording {
  /** Ends the recording and encodes what it kept. Never throws. */
  stop(): Promise<ScreenRecordingResult>;
}

type ScreencastFrame = {
  data: string;
  sessionId: number;
  metadata: { timestamp?: number };
};

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** A CDP call that fails when the page closes under it; the recording keeps what it has. */
function settle(
  call: Promise<unknown> | undefined,
  what: string,
): Promise<void> {
  return Promise.resolve(call).then(
    () => undefined,
    (error: unknown) =>
      logger.debug(`[web-clients] ${what} failed while recording`, {
        message: message(error),
      }),
  );
}

export function startScreenRecording(
  page: Page,
  options: ScreenRecordingOptions,
): ScreenRecording {
  const ffmpeg = options.ffmpeg ?? process.env.FFMPEG_PATH ?? "ffmpeg";
  const maxDurationMs = options.maxDurationMs ?? MAX_DURATION_MS;
  const maxFrameBytes = options.maxFrameBytes ?? MAX_FRAME_BYTES;
  const frames: { path: string; at: number }[] = [];
  let directory = "";
  let session: CDPSession | undefined;
  let recording = true;
  let truncated = false;
  let frameBytes = 0;
  let epoch = 0;
  let failure: string | undefined;
  let tail: Promise<void> = Promise.resolve();
  const startedAt = Date.now();
  const navigated = () => void epoch++;

  const frame = (event: ScreencastFrame) => {
    const seen = epoch;
    tail = tail
      .then(async () => {
        if (!recording || seen !== epoch) return;
        if (Date.now() - startedAt > maxDurationMs) {
          recording = false;
          truncated = true;
          return;
        }
        const drawnAt = event.metadata.timestamp;
        if (drawnAt === undefined) return;
        if (!(await options.keepFrame(drawnAt * 1000)) || seen !== epoch) return;
        const bytes = Buffer.from(event.data, "base64");
        if (frameBytes + bytes.length > maxFrameBytes) {
          recording = false;
          truncated = true;
          return;
        }
        const path = join(
          directory,
          `frame-${String(frames.length).padStart(7, "0")}.jpg`,
        );
        await writeFile(path, bytes);
        frameBytes += bytes.length;
        // Timed on the clock the stop uses, so the last frame is held until then.
        frames.push({ path, at: Date.now() });
      })
      .catch((error: unknown) => {
        // A page that closed mid-check keeps the frames already checked.
        if (!page.isClosed()) failure = message(error);
        recording = false;
      })
      .finally(() =>
        settle(
          session?.send("Page.screencastFrameAck", {
            sessionId: event.sessionId,
          }),
          "a frame's ack",
        ),
      );
  };

  const started = (async () => {
    await execute(ffmpeg, ["-version"]).catch(() => {
      throw new Error(
        "ffmpeg isn't installed on this machine, so the vendor's page wasn't recorded.",
      );
    });
    directory = await mkdtemp(join(tmpdir(), "mcpjam-web-turn-"));
    session = await page.context().newCDPSession(page);
    page.on("framenavigated", navigated);
    session.on("Page.screencastFrame", frame);
    const viewport = page.viewportSize();
    await session.send("Page.startScreencast", {
      format: "jpeg",
      quality: 80,
      everyNthFrame: 1,
      ...(viewport
        ? { maxWidth: viewport.width, maxHeight: viewport.height }
        : {}),
    });
  })().catch((error: unknown) => {
    failure = message(error);
    recording = false;
  });

  let stopped: Promise<ScreenRecordingResult> | undefined;
  return {
    stop: () =>
      (stopped ??= (async () => {
        await started;
        if (recording && !page.isClosed())
          await pause(options.tailMs ?? TAIL_MS);
        recording = false;
        try {
          if (session && !page.isClosed())
            await settle(
              session.send("Page.stopScreencast"),
              "stopping the screencast",
            );
          await tail;
          session?.off("Page.screencastFrame", frame);
          page.off("framenavigated", navigated);
          await settle(session?.detach(), "detaching");
          if (failure) return { ok: false, reason: failure };
          if (frames.length === 0)
            return {
              ok: false,
              reason: "No frame of the vendor's page could be recorded.",
            };
          const endedAt = Date.now();
          const video = await encode(
            ffmpeg,
            directory,
            frames,
            endedAt,
            options.maxVideoBytes ?? MAX_SCREEN_VIDEO_BYTES,
          );
          return {
            ok: true,
            video: {
              bytes: video.bytes,
              mime: "video/mp4",
              durationMs: endedAt - (frames[0]?.at ?? startedAt),
              frames: frames.length,
              truncated: truncated || video.capped,
            },
          };
        } catch (error) {
          return { ok: false, reason: message(error) };
        } finally {
          if (directory) await rm(directory, { recursive: true, force: true });
        }
      })()),
  };
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** One mp4 from the kept frames, each held until the next, capped at `maxBytes`. */
async function encode(
  ffmpeg: string,
  directory: string,
  frames: readonly { path: string; at: number }[],
  endedAt: number,
  maxBytes: number,
): Promise<{ bytes: Buffer; capped: boolean }> {
  const lines = frames.flatMap((frame, index) => [
    `file '${frame.path}'`,
    `duration ${Math.max(0.001, ((frames[index + 1]?.at ?? endedAt) - frame.at) / 1000)}`,
  ]);
  lines.push(`file '${frames[frames.length - 1]!.path}'`);
  const list = join(directory, "frames.ffconcat");
  const output = join(directory, "turn.mp4");
  await writeFile(list, ["ffconcat version 1.0", ...lines].join("\n"));
  await execute(
    ffmpeg,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-n",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      list,
      "-fps_mode",
      "vfr",
      "-vf",
      "pad=ceil(iw/2)*2:ceil(ih/2)*2",
      "-c:v",
      "libx264",
      "-preset",
      "fast",
      "-pix_fmt",
      "yuv420p",
      // Fragmented, as browserd records: a file `-fs` cut short still plays.
      "-movflags",
      "+frag_keyframe+empty_moov+default_base_moof",
      "-fs",
      String(maxBytes),
      output,
    ],
    { maxBuffer: 1024 * 1024 },
  );
  const bytes = await readFile(output);
  // `-fs` stops ffmpeg itself at the cap, a little under it.
  return { bytes, capped: bytes.length >= maxBytes * 0.98 };
}
