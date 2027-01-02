import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  approvalMessages,
  registerApiApprovals,
  verifyResumedCalls,
} from "../chat-turn-approvals.js";

const { query, mutation } = vi.hoisted(() => ({
  query: vi.fn(),
  mutation: vi.fn(),
}));
vi.mock("../chat-sessions.js", () => ({
  chatSessionClient: async () => ({ query, mutation }),
}));

const call = {
  approvalId: "ask",
  toolCallId: "tool",
  toolName: "echo",
  inputJson: '{"message":"example"}',
  approved: false,
};
const continuation = {
  status: "claimed" as const,
  turnId: "turn",
  executionOwnerToken: "internal",
  sessionId: "session",
  hostConfigId: "config",
  resumeRequestJson: "{}",
  calls: [call],
};
const response = {
  approvalId: "ask",
  argumentsDigest: "0".repeat(64),
  responseKey: "request",
  decision: "deny",
};
afterEach(() => vi.unstubAllEnvs());

function fixture() {
  vi.stubEnv("MCPJAM_INSPECTOR_PUBLIC_URL", "https://inspector.example");
  query.mockReset();
  mutation.mockReset();
  const app = new Hono();
  const resume = vi.fn(async () => new Response("continued"));
  registerApiApprovals(app, resume);
  const post = () =>
    app.request("/chat-sessions/turns/turn/approvals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(response),
    });
  return { post, resume };
}

describe("API tool decisions", () => {
  it("resumes the exact saved tool call and its negative decision", async () => {
    const { post, resume } = fixture();
    query.mockResolvedValue({
      status: "paused",
      calls: [{ decision: "deny" }],
    });
    mutation
      .mockResolvedValueOnce({ outcome: "ready" })
      .mockResolvedValueOnce(continuation);
    expect(await (await post()).text()).toBe("continued");
    expect(resume).toHaveBeenCalledTimes(1);
    expect(approvalMessages(continuation)).toEqual([
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolName: "echo",
            toolCallId: "tool",
            input: { message: "example" },
          },
          {
            type: "tool-approval-request",
            approvalId: "ask",
            toolCallId: "tool",
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-approval-response",
            approvalId: "ask",
            approved: false,
          },
        ],
      },
    ]);
  });
  it("preserves the accepted batch for another worker when the public proxy is unavailable", async () => {
    const { post, resume } = fixture();
    vi.stubEnv("MCPJAM_INSPECTOR_PUBLIC_URL", "http://localhost:6274");
    query.mockResolvedValue({ status: "paused", calls: [{ decision: "deny" }] });
    mutation.mockResolvedValue({ outcome: "duplicate" });
    expect((await (await post()).json()).details.reason).toBe("DURABLE_APPROVAL_PROXY_UNAVAILABLE");
    expect(mutation).toHaveBeenCalledTimes(1);
    expect(resume).not.toHaveBeenCalled();

    vi.stubEnv("MCPJAM_INSPECTOR_PUBLIC_URL", "https://inspector.example");
    mutation.mockResolvedValueOnce({ outcome: "duplicate" }).mockResolvedValueOnce(continuation);
    expect(await (await post()).text()).toBe("continued");
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("returns pending while another call needs an answer", async () => {
    const { post, resume } = fixture();
    mutation.mockResolvedValue({ outcome: "pending" });
    query.mockResolvedValue({
      status: "paused",
      calls: [{ decision: "deny" }, { decision: null }],
    });
    expect((await post()).status).toBe(202);
    expect(resume).not.toHaveBeenCalled();
  });
  it("refuses a conflicting answer before dispatch", async () => {
    const { post, resume } = fixture();
    mutation.mockResolvedValue({ outcome: "conflict" });
    expect((await post()).status).toBe(409);
    expect(resume).not.toHaveBeenCalled();
  });
});

it("keeps an unconfirmed external write terminal", async () => {
  query.mockReset();
  mutation.mockReset();
  const app = new Hono();
  const approved = { ...continuation, calls: [{ ...call, approved: true }] };
  app.get(
    "/check",
    async (c) =>
      (await verifyResumedCalls(c, approved, [
        { toolCallId: call.toolCallId, status: "error" },
      ])) ?? c.text("complete"),
  );
  const error = await app.request("/check");
  expect(error.status).toBe(409);
  expect((await error.json()).details.reason).toBe("TOOL_OUTCOME_UNKNOWN");
  expect(mutation).toHaveBeenCalledTimes(1);
});
