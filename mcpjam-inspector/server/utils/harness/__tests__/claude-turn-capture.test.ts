import { afterEach, expect, it, vi } from "vitest";
import { ClaudeTurnCapture } from "../claude-turn-capture.js";
import { StreamTurnDriver } from "../../stream-turn-driver.js";

function fixture() {
  const driver = new StreamTurnDriver({
    turnId: "turn",
    promptIndex: 0,
    modelId: "model",
    engine: "harness",
    traceBaseMs: 0,
    spans: [],
  });
  const writer = { write: vi.fn() };
  const capture = new ClaudeTurnCapture(
    { sessionId: "session", turnId: "turn" },
    "project",
    async () => "fixture",
  );
  const send = (body: unknown) =>
    capture.observeLocal(Buffer.from(JSON.stringify(body)));
  return { driver, writer, capture, send };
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
    data: { turnId: "turn", claudeInventory: inventory },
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
  expect(driver.buildPersistedTrace().claudeInventory).toEqual(final);
});
