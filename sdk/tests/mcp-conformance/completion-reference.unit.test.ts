/**
 * `completion-complete` asks about an argument the server really declared: a
 * prompt's own argument or a template's own variable. A fixed name the server
 * never declared earns a correct -32602, which is MCPJam's mistake, not the
 * server's.
 */

import { ProtocolError } from "@modelcontextprotocol/client";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import * as operations from "../../src/operations.js";

vi.mock("../../src/operations.js", () => ({
  listPrompts: vi.fn(),
  listResources: vi.fn(),
  listTools: vi.fn(),
  withEphemeralClient: vi.fn(),
}));

const mockedOperations = vi.mocked(operations);

type Prompt = { name: string; arguments?: Array<{ name: string }> };

function serve(options: {
  prompts?: Prompt[];
  templates?: string[];
  complete?: (params: unknown) => Promise<unknown>;
}) {
  const complete = vi.fn(
    options.complete ??
      (async () => ({ completion: { values: ["paris"], hasMore: false } }))
  );
  mockedOperations.withEphemeralClient.mockImplementation(async (_config, fn) =>
    fn(
      {
        getManagedClient: vi.fn().mockReturnValue({ complete }),
        getInitializationInfo: vi.fn().mockReturnValue({
          protocolVersion: "2025-11-25",
          serverCapabilities: { completions: {}, prompts: {}, resources: {} },
        }),
        listResourceTemplates: vi.fn().mockResolvedValue({
          resourceTemplates: (options.templates ?? []).map((uriTemplate) => ({
            uriTemplate,
            name: uriTemplate,
          })),
        }),
      } as unknown as Parameters<typeof fn>[0],
      "server-1"
    )
  );
  mockedOperations.listTools.mockResolvedValue({ tools: [] });
  mockedOperations.listPrompts.mockResolvedValue({
    prompts: options.prompts ?? [],
  } as Awaited<ReturnType<typeof operations.listPrompts>>);
  mockedOperations.listResources.mockResolvedValue({ resources: [] });
  return complete;
}

async function runCompletion() {
  const result = await new MCPConformanceTest({
    serverUrl: "https://example.com/mcp",
    protocolVersion: "2025-11-25",
    checkTimeout: 1_000,
    checkIds: ["completion-complete"],
    readinessIds: [],
  }).run();
  return result.checks[0]!;
}

function rpcError(code: number, message: string) {
  return Object.assign(new Error(`MCP error ${code}: ${message}`), { code });
}

describe("completion-complete asks about a real argument", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("names the prompt's own argument, not a fixed `value`", async () => {
    const complete = serve({
      prompts: [{ name: "hello-prompt", arguments: [{ name: "name" }] }],
    });
    const check = await runCompletion();
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({
        ref: { type: "ref/prompt", name: "hello-prompt" },
        argument: expect.objectContaining({ name: "name" }),
      }),
      expect.anything()
    );
    expect(check.status).toBe("passed");
  });

  it("skips a prompt with no arguments and uses the next one that has some", async () => {
    const complete = serve({
      prompts: [
        { name: "no-args" },
        { name: "greet", arguments: [{ name: "who" }] },
      ],
    });
    await runCompletion();
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({
        ref: { type: "ref/prompt", name: "greet" },
        argument: expect.objectContaining({ name: "who" }),
      }),
      expect.anything()
    );
  });

  it("names the template's own variable, not a fixed `id`", async () => {
    const complete = serve({ templates: ["users://{userId}/posts{?page}"] });
    const check = await runCompletion();
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({
        ref: { type: "ref/resource", uri: "users://{userId}/posts{?page}" },
        argument: expect.objectContaining({ name: "userId" }),
      }),
      expect.anything()
    );
    expect(check.status).toBe("passed");
  });

  it("reads a variable behind a template operator", async () => {
    const complete = serve({ templates: ["{+path}"] });
    await runCompletion();
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({
        argument: expect.objectContaining({ name: "path" }),
      }),
      expect.anything()
    );
  });

  it("is not applicable when nothing listed takes an argument", async () => {
    const complete = serve({
      prompts: [{ name: "no-args" }],
      templates: ["static://readme"],
    });
    const check = await runCompletion();
    expect(complete).not.toHaveBeenCalled();
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
    expect(check.error?.message).toMatch(/argument/);
  });

  it("does not fail the server for refusing the request with -32602", async () => {
    serve({
      prompts: [{ name: "hello-prompt", arguments: [{ name: "name" }] }],
      complete: async () => {
        throw rpcError(-32602, "Missing required arguments");
      },
    });
    const check = await runCompletion();
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
    expect(check.error?.message).toMatch(/-32602/);
  });

  it("fails when the server cannot find a template it listed", async () => {
    const uri = "users://{userId}";
    serve({
      templates: [uri],
      complete: async () => {
        throw ProtocolError.fromError(-32002, "Resource not found", { uri });
      },
    });
    const check = await runCompletion();
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("Resource not found");
  });

  it("still fails a declared capability that answers -32601", async () => {
    serve({
      prompts: [{ name: "hello-prompt", arguments: [{ name: "name" }] }],
      complete: async () => {
        throw rpcError(-32601, "Method not found");
      },
    });
    const check = await runCompletion();
    expect(check.status).toBe("failed");
  });
});
