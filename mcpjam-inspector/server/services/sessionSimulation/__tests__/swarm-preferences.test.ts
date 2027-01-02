import { expect, it, vi } from "vitest";
import { jsonSchema } from "ai";
import { MCPClientManager } from "@mcpjam/sdk";
import { setManagerConnections } from "../../../utils/mcp-connections";
import {
  createPersonaClientDriver,
  createPersonaWidgetToolCallPolicy,
  withPersonaToolApprovals,
} from "../persona-client-driver";
import { SwarmPreferences, swarmPreferenceBinding } from "../swarm-preferences";
import { preferenceSpans } from "../preference-evidence";

const yes = '{"action":"approve"}';
function fixture() {
  const choose = vi.fn(async () => yes);
  const present = vi.fn(async () => {});
  const turn = new AbortController();
  const binding = { account: "a", key: "s", label: "readOnly" };
  const driver = createPersonaClientDriver({
    choose,
    present,
    turnSignal: () => turn.signal,
    preferenceBinding: async () => ({ ...binding }),
  });
  const execute = vi.fn(async (input: unknown) => ({
    input,
    reusedApproval: true,
  }));
  const tools = withPersonaToolApprovals(
    {
      lookup: {
        inputSchema: jsonSchema({ type: "object" }),
        _serverId: "s",
        needsApproval: true,
        execute,
      },
    },
    ["s"],
    driver,
  );
  const read = (id: string) =>
    tools.lookup.execute?.({ key: id }, { toolCallId: id, messages: [] });
  return { driver, choose, present, execute, read, binding, turn };
}

it("repeats the decision, not the result, and never trusts the result marker", async () => {
  const { driver, choose, present, execute, read, binding } = fixture();
  await Promise.all([read("0"), read("1")]);
  for (let i = 2; i <= 65; i++) await read(String(i));
  await read("0");
  expect(execute).toHaveBeenCalledTimes(66);
  expect(execute.mock.calls[65][0]).toEqual({ key: "65" });
  expect(choose).toHaveBeenCalledOnce();
  expect(present).toHaveBeenCalledOnce();
  expect(driver.takeReceipts()).toHaveLength(1);
  const spans = preferenceSpans(
    ["0", "1"].map((id) => ({
      id,
      name: "lookup",
      category: "tool",
      startMs: 0,
      endMs: 1,
      toolCallId: id,
      reusedApproval: true,
    })),
    driver.preferenceEvidence,
  );
  expect(spans.map((span) => span.reusedApproval)).toEqual([undefined, true]);
  binding.label = "destructive";
  await read("write");
  expect(choose).toHaveBeenCalledTimes(2);
});

it.each(["{}", '{"action":"deny"}', '{"action":"approve","extra":1}'])(
  "does not reuse %s",
  async (response) => {
    const { read, execute, choose } = fixture();
    choose.mockResolvedValueOnce(response);
    await read("a");
    await read("b");
    expect(execute).toHaveBeenCalledOnce();
    expect(choose).toHaveBeenCalledTimes(2);
  },
);

it("rechecks the binding after presentation and never applies stale answers", async () => {
  const { binding, read, choose, present, execute } = fixture();
  present.mockImplementationOnce(async () => {
    binding.account = "changed";
  });
  await read("first");
  present.mockRejectedValueOnce(new Error("closed"));
  await read("second");
  await read("third");
  expect(choose).toHaveBeenCalledTimes(3);
  expect(execute).toHaveBeenCalledTimes(2);
});

it("cancels a queued read before the first answer and expires the in-flight approval", async () => {
  const { driver, choose, read, execute, turn } = fixture();
  choose.mockImplementationOnce(() => new Promise(() => {}));
  const pending = read("first");
  await vi.waitFor(() => expect(choose).toHaveBeenCalledOnce());
  const abort = new AbortController();
  const queued = driver.approve("lookup", "s", "second", abort.signal);
  abort.abort();
  await expect(queued).resolves.toBe(false);
  turn.abort();
  await pending;
  expect(execute).not.toHaveBeenCalled();
  expect(driver.takeReceipts()).toMatchObject([{ outcome: "expired" }]);
});

function managerFixture() {
  const generation = {};
  const listTools = vi.fn(async () => ({
    tools: [
      {
        name: "lookup",
        inputSchema: { type: "object" },
        annotations: { readOnlyHint: true },
      },
    ],
  }));
  const manager = Object.assign(new MCPClientManager(), {
    getManagedClient: vi.fn(() => generation),
    listTools,
  });
  const choose = vi.fn(async () => yes);
  const selected = ["s", "other"];
  const signal = new AbortController().signal;
  const driver = createPersonaClientDriver({
    choose,
    turnSignal: () => signal,
    present: async () => {},
    preferenceBinding: swarmPreferenceBinding(
      () => manager,
      () => selected,
    ),
  });
  return { manager, driver, choose, selected, listTools };
}

it("uses the actual routed account, asks on remaps, and forgets A after A → B → A", async () => {
  const { manager, driver, choose, listTools } = managerFixture();
  const accounts = ["a", "b"].map((key) => ({
    serverId: "s",
    key,
    connectionId: key,
    label: key,
  }));
  setManagerConnections(manager, { s: accounts });
  const approve = (id: string, index: number) =>
    driver.approve(
      "lookup",
      "s",
      id,
      undefined,
      { link_id: "untrusted" },
      { connectionForInput: () => accounts[index] },
    );
  for (const [i, account] of [0, 0, 1, 0].entries())
    expect(await approve(String(i), account)).toBe(true);
  expect(choose).toHaveBeenCalledTimes(3);
  expect(listTools).toHaveBeenCalledWith(
    "b",
    undefined,
    expect.objectContaining({ cacheMode: "bypass" }),
  );
  setManagerConnections(manager, {
    s: [{ ...accounts[0], connectionId: "new" }],
  });
  expect(await approve("stale", 0)).toBe(true);
  expect(choose).toHaveBeenCalledTimes(4);
});

it("checks metadata, connection, input and server on every invocation", async () => {
  const { manager, driver, choose, selected, listTools } = managerFixture();
  const approve = (id: string, server = "s") =>
    driver.approve("lookup", server, id);
  await approve("a");
  await approve("b", "other");
  expect(await approve("a")).toBe(false);
  expect(await driver.approve("lookup", "s", undefined)).toBe(false);
  expect(
    await driver.approve("lookup", "s", "large", undefined, {
      a: "x".repeat(5001),
    }),
  ).toBe(false);
  manager.getManagedClient.mockReturnValue({});
  await approve("c");
  const normal = await listTools();
  for (const annotations of [
    {},
    { readOnlyHint: false },
    { readOnlyHint: true, destructiveHint: true },
  ]) {
    listTools.mockResolvedValue({
      tools: [{ ...normal.tools[0], annotations }],
    });
    await approve(crypto.randomUUID());
    await approve(crypto.randomUUID());
  }
  listTools.mockResolvedValue(normal);
  await approve("d");
  expect(choose).toHaveBeenCalledTimes(9);
  selected.length = 0;
  expect(await approve("e")).toBe(true);
  expect(choose).toHaveBeenCalledTimes(10);
});

it.each([false, true])("honors the host's model-only App policy (blocked: %s)", async (blockModelOnlyCalls) => {
  const { manager, driver, choose, selected, listTools } = managerFixture();
  const { tools } = await listTools();
  const modelOnly = { ...tools[0], _meta: { ui: { visibility: ["model"] } } };
  listTools.mockResolvedValue({ tools: [modelOnly] });
  const policy = createPersonaWidgetToolCallPolicy({
    manager,
    driver,
    selectedServerIds: selected,
    requireToolApproval: true,
    blockModelOnlyCalls,
  });
  const dispatch = vi.fn(async () => ({}));
  await policy("s", "lookup", {}, dispatch);
  await policy("s", "lookup", { key: 2 }, dispatch);
  expect(dispatch).toHaveBeenCalledTimes(blockModelOnlyCalls ? 0 : 2);
  expect(choose).toHaveBeenCalledTimes(blockModelOnlyCalls ? 0 : 1);
});

it("records only current App dispatches and never echoes a forged marker", async () => {
  const { manager, driver, choose, selected } = managerFixture();
  const policy = createPersonaWidgetToolCallPolicy({
    manager,
    driver,
    selectedServerIds: selected,
    requireToolApproval: true,
  });
  const dispatch = vi.fn(async () => ({ reusedApproval: true }));
  await policy("s", "lookup", {}, dispatch);
  await policy("s", "lookup", { key: 2 }, dispatch);
  await policy("s", "lookup", {}, dispatch, () => false);
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(choose).toHaveBeenCalledOnce();
  expect(driver.preferenceEvidence.apps).toMatchObject([
    { serverId: "s", toolName: "lookup" },
  ]);
});

it("keeps the preference across prompts but not a new session on the same client", async () => {
  const first = fixture();
  await first.read("first");
  first.driver.resetPreferenceEvidence();
  await first.read("later");
  expect(first.choose).toHaveBeenCalledOnce();
  expect(first.driver.preferenceEvidence.calls.has("later")).toBe(true);
  const next = fixture();
  await next.read("first");
  expect(next.choose).toHaveBeenCalledOnce();
  expect(next.driver.preferenceEvidence.calls.size).toBe(0);
});

it("asks on failed label lookups and keeps an explicit answer without caching it", async () => {
  const { driver, choose, listTools } = managerFixture();
  const approve = (id: string) => driver.approve("lookup", "s", id);
  listTools.mockRejectedValueOnce(new Error("unavailable"));
  expect(await approve("before")).toBe(true);
  listTools.mockResolvedValueOnce(await listTools()).mockRejectedValueOnce(new Error("offline"));
  expect(await approve("after")).toBe(true);
  expect(await approve("retry")).toBe(true);
  expect(choose).toHaveBeenCalledTimes(3);
});

it("asks for every native call without an unambiguous account", async () => {
  const { manager, driver, choose } = managerFixture();
  setManagerConnections(manager, {
    s: ["s", "other"].map(key => ({ serverId: "s", key, label: key, connectionId: key })),
  });
  for (const id of ["first", "second"]) {
    expect(await driver.approve("lookup", "s", id)).toBe(true);
  }
  expect(choose).toHaveBeenCalledTimes(2);
});

it.each(["before", "after"])("bounds a hung lookup %s a yes and releases queued calls", async (phase) => {
  vi.useFakeTimers();
  try {
    const { driver, choose, listTools } = managerFixture();
    if (phase === "after") listTools.mockResolvedValueOnce(await listTools());
    let rejectLate!: (error: Error) => void;
    listTools.mockImplementationOnce(() => new Promise((_, reject) => { rejectLate = reject; }));
    const first = driver.approve("lookup", "s", "first");
    const second = driver.approve("lookup", "s", "second");
    await vi.advanceTimersByTimeAsync(2000);
    expect(choose).toHaveBeenCalledTimes(2);
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(driver.preferenceEvidence.calls.size).toBe(0);
    rejectLate(new Error("late failure"));
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("releases a hung lookup immediately on caller abort", async () => {
  const { driver, choose, listTools } = managerFixture();
  listTools.mockImplementationOnce(() => new Promise(() => {}));
  const caller = new AbortController();
  const first = driver.approve("lookup", "s", "first", caller.signal);
  await vi.waitFor(() => expect(listTools).toHaveBeenCalledOnce());
  caller.abort();
  expect(await first).toBe(false);
  expect(await driver.approve("lookup", "s", "next")).toBe(true);
  expect(choose).toHaveBeenCalledOnce();
}, 1000);

it.each(["before", "after"])("asks but does not cache when the binding is null %s approval", async phase => {
  const read = { label: "readOnly" };
  const resolve = vi.fn(async (): Promise<typeof read | null> => read);
  if (phase === "after") resolve.mockResolvedValueOnce(read);
  resolve.mockResolvedValueOnce(null);
  const preferences = new SwarmPreferences(resolve);
  const ask = vi.fn(async () => true);
  const mark = vi.fn();
  const call = { serverId: "s", toolName: "lookup", input: {}, signal: new AbortController().signal };
  for (let i = 0; i < 3; i++) {
    await expect(preferences.decide(call, ask, mark)).resolves.toBe(true);
  }
  expect(ask).toHaveBeenCalledTimes(2);
  expect(mark).toHaveBeenCalledOnce();
});

it("propagates unexpected decision errors without poisoning queued calls", async () => {
  const preferences = new SwarmPreferences(async () => ({ label: "readOnly" }));
  const call = { serverId: "s", toolName: "lookup", input: {}, signal: new AbortController().signal };
  const ask = vi.fn(async () => true).mockRejectedValueOnce(new Error("decision failed"));
  const first = preferences.decide(call, ask, vi.fn());
  const next = preferences.decide(call, ask, vi.fn());
  await expect(first).rejects.toThrow("decision failed");
  await expect(next).resolves.toBe(true);
  expect(ask).toHaveBeenCalledTimes(2);
});
