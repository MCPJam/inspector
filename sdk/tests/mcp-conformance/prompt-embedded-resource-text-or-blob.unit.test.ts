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

const CHECK_ID = "prompt-embedded-resource-text-or-blob";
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
}: {
  promptGets?: Array<{ promptName: string }>;
  listingError?: unknown;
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
    },
    initializationInfo: { serverCapabilities: { prompts: {} } },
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

function resource(fields: Record<string, unknown>) {
  return {
    type: "resource",
    resource: { uri: "hello://greeting", mimeType: "text/plain", ...fields },
  };
}

describe("prompt-embedded-resource-text-or-blob", () => {
  it("is listed, title-cased, and runs on all rubric revisions", () => {
    const check = getCheck();

    expect(MCP_CHECK_IDS.map(String)).toContain(CHECK_ID);
    expect(check.title).toBe("Prompt Embedded Resource Text Or Blob");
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

  it.each([
    ["P1 text", { text: "Hello!" }],
    ["P2 blob", { blob: "SGVsbG8h" }],
  ])("%s passes", async (_case, fields) => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    getPrompt.mockImplementation(answers(promptResult(resource(fields))));

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "passed",
      details: { resourceCount: 1, prompts: ["hello-prompt"] },
    });
  });

  it.each([
    ["F1 no text and no blob", {}, "missing", rejectsAfter],
    ["F2 blob @@@", { blob: "@@@" }, "invalid", rejectsAfter],
    ["F3 unpadded blob", { blob: "SGVsbG8" }, "invalid", answers],
  ] as const)(
    "%s fails, from the raw reply",
    async (_case, fields, problem, reply) => {
      const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
      getPrompt.mockImplementation(
        reply(promptResult({ type: "text", text: "Intro" }, resource(fields)))
      );

      const result = await getCheck().run(context);

      expect(result).toMatchObject({
        status: "failed",
        details: {
          invalidResources: [
            { promptName: "hello-prompt", messageIndex: 1, problem },
          ],
        },
      });
    }
  );

  it("S1: a prompt with no embedded resource doesn't apply", async () => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    getPrompt.mockImplementation(
      answers(promptResult({ type: "text", text: "Hello!" }))
    );

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  it.each([
    ["a bad text block", { type: "text" }],
    ["a bad image", { type: "image", data: "Y29udHJvbA==" }],
  ])(
    "can't grade %s the SDK rejected, rather than failing",
    async (_label, block) => {
      const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
      getPrompt.mockImplementation(rejectsAfter(promptResult(block)));

      const result = await getCheck().run(context);

      expect(result).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
      });
    }
  );

  it("fails a mix of a good and a bad resource", async () => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    getPrompt.mockImplementation(
      rejectsAfter(
        promptResult(resource({ text: "Hello!" }), resource({ blob: "@@@" }))
      )
    );

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "failed",
      details: {
        invalidResources: [
          { promptName: "hello-prompt", messageIndex: 1, problem: "invalid" },
        ],
      },
    });
  });

  // Edge grades follow the schema: `text` is any string and `blob` any
  // `format: byte` string, with no minimum length, and either shape is enough.
  it.each([
    ["empty text", { text: "" }],
    ["empty blob", { blob: "" }],
    ["text beside a bad blob", { text: "Hello!", blob: "@@@" }],
    ["a valid blob beside non-string text", { text: 42, blob: "SGVsbG8=" }],
  ])("passes %s", async (_case, fields) => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    getPrompt.mockImplementation(answers(promptResult(resource(fields))));

    const result = await getCheck().run(context);

    expect(result).toMatchObject({ status: "passed" });
  });
});
