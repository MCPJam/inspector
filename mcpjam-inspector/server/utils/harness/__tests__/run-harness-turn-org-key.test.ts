/**
 * A harness turn on the ORGANIZATION'S own provider key: the lease it runs on
 * names the key's credential revision, and a session resumes only state that
 * was produced on the SAME key. A renamed connection keeps its key and
 * resumes; a replaced key starts a fresh runtime session. The committed
 * state is stamped with the revision so the next turn can tell.
 *
 * The module mocks are the ones `run-harness-turn-hosted-resume.test.ts`
 * drives a turn with, plus an org lease from the broker.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelSelection } from "@mcpjam/sdk/browser";
import type {
  MCPJamEngineErrorEvent,
  MCPJamHandlerOptions,
} from "../../mcpjam-stream-handler";

const harnessState = vi.hoisted(() => ({
  streamParts: [] as Array<Record<string, unknown> & { type?: string }>,
  finalText: "",
  claimedState: null as unknown,
  approvalContinuations: [] as unknown[],
  leaseRevision: "rev_a",
  /** Thrown by the runtime's stream after its parts, when set. */
  streamError: undefined as unknown,
  /** What the backend recorded as the proxy's refusal on the lease. */
  recordedRefusal: undefined as
    | { reason: string; at: number; recovery?: unknown }
    | undefined,
  readRefusal: vi.fn(),
  supportsModel: vi.fn((_modelId: string, _options?: unknown) => true),
  createHarness: vi.fn((_args?: unknown) => ({ harnessId: "claude-code" })),
  toNativeModel: vi.fn((modelId: string, _upstream?: unknown) => modelId),
  createSession: vi.fn(async (_opts?: unknown) => ({
    sessionId: "harness-session-0",
    stop: vi.fn(async () => ({})),
    destroy: vi.fn(async () => {}),
    detach: vi.fn(async () => ({})),
  })),
}));

vi.mock("@ai-sdk/harness/agent", () => ({
  HarnessAgent: class {
    createSession = harnessState.createSession;
    stream = vi.fn(async () => ({
      fullStream: (async function* () {
        for (const part of harnessState.streamParts) {
          yield part;
        }
        if (harnessState.streamError !== undefined) {
          throw harnessState.streamError;
        }
      })(),
      text: Promise.resolve(harnessState.finalText),
    }));
    continueStream = this.stream;
  },
  // WS3: the user's approval decision, when a test sends one.
  collectHarnessAgentToolApprovalContinuations: vi.fn(
    () => harnessState.approvalContinuations,
  ),
}));

vi.mock("../registry.js", async () => ({
  // The snapshot restore reads the runtime's conversation-state declaration.
  harnessConversationState: (
    await vi.importActual<typeof import("../registry.js")>("../registry.js")
  ).harnessConversationState,
  // Broker-only credential delivery (COMP-23): the turn builds dummy auth
  // pointed at the broker proxy; there is no per-adapter resolveAuth anymore.
  buildBrokerDummyAuth: vi.fn(() => ({
    anthropic: {
      apiKey: "",
      authToken: "mcpjam-broker-dummy",
      baseUrl: "https://broker.example",
    },
  })),
  getHarnessAdapter: vi.fn(() => ({
    id: "claude-code",
    displayName: "Claude Code",
    defaultPermissionMode: "allow-all",
    supportsSkills: false,
    mcpDelivery: "mcpjam",
    supportsModel: harnessState.supportsModel,
    modelSupport: vi.fn(() => ({ reason: "no evidence row admits it" })),
    createHarness: harnessState.createHarness,
    toNativeModel: harnessState.toNativeModel,
    parseToolName: vi.fn((toolName: string) => ({ toolName })),
  })),
}));

vi.mock("../resolve-sandbox.js", () => ({
  resolveHarnessSandbox: vi.fn(async () => ({
    computerId: "computer-1",
    sandboxId: "sandbox-1",
  })),
}));

vi.mock("../e2b-sandbox-provider.js", () => ({
  createE2BHarnessSandboxProvider: vi.fn(() => ({
    sandboxId: "sandbox-1",
  })),
}));

vi.mock("../runtime-skills.js", () => ({
  fetchRuntimeSkills: vi.fn(async () => ({ ok: true, skills: [] })),
  skillsFingerprint: vi.fn(() => "empty-skills"),
}));

vi.mock("../reconcile-skill-dirs.js", () => ({
  reconcileSkillDirs: vi.fn(async () => {}),
}));

vi.mock("../harness-session-state.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../harness-session-state.js")>();
  return {
    ...actual,
    claimHarnessSessionState: vi.fn(async () => ({
      ok: true,
      leaseId: "lease-1",
      stateVersion: 1,
      state: harnessState.claimedState,
      fingerprintChanged: false,
    })),
    commitHarnessSessionState: vi.fn(async () => true),
    heartbeatHarnessSessionState: vi.fn(async () => "ok"),
    releaseHarnessSessionState: vi.fn(async () => {}),
  };
});

vi.mock("../harness-model-broker.js", () => ({
  revokeHarnessModelBroker: vi.fn(async () => {}),
  startHarnessModelBroker: vi.fn(async () => ({
    ok: true,
    proxyBaseUrl: "https://broker.example",
    orgUpstream: {
      credentialSource: "org",
      profile: "anthropic-native",
      nativeModelId: "claude-sonnet-4-5",
      credentialRevision: harnessState.leaseRevision,
    },
  })),
}));
vi.mock("../harness-box-reservation.js", () => ({
  reserveHarnessBox: vi.fn(async () => ({
    ok: true,
    credentialRevision: harnessState.leaseRevision,
  })),
  releaseHarnessBoxReservation: vi.fn(async () => ({ ok: true })),
}));

vi.mock("../mcp-config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../mcp-config.js")>();
  return {
    ...actual,
    buildHarnessMcpJson: vi.fn(() => ({ mcpServers: {} })),
    harnessServerInputFromConfig: vi.fn(),
    harnessServerKeyToName: vi.fn((key: string) => key),
  };
});

import { runHarnessTurn } from "../run-harness-turn";
import { commitHarnessSessionState } from "../harness-session-state.js";
import { startHarnessModelBroker } from "../harness-model-broker.js";
import { reserveHarnessBox } from "../harness-box-reservation.js";
import { stampOrgCredentialRevision } from "../org-credential-continuity";
import { classifyEvalInfraError } from "../../../services/evals/infra-error-classification";
import { runStopRefusal } from "../../../../shared/credit-exhaustion";

const ADAPTER_STATE = {
  type: "resume-session",
  harnessId: "claude-code",
  specificationVersion: "harness-v1",
  data: { claudeSessionId: "claude-1" },
};

const ORG_SELECTION: ModelSelection = {
  source: "org",
  modelId: "anthropic/claude-sonnet-4.5",
  connectionRef: { kind: "orgProvider", id: "conn_1" },
  fallback: { provider: "none", model: "none" },
};

/** A turn on the org row, typed: overrides replace any field. */
function options(
  overrides: Partial<MCPJamHandlerOptions> = {},
): MCPJamHandlerOptions {
  return {
    messages: [{ role: "user", content: [{ type: "text", text: "hello?" }] }],
    tools: {},
    // The org row's own (native) id; the selection names the canonical one.
    modelId: "claude-sonnet-4-5",
    provider: "anthropic",
    modelSelection: ORG_SELECTION,
    systemPrompt: "You are Claude Code.",
    authHeader: "Bearer test",
    projectId: "project-1",
    chatSessionId: "chat-1",
    mcpClientManager: { getServerConfig: vi.fn() } as never,
    selectedServers: [],
    requireToolApproval: false,
    sourceType: "direct",
    harness: "claude-code",
    ...overrides,
  };
}

describe("runHarnessTurn on the organization's own key", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "service-token-with-enough-length");
    harnessState.streamParts = [
      { type: "text-delta", delta: "Hi." },
      { type: "finish", finishReason: "stop" },
    ];
    harnessState.finalText = "Hi.";
    harnessState.approvalContinuations = [];
    harnessState.createSession.mockClear();
    harnessState.createHarness.mockClear();
    harnessState.toNativeModel.mockClear();
    vi.mocked(commitHarnessSessionState).mockClear();
    vi.mocked(reserveHarnessBox).mockClear();
    vi.mocked(startHarnessModelBroker).mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    harnessState.claimedState = null;
    harnessState.approvalContinuations = [];
    harnessState.leaseRevision = "rev_a";
    harnessState.streamError = undefined;
    harnessState.recordedRefusal = undefined;
    harnessState.readRefusal.mockClear();
    harnessState.supportsModel.mockReset();
    harnessState.supportsModel.mockReturnValue(true);
  });

  describe("the turn-time model check", () => {
    const GATEWAY_SELECTION: ModelSelection = {
      source: "org",
      modelId: "custom:litellm/claude-sonnet-4.5",
      nativeModelId: "claude-sonnet-4.5",
      connectionRef: { kind: "orgProvider", id: "conn_gw" },
      fallback: { provider: "none", model: "none" },
    };

    it("leaves a gateway model to lease start, which judges the model it maps to", async () => {
      harnessState.supportsModel.mockReturnValue(false);
      const result = await runHarnessTurn(
        options({ modelSelection: GATEWAY_SELECTION }),
        "ui",
      );
      await result.response!.text();
      expect(harnessState.supportsModel).not.toHaveBeenCalled();
      expect(vi.mocked(startHarnessModelBroker).mock.lastCall?.[0]).toMatchObject({
        modelSelection: { modelId: "custom:litellm/claude-sonnet-4.5" },
      });
    });

    it("still refuses a vendor model the evidence rules out", async () => {
      harnessState.supportsModel.mockReturnValue(false);
      const result = await runHarnessTurn(options(), "ui");
      await result.response?.text();
      expect(harnessState.supportsModel).toHaveBeenCalledWith(
        "anthropic/claude-sonnet-4.5",
        expect.anything(),
      );
      expect(startHarnessModelBroker).not.toHaveBeenCalled();
    });
  });

  describe("a turn the model proxy refused", () => {
    // The backend's refusal read-back: the reason the proxy recorded on the
    // run's lease, behind the real `readHarnessLeaseRefusal`.
    beforeEach(() => {
      vi.stubEnv("CONVEX_HTTP_URL", "https://convex.example");
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string | URL, init?: RequestInit) => {
          if (!String(url).endsWith("/web/harness/model-broker/refusal")) {
            return new Response(null, { status: 404 });
          }
          const headers = new Headers(init?.headers);
          harnessState.readRefusal({
            authorization: headers.get("authorization"),
            body: JSON.parse(String(init?.body)),
          });
          return Response.json(
            harnessState.recordedRefusal
              ? { ok: true, refusal: harnessState.recordedRefusal }
              : { ok: true },
          );
        }),
      );
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    async function failedTurn() {
      const events: MCPJamEngineErrorEvent[] = [];
      const result = await runHarnessTurn(
        options({ onEngineError: (event) => events.push(event) }),
        "ui",
      );
      await result.response!.text();
      return events;
    }
    it("delivers the recorded refusal code in the browser stream", async () => {
      harnessState.streamParts = [{ type: "start-step" }];
      harnessState.streamError = new Error("Model access refused");
      harnessState.recordedRefusal = {
        reason: "byok_credential_rejected",
        at: Date.now() + 60_000,
      };
      const result = await runHarnessTurn(options(), "ui");
      const body = await result.response!.text();
      const chunks = body.split("\n")
        .filter((line) => line.startsWith("data: {") )
        .map((line) => JSON.parse(line.slice(6)));
      const error = chunks.find((chunk) => chunk.type === "error");
      expect(JSON.parse(error.errorText)).toEqual({
        message: "Model access refused",
        code: "byok_credential_rejected",
      });
    });

    it("explains a recorded spend refusal instead of streaming the bare conflict", async () => {
      harnessState.streamParts = [{ type: "start-step" }];
      harnessState.streamError = new Error("409 Conflict");
      harnessState.recordedRefusal = {
        reason: "spend_admission",
        at: Date.now() + 60_000,
      };
      const result = await runHarnessTurn(options({ modelSelection: undefined }), "ui");
      const body = await result.response!.text();
      const chunks = body.split("\n")
        .filter((line) => line.startsWith("data: {"))
        .map((line) => JSON.parse(line.slice(6)));
      const error = chunks.find((chunk) => chunk.type === "error");
      expect(JSON.parse(error.errorText)).toEqual({
        message: "Couldn't run Claude Code. Your current plan doesn't cover this request with the credits available. Choose another client or ask an organization admin to review your plan and credits.",
        code: "spend_admission",
      });
    });

    // What the hosted Claude Code bridge sends for a model call the proxy
    // answered with its refusal status: a typed provider error carrying only
    // the status — the reason never reaches the sandbox runtime.
    const bridgeRefusalError = {
      name: "HarnessProviderError",
      message: "API Error: 409",
      source: "model",
      httpStatus: 409,
    };

    it("classifies on the reason the proxy recorded, not as a model failure", async () => {
      harnessState.streamParts = [{ type: "start-step" }];
      harnessState.streamError = bridgeRefusalError;
      harnessState.recordedRefusal = {
        reason: "byok_credential_rejected",
        at: Date.now() + 60_000,
      };
      const events = await failedTurn();
      expect(harnessState.readRefusal).toHaveBeenCalledWith({
        authorization: "Bearer test",
        body: { runId: expect.any(String) },
      });
      const infra = events.at(-1)?.infra;
      expect(infra).toEqual({
        source: "harness_runtime",
        code: "byok_credential_rejected",
        httpStatus: 409,
        endpoint: "byok_hosted",
      });
      expect(classifyEvalInfraError(infra as never)).toMatchObject({
        class: "auth",
        layer: "model",
        retryable: false,
      });
    });

    it("the same with no typed evidence at all (a runtime that sends a sentence)", async () => {
      harnessState.streamParts = [{ type: "start-step" }];
      harnessState.streamError = new Error("API Error: 409 Conflict");
      harnessState.recordedRefusal = {
        reason: "org_keys_required",
        at: Date.now() + 60_000,
      };
      const infra = (await failedTurn()).at(-1)?.infra;
      expect(infra).toMatchObject({ code: "org_keys_required" });
      expect(classifyEvalInfraError(infra as never)).toMatchObject({
        class: "configuration",
        layer: "platform",
      });
    });

    it("a retryable reason the turn ended on (the 409) is adopted", async () => {
      harnessState.streamParts = [{ type: "start-step" }];
      harnessState.streamError = bridgeRefusalError;
      harnessState.recordedRefusal = {
        reason: "upstream_unreachable",
        at: Date.now() + 60_000,
      };
      const infra = (await failedTurn()).at(-1)?.infra;
      expect(infra).toMatchObject({
        code: "upstream_unreachable",
        httpStatus: 409,
      });
      expect(classifyEvalInfraError(infra as never)).toMatchObject({
        retryable: true,
      });
    });

    it("a retryable reason without the 409 may be one the CLI retried past: not adopted", async () => {
      harnessState.streamParts = [{ type: "start-step" }];
      harnessState.streamError = new Error("bridge exited");
      harnessState.recordedRefusal = {
        reason: "upstream_unreachable",
        at: Date.now() + 60_000,
      };
      const infra = (await failedTurn()).at(-1)?.infra;
      expect(harnessState.readRefusal).toHaveBeenCalled();
      expect(infra?.code).not.toBe("upstream_unreachable");
    });

    it("a refusal recorded before this turn is not this turn's", async () => {
      harnessState.streamParts = [{ type: "start-step" }];
      harnessState.streamError = bridgeRefusalError;
      harnessState.recordedRefusal = {
        reason: "byok_credential_rejected",
        at: 1,
      };
      const infra = (await failedTurn()).at(-1)?.infra;
      expect(infra).toMatchObject({ httpStatus: 409 });
      expect(infra?.code).toBeUndefined();
    });

    // A spend refusal: the proxy recorded its recovery step beside the
    // reason, and a run stopping on the turn names that step.
    it.each([
      [
        "spending_limit_reached",
        {
          version: 1,
          reason: "allowance_exhausted",
          action: "upgrade_plan",
          actor: "caller",
          plan: "pro",
          url: "https://app.mcpjam.com/organizations/org_1/plans",
        },
      ],
      [
        "wallet_locked",
        {
          version: 1,
          reason: "wallet_locked",
          action: "contact_support",
          actor: "support",
        },
      ],
      [
        "spend_budget_reached",
        {
          version: 1,
          reason: "budget_reached",
          action: "raise_budget",
          actor: "owner_or_admin",
          url: "https://app.mcpjam.com/organizations/org_1/budget",
        },
      ],
      [
        "spend_admission",
        {
          version: 1,
          reason: "insufficient_for_request",
          action: "buy_credits",
          actor: "caller",
          url: "https://app.mcpjam.com/organizations/org_1/billing?topup=open",
        },
      ],
    ])("a %s refusal carries its recovery to the run stop", async (reason, recovery) => {
      harnessState.streamParts = [{ type: "start-step" }];
      harnessState.streamError = bridgeRefusalError;
      harnessState.recordedRefusal = {
        reason,
        at: Date.now() + 60_000,
        recovery,
      };
      const event = (await failedTurn()).at(-1)!;
      expect(event.infra).toMatchObject({ code: reason, httpStatus: 409 });
      expect(JSON.parse(event.rawText!)).toEqual({
        message: "API Error: 409",
        code: reason,
        recovery,
      });
      // How the eval runner reads a failed trial (`iterationError`, then
      // `iterationErrorDetails`).
      expect(
        runStopRefusal({ message: event.message, details: event.rawText }),
      ).toEqual({ recovery });
      expect(classifyEvalInfraError(event.infra as never)).toBeUndefined();
    });

    it("a recorded recovery off an MCPJam origin keeps its step, not its link", async () => {
      harnessState.streamParts = [{ type: "start-step" }];
      harnessState.streamError = bridgeRefusalError;
      harnessState.recordedRefusal = {
        reason: "spending_limit_reached",
        at: Date.now() + 60_000,
        recovery: {
          version: 1,
          reason: "allowance_exhausted",
          action: "buy_credits",
          actor: "caller",
          url: "https://evil.example/topup",
        },
      };
      const event = (await failedTurn()).at(-1)!;
      expect(
        runStopRefusal({ message: event.message, details: event.rawText }),
      ).toEqual({
        recovery: {
          version: 1,
          reason: "allowance_exhausted",
          action: "buy_credits",
          actor: "caller",
        },
      });
    });

    it("a definite provider status stands: no lookup", async () => {
      harnessState.streamParts = [{ type: "start-step" }];
      harnessState.streamError = { ...bridgeRefusalError, httpStatus: 529 };
      harnessState.recordedRefusal = {
        reason: "byok_credential_rejected",
        at: Date.now() + 60_000,
      };
      const infra = (await failedTurn()).at(-1)?.infra;
      expect(harnessState.readRefusal).not.toHaveBeenCalled();
      expect(infra).toMatchObject({ httpStatus: 529 });
    });
  });

  function claimStampedWith(revision: string) {
    harnessState.claimedState = {
      harnessSessionId: "harness-session-0",
      computerId: "computer-1",
      resumeState: stampOrgCredentialRevision(ADAPTER_STATE, revision),
    };
  }

  it("starts with the canonical selection and the current lease revision", async () => {
    const result = await runHarnessTurn(options(), "ui");
    await result.response!.text();
    expect(reserveHarnessBox).not.toHaveBeenCalled();
    expect(vi.mocked(startHarnessModelBroker).mock.lastCall?.[0]).toMatchObject(
      {
        modelId: "anthropic/claude-sonnet-4.5",
        modelSelection: ORG_SELECTION,

      },
    );
  });

  it("runs the runtime natively on the leased model", async () => {
    const result = await runHarnessTurn(options(), "ui");
    await result.response!.text();
    const upstream = {
      profile: "anthropic-native",
      nativeModelId: "claude-sonnet-4-5",
    };
    expect(harnessState.toNativeModel).toHaveBeenCalledWith(
      "anthropic/claude-sonnet-4.5",
      upstream,
    );
    expect(harnessState.createHarness.mock.lastCall?.[0]).toMatchObject({
      upstream,
    });
  });

  it("a normal second turn resumes the stamped state on the same org key", async () => {
    claimStampedWith("rev_a");
    const result = await runHarnessTurn(options(), "ui");
    await result.response!.text();
    // The adapter sees exactly the state it wrote, never the stamp.
    expect(harnessState.createSession).toHaveBeenCalledWith({
      sessionId: "harness-session-0",
      resumeFrom: ADAPTER_STATE,
    });
  });

  it("a replaced key starts fresh instead of resuming the stamped state", async () => {
    claimStampedWith("rev_a");
    harnessState.leaseRevision = "rev_b";
    const result = await runHarnessTurn(options(), "ui");
    await result.response!.text();
    const opts = harnessState.createSession.mock.lastCall?.[0] as
      Record<string, unknown> | undefined;
    expect(opts?.resumeFrom).toBeUndefined();
    expect(opts?.continueFrom).toBeUndefined();
  });

  it("continues a parked approval from the stamped state on the same org key", async () => {
    const paused = {
      type: "continue-turn",
      harnessId: "claude-code",
      specificationVersion: "harness-v1",
      data: { claudeSessionId: "claude-1" },
      pendingToolApprovals: [{ approvalId: "approval-1", toolCallId: "call-1" }],
    };
    harnessState.claimedState = {
      harnessSessionId: "harness-session-0",
      computerId: "computer-1",
      awaitingApproval: true,
      resumeState: stampOrgCredentialRevision(paused, "rev_a"),
    };
    harnessState.approvalContinuations = [
      { approvalId: "approval-1", toolCallId: "call-1", approved: true },
    ];

    const result = await runHarnessTurn(options(), "ui");
    await result.response!.text();

    expect(harnessState.createSession).toHaveBeenCalledWith({
      sessionId: "harness-session-0",
      continueFrom: paused,
    });
  });

  it("commits the session state stamped with the lease's credential revision", async () => {
    const onConversationComplete = vi.fn(async () => ({
      outcome: "saved" as const,
      version: 1,
    }));
    harnessState.leaseRevision = "rev_c";
    const result = await runHarnessTurn(
      options({ onConversationComplete }),
      "ui",
    );
    await result.response!.text();
    await vi.waitFor(() => expect(onConversationComplete).toHaveBeenCalled());
    const commit = (onConversationComplete.mock.lastCall as unknown[])?.[2] as
      { resumeState?: unknown } | undefined;
    // `detach()` returned `{}`: the adapter's state, wrapped with the revision.
    expect(commit?.resumeState).toEqual(
      stampOrgCredentialRevision({}, "rev_c"),
    );
  });

  it("a state never produced on an org key is not resumed by an org turn", async () => {
    harnessState.claimedState = {
      harnessSessionId: "harness-session-0",
      computerId: "computer-1",
      resumeState: ADAPTER_STATE,
    };
    const result = await runHarnessTurn(options(), "ui");
    await result.response!.text();
    const opts = harnessState.createSession.mock.lastCall?.[0] as
      Record<string, unknown> | undefined;
    expect(opts?.resumeFrom).toBeUndefined();
  });
});
