/**
 * A web client iteration's one video: none, one turn's, or the turns' joined
 * in order with ffmpeg; a turn without a video is left out.
 *
 * Evidence: fixture (mp4s made with ffmpeg's test source), not a live vendor.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ScreenVideo } from "../../../utils/harness/real-ui/screen-recording";
import { createWebTurnVideos } from "../web-turn-video";

const ffmpeg = process.env.FFMPEG_PATH ?? "ffmpeg";
function hasFfmpeg(): boolean {
  try {
    execFileSync(ffmpeg, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const directory = mkdtempSync(join(tmpdir(), "web-turn-video-test-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

/** A one-second mp4 encoded as the recorder encodes. */
function clip(name: string): ScreenVideo {
  const path = join(directory, `${name}.mp4`);
  execFileSync(ffmpeg, [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc=size=320x240:rate=5:duration=1",
    "-c:v", "libx264", "-preset", "fast", "-pix_fmt", "yuv420p",
    "-movflags", "+frag_keyframe+empty_moov+default_base_moof",
    path,
  ]);
  return { bytes: readFileSync(path), mime: "video/mp4", durationMs: 1_000, frames: 5, truncated: false };
}

describe("web turn videos", () => {
  it("has none when no turn recorded one, and leaves out a turn that couldn't", async () => {
    const videos = createWebTurnVideos();
    videos.add({ ok: false, reason: "ffmpeg isn't installed", turnId: "t1", promptIndex: 0 });
    expect(await videos.take()).toBeNull();
  });

  it("keeps a single turn's video as it is", async () => {
    const video: ScreenVideo = { bytes: Buffer.from("mp4"), mime: "video/mp4", durationMs: 5, frames: 1, truncated: true };
    const videos = createWebTurnVideos();
    videos.add({ ok: true, video, turnId: "t1", promptIndex: 0 });
    expect(await videos.take()).toMatchObject({ bytes: video.bytes, truncated: true });
  });

  it.skipIf(!hasFfmpeg())("joins the turns' videos in prompt order", { timeout: 60_000 }, async () => {
    const videos = createWebTurnVideos();
    videos.add({ ok: true, video: clip("second"), turnId: "t2", promptIndex: 1 });
    videos.add({ ok: true, video: clip("first"), turnId: "t1", promptIndex: 0 });
    const joined = await videos.take();
    expect(joined).toMatchObject({ mime: "video/mp4", durationMs: 2_000, frames: 10, truncated: false });
    const seconds = Number(
      execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", "-"], {
        input: joined!.bytes,
      }).toString(),
    );
    expect(seconds).toBeGreaterThan(1.5);
  });

  it("keeps the first turn's video when the join fails", async () => {
    const videos = createWebTurnVideos({ ffmpeg: "/nonexistent/ffmpeg" });
    const first: ScreenVideo = { bytes: Buffer.from("a"), mime: "video/mp4", durationMs: 1, frames: 1, truncated: false };
    videos.add({ ok: true, video: { ...first, bytes: Buffer.from("b") }, turnId: "t2", promptIndex: 1 });
    videos.add({ ok: true, video: first, turnId: "t1", promptIndex: 0 });
    expect((await videos.take())?.bytes).toEqual(first.bytes);
  });
});
