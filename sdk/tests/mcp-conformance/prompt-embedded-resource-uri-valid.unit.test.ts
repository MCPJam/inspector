import { describe, expect, it, vi } from "vitest";
import { MCPAuthError } from "../../src/mcp-client-manager/errors.js";
import type { MCPClientCheckContext } from "../../src/mcp-conformance/types.js";
import {
  checkRunsOnVersion,
  MCP_CHECK_IDS,
} from "../../src/mcp-conformance/types.js";
import { PROMPT_CHECKS } from "../../src/mcp-conformance/checks/prompts.js";

const CHECK_ID = "prompt-embedded-resource-uri-valid";
const VERSIONS = [
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
  "2026-07-28",
] as const;

function getCheck() {
  const check = PROMPT_CHECKS.find(({ id }) => String(id) === CHECK_ID);
  if (!check) throw new Error(`Missing ${CHECK_ID} definition`);
  return check;
}

function makePromptResult(content: unknown) {
  return {
    messages: [{ role: "user", content }],
  } as unknown as Awaited<
    ReturnType<MCPClientCheckContext["manager"]["getPrompt"]>
  >;
}

function makeContext({
  promptGets = [],
  listingError,
}: {
  promptGets?: Array<{
    promptName: string;
    arguments?: Record<string, string>;
  }>;
  listingError?: unknown;
} = {}) {
  const getPrompt = vi.fn();
  const listingErrors = listingError
    ? new Map([["prompts", listingError]])
    : undefined;
  const context = {
    manager: { getPrompt },
    client: {},
    serverId: "server-1",
    config: {
      era: "legacy",
      checkTimeout: 1000,
      fixtures: { toolCalls: [], promptGets },
    },
    initializationInfo: { serverCapabilities: { prompts: {} } },
    listingErrors,
    availableTools: [],
    availablePrompts: ["hello-prompt"],
    availableResources: [],
    availableResourceTemplates: [],
  } as unknown as MCPClientCheckContext;
  return { context, getPrompt };
}

function resource(uri?: string) {
  return {
    type: "resource",
    resource: {
      ...(uri === undefined ? {} : { uri }),
      mimeType: "text/plain",
      text: "Hello",
    },
  };
}

describe("prompt-embedded-resource-uri-valid", () => {
  it("is listed, title-cased, and runs on all rubric revisions", () => {
    const check = getCheck();

    expect(MCP_CHECK_IDS.map(String)).toContain(CHECK_ID);
    expect(check.title).toBe("Prompt Embedded Resource URI Valid");
    for (const version of VERSIONS) {
      expect(checkRunsOnVersion(check.id, version)).toBe(true);
    }
  });

  it("keeps an authorization warning ahead of a missing-fixture skip", async () => {
    const { context, getPrompt } = makeContext({
      listingError: new MCPAuthError("Authorization required", 401),
    });

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { authorizationRequired: true, statusCode: 401 },
    });
    expect(getPrompt).not.toHaveBeenCalled();
  });

  it("warns when no prompt fixture was supplied", async () => {
    const { context, getPrompt } = makeContext();

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
    expect(result.error?.message).toContain("fixtures.promptGets");
    expect(getPrompt).not.toHaveBeenCalled();
  });

  it("passes an embedded resource with a valid URI through the client", async () => {
    const { context, getPrompt } = makeContext({
      promptGets: [{ promptName: "hello-prompt" }],
    });
    getPrompt.mockResolvedValue(makePromptResult(resource("hello://greeting")));

    const result = await getCheck().run(context);

    expect(result.status).toBe("passed");
    expect(getPrompt).toHaveBeenCalledWith(
      "server-1",
      { name: "hello-prompt" },
      expect.anything()
    );
  });

  it.each([
    ["missing", resource()],
    ["invalid", resource("not a uri")],
  ])("fails an embedded resource with a %s URI", async (_kind, content) => {
    const { context, getPrompt } = makeContext({
      promptGets: [{ promptName: "hello-prompt" }],
    });
    getPrompt.mockResolvedValue(makePromptResult(content));

    const result = await getCheck().run(context);

    expect(result.status).toBe("failed");
  });

  it("skips a prompt that returns no embedded resource", async () => {
    const { context, getPrompt } = makeContext({
      promptGets: [{ promptName: "hello-prompt" }],
    });
    getPrompt.mockResolvedValue(
      makePromptResult({ type: "text", text: "Hello" })
    );

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  it("warns when prompts/get is blocked by authorization", async () => {
    const { context, getPrompt } = makeContext({
      promptGets: [{ promptName: "hello-prompt" }],
    });
    getPrompt.mockRejectedValue(
      new MCPAuthError("Authorization required", 401)
    );

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { authorizationRequired: true, statusCode: 401 },
    });
  });
});
