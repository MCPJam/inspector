/**
 * A web client eval turn whose capture of the vendor's page is missing names
 * it in the turn's recorded evidence, where the goal judge refuses on it.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ConvexHttpClient } from "convex/browser";
import type { ModelMessage } from "ai";
import type { SerializedBrowserInteractionStep } from "@/shared/eval-trace";
import { persistEvalTraceFanout } from "../persist-eval-trace.js";
import { createWebTurnVideos } from "../web-turn-video.js";

const capture = (
  promptIndex: number,
  stepIndex: number,
  screenshotBlobId?: string,
): SerializedBrowserInteractionStep => ({
  toolCallId: `web-evidence:turn-${promptIndex}`,
  stepIndex,
  promptIndex,
  action: "screenshot",
  source: "scripted",
  elapsedMs: 0,
  ts: 1,
  ...(screenshotBlobId ? { screenshotBlobId } : {}),
});

/** A backend that accepts `recordedEvidence` unless told it predates it. */
function backend(options: { predatesEvidence?: boolean } = {}) {
  const turns: Record<string, unknown>[] = [];
  const action = vi.fn(async (_ref: string, args: Record<string, unknown>) => {
    const turn = args.turn as Record<string, unknown>;
    if (options.predatesEvidence && "recordedEvidence" in turn) {
      throw new Error(
        "ArgumentValidationError: Object contains extra field `recordedEvidence` that is not in the validator.",
      );
    }
    turns.push(turn);
    return { skipped: false };
  });
  return { client: { action } as unknown as ConvexHttpClient, action, turns };
}

function fanout(client: ConvexHttpClient, steps: SerializedBrowserInteractionStep[]) {
  return persistEvalTraceFanout({
    convexClient: client,
    iterationId: "iter1",
    messages: [0, 1].flatMap((i) => [
      { role: "user", content: `q${i}` } as ModelMessage,
      { role: "assistant", content: `a${i}` } as ModelMessage,
    ]),
    spans: [0, 1].map((promptIndex) => ({
      id: `s${promptIndex}`,
      name: "step",
      category: "step" as const,
      startMs: 0,
      endMs: 1,
      promptIndex,
    })),
    prompts: undefined,
    browserInteractionSteps: steps,
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("persistEvalTraceFanout — web client captures", () => {
  test("names a capture not taken, or never uploaded, on its own turn only", async () => {
    const { client, turns } = backend();
    await fanout(client, [
      capture(0, 0, "blob-0"),
      capture(1, 0),
      capture(1, 1),
    ]);

    expect(turns[0]).not.toHaveProperty("recordedEvidence");
    expect(turns[1]?.recordedEvidence).toEqual({
      recordedContext: {
        unavailable: ["webClientCapture:turn-1:0", "webClientCapture:turn-1:1"],
      },
    });
  });

  test("leaves other browser steps without a picture alone", async () => {
    const { client, turns } = backend();
    await fanout(client, [
      { ...capture(0, 0), toolCallId: "tc-0", action: "left_click" },
    ]);
    expect(turns.some((turn) => "recordedEvidence" in turn)).toBe(false);
  });

  test("keeps why a turn has no video, and leaves its recorded evidence alone", async () => {
    const { client, turns } = backend();
    const note = createWebTurnVideos().add({ ok: false, reason: "ffmpeg isn't installed on this machine.", turnId: "turn-1", promptIndex: 1 });

    await fanout(client, [capture(0, 0, "blob-0"), ...note]);

    expect(turns[1]?.browserInteractionSteps).toEqual([
      expect.objectContaining({ locatorLabel: "Video of the vendor's page (not recorded): ffmpeg isn't installed on this machine." }),
    ]);
    expect(turns.some((turn) => "recordedEvidence" in turn)).toBe(false);
  });

  test("writes the turn without it on a backend that predates the field", async () => {
    vi.useFakeTimers({ now: 0 });
    const older = backend({ predatesEvidence: true });

    const result = await fanout(older.client, [capture(0, 0)]);

    expect(result).toEqual({ persisted: true, turnsWritten: 2 });
    expect(older.turns.map((turn) => turn.promptIndex)).toEqual([0, 1]);
    expect(older.action).toHaveBeenCalledTimes(3);
  });
});
