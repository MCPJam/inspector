import { afterEach, describe, expect, it, vi } from "vitest";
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
type ResponseKind = "result" | "method-not-found" | "other-error";

function serve(options: {
  capabilityDeclared: boolean;
  response?: ResponseKind;
  prompts?: Prompt[];
  templates?: string[];
}) {
  const complete = vi.fn(async () => {
    if (options.response === "method-not-found") {
      throw Object.assign(new Error("Method not found"), { code: -32601 });
    }
    if (options.response === "other-error") {
      throw new Error("Request failed");
    }
    return { completion: { values: ["paris"], hasMore: false } };
  });
  mockedOperations.withEphemeralClient.mockImplementation(async (_config, fn) =>
    fn(
      {
        getManagedClient: vi.fn().mockReturnValue({ complete }),
        getInitializationInfo: vi.fn().mockReturnValue({
          protocolVersion: "2025-11-25",
          serverCapabilities: {
            prompts: {},
            resources: {},
            ...(options.capabilityDeclared ? { completions: {} } : {}),
          },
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
    prompts: options.prompts ?? [
      { name: "hello-prompt", arguments: [{ name: "name" }] },
    ],
  } as Awaited<ReturnType<typeof operations.listPrompts>>);
  mockedOperations.listResources.mockResolvedValue({ resources: [] });
  return complete;
}

async function runCheck() {
  const result = await new MCPConformanceTest({
    serverUrl: "https://example.com/mcp",
    protocolVersion: "2025-11-25",
    checkTimeout: 1_000,
    checkIds: ["completions-capability-declared"],
    readinessIds: [],
  }).run();
  return result.checks[0]!;
}

describe("completions-capability-declared", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it.each([
    {
      capabilityDeclared: false,
      response: "result",
      status: "failed",
      skipReason: undefined,
    },
    {
      capabilityDeclared: true,
      response: "result",
      status: "passed",
      skipReason: undefined,
    },
    {
      capabilityDeclared: false,
      response: "method-not-found",
      status: "skipped",
      skipReason: "not-applicable",
    },
    {
      capabilityDeclared: false,
      response: "other-error",
      status: "skipped",
      skipReason: "could-not-run",
    },
    {
      capabilityDeclared: true,
      response: "method-not-found",
      status: "skipped",
      skipReason: "not-applicable",
    },
    {
      capabilityDeclared: true,
      response: "other-error",
      status: "skipped",
      skipReason: "not-applicable",
    },
  ] as const)(
    "grades capability=$capabilityDeclared and response=$response as $status",
    async ({ capabilityDeclared, response, status, skipReason }) => {
      const complete = serve({ capabilityDeclared, response });

      const check = await runCheck();

      expect(complete).toHaveBeenCalledWith(
        {
          ref: { type: "ref/prompt", name: "hello-prompt" },
          argument: { name: "name", value: "par" },
        },
        expect.anything()
      );
      expect(check.status).toBe(status);
      if (skipReason) expect(check.skipReason).toBe(skipReason);
    }
  );

  it("uses a listed resource-template variable", async () => {
    const complete = serve({
      capabilityDeclared: true,
      templates: ["users://{userId}"],
      prompts: [],
    });

    const check = await runCheck();

    expect(complete).toHaveBeenCalledWith(
      {
        ref: { type: "ref/resource", uri: "users://{userId}" },
        argument: { name: "userId", value: "123" },
      },
      expect.anything()
    );
    expect(check.status).toBe("passed");
  });

  it("keeps the existing no-reference not-applicable fallback", async () => {
    const complete = serve({
      capabilityDeclared: false,
      prompts: [{ name: "no-arguments" }],
    });

    const check = await runCheck();

    expect(complete).not.toHaveBeenCalled();
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });
});
