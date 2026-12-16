import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { PlatformApiClient } from "@mcpjam/sdk/platform";
import { expect, it, vi } from "vitest";
import { createMcpJamMcpServer } from "../../cli/src/lib/mcp-server.js";

// Supply the parsed report at the local boundary, not a global SDK feature.
vi.mock("../../cli/src/lib/feature-cache.js", () => ({
  readCachedFeatures: () => ({ "evals-preview": true }),
}));

it("calls all eight preview tools through local MCP without launching a run", async () => {
  const persona = { id: "p1", name: "Sam", role: "Buyer" };
  const goal = { id: "g1", goal: "Find a book", personaId: persona.id };
  const requests: string[] = [];
  const client = new PlatformApiClient({
    baseUrl: "https://mcpjam.example/api/v1",
    getAuth: () => "sk_test",
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === "/api/v1/projects") {
        return Response.json({ items: [{ id: "proj", name: "Books" }] });
      }
      requests.push(`${init?.method} ${path}`);
      const item = path.includes("/personas") ? persona : goal;
      if (init?.method === "GET" && path.endsWith("s")) {
        return Response.json({ items: [item] });
      }
      return Response.json({
        ...item,
        ...JSON.parse(String(init?.body ?? "{}")),
      });
    },
  });
  const handle = createMcpJamMcpServer({
    version: "0.0.0-test",
    evals: true,
    resolveEvalClient: () => ({ client, appOrigin: "https://mcpjam.example" }),
  });
  const agent = new Client({ name: "agent", version: "1" });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  try {
    await handle.server.connect(remote);
    await agent.connect(local);
    const { tools } = await agent.listTools();
    const names = tools.map(({ name }) => name);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      expect(names).toContain(name);
      const result = await agent.callTool({ name, arguments: args });
      expect(result.isError).not.toBe(true);
      return result.structuredContent;
    };
    expect(await call("list_personas")).toMatchObject({ items: [persona] });
    expect(await call("get_persona", { persona: "p1" })).toMatchObject({
      persona,
    });
    expect(
      await call("create_persona", { name: "Lee", role: "Seller" })
    ).toMatchObject({
      persona: { name: "Lee", role: "Seller" },
    });
    expect(
      await call("update_persona", { persona: "p1", name: "Max" })
    ).toMatchObject({
      persona: { name: "Max" },
    });
    expect(await call("list_goals")).toMatchObject({ items: [goal] });
    expect(await call("get_goal", { goalId: "g1" })).toMatchObject({ goal });
    expect(
      await call("create_goal", {
        persona: "p2",
        goal: "Sell a book",
        environmentIds: ["env_1"],
        iterations: 1,
        maxTurns: 2,
      })
    ).toMatchObject({ goal: { personaId: "p2", goal: "Sell a book" } });
    expect(
      await call("update_goal", { goalId: "g1", goal: "Buy a book" })
    ).toMatchObject({
      goal: { goal: "Buy a book" },
    });
    expect(requests).toEqual([
      "GET /api/v1/projects/proj/personas",
      "GET /api/v1/projects/proj/personas/p1",
      "POST /api/v1/projects/proj/personas",
      "PATCH /api/v1/projects/proj/personas/p1",
      "GET /api/v1/projects/proj/goals",
      "GET /api/v1/projects/proj/goals/g1",
      "POST /api/v1/projects/proj/goals",
      "PATCH /api/v1/projects/proj/goals/g1",
    ]);
  } finally {
    await agent.close();
    await handle.close();
  }
});
