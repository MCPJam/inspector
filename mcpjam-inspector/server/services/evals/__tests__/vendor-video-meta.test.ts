/**
 * A web client eval iteration's video of the vendor's window is saved with
 * `videoMeta.source: "vendor"`, and still saved, without the meta, by a
 * backend that predates that source.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ConvexHttpClient } from "convex/browser";
import type { ModelMessage } from "ai";

const { uploadVideoBlob } = vi.hoisted(() => ({ uploadVideoBlob: vi.fn() }));
vi.mock("../../../utils/mcp-app-widget-capture.js", () => ({
  uploadScreenshotBlob: vi.fn(),
  uploadVideoBlob,
}));

import { finalizeEvalIteration } from "../finalize-iteration.js";
import { carriesVendorVideoMeta, vendorVideoMeta } from "../vendor-video-meta.js";

const VIDEO = {
  bytes: Buffer.from("mp4-bytes"),
  mime: "video/mp4" as const,
  durationMs: 65_000,
  frames: 310,
  truncated: false,
};

/** A deployed backend redacts its validator message. */
const REFUSAL = "[Request ID: 11dfb5623f606f30] Server Error";

type Call = { ref: string; args: Record<string, unknown> };

/** A backend that refuses a vendor `videoMeta` when told it predates it; `appendFails` forces the single-call save. */
function backend(options: { predatesVendor?: boolean; appendFails?: boolean } = {}) {
  const calls: Call[] = [];
  const refuse = (args: Record<string, unknown>) => {
    if (options.predatesVendor && (args.videoMeta as { source?: string } | undefined)?.source === "vendor") {
      throw new Error(REFUSAL);
    }
  };
  const client = {
    query: vi.fn(async () => ({ status: "running" })),
    action: vi.fn(async (ref: string, args: Record<string, unknown>) => {
      calls.push({ ref, args });
      if (ref === "testSuites:appendEvalTurnTrace") {
        if (options.appendFails) throw new Error("append down");
        refuse(args);
        return { skipped: false };
      }
      if (ref === "testSuites:updateTestIteration") {
        refuse(args);
        return undefined;
      }
      return { skipped: false, locked: true, alreadyLocked: false };
    }),
  } as unknown as ConvexHttpClient;
  return { client, calls };
}

const messages: ModelMessage[] = [
  { role: "user", content: "q0" } as ModelMessage,
  { role: "assistant", content: "a0" } as ModelMessage,
];

function finalize(client: ConvexHttpClient) {
  uploadVideoBlob.mockResolvedValueOnce("vid-1");
  return finalizeEvalIteration({
    convexClient: client,
    convexAuthToken: "user-bearer",
    iterationId: "iter1",
    passed: true,
    toolsCalled: [],
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    messages,
    status: "completed",
    videoBytes: VIDEO.bytes,
    videoMime: VIDEO.mime,
    videoMeta: vendorVideoMeta(VIDEO),
  });
}

const saved = (calls: Call[], ref: string) =>
  calls.filter((call) => call.ref === ref).map((call) => call.args);

afterEach(() => {
  vi.clearAllMocks();
});

describe("a web client iteration's video meta", () => {
  test("carries the recorder's numbers under the vendor source", () => {
    expect(vendorVideoMeta(VIDEO)).toEqual({
      source: "vendor",
      durationMs: 65_000,
      distinctFrames: 310,
      truncated: false,
    });
  });

  test("rides the last turn with the video", async () => {
    const { client, calls } = backend();
    await finalize(client);
    const [turn] = saved(calls, "testSuites:appendEvalTurnTrace");
    expect(turn).toMatchObject({ videoBlobId: "vid-1", videoMeta: vendorVideoMeta(VIDEO) });
  });

  test("an older backend still saves the video, without the meta", async () => {
    const { client, calls } = backend({ predatesVendor: true });
    await finalize(client);
    const turns = saved(calls, "testSuites:appendEvalTurnTrace");
    expect(turns).toHaveLength(2);
    expect(turns[1]).toMatchObject({ videoBlobId: "vid-1" });
    expect(turns[1]).not.toHaveProperty("videoMeta");
  });

  test("an older backend still saves the video on the single-call save", async () => {
    const { client, calls } = backend({ predatesVendor: true, appendFails: true });
    await finalize(client);
    const updates = saved(calls, "testSuites:updateTestIteration");
    expect(updates).toHaveLength(2);
    expect(updates[0]).toMatchObject({ videoMeta: { source: "vendor" } });
    expect(updates[1]).toMatchObject({ videoBlobId: "vid-1", status: "completed" });
    expect(updates[1]).not.toHaveProperty("videoMeta");
  });

  test("only a write that carried a vendor meta is retried without it", () => {
    expect(carriesVendorVideoMeta({ source: "vendor" })).toBe(true);
    expect(carriesVendorVideoMeta({ source: "hosted" })).toBe(false);
    expect(carriesVendorVideoMeta(undefined)).toBe(false);
  });
});
