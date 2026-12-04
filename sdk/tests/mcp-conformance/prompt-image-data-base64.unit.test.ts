import { describe, expect, it, vi } from "vitest";
import { MCPAuthError } from "../../src/mcp-client-manager/errors.js";
import { drivePromptFixtures } from "../../src/mcp-conformance/checks/modern.js";
import { PROMPT_CHECKS } from "../../src/mcp-conformance/checks/prompts.js";
import { normalizeMCPConformanceConfig } from "../../src/mcp-conformance/validation.js";
import type {
  MCPClientCheckContext,
  RawHttpCheckContext,
} from "../../src/mcp-conformance/types.js";

const CHECK_ID = "prompt-image-data-base64" as const;
const CHECK = PROMPT_CHECKS.find((check) => check.id === CHECK_ID)!;
const VERSIONS = [
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
  "2026-07-28",
] as const;

function imageResponse(data: string) {
  return {
    messages: [
      { role: "user", content: { type: "image", data, mimeType: "image/png" } },
    ],
  };
}

function textResponse() {
  return {
    messages: [{ role: "assistant", content: { type: "text", text: "hello" } }],
  };
}

function context({
  protocolVersion = "2025-11-25",
  promptOverrides,
  promptGets = [],
  capabilities = { prompts: {} },
  listingErrors = new Map(),
  getPrompt = vi.fn().mockResolvedValue(textResponse()),
}: {
  protocolVersion?: (typeof VERSIONS)[number];
  promptOverrides?: Record<string, { promptName: string; arguments?: Record<string, string> }>;
  promptGets?: Array<{ promptName: string; arguments?: Record<string, string> }>;
  capabilities?: Record<string, unknown> | undefined;
  listingErrors?: Map<string, unknown>;
  getPrompt?: ReturnType<typeof vi.fn>;
} = {}): MCPClientCheckContext {
  const config = normalizeMCPConformanceConfig({
    serverUrl: "https://example.test/mcp",
    protocolVersion,
    checkIds: [CHECK_ID],
    promptOverrides,
    fixtures: { promptGets },
  });
  return {
    config,
    manager: { getPrompt },
    serverId: "server-1",
    initializationInfo: { serverCapabilities: capabilities },
    listingErrors,
  } as unknown as MCPClientCheckContext;
}

describe("prompt-image-data-base64", () => {
  it.each(VERSIONS)("grades through the normal client on %s", async (version) => {
    const getPrompt = vi.fn().mockResolvedValue(imageResponse("iVBORw0KGgo="));
    const result = await CHECK.run(
      context({
        protocolVersion: version,
        promptGets: [{ promptName: "fixture" }],
        getPrompt,
      }),
    );

    expect(result.status).toBe("passed");
    expect(getPrompt).toHaveBeenCalledTimes(1);
  });

  it.each(VERSIONS)("fails invalid image data on %s", async (version) => {
    const result = await CHECK.run(
      context({
        protocolVersion: version,
        promptGets: [{ promptName: "fixture" }],
        getPrompt: vi.fn().mockResolvedValue(imageResponse("not base64!")),
      }),
    );
    expect(result.status).toBe("failed");
  });

  it("accepts empty Base64 and rejects non-standard syntax", async () => {
    for (const data of ["", "iVBORw0KGgo=", "AAAA", "AAA="]) {
      const result = await CHECK.run(
        context({
          promptGets: [{ promptName: "fixture" }],
          getPrompt: vi.fn().mockResolvedValue(imageResponse(data)),
        }),
      );
      expect(result.status).toBe("passed");
    }

    for (const data of [
      "not base64!",
      "AA-_",
      "AA /",
      "AAAA\n",
      "A===",
      "AA=A",
      "AAAA=",
    ]) {
      const result = await CHECK.run(
        context({
          promptGets: [{ promptName: "fixture" }],
          getPrompt: vi.fn().mockResolvedValue(imageResponse(data)),
        }),
      );
      expect(result.status).toBe("failed");
    }
  });

  it("accepts large valid Base64 without overflowing the stack", async () => {
    const data = "A".repeat(8 * 1024 * 1024);
    const response = imageResponse(data);
    const getPrompt = vi.fn(
      async (
        _serverId: string,
        _params: unknown,
        options?: { rawResponseCapture?: { record(response: unknown): void } },
      ) => {
        options?.rawResponseCapture?.record(response);
        return response;
      },
    );

    const result = await CHECK.run(
      context({
        promptGets: [{ promptName: "fixture" }],
        getPrompt,
      }),
    );

    expect(result.status).toBe("passed");
  });

  it("uses only the keyed override when one is configured", async () => {
    const getPrompt = vi.fn().mockResolvedValue(imageResponse(""));
    const result = await CHECK.run(
      context({
        promptOverrides: {
          [CHECK_ID]: { promptName: " selected-prompt ", arguments: { size: "small" } },
        },
        promptGets: [{ promptName: "legacy-fixture" }],
        getPrompt,
      }),
    );

    expect(result.status).toBe("passed");
    expect(getPrompt).toHaveBeenCalledTimes(1);
    expect(getPrompt.mock.calls[0]?.[1]).toEqual({
      name: " selected-prompt ",
      arguments: { size: "small" },
    });
  });

  it("keeps concurrent check contexts bound to their own prompt selections", async () => {
    const firstGetPrompt = vi.fn().mockResolvedValue(imageResponse("AAAA"));
    const secondGetPrompt = vi
      .fn()
      .mockResolvedValue(imageResponse("not base64!"));
    const [first, second] = await Promise.all([
      CHECK.run(
        context({
          protocolVersion: "2025-06-18",
          promptOverrides: {
            [CHECK_ID]: { promptName: "first-prompt" },
          },
          getPrompt: firstGetPrompt,
        }),
      ),
      CHECK.run(
        context({
          protocolVersion: "2026-07-28",
          promptOverrides: {
            [CHECK_ID]: { promptName: "second-prompt" },
          },
          getPrompt: secondGetPrompt,
        }),
      ),
    ]);

    expect(first.status).toBe("passed");
    expect(second.status).toBe("failed");
    expect(firstGetPrompt.mock.calls[0]?.[1].name).toBe("first-prompt");
    expect(secondGetPrompt.mock.calls[0]?.[1].name).toBe("second-prompt");
  });

  it("grades every explicit CLI prompt fixture when no keyed override exists", async () => {
    const getPrompt = vi
      .fn()
      .mockResolvedValueOnce(imageResponse(""))
      .mockResolvedValueOnce(textResponse());
    const result = await CHECK.run(
      context({
        promptGets: [{ promptName: "first" }, { promptName: "second" }],
        getPrompt,
      }),
    );

    expect(result.status).toBe("passed");
    expect(getPrompt.mock.calls.map((call) => call[1].name)).toEqual([
      "first",
      "second",
    ]);
  });

  it("fails on any invalid observed image before reporting an unevaluated fixture", async () => {
    const getPrompt = vi
      .fn()
      .mockResolvedValueOnce(imageResponse("not base64!"))
      .mockRejectedValueOnce(new Error("request rejected"));
    const result = await CHECK.run(
      context({
        promptGets: [{ promptName: "invalid" }, { promptName: "unavailable" }],
        getPrompt,
      }),
    );

    expect(result.status).toBe("failed");
  });

  it("reports an unevaluated request as could-not-run, not invalid data", async () => {
    const result = await CHECK.run(
      context({
        promptGets: [{ promptName: "rejected" }],
        getPrompt: vi.fn().mockRejectedValue(new Error("schema rejected")),
      }),
    );

    expect(result.status).toBe("skipped");
    expect(result.skipReason).toBe("could-not-run");
  });

  it("reports a valid image plus a failed fixture as could-not-run", async () => {
    const getPrompt = vi
      .fn()
      .mockResolvedValueOnce(imageResponse("iVBORw0KGgo="))
      .mockRejectedValueOnce(new Error("request rejected"));
    const result = await CHECK.run(
      context({
        promptGets: [{ promptName: "valid" }, { promptName: "unavailable" }],
        getPrompt,
      }),
    );

    expect(result.status).toBe("skipped");
    expect(result.skipReason).toBe("could-not-run");
  });

  it.each(VERSIONS)(
    "keeps authentication ahead of capability and missing-selection handling on %s",
    async (version) => {
    const authBlocked = await CHECK.run(
      context({
        protocolVersion: version,
        capabilities: undefined,
        listingErrors: new Map([["prompts", new MCPAuthError("login required", 401)]]),
      }),
    );
    expect(authBlocked.details).toMatchObject({ missingInput: "login" });

    const noCapability = await CHECK.run(
      context({ protocolVersion: version, capabilities: {} }),
    );
    expect(noCapability.skipReason).toBe("not-applicable");

    const noSelection = await CHECK.run(context({ protocolVersion: version }));
    expect(noSelection.details).toMatchObject({ missingInput: "promptSelection" });
    },
  );

  it.each(VERSIONS)("maps a getPrompt authentication refusal on %s", async (version) => {
    const result = await CHECK.run(
      context({
        protocolVersion: version,
        promptGets: [{ promptName: "protected" }],
        getPrompt: vi.fn().mockRejectedValue(new MCPAuthError("login required", 401)),
      }),
    );

    expect(result.skipReason).toBe("could-not-run");
    expect(result.details).toMatchObject({ missingInput: "login" });
  });

  it.each(VERSIONS)(
    "treats successful text-only prompt responses as not applicable on %s",
    async (version) => {
    const result = await CHECK.run(
      context({
        protocolVersion: version,
        promptGets: [{ promptName: "fixture" }],
        getPrompt: vi.fn().mockResolvedValue(textResponse()),
      }),
    );
    expect(result.skipReason).toBe("not-applicable");
    },
  );

  it("keeps explicit prompt fixtures on the raw wire-schema path", async () => {
    const serverUrl = "https://example.test/mcp";
    const config = normalizeMCPConformanceConfig({
      serverUrl,
      protocolVersion: "2026-07-28",
      promptOverrides: {
        [CHECK_ID]: { promptName: "selected-prompt" },
      },
      fixtures: { promptGets: [{ promptName: "wire-fixture" }] },
    });
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const request = JSON.parse(String(init?.body ?? "{}")) as {
          id: number;
          method: string;
          params?: Record<string, unknown>;
        };
        return Response.json({
          jsonrpc: "2.0",
          id: request.id,
          result:
            request.method === "server/discover"
              ? { capabilities: { prompts: {} } }
              : { messages: [] },
        });
      },
    );
    const ctx = {
      config,
      serverUrl,
      fetchFn: fetchMock as unknown as typeof fetch,
    } as RawHttpCheckContext;

    expect(await drivePromptFixtures(ctx)).toBe(1);
    const requests = fetchMock.mock.calls.map((call) =>
      JSON.parse(String(call[1]?.body ?? "{}")),
    );
    expect(requests.map((request) => request.method)).toEqual([
      "server/discover",
      "prompts/get",
    ]);
    expect(requests[1]?.params?.name).toBe("wire-fixture");
  });
});
