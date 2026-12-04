/**
 * A web client eval iteration's video: each turn records its own window from
 * the send until it closes (`screen-recording.ts`), and the iteration keeps
 * one video, as every eval iteration does, so the turns' videos are joined in
 * order. A turn with no video is logged and leaves the others; the iteration
 * never fails over its video.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  MAX_SCREEN_VIDEO_BYTES,
  type ScreenRecordingResult,
  type ScreenVideo,
} from "../../utils/harness/real-ui/screen-recording.js";
import { logger } from "../../utils/logger.js";

const execute = promisify(execFile);

export type WebTurnVideo = ScreenRecordingResult & { turnId: string; promptIndex: number };

export type WebTurnVideos = ReturnType<typeof createWebTurnVideos>;

export function createWebTurnVideos(options: { ffmpeg?: string; maxBytes?: number } = {}) {
  const videos: (ScreenVideo & { promptIndex: number })[] = [];
  return {
    add(turn: WebTurnVideo) {
      if (turn.ok) {
        videos.push({ ...turn.video, promptIndex: turn.promptIndex });
        return;
      }
      logger.warn("[evals] a web client turn has no video", { turnId: turn.turnId, reason: turn.reason });
    },

    /** The iteration's one video, or null when no turn recorded one. Never throws. */
    async take(): Promise<ScreenVideo | null> {
      const ordered = [...videos].sort((a, b) => a.promptIndex - b.promptIndex);
      if (ordered.length <= 1) return ordered[0] ?? null;
      try {
        return await joinVideos(ordered, options.ffmpeg ?? process.env.FFMPEG_PATH ?? "ffmpeg", options.maxBytes ?? MAX_SCREEN_VIDEO_BYTES);
      } catch (error) {
        // The first turn's video still shows the start of the run.
        logger.warn("[evals] a web client iteration's videos could not be joined; keeping the first", {
          message: error instanceof Error ? error.message : String(error),
        });
        return ordered[0] ?? null;
      }
    },
  };
}

/** The turns' videos one after another, without re-encoding: they share one encoder's settings. */
async function joinVideos(videos: readonly ScreenVideo[], ffmpeg: string, maxBytes: number): Promise<ScreenVideo> {
  const directory = await mkdtemp(join(tmpdir(), "mcpjam-web-iteration-"));
  try {
    const parts = await Promise.all(
      videos.map(async (video, index) => {
        const path = join(directory, `turn-${index}.mp4`);
        await writeFile(path, video.bytes);
        return path;
      }),
    );
    const list = join(directory, "turns.txt");
    const output = join(directory, "iteration.mp4");
    await writeFile(list, parts.map((path) => `file '${path}'`).join("\n"));
    await execute(ffmpeg, [
      "-hide_banner", "-loglevel", "error", "-n",
      "-f", "concat", "-safe", "0", "-i", list,
      "-c", "copy",
      "-movflags", "+frag_keyframe+empty_moov+default_base_moof",
      "-fs", String(maxBytes),
      output,
    ]);
    const bytes = await readFile(output);
    return {
      bytes,
      mime: "video/mp4",
      durationMs: videos.reduce((total, video) => total + video.durationMs, 0),
      frames: videos.reduce((total, video) => total + video.frames, 0),
      truncated: videos.some((video) => video.truncated) || bytes.length >= maxBytes * 0.98,
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
