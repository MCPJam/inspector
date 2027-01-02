/**
 * A web client eval iteration's video: each turn records its own window from
 * the send until it closes (`screen-recording.ts`), and the iteration keeps
 * one video, as every eval iteration does, so the turns' videos are joined in
 * order. A turn with no video leaves the others, and a note saying why joins
 * the iteration's steps; the iteration never fails over its video.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunnerBrowserInteractionStep } from "@/shared/eval-trace";
import {
  FRAGMENTED_MP4_ARGS,
  maxScreenVideoBytes,
  runFfmpeg,
  type ScreenRecordingResult,
  type ScreenVideo,
} from "../../utils/harness/real-ui/screen-recording.js";
import { logger } from "../../utils/logger.js";

/** Joining copies the turns' streams; it takes seconds. */
const JOIN_TIMEOUT_MS = 60_000;

const VIDEO_NOT_RECORDED = "Video of the vendor's page (not recorded)";

export type WebTurnVideo = ScreenRecordingResult & { turnId: string; promptIndex: number };

export type WebTurnVideos = ReturnType<typeof createWebTurnVideos>;

export function createWebTurnVideos(options: { ffmpeg?: string; maxBytes?: number } = {}) {
  const videos: (ScreenVideo & { promptIndex: number })[] = [];
  return {
    /**
     * Keeps a turn's video for the iteration's. A turn without one comes back
     * as a note that says why, for the iteration's steps.
     */
    add(turn: WebTurnVideo): RunnerBrowserInteractionStep[] {
      if (turn.ok) {
        videos.push({ ...turn.video, promptIndex: turn.promptIndex });
        return [];
      }
      logger.warn("[evals] a web client turn has no video", { turnId: turn.turnId, reason: turn.reason });
      return [videoNotRecorded(turn)];
    },

    /**
     * The iteration's one video, or null when no turn recorded one. Never
     * throws. None once a project secret was typed on the vendor's page: the
     * video may show it, and nothing can scrub a picture, so it is dropped as
     * the eval browser drops its own.
     */
    async take(secrets?: { readonly typed: boolean }): Promise<ScreenVideo | null> {
      if (secrets?.typed) {
        logger.info("[evals] a web client iteration's video is dropped: a project secret was typed on the vendor's page");
        return null;
      }
      const ordered = [...videos].sort((a, b) => a.promptIndex - b.promptIndex);
      if (ordered.length <= 1) return ordered[0] ?? null;
      try {
        return await joinVideos(ordered, options.ffmpeg ?? process.env.FFMPEG_PATH ?? "ffmpeg", options.maxBytes ?? maxScreenVideoBytes());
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

/**
 * A turn's missing video as a note on the iteration's steps. The goal judge
 * never reads the video, so a missing one must not make it refuse: the id
 * stays outside `web-evidence:` (the turn's recorded evidence) and the step
 * has no outcome, so it reads as a note, not a failed step.
 */
function videoNotRecorded(turn: { turnId: string; promptIndex: number; reason: string }): RunnerBrowserInteractionStep {
  return {
    toolCallId: `web-video:${turn.turnId}`,
    stepIndex: 0,
    promptIndex: turn.promptIndex,
    action: "screenshot",
    source: "scripted",
    turnId: turn.turnId,
    elapsedMs: 0,
    ts: Date.now(),
    locatorLabel: `${VIDEO_NOT_RECORDED}: ${turn.reason}`,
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
    await runFfmpeg(ffmpeg, [
      "-hide_banner", "-loglevel", "error", "-n",
      "-f", "concat", "-safe", "0", "-i", list,
      "-c", "copy",
      ...FRAGMENTED_MP4_ARGS,
      "-fs", String(maxBytes),
      output,
    ], "joining the turns' videos", JOIN_TIMEOUT_MS);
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
