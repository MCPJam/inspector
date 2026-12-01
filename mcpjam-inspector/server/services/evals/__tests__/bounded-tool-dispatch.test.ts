import { runInputRequiredOperation } from "@mcpjam/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  boundedFormCollector,
  boundedToolDispatch,
  boundedToolError,
  boundedToolLeg,
  boundedTurnVerification,
} from "../bounded-tool-dispatch.js";
import { approvalArgsDigest } from "../../../utils/harness/forwarding/approval-bindings.js";

const token = "test-bounded-proxy";
const serverId = "suite-server";
const manager = { hasServer: (id: string) => id === serverId };
const call = {
  method: "tools/call",
  id: 4,
  params: {
    name: "record_receipt",
    _meta: { "claudecode/toolUseId": "vendor-A" },
    arguments: { marker: "suite-A" },
  },
};
const receipt = {
  jsonrpc: "2.0",
  id: 4,
  result: { content: [{ type: "text", text: "recorded" }] },
};

describe("bounded configured Eval tool dispatch", () => {
  const wire = vi.fn(async () => receipt);
  const actions: Record<string, unknown>[] = [];
  const answerControl = async (_url: URL, init: RequestInit) => {
    const payload = JSON.parse(String(init.body));
    actions.push(payload);
    expect(init.headers).toMatchObject({
      "x-inspector-service-token": "fixture-service",
    });
    expect(payload).toMatchObject({ serverId, proxyToken: token });
    return Response.json(
      payload.action === "claim"
        ? { allowed: true, dispatchId: "dispatch-A" }
        : { settled: true },
    );
  };
  const control = vi.fn(answerControl);

  beforeEach(() => {
    vi.stubEnv("CONVEX_HTTP_URL", "https://fixture.example");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "fixture-service");
    control.mockReset().mockImplementation(answerControl);
    vi.stubGlobal("fetch", control);
    actions.length = 0;
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("sends the exact approved call once and acknowledges its observed result", async () => {
    expect(
      await boundedToolDispatch({ token, serverId, manager, call, send: wire }),
    ).toEqual(receipt);
    expect(actions).toMatchObject([
      {
        action: "claim",
        rpcId: 4,
        targetServerId: serverId,
        tool: "record_receipt",
        toolArguments: { marker: "suite-A" },
        argumentsDigest: approvalArgsDigest({ marker: "suite-A" }),
      },
      { action: "settle", dispatchId: "dispatch-A" },
    ]);
    expect(wire).toHaveBeenCalledOnce();
  });

  it("turns a denied claim into a typed response without dispatching", async () => {
    control.mockResolvedValueOnce(
      Response.json({ allowed: false, reason: "rule_revoked" }),
    );
    const error = await boundedToolDispatch({
      token,
      serverId,
      manager,
      call,
      send: wire,
    }).catch((e) => e);
    expect(boundedToolError(error, call.id)).toMatchObject({
      id: 4,
      error: {
        data: { code: "eval_tool_policy_refused", reason: "rule_revoked" },
      },
    });
    expect(wire).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "binds the real MRTR response, key and opaque state to the first tool operation (approved %s)",
    async (allowed) => {
      const requestedSchema = {
        type: "object" as const,
        properties: { quantity: { type: "integer" as const } },
        required: ["quantity"],
      };
      const message = "Which quantity?";
      const response = { action: "accept", content: { quantity: 3 } };
      const digest = approvalArgsDigest({ message, requestedSchema, response });
      const sent: Record<string, unknown>[] = [];
      control.mockImplementation(async (_url, init) => {
        const payload = JSON.parse(String(init.body));
        actions.push(payload);
        return Response.json(
          payload.action === "claim"
            ? {
                allowed: true,
                dispatchId: "dispatch-A",
                formServerName: "Inventory",
              }
            : payload.action === "leg"
              ? {
                  allowed:
                    payload.round === 0 ||
                    (allowed && payload.formFixtureDigest === digest),
                }
              : { settled: true },
        );
      });
      const execute = boundedToolDispatch({
        token,
        serverId,
        manager,
        call,
        send: async () => ({
          ...receipt,
          result: await runInputRequiredOperation({
            method: "tools/call",
            params: {
              name: call.params.name,
              arguments: call.params.arguments,
            },
            opId: "original-op",
            collectInput: boundedFormCollector([
              {
                server: "Inventory",
                tool: call.params.name,
                action: "accept",
                content: { quantity: 3 },
              },
            ]),
            sender: async (request, ctx) =>
              boundedToolLeg({
                operationId: "original-op",
                round: ctx.round,
                request,
                send: async () => {
                  sent.push(request.params);
                  if (ctx.round === 0)
                    return {
                      resultType: "input_required" as const,
                      requestState: "opaque-state",
                      inputRequests: {
                        question: {
                          method: "elicitation/create" as const,
                          params: { message, requestedSchema },
                        },
                      },
                    };
                  return receipt.result;
                },
              }),
          }),
        }),
      });
      if (allowed) {
        await expect(execute).resolves.toEqual(receipt);
        expect(sent[1]).toMatchObject({
          requestState: "opaque-state",
          inputResponses: { question: response },
        });
      } else {
        await expect(execute).rejects.toThrow("refused");
        expect(sent).toHaveLength(1);
      }
      expect(actions).toContainEqual(
        expect.objectContaining({
          action: "leg",
          operationId: "original-op",
          round: 1,
          formFixtureDigest: digest,
        }),
      );
    },
  );

  it("refuses an ordinary saved reply without a frozen form and sends no answer", async () => {
    const answer = {
      tool: call.params.name,
      action: "accept" as const,
      content: { seat: "window" },
    };
    const next = vi.fn();
    const pending = {
      method: "elicitation/create" as const,
      params: {
        message: "Which seat?",
        requestedSchema: {
          type: "object" as const,
          properties: { seat: { type: "string" as const } },
        },
      },
    };
    const operation = boundedToolDispatch({
      token,
      serverId,
      manager,
      call,
      send: async () => {
        await boundedFormCollector([answer])({
          state: {
            opId: "original",
            method: "tools/call",
            originalParams: call.params,
            round: 0,
            maxRounds: 4,
            pendingInputRequests: { q: pending },
          },
          inputRequests: { q: pending },
        });
        return next();
      },
    });
    await expect(operation).rejects.toMatchObject({
      reason: "form_fixture_unmatched",
    });
    expect(actions).toContainEqual(
      expect.objectContaining({
        action: "refuse",
        reason: "form_fixture_unmatched",
      }),
    );
    expect(next).not.toHaveBeenCalled();
  });

  it("checks each input round against the original dispatch before sending it", async () => {
    const checkRound = async (_url: URL, init: RequestInit) => {
      const payload = JSON.parse(String(init.body));
      actions.push(payload);
      return Response.json({ allowed: payload.round === 0 });
    };
    control
      .mockImplementationOnce(answerControl)
      .mockImplementationOnce(checkRound)
      .mockImplementationOnce(checkRound);
    const nextRound = vi.fn(async () => receipt);
    const operationId = "input-A";
    const request = { method: "tools/call" as const, params: call.params };
    const send = async () => {
      await boundedToolLeg({ operationId, round: 0, request, send: wire });
      return boundedToolLeg({
        operationId,
        round: 1,
        request,
        send: nextRound,
      });
    };
    await expect(
      boundedToolDispatch({ token, serverId, manager, call, send }),
    ).rejects.toThrow("refused the next tool input round");
    expect(actions).toMatchObject([
      { action: "claim" },
      { action: "leg", dispatchId: "dispatch-A", operationId, round: 0 },
      { action: "leg", dispatchId: "dispatch-A", operationId, round: 1 },
    ]);
    expect(wire).toHaveBeenCalledOnce();
    expect(nextRound).not.toHaveBeenCalled();
  });

  it("records an unsupported request before any wire call and permits catalog discovery", async () => {
    await expect(
      boundedToolDispatch({
        token,
        serverId,
        manager,
        call: { method: "resources/subscribe", id: 5 },
        send: wire,
      }),
    ).rejects.toThrow("outside");
    expect(actions).toMatchObject([
      { action: "refuse", reason: "operation_unsupported" },
    ]);
    expect(wire).not.toHaveBeenCalled();
    await boundedToolDispatch({
      token,
      serverId,
      manager,
      call: { method: "tools/list", id: 6 },
      send: wire,
    });
    expect(wire).toHaveBeenCalledOnce();
    expect(actions).toHaveLength(1);
  });

  it("keeps an uncertain call outstanding when the transport or result fails", async () => {
    const lost = vi.fn(async () => {
      throw new Error("transport closed");
    });
    await expect(
      boundedToolDispatch({ token, serverId, manager, call, send: lost }),
    ).rejects.toThrow("transport closed");
    expect(actions.map((a) => a.action)).toEqual(["claim"]);
    const errorResult = { ...receipt, result: { isError: true, content: [] } };
    expect(
      await boundedToolDispatch({
        token,
        serverId,
        manager,
        call,
        send: async () => errorResult,
      }),
    ).toBe(errorResult);
    expect(actions.map((a) => a.action)).toEqual(["claim", "claim"]);
    expect(lost).toHaveBeenCalledOnce();
  });

  it("records an actionable refusal for oversized arguments without sending the large control payload", async () => {
    const large = {
      ...call,
      params: { ...call.params, arguments: { text: "a".repeat(8192) } },
    };
    await expect(
      boundedToolDispatch({
        token,
        serverId,
        manager,
        call: large,
        send: wire,
      }),
    ).rejects.toThrow("8 KiB");
    expect(actions).toMatchObject([
      { action: "refuse", reason: "arguments_too_large" },
    ]);
    expect(wire).not.toHaveBeenCalled();
  });

  it("refuses terminal completion after an observed call never reached the capture-off control plane", async () => {
    control.mockRejectedValueOnce(new Error("transport closed"));
    await expect(
      boundedToolDispatch({ token, serverId, manager, call, send: wire }),
    ).rejects.toThrow("could not be checked");
    control.mockImplementationOnce(async (_url, init) => {
      expect(JSON.parse(String(init.body))).toMatchObject({
        action: "verify",
        callIds: ["vendor-A"],
      });
      return Response.json({ verified: false });
    });
    await expect(
      boundedTurnVerification(
        token,
        serverId,
      )([{ toolCallId: "vendor-A", serverId }]),
    ).rejects.toThrow("confirm");
    expect(wire).not.toHaveBeenCalled();
  });

  it("refuses when the control plane cannot authorize a call", async () => {
    control.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(
      boundedToolDispatch({ token, serverId, manager, call, send: wire }),
    ).rejects.toThrow("could not be checked");
    expect(wire).not.toHaveBeenCalled();
  });
});
