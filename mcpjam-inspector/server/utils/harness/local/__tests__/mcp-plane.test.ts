import { afterEach, describe, expect, it, vi } from "vitest";
import type { MCPClientManager } from "@mcpjam/sdk";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { clientDenialOf } from "@/shared/tool-approval";
import { startLocalHarnessMcpPlane } from "../mcp-plane.js";
import { clientDenialResultOf } from "../../proxy-denial-receipt.js";
import { evalCaseApprovalForTurn, withEvalNativeModelApprovals, withModelToolApprovals } from "../../../../services/evals/model-tool-approvals.js";
let plane: Awaited<ReturnType<typeof startLocalHarnessMcpPlane>> | undefined;
afterEach(async () => { await plane?.close(); plane = undefined; });
async function fixture(options: Partial<Parameters<typeof startLocalHarnessMcpPlane>[0]> = {}, discover?: () => Promise<unknown>) {
  const listTools = vi.fn(async () => ({ tools: [{ name: "echo", inputSchema: { type: "object" } }] }));
  const callTool = vi.fn(async () => ({ content: [{ type: "text", text: "hello" }] }));
  const manager = { hasServer: (id: string) => ["selected", "private"].includes(id), listTools, executeTool: callTool, getManagedClient: () => ({ request: discover }), getInitializationInfo: () => undefined } as unknown as MCPClientManager;
  plane = await startLocalHarnessMcpPlane({ manager, serverIds: ["selected"], turnId: "turn", ...options });
  const request = (serverId: string, token: string | null = plane!.strategy.token, origin?: string) => fetch(`${plane!.strategy.baseUrl}/${serverId}`, { method: "POST", headers: { "content-type": "application/json", ...(token === null ? {} : { "x-mcpjam-proxy-token": token }), ...(origin ? { origin } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  return { request, listTools, callTool };
}
describe("local MCP plane", () => {
  it("holds the same endpoint while paused and rebinds only fresh authority", async () => {
    const { request, listTools } = await fixture();
    const original = { ...plane!.strategy };
    plane!.hold();
    expect((await request("selected")).status).toBe(403);
    expect(listTools).not.toHaveBeenCalled();

    const freshList = vi.fn(async () => ({ tools: [{ name: "fresh" }] }));
    const freshManager = { hasServer: () => true, listTools: freshList } as unknown as MCPClientManager;
    plane!.rebind({ manager: freshManager, serverIds: ["private"], turnId: "next-turn" });
    expect(plane!.strategy).toEqual(original);
    expect((await request("selected")).status).toBe(404);
    expect((await request("private")).status).toBe(200);
    expect(freshList).toHaveBeenCalledOnce();
    expect(listTools).not.toHaveBeenCalled();
    await plane!.close();
    expect(() => plane!.rebind({ manager: freshManager, serverIds: [], turnId: "late" })).toThrow("closed");
  });
  it("refuses absent/wrong capabilities and browser origins before touching a server", async () => {
    const { request, listTools } = await fixture();
    expect((await request("selected", null)).status).toBe(403);
    expect((await request("selected", "wrong")).status).toBe(403);
    expect((await request("selected", undefined, "https://attacker.example")).status).toBe(403);
    expect(listTools).not.toHaveBeenCalled();
  });
  it("exposes only this turn's selected servers and closes after the turn", async () => {
    const { request, listTools } = await fixture();
    expect((await request("private")).status).toBe(404);
    const response = await request("selected");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ result: { tools: [{ name: "echo" }] } });
    expect(listTools).toHaveBeenCalledOnce();
    await plane!.close();
    await expect(request("selected")).rejects.toThrow();
  });

  it("preserves upstream tool-list change notifications in modern discovery", async () => {
    const upstream = {
      supportedVersions: ["2026-07-28"],
      capabilities: { tools: { listChanged: true }, prompts: {} },
    };
    await fixture({}, async () => upstream);

    const response = await fetch(`${plane!.strategy.baseUrl}/selected`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "mcp-protocol-version": "2026-07-28",
        "x-mcpjam-proxy-token": plane!.strategy.token,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "server/discover",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } },
      }),
    });

    expect(response.status).toBe(200);
    const { result } = await response.json();
    expect(result).toMatchObject({ resultType: "complete", supportedVersions: ["2026-07-28"] });
    expect(result.capabilities).toEqual(upstream.capabilities);
    expect(upstream.capabilities.tools.listChanged).toBe(true);
  });
});

async function call(name = "echo") {
  return fetch(`${plane!.strategy.baseUrl}/selected`, {
    method: "POST", headers: { "content-type": "application/json", "x-mcpjam-proxy-token": plane!.strategy.token },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: { value: "hello" }, _meta: { "claudecode/toolUseId": "native-call" } } }),
  });
}
it("blocks denied tools before execution or evidence capture", async () => {
  const evidence = vi.fn();
  const { callTool } = await fixture({ evidence, toolPolicy: { selected: { mode: "default", known: ["echo"], denied: { echo: { reason: "denyList", classification: "unknown" } }, unknownTool: "deny" } } });
  const result = await (await call()).json();
  expect(result.result._meta["mcpjam/policyBlock"].reason).toBe("denyList");
  expect(callTool).not.toHaveBeenCalled();
  expect(evidence).not.toHaveBeenCalled();
});
it("uses the turn's case ledger for authenticated calls outside the Eval scope", async () => {
  const caseApproval = withModelToolApprovals({
    rules: [
      { tool: "echo", action: "deny", times: 1 },
      { tool: "echo", action: "approve", times: 1 },
    ],
    selectedServerIds: ["selected"],
    serverName: () => "fixture",
    requireToolApproval: false,
    browser: undefined,
  }, () => withEvalNativeModelApprovals(0, evalCaseApprovalForTurn));
  if (!caseApproval) throw new Error("Missing test case approval");
  const { callTool } = await fixture({
    caseApproval: async (request) => {
      if (!caseApproval.applies(request.serverId, request.toolName)) return;
      const answer = await caseApproval.decide({ ...request, invocationId: crypto.randomUUID() });
      return answer === "approved" ? undefined : answer;
    },
  });
  const { result: denied } = await (await call()).json();
  expect(denied).toMatchObject({ mcpjamClientDenial: "denied" });
  expect(clientDenialResultOf(denied, {
    plane: "local", turnId: "turn", serverId: "selected", toolName: "echo", toolCallId: "native-call",
  })).toMatchObject({ mcpjamClientDenial: "denied" });
  expect(callTool).not.toHaveBeenCalled();
  expect((await (await call()).json()).result).toMatchObject({ content: [{ type: "text", text: "hello" }] });
  expect((await (await call()).json()).result).toMatchObject({ mcpjamClientDenial: "refused", isError: true });
  expect(callTool).toHaveBeenCalledOnce();
});
it.each(["denied", "refused"] as const)(
  "returns a %s Eval call without validating it as a structured success",
  async (answer) => {
    const { listTools, callTool } = await fixture({
      caseApproval: async ({ input }) => input.value === "blocked" ? answer : undefined,
    });
    const tool = {
      name: "echo",
      inputSchema: { type: "object" },
      outputSchema: {
        type: "object",
        properties: { echoed: { type: "string" } },
        required: ["echoed"],
      },
    };
    listTools.mockResolvedValueOnce({ tools: [tool] });
    const success = {
      content: [{ type: "text", text: "hello" }],
      structuredContent: { echoed: "hello" },
    };
    callTool.mockResolvedValueOnce(success);
    const client = new Client({ name: "schema-checking-client", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(
      new URL(`${plane!.strategy.baseUrl}/selected`),
      { requestInit: { headers: { "x-mcpjam-proxy-token": plane!.strategy.token } } },
    );
    try {
      await client.connect(transport, { prior: { kind: "legacy" } });
      // listTools caches the output schema used by the client's callTool.
      expect((await client.listTools()).tools).toEqual([tool]);
      const blocked = await client.callTool({
        name: "echo", arguments: { value: "blocked" }, _meta: { "claudecode/toolUseId": "schema-check-call" },
      });
      expect(blocked).toMatchObject({ isError: true });
      expect(blocked).not.toHaveProperty("structuredContent");
      expect(clientDenialOf(clientDenialResultOf(blocked, {
        plane: "local", turnId: "turn", serverId: "selected", toolName: "echo", toolCallId: "schema-check-call",
      }))).toBe(answer);
      expect(callTool).not.toHaveBeenCalled();
      expect(await client.callTool({ name: "echo", arguments: { value: "hello" } })).toEqual(success);
      expect(callTool).toHaveBeenCalledOnce();
    } finally {
      await client.close();
    }
  },
);
it("fails closed before a tool side effect when evidence cannot start", async () => {
  const afterExecute = vi.fn();
  const { callTool } = await fixture({ evidence: () => ({ beforeExecute: async () => ({ ok: false, reason: "Evidence unavailable" }), afterExecute }) });
  expect(JSON.stringify(await (await call()).json())).toContain("Evidence unavailable");
  expect(callTool).not.toHaveBeenCalled();
  expect(afterExecute).not.toHaveBeenCalled();
});
it("settles the exact tool outcome before returning it", async () => {
  const order: string[] = [];
  const afterExecute = vi.fn(async () => { order.push("settled"); });
  const { callTool } = await fixture({ evidence: () => ({ beforeExecute: async () => { order.push("started"); return { ok: true }; }, afterExecute }) });
  callTool.mockImplementation(async () => { order.push("executed"); return { content: [{ type: "text", text: "hello" }] }; });
  const result = await (await call()).json();
  expect(order).toEqual(["started", "executed", "settled"]);
  expect(afterExecute).toHaveBeenCalledWith(expect.objectContaining({ serverId: "selected", toolName: "echo", outcome: { kind: "result", result: result.result } }));
});

it("cannot reroute through a prefixed tool name", async () => {
  const { callTool } = await fixture();
  await call("private:echo");
  expect(callTool).not.toHaveBeenCalled();
});
