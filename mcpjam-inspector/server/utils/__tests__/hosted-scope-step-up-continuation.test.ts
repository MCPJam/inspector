import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  create: vi.fn(),
  claim: vi.fn(),
  markWire: vi.fn(),
  finalize: vi.fn(),
  cancel: vi.fn(),
  scrub: vi.fn(),
}));

vi.mock("../mrtr-continuation-state.js", () => ({
  createContinuation: store.create,
  claimContinuation: store.claim,
  markContinuationWireStarted: store.markWire,
  finalizeContinuation: store.finalize,
  cancelContinuation: store.cancel,
  scrubContinuation: store.scrub,
}));

import {
  buildHostedScopeStepUpCancellation,
  buildHostedScopeStepUpResume,
  createHostedScopeStepUpContinuation,
  checkResumeCredentialBinding,
} from "../hosted-scope-step-up-continuation.js";

function manager() {
  return {
    getInitializationInfo: () => ({
      protocolVersion: "2026-07-28",
      serverCapabilities: { tools: {} },
      serverVersion: { name: "bench", version: "1" },
    }),
    getServerConfig: () => ({ url: "https://bench.example/mcp" }),
  } as any;
}

describe("hosted scope step-up continuation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.create.mockResolvedValue({
      ok: true,
      continuationId: "continuation-1",
      status: "awaiting_input",
      round: 0,
      stateVersion: 0,
      expiresAt: Date.now() + 600_000,
      createdAt: Date.now(),
      idempotent: false,
    });
    store.markWire.mockResolvedValue({ ok: true, attempt: 1 });
    store.finalize.mockResolvedValue({
      ok: true,
      stateVersion: 1,
      status: "completed",
    });
    store.cancel.mockResolvedValue({ ok: true, status: "indeterminate" });
    store.scrub.mockResolvedValue({ ok: true });
  });

  it("stores exact arguments server-side and emits only an opaque event", async () => {
    const event = await createHostedScopeStepUpContinuation({
      bearer: "bearer",
      authPrincipal: "user-1",
      projectId: "project-1",
      chatSessionId: "chat-1",
      manager: manager(),
      serverName: "Auth Bench",
      info: {
        serverId: "server-1",
        toolCallId: "call-1",
        requiredScope: "bench:write",
      },
      toolName: "bench_write",
      toolInput: { value: 7 },
    });

    expect(event).toMatchObject({
      continuationId: expect.any(String),
      serverId: "server-1",
      serverName: "Auth Bench",
      toolCallId: "call-1",
      operation: { method: "tools/call", operation: "bench_write" },
    });
    expect(event).not.toHaveProperty("toolInput");
    expect(store.create).toHaveBeenCalledWith(
      "bearer",
      expect.objectContaining({
        projectId: "project-1",
        chatSessionId: "chat-1",
        serverId: "server-1",
        operationId: "call-1",
        operationMethod: "tools/call",
        resumeState: expect.stringContaining('"toolName":"bench_write"'),
      }),
      undefined
    );
  });

  it.each([
    [false, "acct-b"],
    [true, undefined],
  ])("an implicit login (%s) stays in the saved state, never on the event", async (implicit, onEvent) => {
    const event = await createHostedScopeStepUpContinuation({
      bearer: "bearer",
      authPrincipal: "user-1",
      projectId: "project-1",
      chatSessionId: "chat-1",
      manager: manager(),
      connectionId: "acct-b",
      ...(implicit ? { connectionImplicit: true } : {}),
      info: {
        serverId: "server-1",
        toolCallId: "call-1",
        requiredScope: "bench:write",
      },
      toolName: "bench_write",
      toolInput: { value: 7 },
    });
    expect(event.connectionId).toBe(onEvent);
    const saved = store.create.mock.calls[0][1];
    const { state } = JSON.parse(saved.resumeState);
    expect(state.connectionId).toBe("acct-b");
  });

  it("claims once, fences the wire, executes the saved call, and completes", async () => {
    await createHostedScopeStepUpContinuation({
      bearer: "bearer",
      authPrincipal: "user-1",
      projectId: "project-1",
      chatSessionId: "chat-1",
      manager: manager(),
      info: {
        serverId: "server-1",
        toolCallId: "call-1",
        requiredScope: "bench:write",
      },
      toolName: "bench_write",
      toolInput: { value: 7 },
    });
    const createBody = store.create.mock.calls[0][1];
    store.claim.mockResolvedValue({
      ok: true,
      status: "resuming",
      stateVersion: 0,
      state: {
        continuationId: "continuation-1",
        serverId: "server-1",
        operationId: "call-1",
        operationMethod: "tools/call",
        sideEffecting: true,
        negotiatedEra: "2026-07-28",
        projectId: "project-1",
        chatSessionId: "chat-1",
        resumeState: createBody.resumeState,
        round: 0,
        maxRounds: 1,
        attempt: 0,
      },
    });
    const execute = vi.fn().mockResolvedValue({ ok: true });
    const resume = buildHostedScopeStepUpResume({
      request: {
        continuationId: "continuation-1",
        toolCallId: "call-1",
      },
      bearer: "bearer",
      authPrincipal: "user-1",
      projectId: "project-1",
      chatSessionId: "chat-1",
      manager: manager(),
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: "call-1",
              toolName: "bench_write",
              input: { value: 7 },
            },
          ],
        } as any,
      ],
      tools: {
        bench_write: { _serverId: "server-1", execute },
      } as any,
    });

    const result = await resume.resolve(() => {});
    expect(result.kind).toBe("complete");
    expect(store.claim).toHaveBeenCalledTimes(1);
    expect(store.markWire).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(
      { value: 7 },
      expect.objectContaining({ toolCallId: "call-1" })
    );
    expect(store.finalize).toHaveBeenCalledWith(
      "bearer",
      expect.objectContaining({ status: "completed" }),
      undefined
    );
    expect(store.scrub).toHaveBeenCalledTimes(1);
  });

  it("names its pause and repeats the call through the engine's trace wrapper (KES-1101)", async () => {
    const before = Date.now();
    await createHostedScopeStepUpContinuation({
      bearer: "bearer",
      authPrincipal: "user-1",
      projectId: "project-1",
      chatSessionId: "chat-1",
      manager: manager(),
      info: {
        serverId: "server-1",
        toolCallId: "call-1",
        requiredScope: "bench:write",
      },
      toolName: "bench_write",
      toolInput: { value: 7 },
    });
    const { resumeState } = store.create.mock.calls[0][1];
    const { suspendedAt } = JSON.parse(resumeState).state;
    expect(suspendedAt).toBeGreaterThanOrEqual(before);
    store.claim.mockResolvedValue({
      ok: true,
      status: "resuming",
      stateVersion: 0,
      state: {
        continuationId: "continuation-1",
        serverId: "server-1",
        operationId: "call-1",
        operationMethod: "tools/call",
        sideEffecting: true,
        negotiatedEra: "2026-07-28",
        projectId: "project-1",
        chatSessionId: "chat-1",
        resumeState,
        round: 0,
        maxRounds: 1,
        attempt: 0,
      },
    });
    const execute = vi.fn().mockResolvedValue({ ok: true });
    const traced = vi.fn();
    // A pass-through wrapper, so the lent tool must be the one that marks
    // the wire and runs the original.
    const traceTools = vi.fn((tools: Record<string, any>) =>
      Object.fromEntries(
        Object.entries(tools).map(([name, tool]) => [
          name,
          {
            ...tool,
            execute: (...args: unknown[]) => {
              traced(...args);
              return tool.execute(...args);
            },
          },
        ]),
      ),
    );
    const paused = vi.fn();
    const resume = buildHostedScopeStepUpResume({
      request: { continuationId: "continuation-1", toolCallId: "call-1" },
      bearer: "bearer",
      authPrincipal: "user-1",
      projectId: "project-1",
      chatSessionId: "chat-1",
      manager: manager(),
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: "call-1",
              toolName: "bench_write",
              input: { value: 7 },
            },
          ],
        } as any,
      ],
      tools: { bench_write: { _serverId: "server-1", execute } } as any,
    });

    const result = await resume.resolve(() => {}, {
      traceTools: traceTools as any,
      paused,
    });

    expect(result.kind).toBe("complete");
    expect(paused).toHaveBeenCalledWith({
      reason: "scope_step_up",
      pausedAt: suspendedAt,
    });
    expect(traceTools).toHaveBeenCalledWith({
      bench_write: expect.objectContaining({ execute: expect.any(Function) }),
    });
    expect(traced).toHaveBeenCalledWith(
      { value: 7 },
      expect.objectContaining({ toolCallId: "call-1" }),
    );
    expect(store.markWire).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("resolves OAuth denial as a tool error without starting the tool", async () => {
    store.cancel.mockResolvedValue({ ok: true, status: "cancelled" });
    const cancellation = buildHostedScopeStepUpCancellation({
      request: {
        continuationId: "continuation-1",
        toolCallId: "call-1",
      },
      bearer: "bearer",
      tools: {
        bench_write: { _serverId: "server-1", execute: vi.fn() },
      } as any,
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: "call-1",
              toolName: "bench_write",
              input: { value: 7 },
            },
          ],
        } as any,
      ],
    });

    const result = await cancellation.resolve(() => {});
    expect(result).toMatchObject({
      kind: "recover",
      toolResultMessage: {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "bench_write",
          },
        ],
      },
    });
    expect(store.cancel).toHaveBeenCalledWith("bearer", {
      continuationId: "continuation-1",
      reason: "authorization was not completed",
    });
    expect(store.markWire).not.toHaveBeenCalled();
    expect(store.scrub).toHaveBeenCalledTimes(1);
  });
  it("does not replay under another account after the saved connection is deleted", async () => {
    await createHostedScopeStepUpContinuation({
      bearer: "bearer",
      authPrincipal: "user-1",
      projectId: "project-1",
      chatSessionId: "chat-1",
      manager: manager(),
      connectionId: "account-b",
      info: {
        serverId: "server-1",
        toolCallId: "call-1",
        requiredScope: "write",
      },
      toolName: "write",
      toolInput: { account: "account-b", value: 7 },
    });
    const saved = store.create.mock.calls[0][1];
    store.claim.mockResolvedValue({
      ok: true,
      status: "resuming",
      stateVersion: 0,
      state: { ...saved, resumeState: saved.resumeState },
    });
    const execute = vi.fn();
    const resume = buildHostedScopeStepUpResume({
      request: { continuationId: "continuation-1", toolCallId: "call-1" },
      bearer: "bearer",
      authPrincipal: "user-1",
      projectId: "project-1",
      chatSessionId: "chat-1",
      manager: manager(),
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: "call-1",
              toolName: "write",
              input: { account: "account-b", value: 7 },
            },
          ],
        },
      ] as any,
      tools: {
        write: {
          _serverId: "server-1",
          execute,
          _connectionForInput: () => ({
            serverId: "server-1",
            connectionId: "account-a",
            label: "A",
          }),
        },
      } as any,
    });
    expect(await resume.resolve(() => {})).toMatchObject({
      kind: "halted",
      outcome: "failed",
    });
    expect(execute).not.toHaveBeenCalled();
    expect(store.markWire).not.toHaveBeenCalled();
  });
});

describe("checkResumeCredentialBinding", () => {
  it("allows the first binding when the call used no credential", () => {
    expect(checkResumeCredentialBinding(undefined, "new-personal")).toEqual({
      ok: true,
      firstBinding: true,
    });
    expect(checkResumeCredentialBinding(undefined, undefined)).toEqual({
      ok: true,
      firstBinding: true,
    });
  });

  it("resumes only on the very credential the call used", () => {
    expect(checkResumeCredentialBinding("c1", "c1")).toEqual({
      ok: true,
      firstBinding: false,
    });
  });

  it("refuses an account switch, a replaced credential, or none at all", () => {
    expect(checkResumeCredentialBinding("c1", "c2")).toEqual({ ok: false });
    expect(checkResumeCredentialBinding("c1", undefined)).toEqual({ ok: false });
  });
});
