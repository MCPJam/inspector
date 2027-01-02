import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { provisionMock, touchMock, releaseMock, dataPlaneMock, readinessMock } =
  vi.hoisted(() => ({
    provisionMock: vi.fn(),
    touchMock: vi.fn(async () => ({ outcome: "touched" as const })),
    releaseMock: vi.fn(async () => {}),
    dataPlaneMock: vi.fn(() => true),
    readinessMock: vi.fn(),
  }));

vi.mock("../../computers/control-plane-client.js", () => ({
  provisionPlaygroundTerminalSandbox: provisionMock,
  touchSandbox: touchMock,
  releaseSandbox: releaseMock,
  isComputersDataPlaneConfigured: dataPlaneMock,
  getHarnessCredentialReadiness: readinessMock,
}));

vi.mock("../../logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  acquirePlaygroundHarnessBox,
  describePlaygroundBoxRefusal,
  playgroundCredentialRefusal,
  playgroundHarnessBoxReason,
  playgroundHarnessBoxUnavailableReason,
  releaseBoxWhenStreamEnds,
} from "../playground-box.js";

const turn = (overrides: Record<string, unknown> = {}) => ({
  harnessId: "claude-code" as string | undefined,
  localExecution: false,
  isScenarioSession: false,
  comparePane: false,
  ...overrides,
});

describe("playgroundHarnessBoxReason", () => {
  it("gives a plain cloud harness turn the conversation's box", () => {
    expect(playgroundHarnessBoxReason(turn())).toBe("conversation");
    expect(playgroundHarnessBoxReason(turn({ harnessId: "codex" }))).toBe(
      "conversation",
    );
  });

  it("sends a harness on the organization's vendor key to a box", () => {
    expect(playgroundHarnessBoxReason(turn({ harnessId: "cursor" }))).toBe(
      "credential",
    );
  });

  it("sends a compare column to a box of its own", () => {
    expect(playgroundHarnessBoxReason(turn({ comparePane: true }))).toBe(
      "compare",
    );
  });

  it("names the credential first when both apply", () => {
    expect(
      playgroundHarnessBoxReason(
        turn({ harnessId: "cursor", comparePane: true }),
      ),
    ).toBe("credential");
  });

  it("never gives a web client a box, though it is on an external account", () => {
    for (const harnessId of ["claude-web", "chatgpt-web"]) {
      expect(playgroundHarnessBoxReason(turn({ harnessId }))).toBeNull();
      expect(
        playgroundHarnessBoxReason(turn({ harnessId, comparePane: true })),
      ).toBeNull();
    }
  });

  it("never applies to a turn with no harness, a local target, or a scenario", () => {
    for (const overrides of [
      { harnessId: undefined, comparePane: true },
      { harnessId: "cursor", localExecution: true },
      { harnessId: "cursor", isScenarioSession: true },
      { comparePane: true, localExecution: true },
      { comparePane: true, isScenarioSession: true },
    ]) {
      expect(playgroundHarnessBoxReason(turn(overrides))).toBeNull();
    }
  });
});

describe("playgroundCredentialRefusal", () => {
  const ask = { harnessId: "cursor", bearer: "Bearer tok", projectId: "p1" };

  it("refuses a Cursor turn whose org has no key, before any box", async () => {
    readinessMock.mockResolvedValueOnce({
      ok: true,
      value: { readiness: "missing" },
    });
    expect(await playgroundCredentialRefusal(ask)).toBe(
      "Ask an org admin to add a Cursor key in Organization → AI providers.",
    );
    expect(provisionMock).not.toHaveBeenCalled();
  });

  it("passes a turn whose org key is ready, and a harness that needs none", async () => {
    readinessMock.mockResolvedValueOnce({
      ok: true,
      value: { readiness: "ready" },
    });
    expect(await playgroundCredentialRefusal(ask)).toBeNull();
    expect(readinessMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: "p1", harnessId: "cursor" }),
    );
    readinessMock.mockClear();
    expect(
      await playgroundCredentialRefusal({ ...ask, harnessId: "claude-code" }),
    ).toBeNull();
    expect(readinessMock).not.toHaveBeenCalled();
  });

  it("refuses a Cursor model the account no longer offers, and lets the auto model through", async () => {
    readinessMock.mockResolvedValue({
      ok: true,
      value: { readiness: "ready", modelAvailable: false },
    });
    expect(
      await playgroundCredentialRefusal({ ...ask, modelId: "cursor/gone" }),
    ).toBe("Cursor no longer offers this model. Choose another model for this client.");
    expect(readinessMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ modelId: "cursor/gone" }),
    );
    expect(
      await playgroundCredentialRefusal({ ...ask, modelId: "cursor/auto" }),
    ).toBeNull();
    readinessMock.mockReset();
  });
});

describe("playgroundHarnessBoxUnavailableReason", () => {
  afterEach(() => dataPlaneMock.mockReturnValue(true));

  it("is null on a computers data plane", () => {
    expect(playgroundHarnessBoxUnavailableReason("cursor", "credential")).toBe(
      null,
    );
  });

  it("names the harness and the reason when this server cannot run a box", () => {
    dataPlaneMock.mockReturnValue(false);
    expect(
      playgroundHarnessBoxUnavailableReason("cursor", "credential"),
    ).toMatch(/cursor harness signs in with your own account/);
    expect(
      playgroundHarnessBoxUnavailableReason("claude-code", "compare"),
    ).toMatch(/Compare columns each run the claude-code harness/);
  });
});

describe("describePlaygroundBoxRefusal", () => {
  it("keeps a cap's own sentence and 429", () => {
    expect(
      describePlaygroundBoxRefusal("cursor", "credential", {
        status: 429,
        error: "Live Playground computer limit (4) reached.",
        code: "user_terminal_cap",
      }),
    ).toEqual({
      status: 429,
      message: "Live Playground computer limit (4) reached.",
      code: "user_terminal_cap",
    });
  });

  it("turns an older control plane's bare refusal code into a sentence", () => {
    const refused = describePlaygroundBoxRefusal("cursor", "credential", {
      status: 409,
      error: "environment_unavailable",
    });
    expect(refused.message).not.toMatch(/environment_unavailable/);
    expect(refused.message).toMatch(/environment .* is unavailable/);
    expect(
      describePlaygroundBoxRefusal("cursor", "credential", {
        status: 403,
        error: "not_owner",
      }).message,
    ).toMatch(/belongs to someone else/);
  });

  it("keeps a 403 or 409 and says what could not start", () => {
    const refused = describePlaygroundBoxRefusal("cursor", "credential", {
      status: 409,
      error: "The environment is archived.",
      code: "environment_unavailable",
    });
    expect(refused.status).toBe(409);
    expect(refused.code).toBe("environment_unavailable");
    expect(refused.message).toMatch(
      /couldn't be started: the environment this conversation runs in is unavailable\./,
    );
    expect(
      describePlaygroundBoxRefusal("cursor", "credential", {
        status: 403,
        error: "not_owner",
      }).status,
    ).toBe(403);
  });

  it("answers capacity with a retry hint and anything else with a 502", () => {
    const capacity = describePlaygroundBoxRefusal("cursor", "compare", {
      status: 503,
      error: "at capacity",
      code: "at_capacity",
    });
    expect(capacity.status).toBe(503);
    expect(capacity.message).toMatch(/try again in a moment/);
    const other = describePlaygroundBoxRefusal("cursor", "compare", {
      status: 500,
      error: "boom",
    });
    expect(other.status).toBe(502);
    expect(other.message).toBe("Couldn't start a sandbox. Please try again.");
    expect(
      describePlaygroundBoxRefusal("cursor", "compare", undefined).status,
    ).toBe(502);
  });
});

describe("acquirePlaygroundHarnessBox", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    provisionMock.mockReset();
    touchMock.mockClear();
    releaseMock.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  const args = {
    bearer: "tok",
    projectId: "p1",
    chatSessionId: "c1",
  };

  it("provisions through the control plane and hands back a binding", async () => {
    provisionMock.mockResolvedValue({
      ok: true,
      value: {
        sandboxRowId: "row",
        sandboxId: "sbx",
        workdir: "/home/user",
        idleMs: 5 * 60_000,
      },
    });
    const result = await acquirePlaygroundHarnessBox({
      ...args,
      projectEnvironmentId: "env_1",
    });
    expect(provisionMock).toHaveBeenCalledWith({
      bearer: "tok",
      projectId: "p1",
      chatSessionId: "c1",
      projectEnvironmentId: "env_1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.box.surface).toBe("playground");
    expect(result.box.binding).toEqual({
      sandboxRowId: "row",
      sandboxId: "sbx",
      runtimeKind: "terminal",
      workdir: "/home/user",
      idleMs: 5 * 60_000,
    });
    await result.box.release();
  });

  it("hands the harness the ceiling of a box that pauses, and none from an older backend", async () => {
    const retainUntil = Date.now() + 4 * 60 * 60_000;
    provisionMock.mockResolvedValueOnce({
      ok: true,
      value: {
        sandboxRowId: "row",
        sandboxId: "sbx",
        idleMs: 5 * 60_000,
        retainUntil,
      },
    });
    const kept = await acquirePlaygroundHarnessBox(args);
    if (!kept.ok) throw new Error("expected a box");
    expect(kept.box.binding).toMatchObject({ idleMs: 5 * 60_000, retainUntil });
    await kept.box.release();

    provisionMock.mockResolvedValueOnce({
      ok: true,
      value: { sandboxRowId: "row", sandboxId: "sbx", idleMs: 5 * 60_000 },
    });
    const older = await acquirePlaygroundHarnessBox(args);
    if (!older.ok) throw new Error("expected a box");
    expect(older.box.binding).not.toHaveProperty("retainUntil");
    await older.box.release();
  });

  it("keeps the box alive across a turn longer than its idle window, then leaves it for the next turn", async () => {
    provisionMock.mockResolvedValue({
      ok: true,
      value: { sandboxRowId: "row", sandboxId: "sbx", idleMs: 5 * 60_000 },
    });
    const result = await acquirePlaygroundHarnessBox(args);
    if (!result.ok) throw new Error("expected a box");
    // The backend's 5-minute window: the heartbeat is a quarter of it.
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(touchMock.mock.calls.length).toBe(12);
    expect(touchMock).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxRowId: "row", sandboxId: "sbx" }),
    );
    const beats = touchMock.mock.calls.length;
    await result.box.release();
    // One last touch says the turn is over (so the box is evictable at the
    // member's cap), and then nothing.
    expect(touchMock.mock.calls.length).toBe(beats + 1);
    expect(
      (touchMock.mock.calls.at(-1) as unknown[] | undefined)?.[0],
    ).toMatchObject({
      sandboxRowId: "row",
      sandboxId: "sbx",
      ended: true,
    });
    await result.box.release();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(touchMock.mock.calls.length).toBe(beats + 1);
    // A conversation box is never torn down by its own turn.
    expect(releaseMock).not.toHaveBeenCalled();
  });

  it("stops beating when the turn's signal aborts, and leaves the box", async () => {
    provisionMock.mockResolvedValue({
      ok: true,
      value: { sandboxRowId: "row", sandboxId: "sbx", idleMs: 5 * 60_000 },
    });
    const turnAbort = new AbortController();
    const result = await acquirePlaygroundHarnessBox({
      ...args,
      signal: turnAbort.signal,
    });
    if (!result.ok) throw new Error("expected a box");
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    const beats = touchMock.mock.calls.length;
    expect(beats).toBeGreaterThan(0);
    turnAbort.abort();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(touchMock.mock.calls.length).toBe(beats);
    expect(releaseMock).not.toHaveBeenCalled();
  });

  it("says the call took a box prepared before Send, and nothing when the backend did not say so", async () => {
    const box = { sandboxRowId: "row", sandboxId: "sbx", idleMs: 5 * 60_000 };
    provisionMock.mockResolvedValueOnce({
      ok: true,
      value: { ...box, prepared: true },
    });
    const prepared = await acquirePlaygroundHarnessBox(args);
    expect(prepared).toMatchObject({ ok: true, prepared: true });
    if (!prepared.ok) throw new Error("expected a box");
    // The box itself is the same box either way.
    expect(prepared.box.binding).not.toHaveProperty("prepared");
    await prepared.box.release();

    provisionMock.mockResolvedValueOnce({ ok: true, value: box });
    const plain = await acquirePlaygroundHarnessBox(args);
    expect(plain.ok).toBe(true);
    expect(plain).not.toHaveProperty("prepared");
    if (plain.ok) await plain.box.release();
  });

  it("marks only a box taken prepared as one no turn has used", async () => {
    const box = { sandboxRowId: "row", sandboxId: "sbx", idleMs: 5 * 60_000 };
    provisionMock.mockResolvedValueOnce({
      ok: true,
      value: { ...box, prepared: true },
    });
    const prepared = await acquirePlaygroundHarnessBox(args);
    if (!prepared.ok) throw new Error("expected a box");
    expect(prepared.box.binding.unused).toBe(true);
    await prepared.box.release();

    provisionMock.mockResolvedValueOnce({ ok: true, value: box });
    const reused = await acquirePlaygroundHarnessBox(args);
    if (!reused.ok) throw new Error("expected a box");
    expect(reused.box.binding).not.toHaveProperty("unused");
    await reused.box.release();
  });

  it("returns the control plane's refusal untouched", async () => {
    provisionMock.mockResolvedValue({
      ok: false,
      status: 429,
      error: "limit",
      code: "user_terminal_cap",
    });
    const result = await acquirePlaygroundHarnessBox(args);
    expect(result).toEqual({
      ok: false,
      refusal: { status: 429, error: "limit", code: "user_terminal_cap" },
    });
    expect(touchMock).not.toHaveBeenCalled();
  });

  it("keeps the control plane's retry hint on a refusal", async () => {
    provisionMock.mockResolvedValue({
      ok: false,
      status: 503,
      error: "at capacity",
      code: "at_capacity",
      retryAfterMs: 2_500,
    });
    const result = await acquirePlaygroundHarnessBox(args);
    expect(result).toEqual({
      ok: false,
      refusal: {
        status: 503,
        error: "at capacity",
        code: "at_capacity",
        retryAfterMs: 2_500,
      },
    });
  });

  it("turns a throw into a 502 refusal instead of failing the turn's setup", async () => {
    provisionMock.mockRejectedValue(new Error("socket hang up"));
    const result = await acquirePlaygroundHarnessBox(args);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.status).toBe(502);
  });
});

describe("releaseBoxWhenStreamEnds", () => {
  const streamOf = (chunks: string[], error?: Error) =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          const encoder = new TextEncoder();
          for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
          if (error) controller.error(error);
          else controller.close();
        },
      }),
      { status: 202, headers: { "x-test": "1" } },
    );

  it("passes the response through untouched when there is no box", async () => {
    const response = streamOf(["a"]);
    expect(releaseBoxWhenStreamEnds(response, undefined)).toBe(response);
  });

  it("holds the box until the body is fully read, then releases once", async () => {
    const release = vi.fn(async () => {});
    const wrapped = releaseBoxWhenStreamEnds(streamOf(["a", "b"]), { release });
    expect(wrapped.status).toBe(202);
    expect(wrapped.headers.get("x-test")).toBe("1");
    expect(release).not.toHaveBeenCalled();
    expect(await wrapped.text()).toBe("ab");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("releases when the reader walks away", async () => {
    const release = vi.fn(async () => {});
    const wrapped = releaseBoxWhenStreamEnds(streamOf(["a", "b"]), { release });
    await wrapped.body!.cancel("client went away");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("releases when the stream errors, and still surfaces the error", async () => {
    const release = vi.fn(async () => {});
    const wrapped = releaseBoxWhenStreamEnds(
      streamOf(["a"], new Error("engine died")),
      { release },
    );
    await expect(wrapped.text()).rejects.toThrow("engine died");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("releases at once for a response with no body", () => {
    const release = vi.fn(async () => {});
    releaseBoxWhenStreamEnds(new Response(null, { status: 204 }), { release });
    expect(release).toHaveBeenCalledTimes(1);
  });
});
