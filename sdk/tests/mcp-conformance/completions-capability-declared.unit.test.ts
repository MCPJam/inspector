import { afterEach, describe, expect, it, vi } from "vitest";
import { Client, ProtocolError } from "@modelcontextprotocol/client";
import { MCPClientManager } from "../../src/mcp-client-manager/MCPClientManager.js";
import { wrapLegacyClient } from "../../src/mcp-client-manager/managed-mcp-client-factory.js";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import * as operations from "../../src/operations.js";

vi.mock("../../src/operations.js", () => ({
  listPrompts: vi.fn(),
  listResources: vi.fn(),
  listTools: vi.fn(),
  withEphemeralClient: vi.fn(),
}));

const mockedOperations = vi.mocked(operations);
type Prompt = Awaited<
  ReturnType<typeof operations.listPrompts>
>["prompts"][number];
type ResponseKind =
  "result" | "method-not-found" | "other-error" | "timeout" | "transport-error";
const requestTimeout = Object.assign(new Error("Request timed out"), {
  code: "REQUEST_TIMEOUT",
});

function serve(options: {
  capabilityDeclared: boolean;
  response?: ResponseKind;
  prompts?: Prompt[];
  templates?: string[];
}) {
  const client = wrapLegacyClient(
    new Client({ name: "S006 test", version: "1.0.0" })
  );
  const complete = vi.spyOn(client, "complete").mockImplementation(async () => {
    const response = options.response ?? "result";
    if (response === "method-not-found") {
      throw ProtocolError.fromError(-32601, "Method not found", {});
    }
    if (response === "timeout") throw requestTimeout;
    if (response === "transport-error") throw new TypeError("fetch failed");
    if (response === "other-error") {
      throw new Error("Request failed");
    }
    return { completion: { values: ["paris"], hasMore: false } };
  });
  const manager = new MCPClientManager();
  vi.spyOn(manager, "getManagedClient").mockReturnValue(client);
  const initializationInfo = {
    protocolVersion: "2025-11-25",
    transport: "streamable-http",
    serverCapabilities: {
      prompts: {},
      resources: {},
      ...(options.capabilityDeclared ? { completions: {} } : {}),
    },
    serverVersion: { name: "S006 test", version: "1.0.0" },
    instructions: undefined,
    clientCapabilities: {},
  } satisfies NonNullable<ReturnType<typeof manager.getInitializationInfo>>;
  vi.spyOn(manager, "getInitializationInfo").mockReturnValue(
    initializationInfo
  );
  vi.spyOn(manager, "listResourceTemplates").mockResolvedValue({
    resourceTemplates: (options.templates ?? []).map((uriTemplate) => ({
      uriTemplate,
      name: uriTemplate,
    })),
  });
  mockedOperations.withEphemeralClient.mockImplementation(async (_config, fn) =>
    fn(manager, "server-1")
  );
  mockedOperations.listTools.mockResolvedValue({ tools: [] });
  mockedOperations.listPrompts.mockResolvedValue({
    prompts: options.prompts ?? [
      { name: "hello-prompt", arguments: [{ name: "name" }] },
    ],
  });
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
  const check = result.checks.find(
    (resultCheck) => resultCheck.id === "completions-capability-declared"
  );
  if (!check) throw new Error("S006 check result missing");
  return check;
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
      if (response === "method-not-found") {
        expect(check.details?.serverAnswered).toBe(true);
      } else {
        expect(check.details?.serverAnswered).toBeUndefined();
      }
    }
  );

  it.each(["timeout", "transport-error"] as const)(
    "does not mark a %s as a server answer",
    async (response) => {
      serve({ capabilityDeclared: true, response });
      const check = await runCheck();
      expect(check.details?.serverAnswered).toBeUndefined();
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
