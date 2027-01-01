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
 *
 * Ending is two calls, so the turn lets go of its windows and browser before
 * the encode: `end()` stops the capture while the page is open, `stop()`
 * encodes what it kept. Each wait has a limit: a check on a hung page or an
 * encode that never finishes ends in a reason, not a held turn.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { CDPSession, Page } from "playwright";
import { logger } from "../../logger.js";
import { replayVideoUploadLimit } from "../../replay-video-upload-limit.js";

const execute = promisify(execFile);

const MiB = 1024 * 1024;
/** Browserd's recordings stay under this too. */
const MAX_VIDEO_BYTES = 60 * MiB;
const MAX_DURATION_MS = 10 * 60_000;
const MAX_FRAME_BYTES = 400 * MiB;
/**
 * How long the recording runs on after it's asked to stop, so what the page
 * does last (an App drawing after the reply, a step's effect) is in it.
 */
const TAIL_MS = 2_000;
/** How long the end waits for the screencast to stop and the frame being checked. */
const SETTLE_MS = 5_000;
const VERSION_TIMEOUT_MS = 10_000;
/** Ten minutes of frames encode in far less. */
const ENCODE_TIMEOUT_MS = 3 * 60_000;

/**
 * Fragmented, as browserd records, so a file `-fs` cut short still plays.
 * `-fs` counts only what's written, and a fragment is written whole, so small
 * fragments keep a capped file close to its cap.
 */
export const FRAGMENTED_MP4_ARGS = [
  "-movflags",
  "+frag_keyframe+empty_moov+default_base_moof",
  "-frag_size",
  String(256 * 1024),
];

/**
 * The most a recording may come to: what this install's replay upload takes
 * (`replayVideoUploadLimit`), less a MiB for what `-fs` writes past its cap,
 * and never more than browserd's.
 */
export function maxScreenVideoBytes(): number {
  return Math.min(MAX_VIDEO_BYTES, replayVideoUploadLimit() - MiB);
}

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
  settleMs?: number;
  maxVideoBytes?: number;
  encodeTimeoutMs?: number;
  ffmpeg?: string;
};

export interface ScreenRecording {
  /** Stops capturing, after the tail; call it while the page is open. Never throws. */
  end(): Promise<void>;
  /** Ends the capture if it's still running, then encodes what it kept. Never throws. */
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
  const maxFrameBytes = options.maxFrameBytes ?? MAX_FRAME_BYTES;
  const settleMs = options.settleMs ?? SETTLE_MS;
  const frames: { path: string; at: number }[] = [];
  let directory = "";
  let session: CDPSession | undefined;
  let recording = true;
  /** Set once the capture has ended: a check still running keeps nothing. */
  let sealed = false;
  let truncated = false;
  let frameBytes = 0;
  let epoch = 0;
  let failure: string | undefined;
  let tail: Promise<void> = Promise.resolve();
  const startedAt = Date.now();
  let endedAt = startedAt;
  let cappedAt: number | undefined;
  const navigated = () => void epoch++;

  /** Stops keeping frames; a cap also stops the screencast and says so. */
  const halt = (cap: boolean) => {
    if (!recording) return;
    recording = false;
    clearTimeout(durationCap);
    if (!cap) return;
    truncated = true;
    cappedAt = Date.now();
    void settle(
      session?.send("Page.stopScreencast"),
      "stopping the screencast at its cap",
    );
  };
  // On a timer: a page that stops drawing sends no frame to check the time on.
  const durationCap = setTimeout(
    () => halt(true),
    options.maxDurationMs ?? MAX_DURATION_MS,
  );
  durationCap.unref();

  const frame = (event: ScreencastFrame) => {
    const seen = epoch;
    tail = tail
      .then(async () => {
        if (!recording || seen !== epoch) return;
        const drawnAt = event.metadata.timestamp;
        if (drawnAt === undefined) return;
        if (!(await options.keepFrame(drawnAt * 1000)) || seen !== epoch || sealed) return;
        const bytes = Buffer.from(event.data, "base64");
        if (frameBytes + bytes.length > maxFrameBytes) return halt(true);
        const path = join(
          directory,
          `frame-${String(frames.length).padStart(7, "0")}.jpg`,
        );
        await writeFile(path, bytes);
        if (sealed) return;
        frameBytes += bytes.length;
        // Timed on the clock the end uses, so the last frame is held until then.
        frames.push({ path, at: Date.now() });
      })
      .catch((error: unknown) => {
        // A page that closed mid-check keeps the frames already checked, and
        // a check that outlived the end changes nothing.
        if (!page.isClosed() && !sealed) failure = message(error);
        halt(false);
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
    await execute(ffmpeg, ["-version"], {
      timeout: VERSION_TIMEOUT_MS,
      killSignal: "SIGKILL",
    }).catch((error: unknown) => {
      throw new Error(
        isMissingCommand(error)
          ? "ffmpeg isn't installed on this machine. Install it, or set FFMPEG_PATH to it, to record the vendor's page."
          : `ffmpeg didn't run (${ffmpegSaid(error)}). Check its install, or set FFMPEG_PATH to one that runs.`,
        { cause: error },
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
    halt(false);
  });

  let ended: Promise<void> | undefined;
  const end = () =>
    (ended ??= (async () => {
      if (!(await within(started, settleMs))) {
        failure ??= "The recording of the vendor's page didn't start in time.";
      }
      if (recording && !page.isClosed())
        await pause(options.tailMs ?? TAIL_MS);
      halt(false);
      const settled = await within(
        (async () => {
          if (session && !page.isClosed())
            await settle(
              session.send("Page.stopScreencast"),
              "stopping the screencast",
            );
          await tail;
        })(),
        settleMs,
      );
      sealed = true;
      endedAt = cappedAt ?? Date.now();
      if (!settled) {
        logger.warn(
          "[web-clients] a frame of the turn's recording was still being checked at the end; the video ends before it",
          { settleMs },
        );
      }
      session?.off("Page.screencastFrame", frame);
      page.off("framenavigated", navigated);
      // Not waited on: the turn closes the browser next, which ends the session.
      void settle(session?.detach(), "detaching");
    })());

  let stopped: Promise<ScreenRecordingResult> | undefined;
  return {
    end,
    stop: () =>
      (stopped ??= (async () => {
        await end();
        try {
          if (failure) return { ok: false, reason: failure };
          if (frames.length === 0)
            return {
              ok: false,
              reason: "No frame of the vendor's page could be recorded.",
            };
          const video = await encode(ffmpeg, directory, frames, endedAt, {
            maxBytes: options.maxVideoBytes ?? maxScreenVideoBytes(),
            timeoutMs: options.encodeTimeoutMs ?? ENCODE_TIMEOUT_MS,
          });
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

/** Whether `work`, which never rejects, finished within `ms`; it runs on either way. */
async function within(work: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function isMissingCommand(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** ffmpeg's own first line about a failed run, or else the error's first line. */
function ffmpegSaid(error: unknown): string {
  const stderr =
    error instanceof Error && "stderr" in error && typeof error.stderr === "string"
      ? error.stderr.trim()
      : "";
  return (stderr || message(error)).split("\n")[0] ?? "";
}

/** An ffmpeg run, killed if it runs past `timeoutMs`. */
export async function runFfmpeg(
  ffmpeg: string,
  args: readonly string[],
  doing: string,
  timeoutMs: number,
): Promise<void> {
  try {
    await execute(ffmpeg, [...args], {
      maxBuffer: 1024 * 1024,
      timeout: timeoutMs,
      killSignal: "SIGKILL",
    });
  } catch (error) {
    if (error instanceof Error && "killed" in error && error.killed === true) {
      throw new Error(
        `ffmpeg took over ${Math.round(timeoutMs / 1000)} s ${doing}, so it was stopped.`,
        { cause: error },
      );
    }
    throw new Error(`ffmpeg failed ${doing}: ${ffmpegSaid(error)}`, {
      cause: error,
    });
  }
}

/** One mp4 from the kept frames, each held until the next, capped at `maxBytes`. */
async function encode(
  ffmpeg: string,
  directory: string,
  frames: readonly { path: string; at: number }[],
  endedAt: number,
  limits: { maxBytes: number; timeoutMs: number },
): Promise<{ bytes: Buffer; capped: boolean }> {
  const lines = frames.flatMap((frame, index) => [
    `file '${frame.path}'`,
    `duration ${Math.max(0.001, ((frames[index + 1]?.at ?? endedAt) - frame.at) / 1000)}`,
  ]);
  lines.push(`file '${frames[frames.length - 1]!.path}'`);
  const list = join(directory, "frames.ffconcat");
  const output = join(directory, "turn.mp4");
  await writeFile(list, ["ffconcat version 1.0", ...lines].join("\n"));
  await runFfmpeg(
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
      ...FRAGMENTED_MP4_ARGS,
      "-fs",
      String(limits.maxBytes),
      output,
    ],
    "encoding the video",
    limits.timeoutMs,
  );
  const bytes = await readFile(output);
  // `-fs` stops ffmpeg itself at the cap, give or take a fragment.
  return { bytes, capped: bytes.length >= limits.maxBytes * 0.98 };
}
