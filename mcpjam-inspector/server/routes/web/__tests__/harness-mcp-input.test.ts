import { beforeEach, describe, expect, it, vi } from "vitest";

const bridgeCallback = vi.fn();
const bridgeDispose = vi.fn(async () => {});
const bridgeCtorArgs: unknown[] = [];

vi.mock("../hosted-elicitation.js", () => ({
  HostedElicitationBridge: class MockHostedElicitationBridge {
    constructor(args: unknown) {
      bridgeCtorArgs.push(args);
    }
    callback = bridgeCallback;
    dispose = bridgeDispose;
  },
}));

vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForDelegation: vi.fn(async () => "delegated-convex-bearer"),
}));

import {
  createHarnessMcpInput,
  harnessMcpInputOptions,
  withHarnessMcpInputSignal,
} from "../harness-mcp-input.js";
import { ELICITATION_TIMEOUT_EXTENSION_MS } from "../../../config.js";

describe("harness-mcp-input", () => {
  beforeEach(() => {
    bridgeCallback.mockReset();
    bridgeDispose.mockClear();
    bridgeCtorArgs.length = 0;
  });

  it("returns undefined without a chatSessionId or elicitation capability", async () => {
    await expect(
      createHarnessMcpInput({
        capabilities: { elicitation: { form: {} } },
        serverId: "srv-1",
        projectId: "proj-1",
        externalId: "ext-1",
        organizationId: "org-1",
      }),
    ).resolves.toBeUndefined();

    await expect(
      createHarnessMcpInput({
        chatSessionId: "chat-1",
        capabilities: { roots: { listChanged: true } },
        serverId: "srv-1",
        projectId: "proj-1",
        externalId: "ext-1",
        organizationId: "org-1",
      }),
    ).resolves.toBeUndefined();

    expect(bridgeCtorArgs).toHaveLength(0);
    expect(harnessMcpInputOptions(undefined)).toEqual({});
  });

  it("wires owned-chat-query elicitation and MRTR for the authorized server and binds per-request abort", async () => {
    bridgeCallback.mockResolvedValue({
      action: "accept",
      content: { name: "Ada" },
    });

    const input = await createHarnessMcpInput({
      chatSessionId: "chat-42",
      capabilities: { elicitation: { form: {} } },
      serverId: "srv-1",
      projectId: "proj-1",
      externalId: "ext-1",
      organizationId: "org-1",
    });

    expect(input).toBeDefined();
    input!.setServerNames({ "srv-1": "QA-Receipt-R2" });
    expect(bridgeCtorArgs).toEqual([
      expect.objectContaining({
        convexBearer: "delegated-convex-bearer",
        projectId: "proj-1",
        chatSessionId: "chat-42",
        serverNamesById: { "srv-1": "QA-Receipt-R2" },
        delivery: "owned-chat-query",
      }),
    ]);

    expect(input!.mrtrInputCollectorForServer("srv-1")).toBeTypeOf("function");
    expect(input!.mrtrInputCollectorForServer("srv-other")).toBeUndefined();

    const opts = harnessMcpInputOptions(input);
    expect(opts.elicitationCallback).toBe(input!.elicitationCallback);
    expect(opts.mrtrInputCollectorForServer).toBe(
      input!.mrtrInputCollectorForServer,
    );
    expect(opts.elicitationTimeoutExtensionMs).toBe(
      ELICITATION_TIMEOUT_EXTENSION_MS,
    );

    const requestAbort = new AbortController();
    const result = await withHarnessMcpInputSignal(requestAbort.signal, () =>
      input!.elicitationCallback({
        serverId: "srv-1",
        requestId: "req-1",
        message: "What is your name?",
        schema: {
          type: "object",
          properties: { name: { type: "string" } },
          required: ["name"],
        },
        mode: "form",
      }),
    );

    expect(result).toEqual({ action: "accept", content: { name: "Ada" } });
    expect(bridgeCallback).toHaveBeenCalledTimes(1);
    const passedSignal = bridgeCallback.mock.calls[0][1] as AbortSignal;
    expect(passedSignal.aborted).toBe(false);
    requestAbort.abort();
    expect(passedSignal.aborted).toBe(true);

    // Rejects elicitation for any server other than the authorized serverId.
    const foreign = await input!.elicitationCallback({
      serverId: "srv-other",
      requestId: "req-2",
      message: "Foreign",
      mode: "form",
    });
    expect(foreign).toEqual({ action: "decline" });

    await input!.dispose();
    expect(bridgeDispose).toHaveBeenCalledTimes(1);
  });
});
