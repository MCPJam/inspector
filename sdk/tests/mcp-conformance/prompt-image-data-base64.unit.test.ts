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

const CHECK_ID = "prompt-image-data-base64";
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
  listingError,
  requiredPromptArguments,
  capabilities = { prompts: {} },
}: {
  promptGets?: Array<{ promptName: string }>;
  listingError?: unknown;
  requiredPromptArguments?: Record<string, string[]>;
  capabilities?: Record<string, unknown>;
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

// A 1x1 transparent PNG, the smallest real image.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

function image(fields: Record<string, unknown>) {
  return { type: "image", mimeType: "image/png", ...fields };
}

describe("prompt-image-data-base64", () => {
  it("is listed, title-cased, and runs on all rubric revisions", () => {
    const check = getCheck();

    expect(MCP_CHECK_IDS.map(String)).toContain(CHECK_ID);
    expect(check.title).toBe("Prompt Image Data Base64");
    for (const version of VERSIONS) {
      expect(checkRunsOnVersion(check.id, version)).toBe(true);
    }
  });

  it("W1: asks for a login ahead of a missing prompt", async () => {
    const { context, getPrompt } = makeContext({
      listingError: new MCPAuthError("Authorization required", 401),
    });

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { authorizationRequired: true, missingInput: "login" },
    });
    expect(getPrompt).not.toHaveBeenCalled();
  });

  it("asks for a login when prompts/get itself is refused", async () => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    getPrompt.mockRejectedValue(
      new MCPAuthError("Authorization required", 401)
    );

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { authorizationRequired: true, missingInput: "login" },
    });
  });

  it("is not applicable when the server does not declare prompts", async () => {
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

  it("uses the prompt picked for this check over the shared fixtures", async () => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    (context.config as { promptOverrides?: unknown }).promptOverrides = {
      [CHECK_ID]: { promptName: "image-prompt", arguments: { size: "1" } },
    };
    getPrompt.mockImplementation(answers(promptResult(image({ data: PNG }))));

    const result = await getCheck().run(context);

    expect(getPrompt).toHaveBeenCalledTimes(1);
    expect(getPrompt.mock.calls[0][1]).toEqual({
      name: "image-prompt",
      arguments: { size: "1" },
    });
    expect(result).toMatchObject({
      status: "passed",
      details: { imageCount: 1, prompts: ["image-prompt"] },
    });
  });

  it("is a setup gap, without calling the prompt, when a required argument is left out", async () => {
    const { context, getPrompt } = makeContext({
      promptGets: ONE_PROMPT,
      requiredPromptArguments: { "hello-prompt": ["name"] },
    });

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: {
        missingInput: "promptSelection",
        missingArguments: [
          { promptName: "hello-prompt", argumentNames: ["name"] },
        ],
      },
    });
    expect(getPrompt).not.toHaveBeenCalled();
  });

  // The schema marks image `data` as `format: byte` with no minimum length,
  // so empty data is valid Base64. The image itself is never decoded.
  it.each([
    ["P1 a real PNG", PNG],
    ["padded data", "SGVsbG8h"],
    ["one pad", "SGVsbG8="],
    ["empty data", ""],
  ])("%s passes", async (_case, data) => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    getPrompt.mockImplementation(answers(promptResult(image({ data }))));

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "passed",
      details: { imageCount: 1, prompts: ["hello-prompt"] },
    });
  });

  it("passes a large image without a regex stack overflow", async () => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    const data = "QUJD".repeat(1_000_000);
    getPrompt.mockImplementation(answers(promptResult(image({ data }))));

    const result = await getCheck().run(context);

    expect(result).toMatchObject({ status: "passed" });
  });

  it.each([
    ["F1 not Base64 at all", { data: "not base64!" }, "invalid", rejectsAfter],
    ["missing padding", { data: "SGVsbG8" }, "invalid", answers],
    ["a space inside", { data: "SGVs bG8h" }, "invalid", answers],
    ["a line break inside", { data: "SGVs\nbG8h" }, "invalid", answers],
    ["the URL-safe alphabet", { data: "SGV-bG8_" }, "invalid", answers],
    [
      "a data: URL",
      { data: `data:image/png;base64,${PNG}` },
      "invalid",
      answers,
    ],
    ["a number", { data: 42 }, "invalid", rejectsAfter],
    ["no data", {}, "missing", rejectsAfter],
  ] as const)(
    "%s fails, from the raw reply",
    async (_case, fields, problem, reply) => {
      const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
      getPrompt.mockImplementation(
        reply(promptResult({ type: "text", text: "Intro" }, image(fields)))
      );

      const result = await getCheck().run(context);

      expect(result).toMatchObject({
        status: "failed",
        details: {
          invalidImages: [
            { promptName: "hello-prompt", messageIndex: 1, problem },
          ],
        },
      });
    }
  );

  it("fails only the bad image in a mix", async () => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    getPrompt.mockImplementation(
      rejectsAfter(promptResult(image({ data: PNG }), image({ data: "@@@" })))
    );

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "failed",
      details: {
        invalidImages: [
          { promptName: "hello-prompt", messageIndex: 1, problem: "invalid" },
        ],
      },
    });
  });

  it.each([
    ["S1 text only", [{ type: "text", text: "Hello!" }]],
    [
      "an embedded resource only",
      [{ type: "resource", resource: { uri: "hello://a", text: "Hi" } }],
    ],
  ])("%s doesn't apply", async (_case, blocks) => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    getPrompt.mockImplementation(answers(promptResult(...blocks)));

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  it("can't grade a reply the SDK rejected for another reason", async () => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    getPrompt.mockImplementation(rejectsAfter(promptResult({ type: "text" })));

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
  });

  it("can't grade a prompt that errors", async () => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    getPrompt.mockRejectedValue(new Error("boom"));

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: {
        requestFailures: [{ promptName: "hello-prompt", message: "boom" }],
      },
    });
  });
});
