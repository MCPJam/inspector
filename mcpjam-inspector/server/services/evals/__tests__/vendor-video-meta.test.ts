/**
 * A web client eval iteration's video of the vendor's window is saved with
 * `videoMeta.source: "vendor"`, and still saved, without the meta, by a
 * backend that predates that source; any other failure keeps the meta.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ConvexHttpClient } from "convex/browser";
import type { ModelMessage } from "ai";

const { uploadVideoBlob } = vi.hoisted(() => ({ uploadVideoBlob: vi.fn() }));
vi.mock("../../../utils/mcp-app-widget-capture.js", () => ({
  uploadScreenshotBlob: vi.fn(),
  uploadVideoBlob,
}));

import { finalizeEvalIteration } from "../finalize-iteration.js";
import { refusedVendorVideoMeta, vendorVideoMeta } from "../vendor-video-meta.js";

const VIDEO = {
  bytes: Buffer.from("mp4-bytes"),
  mime: "video/mp4" as const,
  durationMs: 65_000,
  frames: 310,
  truncated: false,
};

/** How a production deployment that predates the `vendor` source refuses it. */
const REFUSAL =
  '[CONVEX A(testSuites:appendEvalTurnTrace)] [Request ID: 11dfb5623f606f30] Server Error\n' +
  "ArgumentValidationError: Value does not match validator.\n" +
  "Path: .videoMeta.source\n" +
  'Value: "vendor"\n' +
  'Validator: v.union(v.literal("hosted"), v.literal("widget"))';

/** A crash or an outage: production names no field. */
const TRANSIENT = "[Request ID: 2a7c90e1b44d0f13] Server Error";

type Call = { ref: string; args: Record<string, unknown> };

/**
 * A backend that refuses a vendor `videoMeta` when told it predates it;
 * `appendFails` fails every turn write with that message, forcing the
 * single-call save.
 */
function backend(options: { predatesVendor?: boolean; appendFails?: string } = {}) {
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
        if (options.appendFails) throw new Error(options.appendFails);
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

// Each test starts past the window an earlier test's refusal opened.
let clock = Date.now();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  clock += 60 * 60_000;
  vi.setSystemTime(clock);
});

afterEach(() => {
  vi.useRealTimers();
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
    const { client, calls } = backend({ predatesVendor: true, appendFails: "append down" });
    await finalize(client);
    const updates = saved(calls, "testSuites:updateTestIteration");
    expect(updates).toHaveLength(2);
    expect(updates[0]).toMatchObject({ videoMeta: { source: "vendor" } });
    expect(updates[1]).toMatchObject({ videoBlobId: "vid-1", status: "completed" });
    expect(updates[1]).not.toHaveProperty("videoMeta");
  });

  test("a failure that isn't the refusal keeps the meta on every write", async () => {
    const { client, calls } = backend({ appendFails: TRANSIENT });
    await finalize(client);
    const writes = [...saved(calls, "testSuites:appendEvalTurnTrace"), ...saved(calls, "testSuites:updateTestIteration")];
    expect(saved(calls, "testSuites:appendEvalTurnTrace")).toHaveLength(1);
    expect(saved(calls, "testSuites:updateTestIteration")).toEqual([
      expect.objectContaining({ videoBlobId: "vid-1", videoMeta: vendorVideoMeta(VIDEO) }),
    ]);
    for (const write of writes) expect(write).toHaveProperty("videoMeta");
  });

  test("after a refusal, later saves leave the meta off for a while, then try it again", async () => {
    const older = backend({ predatesVendor: true });
    await finalize(older.client);
    expect(saved(older.calls, "testSuites:appendEvalTurnTrace")).toHaveLength(2);

    const next = backend({ predatesVendor: true });
    await finalize(next.client);
    const [only, ...rest] = saved(next.calls, "testSuites:appendEvalTurnTrace");
    expect(rest).toEqual([]);
    expect(only).toMatchObject({ videoBlobId: "vid-1" });
    expect(only).not.toHaveProperty("videoMeta");

    vi.setSystemTime(Date.now() + 11 * 60_000);
    const later = backend();
    await finalize(later.client);
    expect(saved(later.calls, "testSuites:appendEvalTurnTrace")).toEqual([
      expect.objectContaining({ videoMeta: vendorVideoMeta(VIDEO) }),
    ]);
  });

  test("reads a refusal only where the backend names the meta", () => {
    const meta = vendorVideoMeta(VIDEO);
    expect(refusedVendorVideoMeta(meta, new Error(REFUSAL))).toBe(true);
    expect(
      refusedVendorVideoMeta(meta, new Error("ArgumentValidationError: Object contains extra field `videoMeta` that is not in the validator.")),
    ).toBe(true);
    expect(refusedVendorVideoMeta(meta, new Error(TRANSIENT))).toBe(false);
    expect(refusedVendorVideoMeta(meta, new Error("fetch failed"))).toBe(false);
    // Another field's refusal, even one that prints the meta among the arguments.
    expect(
      refusedVendorVideoMeta(meta, new Error('Object contains extra field `attemptId`.\nPath: .\nObject: {videoMeta: {source: "vendor"}}')),
    ).toBe(false);
    expect(refusedVendorVideoMeta({ source: "hosted" }, new Error(REFUSAL))).toBe(false);
  });
});
