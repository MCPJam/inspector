/**
 * The 2025 revisions have no rule that a declared list call must succeed:
 * that MUST is new in 2026-07-28 (`server/tools.mdx`, "Servers that declare
 * the `tools` capability MUST respond to `tools/list` requests"). So on 2025 a
 * well-formed JSON-RPC error to `tools/list`, `prompts/list` or
 * `resources/list` leaves the list uninspected (catalog 6.W2, 9.W2, 10.W2),
 * and on 2026-07-28 it still fails (6.F3, 9.F1, 10.F1).
 */

import { ProtocolError } from "@modelcontextprotocol/client";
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
  return new ProtocolError(code, message);
}

function serve(
  protocolVersion: string,
  failing: { method: string; error: unknown; asUnavailable?: boolean },
  capabilities: Record<string, unknown> = {
    tools: {},
    prompts: {},
    resources: {},
  }
) {
  // `asUnavailable` behaves like the real manager on "method not found": it
  // reports the error to onMethodUnavailable and returns an empty list.
  const answer = (method: string, empty: Record<string, unknown>) =>
    vi.fn(
      async (
        _id: string,
        _params: unknown,
        options?: { onMethodUnavailable?: (error: unknown) => void }
      ) => {
        if (method === failing.method) {
          if (!failing.asUnavailable) throw failing.error;
          options?.onMethodUnavailable?.(failing.error);
        }
        return empty;
      }
    );
  mockedOperations.withEphemeralClient.mockImplementation(async (_config, fn) =>
    fn(
      {
        getManagedClient: vi.fn().mockReturnValue({}),
        getInitializationInfo: vi.fn().mockReturnValue({
          protocolVersion,
          serverCapabilities: capabilities,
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

  it.each(LIST_CHECKS)("%s could not run on 2025-11-25", async (id, method) => {
    serve("2025-11-25", { method, error: rpcError(-32603, "Internal error") });
    const check = await run("2025-11-25", id);
    expect([check.status, check.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(check.error?.message).toContain("-32603");
    // The server answered, which ends a run of timeouts.
    expect(check.details).toMatchObject({ serverAnswered: true });
  });

  it.each(LIST_CHECKS)(
    "%s could not run on 2025-11-25 when the manager hid a -32601 as an empty list",
    async (id, method) => {
      serve("2025-11-25", {
        method,
        error: rpcError(-32601, "Method not found"),
        asUnavailable: true,
      });
      const check = await run("2025-11-25", id);
      expect([check.status, check.skipReason]).toEqual([
        "skipped",
        "could-not-run",
      ]);
      expect(check.error?.message).toContain("-32601");
    }
  );

  it.each(LIST_CHECKS)(
    "%s still fails a -32601 the manager hid on 2026-07-28",
    async (id, method) => {
      serve("2026-07-28", {
        method,
        error: rpcError(-32601, "Method not found"),
        asUnavailable: true,
      });
      expect((await run("2026-07-28", id)).status).toBe("failed");
    }
  );

  it("does not grade a -32601 for a capability the server did not declare", async () => {
    serve(
      "2026-07-28",
      {
        method: "listTools",
        error: rpcError(-32601, "Method not found"),
        asUnavailable: true,
      },
      { prompts: {}, resources: {} }
    );
    // Undeclared, so there is nothing to list: not applicable (catalog 6.S1).
    expect(await run("2026-07-28", "tools-list")).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  it("still fails an HTTP refusal the manager hid as an empty list", async () => {
    // A 501 "Not implemented" reaches onMethodUnavailable like a -32601 does.
    serve("2025-11-25", {
      method: "listTools",
      error: Object.assign(
        new Error("Error POSTing to endpoint (HTTP 501): Not implemented"),
        {
          code: 501,
        }
      ),
      asUnavailable: true,
    });
    expect((await run("2025-11-25", "tools-list")).status).toBe("failed");
  });

  it("still fails a 2025 list refused at the HTTP layer", async () => {
    // A transport error carries the HTTP status as a numeric code; it is not
    // a JSON-RPC answer from the server.
    serve("2025-11-25", {
      method: "listTools",
      error: Object.assign(new Error("Streamable HTTP error: 502"), {
        code: 502,
      }),
    });
    expect((await run("2025-11-25", "tools-list")).status).toBe("failed");
  });

  it("keeps a local TimeoutError a timeout on 2025", async () => {
    // A DOMException TimeoutError has the numeric code 23.
    serve("2025-11-25", {
      method: "listTools",
      error: new DOMException("The operation timed out.", "TimeoutError"),
    });
    const check = await run("2025-11-25", "tools-list");
    expect(check.status).toBe("skipped");
    expect(check.details).not.toMatchObject({ serverAnswered: true });
    expect(check.error?.message).not.toContain("JSON-RPC");
  });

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
