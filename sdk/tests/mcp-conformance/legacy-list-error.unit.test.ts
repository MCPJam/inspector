/**
 * The 2025 revisions have no rule that a declared list call must succeed:
 * that MUST is new in 2026-07-28 (`server/tools.mdx`, "Servers that declare
 * the `tools` capability MUST respond to `tools/list` requests"). So on 2025 a
 * well-formed JSON-RPC error to `tools/list`, `prompts/list` or
 * `resources/list` leaves the list uninspected (catalog 6.W2, 9.W2, 10.W2),
 * and on 2026-07-28 it still fails (6.F3, 9.F1, 10.F1).
 */

import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import type { MCPCheckId } from "../../src/mcp-conformance/types.js";
import * as operations from "../../src/operations.js";

vi.mock("../../src/operations.js", () => ({
  listPrompts: vi.fn(),
  listResources: vi.fn(),
  listTools: vi.fn(),
  withEphemeralClient: vi.fn(),
}));

const mockedOperations = vi.mocked(operations);

const LIST_CHECKS = [
  ["tools-list", "listTools"],
  ["prompts-list", "listPrompts"],
  ["resources-list", "listResources"],
] as const;

function rpcError(code: number, message: string) {
  return Object.assign(new Error(`MCP error ${code}: ${message}`), { code });
}

function serve(
  protocolVersion: string,
  failing: { method: string; error: unknown }
) {
  const answer = (method: string, empty: Record<string, unknown>) =>
    vi.fn(async () => {
      if (method === failing.method) throw failing.error;
      return empty;
    });
  mockedOperations.withEphemeralClient.mockImplementation(async (_config, fn) =>
    fn(
      {
        getManagedClient: vi.fn().mockReturnValue({}),
        getInitializationInfo: vi.fn().mockReturnValue({
          protocolVersion,
          serverCapabilities: { tools: {}, prompts: {}, resources: {} },
        }),
        listResourceTemplates: vi.fn().mockResolvedValue({
          resourceTemplates: [],
        }),
        listTools: answer("listTools", { tools: [] }),
        listPrompts: answer("listPrompts", { prompts: [] }),
        listResources: answer("listResources", { resources: [] }),
      } as unknown as Parameters<typeof fn>[0],
      "server-1"
    )
  );
  mockedOperations.listTools.mockResolvedValue({ tools: [] });
  mockedOperations.listPrompts.mockResolvedValue({ prompts: [] });
  mockedOperations.listResources.mockResolvedValue({ resources: [] });
}

async function run(protocolVersion: string, id: MCPCheckId) {
  const result = await new MCPConformanceTest({
    serverUrl: "https://example.com/mcp",
    protocolVersion,
    checkTimeout: 1_000,
    checkIds: [id],
    readinessIds: [],
  }).run();
  return result.checks.find((check) => check.id === id)!;
}

describe("a JSON-RPC error to a declared list call", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it.each(LIST_CHECKS)(
    "%s could not run on 2025-11-25",
    async (id, method) => {
      serve("2025-11-25", { method, error: rpcError(-32603, "Internal error") });
      const check = await run("2025-11-25", id);
      expect([check.status, check.skipReason]).toEqual([
        "skipped",
        "could-not-run",
      ]);
      expect(check.error?.message).toContain("-32603");
    }
  );

  it.each(LIST_CHECKS)("%s still fails on 2026-07-28", async (id, method) => {
    serve("2026-07-28", { method, error: rpcError(-32603, "Internal error") });
    const check = await run("2026-07-28", id);
    expect(check.status).toBe("failed");
  });

  it("still fails a 2025 list the client refused as malformed", async () => {
    // The client's own refusal carries a string code: the server answered
    // with a result, and that result is what is wrong (catalog 6.F2).
    serve("2025-11-25", {
      method: "listTools",
      error: Object.assign(new Error("Invalid result for tools/list"), {
        code: "INVALID_RESULT",
      }),
    });
    const check = await run("2025-11-25", "tools-list");
    expect(check.status).toBe("failed");
  });
});
