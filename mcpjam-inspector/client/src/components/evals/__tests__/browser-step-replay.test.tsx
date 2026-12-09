/**
 * BrowserStepFilmstrip — the synchronized replay surface. Locks the three-way
 * cursor (filmstrip ↔ video ↔ step detail), the `videoOffsetMs` seek that made
 * the field useful, and the explicit degradation states that replace blank
 * frames.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { EvalTraceBrowserInteractionStepView } from "@/shared/eval-trace";
import {
  registerArtifactUrls,
  requestArtifactUrlRefresh,
  resetArtifactUrlsForTests,
  useArtifactUrlEpoch,
} from "@/lib/artifact-urls";
import {
  BrowserStepFilmstrip,
  browserStepKey,
  recordingCaption,
  stepAtVideoOffset,
  summarizeRecording,
} from "../browser-step-replay";

function step(
  overrides: Partial<EvalTraceBrowserInteractionStepView> = {},
): EvalTraceBrowserInteractionStepView {
  return {
    toolCallId: "tc-1",
    stepIndex: 0,
    promptIndex: 0,
    action: "left_click",
    elapsedMs: 12,
    ts: 1_000,
    screenshotUrl: "https://example.test/shot-0.png",
    ...overrides,
  } as EvalTraceBrowserInteractionStepView;
}

/**
 * jsdom has no media pipeline: `currentTime` is inert and no seek ever resolves.
 * Stand in for it so a test can place the playhead and then fire the events a
 * real player would.
 */
function mockPlayhead(video: HTMLVideoElement, initial = 0) {
  let currentTime = initial;
  Object.defineProperty(video, "currentTime", {
    configurable: true,
    get: () => currentTime,
    set: (value: number) => {
      currentTime = value;
    },
  });
  return {
    seekTo: (value: number) => {
      currentTime = value;
    },
  };
}

describe("stepAtVideoOffset", () => {
  const steps = [
    step({ stepIndex: 0, videoOffsetMs: 1_000 }),
    step({ stepIndex: 1, videoOffsetMs: 4_000 }),
    step({ stepIndex: 2, videoOffsetMs: 9_000 }),
  ];

  it("returns the last step at or before the playhead", () => {
    expect(stepAtVideoOffset(steps, 4_000)?.stepIndex).toBe(1);
    expect(stepAtVideoOffset(steps, 8_999)?.stepIndex).toBe(1);
    expect(stepAtVideoOffset(steps, 9_000)?.stepIndex).toBe(2);
    expect(stepAtVideoOffset(steps, 60_000)?.stepIndex).toBe(2);
  });

  it("returns null during the pre-interaction lead-in", () => {
    expect(stepAtVideoOffset(steps, 0)).toBeNull();
    expect(stepAtVideoOffset(steps, 999)).toBeNull();
  });

  it("ignores steps with no offset (nothing to seek to)", () => {
    expect(
      stepAtVideoOffset([step({ videoOffsetMs: undefined })], 5_000),
    ).toBeNull();
  });
});

describe("BrowserStepFilmstrip", () => {
  it("seeks the video and shows the step detail when a frame is picked", async () => {
    render(
      <BrowserStepFilmstrip
        videoUrl="https://example.test/replay.webm"
        steps={[
          step({ stepIndex: 0, videoOffsetMs: 1_500 }),
          step({
            stepIndex: 1,
            videoOffsetMs: 6_250,
            locatorLabel: 'role=button[name="Add to cart"]',
          }),
        ]}
      />,
    );

    const video = screen.getByTestId(
      "browser-replay-video",
    ) as HTMLVideoElement;
    // jsdom has no media pipeline; observe the assignment directly.
    const seeks: number[] = [];
    Object.defineProperty(video, "currentTime", {
      configurable: true,
      get: () => seeks.at(-1) ?? 0,
      set: (value: number) => seeks.push(value),
    });

    const frames = screen.getAllByTestId("browser-filmstrip-frame");
    expect(frames).toHaveLength(2);
    await userEvent.click(frames[1]!);

    // videoOffsetMs → seconds. This is the whole point of the field.
    expect(seeks).toEqual([6.25]);
    expect(frames[1]).toHaveAttribute("data-active", "true");
    expect(frames[0]).toHaveAttribute("data-active", "false");
    // ...and the third view of the same cursor: the step's own record.
    expect(screen.getByTestId("browser-step-detail")).toHaveTextContent(
      'Click role=button[name="Add to cart"]',
    );
  });

  it("orders frames by video offset, not by arrival", async () => {
    render(
      <BrowserStepFilmstrip
        videoUrl="https://example.test/replay.webm"
        steps={[
          step({ toolCallId: "tc-b", stepIndex: 0, videoOffsetMs: 9_000 }),
          step({ toolCallId: "tc-a", stepIndex: 0, videoOffsetMs: 2_000 }),
        ]}
      />,
    );
    expect(
      screen
        .getAllByTestId("browser-filmstrip-frame")
        .map((el) => el.getAttribute("data-step-key")),
    ).toEqual(["tc-a:0", "tc-b:0"]);
  });

  it("renders screenshots with an explicit reason when the video is missing", () => {
    render(
      <BrowserStepFilmstrip
        videoUrl={null}
        steps={[step({ stepIndex: 0, videoOffsetMs: 1_000 })]}
      />,
    );

    expect(screen.queryByTestId("browser-replay-video")).toBeNull();
    // Not a blank frame — say what happened and what survived.
    expect(
      screen.getByTestId("browser-replay-video-unavailable"),
    ).toHaveTextContent("Video unavailable. Screenshots are still available.");
    expect(screen.getAllByTestId("browser-filmstrip-frame")).toHaveLength(1);
  });

  it("says the replay is still finalizing while the run is live", () => {
    render(<BrowserStepFilmstrip videoUrl={null} steps={[step()]} isRunning />);
    expect(
      screen.getByTestId("browser-replay-video-unavailable"),
    ).toHaveTextContent(/Finalizing replay/);
  });

  it("plays the video even when no interaction steps were recorded", () => {
    render(
      <BrowserStepFilmstrip
        videoUrl="https://example.test/replay.webm"
        steps={[]}
      />,
    );
    // A video with no steps still plays; the filmstrip track is simply absent.
    expect(screen.getByTestId("browser-replay-video")).toBeTruthy();
    expect(screen.queryByTestId("browser-filmstrip-track")).toBeNull();
  });

  it("keeps the manual pin through the echo of its own seek", async () => {
    render(
      <BrowserStepFilmstrip
        videoUrl="https://example.test/replay.webm"
        steps={[
          step({ stepIndex: 0, videoOffsetMs: 1_000 }),
          step({ stepIndex: 1, videoOffsetMs: 6_000 }),
        ]}
      />,
    );
    const video = screen.getByTestId(
      "browser-replay-video",
    ) as HTMLVideoElement;
    const playhead = mockPlayhead(video);

    const frames = screen.getAllByTestId("browser-filmstrip-frame");
    await userEvent.click(frames[1]!);

    // Browsers resolve a seek to the nearest decodable frame, which can land
    // just BEFORE the requested offset. If that echo released the pin, the
    // selection would slide back to step 0 the instant the user clicked step 1.
    playhead.seekTo(5.9);
    await act(async () => {
      video.dispatchEvent(new Event("seeked"));
      video.dispatchEvent(new Event("timeupdate"));
    });
    expect(screen.getAllByTestId("browser-filmstrip-frame")[1]).toHaveAttribute(
      "data-active",
      "true",
    );

    // Playback moving away from the pinned step IS the pin going stale — release
    // it so the filmstrip follows the video again.
    playhead.seekTo(1.2);
    await act(async () => {
      video.dispatchEvent(new Event("timeupdate"));
    });
    expect(screen.getAllByTestId("browser-filmstrip-frame")[0]).toHaveAttribute(
      "data-active",
      "true",
    );
  });

  it("releases the pin as soon as playback passes the pinned step", async () => {
    render(
      <BrowserStepFilmstrip
        videoUrl="https://example.test/replay.webm"
        steps={[
          step({ stepIndex: 0, videoOffsetMs: 1_000 }),
          step({ stepIndex: 1, videoOffsetMs: 6_000 }),
          // Inside a symmetric 500ms window around step 1 — the case that window
          // used to swallow.
          step({ stepIndex: 2, videoOffsetMs: 6_300 }),
        ]}
      />,
    );
    const video = screen.getByTestId(
      "browser-replay-video",
    ) as HTMLVideoElement;
    const playhead = mockPlayhead(video);

    await userEvent.click(screen.getAllByTestId("browser-filmstrip-frame")[1]!);
    playhead.seekTo(5.95);
    await act(async () => {
      video.dispatchEvent(new Event("seeked"));
      video.dispatchEvent(new Event("timeupdate"));
    });
    expect(screen.getAllByTestId("browser-filmstrip-frame")[1]).toHaveAttribute(
      "data-active",
      "true",
    );

    // Playback continues into the NEXT step, which is only 300ms later. The
    // undershoot slack is one-sided precisely so this frame isn't hidden: a
    // symmetric window would have held the pin on step 1 and made the filmstrip
    // skip step 2 entirely.
    playhead.seekTo(6.35);
    await act(async () => {
      video.dispatchEvent(new Event("timeupdate"));
    });
    expect(screen.getAllByTestId("browser-filmstrip-frame")[2]).toHaveAttribute(
      "data-active",
      "true",
    );
  });

  it("keeps the pin when a playback tick beats the seek to the handler", async () => {
    render(
      <BrowserStepFilmstrip
        videoUrl="https://example.test/replay.webm"
        steps={[
          step({ stepIndex: 0, videoOffsetMs: 1_000 }),
          step({ stepIndex: 1, videoOffsetMs: 6_000 }),
        ]}
      />,
    );
    const video = screen.getByTestId(
      "browser-replay-video",
    ) as HTMLVideoElement;
    const playhead = mockPlayhead(video, 1.1);

    await userEvent.click(screen.getAllByTestId("browser-filmstrip-frame")[1]!);
    // The seek was requested but hasn't landed; a `timeupdate` from the playback
    // that was already running reports the OLD position. Identifying the echo by
    // "first timeupdate after a seek" would spend the guard here and drop the
    // click the user just made.
    playhead.seekTo(1.15);
    await act(async () => {
      video.dispatchEvent(new Event("timeupdate"));
    });
    expect(screen.getAllByTestId("browser-filmstrip-frame")[1]).toHaveAttribute(
      "data-active",
      "true",
    );

    // The seek then lands just shy of the offset, and the pin is still the user's.
    playhead.seekTo(5.98);
    await act(async () => {
      video.dispatchEvent(new Event("seeked"));
      video.dispatchEvent(new Event("timeupdate"));
    });
    expect(screen.getAllByTestId("browser-filmstrip-frame")[1]).toHaveAttribute(
      "data-active",
      "true",
    );
  });

  it("does not claim screenshots survived when none did", () => {
    render(
      <BrowserStepFilmstrip
        videoUrl={null}
        steps={[step({ screenshotUrl: undefined })]}
      />,
    );
    expect(
      screen.getByTestId("browser-replay-video-unavailable"),
    ).toHaveTextContent("No recording or screenshots are available.");
  });

  it("says the recording failed to LOAD when the player errored", async () => {
    render(
      <BrowserStepFilmstrip
        videoUrl="https://example.test/gone.webm"
        steps={[step()]}
      />,
    );
    screen.getByTestId("browser-replay-video").dispatchEvent(new Event("error"));
    // Distinct from "never uploaded" — the run DID record one.
    expect(
      await screen.findByTestId("browser-replay-video-unavailable"),
    ).toHaveTextContent("Recording failed to load. Screenshots are still available.");
  });

  describe("a recording served as an artifact link", () => {
    function signedVideoUrl(storageId: string, expiresAtSeconds: number) {
      const encode = (value: string) =>
        btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
      const body = encode(
        JSON.stringify({ v: 1, s: storageId, k: "video", e: expiresAtSeconds }),
      );
      return `https://test.convex.site/web/artifact?t=${body}.${encode("sig")}`;
    }

    beforeEach(() => {
      resetArtifactUrlsForTests();
    });

    it("asks for a fresh link when it fails to load, then plays the fresh one", async () => {
      const nowSeconds = Math.floor(Date.now() / 1000);
      const expired = signedVideoUrl("kg-rec", nowSeconds - 60);
      const fresh = signedVideoUrl("kg-rec", nowSeconds + 3600);
      const { result } = renderHook(() => useArtifactUrlEpoch());
      render(<BrowserStepFilmstrip videoUrl={expired} steps={[step()]} />);

      act(() => {
        screen
          .getByTestId("browser-replay-video")
          .dispatchEvent(new Event("error"));
      });
      expect(result.current).toEqual(expect.any(Number));
      expect(
        await screen.findByTestId("browser-replay-video-unavailable"),
      ).toHaveTextContent("Recording failed to load");

      // The re-run query registers the new link; the player comes back on it.
      act(() => registerArtifactUrls({ videoUrl: fresh }));
      expect(
        screen.getByTestId("browser-replay-video").getAttribute("src"),
      ).toBe(fresh);
    });

    it("loads again once a throttled refresh may start, and that failure asks for one (MJ-005)", () => {
      vi.useFakeTimers();
      try {
        const link = signedVideoUrl(
          "kg-rec",
          Math.floor(Date.now() / 1000) + 3600,
        );
        const { result } = renderHook(() => useArtifactUrlEpoch());
        // Another link's refresh holds the throttle.
        act(() => {
          requestArtifactUrlRefresh();
        });
        const heldEpoch = result.current!;
        render(<BrowserStepFilmstrip videoUrl={link} steps={[step()]} />);

        act(() => {
          screen
            .getByTestId("browser-replay-video")
            .dispatchEvent(new Event("error"));
        });
        expect(
          screen.getByTestId("browser-replay-video-unavailable"),
        ).toHaveTextContent("Recording failed to load");
        expect(result.current).toBe(heldEpoch);

        // The window passes: the player is back on the same link…
        act(() => {
          vi.advanceTimersByTime(30_000);
        });
        const video = screen.getByTestId("browser-replay-video");
        expect(video.getAttribute("src")).toBe(link);

        // …and failing again now asks for a fresh link.
        act(() => {
          video.dispatchEvent(new Event("error"));
        });
        expect(result.current).toBeGreaterThan(heldEpoch);
        expect(
          screen.getByTestId("browser-replay-video-unavailable"),
        ).toHaveTextContent("Recording failed to load");
      } finally {
        vi.useRealTimers();
      }
    });

    it("plays the freshest link already known for the recording", () => {
      const nowSeconds = Math.floor(Date.now() / 1000);
      const older = signedVideoUrl("kg-rec", nowSeconds + 60);
      const fresh = signedVideoUrl("kg-rec", nowSeconds + 3600);
      registerArtifactUrls({ videoUrl: fresh });
      render(<BrowserStepFilmstrip videoUrl={older} steps={[step()]} />);
      expect(
        screen.getByTestId("browser-replay-video").getAttribute("src"),
      ).toBe(fresh);
    });
  });

  it("treats an empty-string videoUrl as no video", () => {
    render(<BrowserStepFilmstrip videoUrl="" steps={[step()]} />);
    expect(screen.queryByTestId("browser-replay-video")).toBeNull();
    expect(
      screen.getByTestId("browser-replay-video-unavailable"),
    ).toHaveTextContent("Video unavailable. Screenshots are still available.");
  });

  it("shows an empty state rather than a broken player with nothing at all", () => {
    render(<BrowserStepFilmstrip videoUrl={null} steps={[]} />);
    expect(screen.getByTestId("browser-filmstrip-empty")).toHaveTextContent(
      "No app interactions were recorded.",
    );
  });

  it("falls back to a frame-less placeholder for a step with no screenshot", () => {
    render(
      <BrowserStepFilmstrip
        videoUrl={null}
        steps={[step({ screenshotUrl: undefined })]}
      />,
    );
    expect(screen.getByText("No frame")).toBeTruthy();
  });

  it("labels an offset-less step by its turn instead of a bogus timestamp", () => {
    render(
      <BrowserStepFilmstrip
        videoUrl={null}
        steps={[step({ promptIndex: 2, videoOffsetMs: undefined })]}
      />,
    );
    expect(screen.getByText("turn 3")).toBeTruthy();
  });

  it("degrades to a screenshots-only state when the video fails to load", async () => {
    render(
      <BrowserStepFilmstrip
        videoUrl="https://example.test/gone.webm"
        steps={[step()]}
      />,
    );
    const video = screen.getByTestId("browser-replay-video");
    // A blob URL that 404s must not leave a dead player on screen.
    video.dispatchEvent(new Event("error"));
    expect(
      await screen.findByTestId("browser-replay-video-unavailable"),
    ).toHaveTextContent("Recording failed to load. Screenshots are still available.");
  });
});

describe("browserStepKey", () => {
  it("is stable across the video, the filmstrip, and the trace", () => {
    expect(browserStepKey(step({ toolCallId: "tc-9", stepIndex: 3 }))).toBe(
      "tc-9:3",
    );
  });
});

/**
 * R-4. What the recording says about itself.
 *
 * The badge is the load-bearing part: a hosted take stops itself at a size cap
 * so it can never exceed the upload limit, and what lands is a complete,
 * playable PREFIX of the run. A reader shown twelve minutes of a forty-minute
 * run with nothing saying so is being misled by the evidence.
 */
describe("BrowserStepFilmstrip — the recording's own numbers", () => {
  it("says when a take stopped at its size limit", async () => {
    render(
      <BrowserStepFilmstrip
        steps={[]}
        videoUrl="https://example.test/run.mp4"
        videoMeta={{
          source: "hosted",
          fps: 15,
          durationMs: 9_000,
          distinctFrames: 42,
          truncated: true,
        }}
      />,
    );

    expect(
      await screen.findByTestId("browser-replay-truncated-badge"),
    ).toBeTruthy();
    const meta = screen.getByTestId("browser-replay-video-meta");
    expect(meta.textContent).toContain("0:09");
    expect(meta.textContent).toContain("15 fps");
  });

  it("shows the numbers without the badge for a take that finished", async () => {
    render(
      <BrowserStepFilmstrip
        steps={[]}
        videoUrl="https://example.test/run.mp4"
        videoMeta={{ source: "hosted", fps: 15, durationMs: 605_000 }}
      />,
    );

    expect(
      screen.queryByTestId("browser-replay-truncated-badge"),
    ).toBeNull();
    expect(screen.getByTestId("browser-replay-video-meta").textContent).toContain(
      "10:05",
    );
  });

  it("shows the badge even when the take reports nothing else", async () => {
    // A recorder can know it stopped at the cap without knowing how long it
    // ran. Gating the whole row on a duration or an fps would swallow the one
    // thing the header must never swallow: that this file is a PREFIX of the
    // run, not the run.
    render(
      <BrowserStepFilmstrip
        steps={[]}
        videoUrl="https://example.test/run.mp4"
        videoMeta={{ source: "hosted", truncated: true }}
      />,
    );

    expect(
      await screen.findByTestId("browser-replay-truncated-badge"),
    ).toBeTruthy();
  });

  it("renders nothing extra for a recording that reports nothing", async () => {
    // Every run made before recordings reported anything, and every local
    // widget replay: Playwright writes its `.webm` and tells us nothing about
    // it. Showing an invented duration would be worse than showing none.
    render(
      <BrowserStepFilmstrip
        steps={[]}
        videoUrl="https://example.test/run.webm"
        videoMeta={{ source: "widget" }}
      />,
    );

    expect(screen.queryByTestId("browser-replay-video-meta")).toBeNull();
    expect(screen.getByTestId("browser-replay-video")).toBeTruthy();
  });

  it("says nothing at all when there is no video to describe", () => {
    // Metadata under an empty player would assert a recording that is not
    // there — the one thing worse than no metadata.
    render(
      <BrowserStepFilmstrip
        steps={[step()]}
        videoUrl={null}
        videoMeta={{ source: "hosted", durationMs: 9_000, truncated: true }}
      />,
    );

    expect(screen.queryByTestId("browser-replay-video-meta")).toBeNull();
    expect(screen.queryByTestId("browser-replay-truncated-badge")).toBeNull();
    expect(screen.getByTestId("browser-replay-video-unavailable")).toBeTruthy();
  });
});

describe("the trace viewer's metadata gate", () => {
  it("refuses metadata of the wrong shape rather than rendering it", async () => {
    // A `truncated: "false"` string is TRUTHY. Cast rather than parsed, it
    // would claim a recording stopped at its size limit when it did not —
    // the one thing this metadata exists to say, asserted wrongly.
    const { evalTraceVideoMetaZ } = await import("@/shared/eval-trace");
    expect(
      evalTraceVideoMetaZ.safeParse({ source: "hosted", truncated: "false" })
        .success,
    ).toBe(false);
    expect(
      evalTraceVideoMetaZ.safeParse({ source: "elsewhere" }).success,
    ).toBe(false);
    expect(
      evalTraceVideoMetaZ.safeParse({ source: "hosted", durationMs: "9000" })
        .success,
    ).toBe(false);
    expect(
      evalTraceVideoMetaZ.safeParse({
        source: "hosted",
        fps: 15,
        durationMs: 9_000,
        distinctFrames: 42,
        truncated: true,
      }).success,
    ).toBe(true);
  });
});

describe("summarizeRecording", () => {
  it("derives nothing the recorder did not report", () => {
    expect(summarizeRecording(null)).toEqual([]);
    expect(summarizeRecording({ source: "widget" })).toEqual([]);
    // A zero duration is "unknown", not "an instant": the recorder reports a
    // wall clock, and zero only ever means it had none to give.
    expect(summarizeRecording({ source: "hosted", durationMs: 0 })).toEqual([]);
    expect(
      summarizeRecording({ source: "hosted", fps: 15 }).map((p) => p.label),
    ).toEqual(["15 fps"]);
  });

  it("keeps the distinct-frame count in a tooltip, not beside the duration", () => {
    // Identical frames are dropped, so a static ten-minute run holds a handful
    // against six hundred seconds. In the open that reads as a fault; as a
    // tooltip it reads as what it is.
    const parts = summarizeRecording({
      source: "hosted",
      durationMs: 600_000,
      distinctFrames: 12,
    });
    expect(parts[0]!.label).toBe("10:00");
    expect(parts[0]!.title).toContain("12 distinct frames");
    expect(parts.some((p) => p.label.includes("12"))).toBe(false);
  });

  it("grows to hours without losing the minutes", () => {
    expect(
      summarizeRecording({ source: "hosted", durationMs: 3_725_000 })[0]!.label,
    ).toBe("1:02:05");
  });
});

describe("a web client's video of the vendor's window", () => {
  it("says it shows the web client's window, with its numbers", async () => {
    const { evalTraceVideoMetaZ } = await import("@/shared/eval-trace");
    const meta = { source: "vendor" as const, durationMs: 65_000, distinctFrames: 310, truncated: false };
    expect(evalTraceVideoMetaZ.safeParse(meta).success).toBe(true);

    render(
      <BrowserStepFilmstrip steps={[]} videoUrl="https://example.test/run.mp4" videoMeta={meta} />,
    );

    expect(screen.getByText("screen recording of the web client's window in this run")).toBeTruthy();
    expect(screen.getByTestId("browser-replay-video-meta").textContent).toContain("1:05");
    expect(screen.queryByTestId("browser-replay-truncated-badge")).toBeNull();
  });

  it("keeps the App caption for the other recorders", () => {
    expect(recordingCaption({ source: "hosted" })).toBe(
      "screen recording of the app interactions in this run",
    );
    expect(recordingCaption(null)).toBe("screen recording of the app interactions in this run");
  });
});
