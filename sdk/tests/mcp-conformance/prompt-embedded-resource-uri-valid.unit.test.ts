import { describe, expect, it, vi } from "vitest";
import { SdkError, SdkErrorCode } from "@modelcontextprotocol/client";
import { MCPAuthError } from "../../src/mcp-client-manager/errors.js";
import { RawPromptResultCapture } from "../../src/mcp-client-manager/prompt-response-observer.js";
import type { MCPClientCheckContext } from "../../src/mcp-conformance/types.js";
import {
  checkRunsOnVersion,
  MCP_CHECK_IDS,
} from "../../src/mcp-conformance/types.js";
import { PROMPT_CHECKS } from "../../src/mcp-conformance/checks/prompts.js";
import { normalizeMCPConformanceConfig } from "../../src/mcp-conformance/validation.js";

const CHECK_ID = "prompt-embedded-resource-uri-valid";
const VERSIONS = [
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
  "2026-07-28",
] as const;

type GetPromptOptions = { rawResponseCapture?: RawPromptResultCapture };

function getCheck() {
  const check = PROMPT_CHECKS.find(({ id }) => String(id) === CHECK_ID);
  if (!check) throw new Error(`Missing ${CHECK_ID} definition`);
  return check;
}

function promptResult(...content: unknown[]) {
  return {
    messages: content.map((block) => ({ role: "user", content: block })),
  };
}

/** The server's reply passes the SDK schema: recorded raw, then returned. */
function answers(raw: unknown) {
  return async (
    _serverId: string,
    _params: unknown,
    options?: GetPromptOptions
  ) => {
    options?.rawResponseCapture?.record(raw);
    return raw;
  };
}

/** Like the real client: the raw reply reaches the tap, then the SDK rejects it. */
function rejectsAfter(raw: unknown) {
  return async (
    _serverId: string,
    _params: unknown,
    options?: GetPromptOptions
  ) => {
    options?.rawResponseCapture?.record(raw);
    throw new SdkError(
      SdkErrorCode.InvalidResult,
      "Invalid result for prompts/get"
    );
  };
}

function makeContext({
  promptGets = [],
  promptOverrides,
  listingError,
  capabilities = { prompts: {} },
  requiredPromptArguments,
}: {
  promptGets?: Array<{
    promptName: string;
    arguments?: Record<string, string>;
  }>;
  promptOverrides?: Record<
    string,
    { promptName: string; arguments?: Record<string, string> }
  >;
  listingError?: unknown;
  capabilities?: Record<string, unknown>;
  requiredPromptArguments?: Record<string, string[]>;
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
      ...(promptOverrides ? { promptOverrides } : {}),
    },
    initializationInfo: { serverCapabilities: capabilities },
    listingErrors,
    availableTools: [],
    availablePrompts: ["hello-prompt"],
    requiredPromptArguments,
    availableResources: [],
    availableResourceTemplates: [],
  } as unknown as MCPClientCheckContext;
  return { context, getPrompt };
}

const ONE_PROMPT = [{ promptName: "hello-prompt" }];

function resource(uri?: unknown) {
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

  it("asks for a login ahead of a missing prompt", async () => {
    const { context, getPrompt } = makeContext({
      listingError: new MCPAuthError("Authorization required", 401),
    });

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: {
        authorizationRequired: true,
        statusCode: 401,
        missingInput: "login",
      },
    });
    expect(getPrompt).not.toHaveBeenCalled();
  });

  it("is a setup gap when no prompt is selected", async () => {
    const { context, getPrompt } = makeContext();

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { missingInput: "promptSelection" },
    });
    expect(getPrompt).not.toHaveBeenCalled();
  });

  it("does not apply when the server declares no prompts", async () => {
    const { context, getPrompt } = makeContext({
      promptGets: ONE_PROMPT,
      capabilities: {},
    });

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
    expect(getPrompt).not.toHaveBeenCalled();
  });

  it.each(["hello://greeting", "hello://host:99999"])(
    "passes the RFC 3986 URI %s",
    async (uri) => {
      const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
      getPrompt.mockImplementation(answers(promptResult(resource(uri))));

      const result = await getCheck().run(context);

      expect(result).toMatchObject({
        status: "passed",
        details: { resourceCount: 1, prompts: ["hello-prompt"] },
      });
      expect(getPrompt).toHaveBeenCalledWith(
        "server-1",
        { name: "hello-prompt" },
        expect.objectContaining({
          cacheMode: "bypass",
          rawResponseCapture: expect.any(RawPromptResultCapture),
        })
      );
    }
  );

  it.each(["", "not a uri", "/greeting", "hello:{x}", "hello:<x>"])(
    "fails the non-URI string %j",
    async (uri) => {
      const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
      getPrompt.mockImplementation(answers(promptResult(resource(uri))));

      const result = await getCheck().run(context);

      expect(result).toMatchObject({
        status: "failed",
        details: {
          invalidUris: [
            { promptName: "hello-prompt", messageIndex: 0, problem: "invalid" },
          ],
        },
      });
    }
  );

  it.each([
    ["missing", resource()],
    ["invalid", resource(42)],
  ])(
    "fails a %s URI the SDK rejected, from the raw reply",
    async (problem, block) => {
      const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
      getPrompt.mockImplementation(
        rejectsAfter(promptResult({ type: "text", text: "Intro" }, block))
      );

      const result = await getCheck().run(context);

      expect(result).toMatchObject({
        status: "failed",
        details: {
          invalidUris: [
            { promptName: "hello-prompt", messageIndex: 1, problem },
          ],
        },
      });
    }
  );

  it.each([
    ["a bad text block", { type: "text" }],
    ["a bad image", { type: "image", data: "Y29udHJvbA==" }],
    ["a valid resource next to a bad text block", null],
  ])(
    "can't grade %s the SDK rejected, rather than failing the URI",
    async (_label, block) => {
      const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
      const raw =
        block === null
          ? promptResult(resource("hello://greeting"), { type: "text" })
          : promptResult(block);
      getPrompt.mockImplementation(rejectsAfter(raw));

      const result = await getCheck().run(context);

      expect(result).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
        details: {
          requestFailures: [
            expect.objectContaining({ promptName: "hello-prompt" }),
          ],
        },
      });
    }
  );

  it.each([
    ["no messages array", { messages: "not-an-array" }],
    [
      "a resource block without a resource",
      promptResult({ type: "resource", resource: "hello://greeting" }),
    ],
  ])("can't grade a reply with %s", async (_label, raw) => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    getPrompt.mockImplementation(rejectsAfter(raw));

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
  });

  it("can't grade a prompt whose request failed before any reply", async () => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    getPrompt.mockRejectedValue(new Error("connection reset"));

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: {
        requestFailures: [
          { promptName: "hello-prompt", message: "connection reset" },
        ],
      },
    });
  });

  it("does not apply to a prompt that returns no embedded resource", async () => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    getPrompt.mockImplementation(
      answers(promptResult({ type: "text", text: "Hello" }))
    );

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  it("asks for a login when prompts/get is refused", async () => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    getPrompt.mockRejectedValue(
      new MCPAuthError("Authorization required", 401)
    );

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: {
        authorizationRequired: true,
        statusCode: 401,
        missingInput: "login",
      },
    });
  });

  it("fails a bad URI in any selected prompt, even beside a refused one", async () => {
    const { context, getPrompt } = makeContext({
      promptGets: [
        { promptName: "good-prompt" },
        { promptName: "refused-prompt" },
        { promptName: "bad-prompt" },
      ],
    });
    getPrompt
      .mockImplementationOnce(
        answers(promptResult(resource("hello://greeting")))
      )
      .mockRejectedValueOnce(new MCPAuthError("Authorization required", 401))
      .mockImplementationOnce(rejectsAfter(promptResult(resource())));

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "failed",
      details: {
        invalidUris: [
          { promptName: "bad-prompt", messageIndex: 0, problem: "missing" },
        ],
      },
    });
    expect(getPrompt).toHaveBeenCalledTimes(3);
  });
});

describe("prompt-embedded-resource-uri-valid prompt pick", () => {
  it("renders the prompt picked for this check instead of the shared fixtures", async () => {
    const { context, getPrompt } = makeContext({
      promptGets: [{ promptName: "fixture-prompt" }],
      promptOverrides: {
        [CHECK_ID]: { promptName: "picked-prompt", arguments: { name: "Ada" } },
      },
    });
    getPrompt.mockImplementation(
      answers(promptResult(resource("hello://greeting")))
    );

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "passed",
      details: { prompts: ["picked-prompt"] },
    });
    expect(getPrompt).toHaveBeenCalledTimes(1);
    expect(getPrompt).toHaveBeenCalledWith(
      "server-1",
      { name: "picked-prompt", arguments: { name: "Ada" } },
      expect.anything()
    );
  });

  it("is a setup gap, without calling the prompt, when the pick leaves out a required argument", async () => {
    const { context, getPrompt } = makeContext({
      promptOverrides: {
        [CHECK_ID]: { promptName: "weather", arguments: { units: "" } },
      },
      requiredPromptArguments: { weather: ["city", "units"] },
    });

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: {
        missingInput: "promptSelection",
        missingInputMessage:
          'Add the required arguments for "weather" (city), then run again.',
        missingArguments: [{ promptName: "weather", argumentNames: ["city"] }],
      },
    });
    expect(getPrompt).not.toHaveBeenCalled();
  });

  it("refuses a null pick with the usual validation error, not a TypeError", () => {
    expect(() =>
      normalizeMCPConformanceConfig({
        serverUrl: "http://localhost:3000/mcp",
        promptOverrides: { [CHECK_ID]: null } as never,
      })
    ).toThrow(`promptOverrides.${CHECK_ID} requires a non-empty promptName`);
  });
});
