/**
 * The events executor's credential: the claim's job token when the backend
 * sends one, renewed by each checkpoint the backend answers with a fresh
 * token, and the owner's delegated bearer when it sends none.
 */

import { describe, expect, it, vi } from "vitest";
import type { ModelMessage } from "ai";
import type { EventRunClaim, EventRunInput } from "../backend-client.js";
import { executeClaimedEventRun, type EventExecutorDeps } from "../executor.js";
import { bearerNow, type RunBearer } from "../../../utils/run-bearer.js";

function input(): EventRunInput {
  return {
    trigger: {
      id: "trg_1",
      revision: 1,
      name: "Reply",
      instructions: "Reply to every new comment.",
      modelId: null,
      approvalPolicy: "auto_deny",
      maxSteps: 4,
      environmentId: null,
    },
    event: { eventId: "evt_1", name: "comment.created", data: { text: "hi" } },
    subscription: {
      id: "sub_1",
      logicalId: "esub_1",
      generation: 1,
      bindingKey: "b".repeat(64),
      serverId: "srv_1",
      environmentId: null,
    },
  } as EventRunInput;
}

function claim(overrides: Partial<EventRunClaim> = {}): EventRunClaim {
  return {
    run: {
      _id: "run_1",
      projectId: "proj_1",
      triggerId: "trg_1",
      subscriptionId: "sub_1",
    },
    token: "run_lease_1",
    input: input(),
    messages: null,
    step: 0,
    calls: [],
    ownerExternalId: "user_workos_1",
    organizationId: "org_1",
    ...overrides,
  };
}

/** A hosted turn that checkpoints once, then reads its authorization again. */
function setup(checkpointAnswers: unknown[]) {
  const backend = {
    claimRun: vi.fn(async () => null),
    checkpointRun: vi.fn(async () => checkpointAnswers.shift()),
    beginCall: vi.fn(async () => ({ replay: false })),
    finishCall: vi.fn(async () => {}),
    finishRun: vi.fn(async () => {}),
  };
  const seen: {
    connected?: RunBearer;
    afterCheckpoint?: string;
    transcript?: string;
  } = {};
  const getBearer = vi.fn(async () => "delegated-jwt");
  const runTurn = vi.fn(async (options: any) => {
    await options.durableCheckpoint({
      phase: "ready",
      messages: options.messages,
      step: 1,
    });
    seen.afterCheckpoint = options.authContext.turnAuthorization
      ? await options.authContext.turnAuthorization.getAuthorization()
      : options.authContext.token;
    const reply: ModelMessage = { role: "assistant", content: "Replied." };
    return {
      messages: [...options.messages, reply],
      newMessages: [reply],
      toolCalls: [],
      toolResults: [],
      aborted: false,
    };
  });
  const deps: EventExecutorDeps = {
    backend,
    getBearer,
    resolveServers: async () => ({ serverIds: ["srv_1"] }),
    connect: async (args) => {
      seen.connected = args.bearer;
      return {
        manager: { getAllToolAnnotations: () => ({}) } as never,
        close: async () => {},
      };
    },
    resolveModel: async () =>
      ({ id: "m", name: "M", provider: "openai" }) as never,
    resolveRuntime: async () => ({
      runtime: { kind: "hosted", endpointPath: "/stream" } as never,
    }),
    prepareChat: async () => ({ allTools: {}, enhancedSystemPrompt: "" }),
    runTurn,
    transcript: {
      load: async (args) => {
        seen.transcript = args.bearer;
        return null;
      },
      persist: async () => ({ outcome: "saved", version: 1 }),
    },
  };
  return { deps, backend, getBearer, seen };
}

describe("the events executor's credential", () => {
  it("runs on the claim's job token and takes each renewal a checkpoint returns", async () => {
    const { deps, getBearer, seen } = setup([
      {
        ok: true,
        credentials: { bearer: "job-2", bearerExpiresAt: Date.now() + 60_000 },
      },
    ]);
    const outcome = await executeClaimedEventRun(
      claim({
        credentials: { bearer: "job-1", bearerExpiresAt: Date.now() + 60_000 },
      }),
      deps,
    );

    expect(outcome.status).toBe("completed");
    expect(getBearer).not.toHaveBeenCalled();
    // The connection reads the token when it refreshes, so it sees renewals.
    expect(seen.connected).not.toBeTypeOf("string");
    expect(bearerNow(seen.connected!)).toBe("job-2");
    expect(seen.afterCheckpoint).toBe("Bearer job-2");
    expect(seen.transcript).toBe("job-2");
  });

  it("keeps its token when a checkpoint's answer carries none", async () => {
    const { deps, seen } = setup([{ ok: true }]);
    await executeClaimedEventRun(
      claim({
        credentials: { bearer: "job-1", bearerExpiresAt: Date.now() + 60_000 },
      }),
      deps,
    );
    expect(seen.afterCheckpoint).toBe("Bearer job-1");
  });

  it("mints the owner's delegated bearer when the claim carries no job token", async () => {
    const { deps, getBearer, seen } = setup([undefined]);
    const outcome = await executeClaimedEventRun(claim(), deps);

    expect(outcome.status).toBe("completed");
    expect(getBearer).toHaveBeenCalledWith("user_workos_1", "org_1");
    expect(seen.connected).toBe("delegated-jwt");
    expect(seen.afterCheckpoint).toBe("Bearer delegated-jwt");
    expect(seen.transcript).toBe("delegated-jwt");
  });
});
