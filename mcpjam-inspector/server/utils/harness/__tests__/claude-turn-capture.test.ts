import { compactInventory } from "@/shared/claude-inventory";
import { afterEach, expect, it, vi } from "vitest";
import { ClaudeTurnCapture } from "../claude-turn-capture.js";
import { StreamTurnDriver } from "../../stream-turn-driver.js";

function fixture(authorization = async () => "fixture") {
  const driver = new StreamTurnDriver({
    turnId: "turn",
    promptIndex: 0,
    modelId: "model",
    engine: "harness",
    traceBaseMs: 0,
    spans: [],
  });
  const writer = { write: vi.fn() };
  const evidence = {current:vi.fn(()=>true),read:vi.fn(()=>"proof"),finish:vi.fn(),forSave:vi.fn(),bind:vi.fn()};
  const capture = new ClaudeTurnCapture(
    { sessionId: "session", turnId: "turn" },
    "project",
    authorization,
    evidence,
  );
  const send = (body: unknown) =>
    capture.observeLocal(Buffer.from(JSON.stringify(body)), "anthropic");
  return { driver, writer, capture, send, evidence };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("publishes a transient cumulative inventory separate from spans and transcript", async () => {
  const { driver, writer, capture, send } = fixture();
  send({ tools: {} });
  send({ messages: [] });
  expect(driver.buildPersistedTrace().claudeInventory).toBeUndefined();
  const ref = { type: "tool_reference", tool_name: "c" };
  const request = {
    tools: [
      { name: "a", description: "excluded" },
      { name: "b", defer_loading: true },
    ],
    messages: [
      {
        content: [
          { type: "tool_use", input: { content: [ref] } },
          { type: "tool_result", content: [ref] },
        ],
      },
    ],
  };
  send(request);
  send(request);
  send({ tools: [] });
  await capture.finish(driver, writer);
  const inventory = driver.buildPersistedTrace().claudeInventory;
  expect(inventory?.attempts.map((a) => a.entries)).toEqual([
    [
      ["inline", "a"],
      ["deferred", "b"],
      ["reference", "c"],
    ],
    [
      ["inline", "a"],
      ["deferred", "b"],
      ["reference", "c"],
    ],
    [],
  ]);
  expect(inventory?.attempts[2].empty).toBe(true);
  expect(new Set(inventory?.attempts.map((a) => a.id)).size).toBe(3);
  expect(driver.buildPersistedTrace().spans).toEqual([]);
  expect(writer.write).toHaveBeenCalledWith({
    type: "data-claudeInventory",
    transient: true,
    data: { turnId: "turn", claudeInventory: inventory && compactInventory(inventory) },
  });
});

it("retains whole entries and reserves space for both partial flags", async () => {
  const { driver, writer, capture, send } = fixture();
  const name = "é".repeat(64);
  send({ tools: [{ name: name + "x" }] });
  send({ tools: Array(500).fill({ name }) });
  send({ tools: [] });
  await capture.finish(driver, writer);
  const inventory = driver.buildPersistedTrace().claudeInventory;
  expect(Buffer.byteLength(JSON.stringify(inventory))).toBeLessThanOrEqual(
    4096,
  );
  expect(inventory?.attempts[0]).toMatchObject({ partial: true, entries: [] });
  expect(inventory?.attempts[0].empty).toBeUndefined();
  expect(inventory?.attempts[1].partial).toBe(true);
  expect(inventory?.attempts[1].entries.every((e) => e[1] === name)).toBe(true);
  if (inventory?.attempts.length === 2) expect(inventory.partial).toBe(true);
});

it("stops after 32 observations", async () => {
  const { driver, writer, capture, send } = fixture();
  for (let i = 0; i < 33; i++) send({ tools: [] });
  await capture.finish(driver, writer);
  const inventory = driver.buildPersistedTrace().claudeInventory;
  expect(inventory?.attempts).toHaveLength(32);
  expect(inventory?.partial).toBe(true);
});

it("refreshes the hosted segment at finish without letting stale step reads overwrite it", async () => {
  const { driver, writer, capture } = fixture();
  vi.stubEnv("CONVEX_HTTP_URL", "https://example.test");
  const attempt = { id: crypto.randomUUID(), entries: [], empty: true };
  const final = {
    source: "hosted",
    attempts: [attempt, { ...attempt, id: crypto.randomUUID() }],
  };
  const initial = Promise.withResolvers<Response>();
  const fetch = vi
    .fn()
    .mockReturnValueOnce(initial.promise)
    .mockResolvedValueOnce(Response.json(final));
  vi.stubGlobal("fetch", fetch);
  capture.bindHosted("handle", "segment");
  capture.step(driver, writer);
  await capture.finish(driver, writer);
  initial.resolve(Response.json({ source: "hosted", attempts: [attempt] }));
  await initial.promise;
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(driver.buildPersistedTrace().claudeInventory).toBeUndefined();
  expect(writer.write.mock.calls[0][0].data.claudeInventory).toEqual(compactInventory(final));
});

it("coalesces busy steps and keeps the last good list partial on a failed final read", async () => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://example.test");
  const { driver, writer, capture } = fixture();
  const first = Promise.withResolvers<Response>();
  const attempt = { id: crypto.randomUUID(), entries: [], empty: true };
  const snapshot = { source: "hosted", attempts: [attempt] };
  const fetch = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(Response.json(snapshot))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  capture.bindHosted("handle", "segment");
  for (let i = 0; i < 3; i++) capture.step(driver, writer);
  first.resolve(new Response(null, { status: 503 }));
  await vi.waitFor(() => expect(writer.write).toHaveBeenCalledOnce());
  expect(fetch).toHaveBeenCalledTimes(2);
  await capture.finish(driver, writer);
  expect(driver.buildPersistedTrace().claudeInventory).toBeUndefined();
  expect(writer.write.mock.calls.at(-1)?.[0].data.claudeInventory).toEqual({
    ...snapshot,
    partial: true,
  });
});

it("publishes a later authorized step after an unstaged response, before finish", async () => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://example.test");
  const attempt = { id: crypto.randomUUID(), entries: [], empty: true };
  const step = { source: "hosted", attempts: [attempt] };
  const final = { ...step, partial: true };
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json(null))
    .mockResolvedValueOnce(Response.json(step))
    .mockResolvedValueOnce(Response.json(final));
  vi.stubGlobal("fetch", fetch);
  const { capture, driver, writer, evidence } = fixture();
  capture.bindHosted("handle", "run");
  capture.step(driver, writer);
  capture.step(driver, writer);
  await vi.waitFor(() => expect(writer.write).toHaveBeenCalledOnce());
  expect(writer.write.mock.calls[0][0].data.claudeInventory).toEqual(step);
  expect(evidence.finish).not.toHaveBeenCalled();
  await capture.finish(driver, writer);
  expect(writer.write.mock.calls[1][0].data.claudeInventory).toEqual(final);
  expect(evidence.finish).toHaveBeenCalledWith("handle", final, driver);
  expect(fetch).toHaveBeenCalledTimes(3);
});

it.each([403, 404, 200])("does not republish a prior step on a denied or empty final read (%i)", async (status) => {
  const snapshot = {source:"hosted",attempts:[{id:crypto.randomUUID(),entries:[],empty:true}]};
  vi.stubEnv("CONVEX_HTTP_URL", "https://example.test");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json(snapshot))
    .mockResolvedValueOnce(Response.json(null, { status })));
  const { capture, driver, writer, evidence } = fixture();
  capture.bindHosted("handle", "run");
  capture.step(driver, writer);
  await vi.waitFor(() => expect(writer.write).toHaveBeenCalledOnce());
  await capture.finish(driver, writer);
  expect(writer.write).toHaveBeenCalledOnce();
  expect(evidence.finish).not.toHaveBeenCalled();
  expect(driver.buildPersistedTrace().claudeInventory).toBeUndefined();
});

it("reads but does not save hosted evidence before the stream driver exists", async () => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://example.test");
  const { capture } = fixture();
  const snapshot = {
    source: "hosted",
    attempts: [{ id: crypto.randomUUID(), entries: [], empty: true }],
  };
  const fetch = vi.fn().mockResolvedValue(Response.json(snapshot));
  vi.stubGlobal("fetch", fetch);
  capture.bindHosted("handle", "segment");
  expect(await capture.finish()).toBeUndefined();
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
    projectId: "project",
    sessionId: "session",
    turnId: "turn",
    handle: "handle",
    runId: "segment",
  });
});

it("stages a Stop before the stream driver exists with the trace it saves", async () => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://example.test");
  const { capture, evidence } = fixture();
  const snapshot = {
    source: "hosted",
    attempts: [{ id: crypto.randomUUID(), entries: [], empty: true }],
  };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(snapshot)));
  capture.bindHosted("handle", "segment");
  const stopped = { turnId: "turn", promptIndex: 2, traceBaseMs: 5 };
  expect(await capture.finish(undefined, undefined, stopped)).toBeUndefined();
  expect(evidence.finish).toHaveBeenCalledExactlyOnceWith("handle", snapshot, stopped);
});

it("ignores unsupported and wrong-source snapshots", async () => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://example.test");
  for (const shape of [{ source: "local" }, { source: "hosted", version: 9 }]) {
    const { capture, driver, writer } = fixture();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          ...shape,
          attempts: [{ id: crypto.randomUUID(), entries: [], empty: true }],
        }),
      ),
    );
    capture.bindHosted("handle", "segment");
    await capture.finish(driver, writer);
    expect(writer.write).not.toHaveBeenCalled();
    expect(driver.buildPersistedTrace().claudeInventory).toBeUndefined();
  }
});

it("bounds cleanup authorization and never sends a late request", async () => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://example.test");
  const auth = Promise.withResolvers<string>();
  const { capture } = fixture(() => auth.promise);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  capture.bindHosted("handle", "segment");
  const timeout = new AbortController();
  const deadline = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(timeout.signal);
  try {
    const final = capture.finish();
    timeout.abort();
    expect(await final).toBeUndefined();
    auth.resolve("fixture");
    await auth.promise;
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    deadline.mockRestore();
  }
});

it("keeps the saved list when the live connection closes", async () => {
  const { capture, driver, writer, send } = fixture();
  writer.write.mockImplementation(() => {
    throw new Error("closed");
  });
  send({ tools: [] });
  await capture.finish(driver, writer);
  expect(driver.buildPersistedTrace().claudeInventory?.attempts[0].empty).toBe(
    true,
  );
});

it("retains a concurrent step as partial when the final read fails", async () => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://example.test");
  const { capture, driver, writer } = fixture();
  const snapshot = {
    source: "hosted",
    attempts: [{ id: crypto.randomUUID(), entries: [], empty: true }],
  };
  const first = Promise.withResolvers<Response>();
  const fetch = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(new Response(null, {status:503}));
  vi.stubGlobal("fetch", fetch);
  capture.bindHosted("handle", "segment");
  capture.step(driver, writer);
  const finished = capture.finish(driver, writer);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  first.resolve(Response.json(snapshot));
  expect(await finished).toBeUndefined();
  expect(writer.write.mock.calls[0][0].data.claudeInventory).toEqual({ ...snapshot, partial: true });
  expect(writer.write).toHaveBeenCalledOnce();
});
