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

const CHECK_ID = "prompt-audio-mime-type-valid";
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
    options?: GetPromptOptions,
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
    options?: GetPromptOptions,
  ) => {
    options?.rawResponseCapture?.record(raw);
    throw new SdkError(
      SdkErrorCode.InvalidResult,
      "Invalid result for prompts/get",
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

function audio(fields: Record<string, unknown>) {
  return { type: "audio", data: "SGVsbG8h", ...fields };
}

describe("prompt-audio-mime-type-valid", () => {
  it("is listed, title-cased, and runs on all rubric revisions", () => {
    const check = getCheck();

    expect(MCP_CHECK_IDS.map(String)).toContain(CHECK_ID);
    expect(check.title).toBe("Prompt Audio MIME Type Valid");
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

  it("is a setup gap, without calling the prompt, when a required argument is left out", async () => {
    const { context, getPrompt } = makeContext({
      promptGets: ONE_PROMPT,
      requiredPromptArguments: { "hello-prompt": ["name"] },
    });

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
      [CHECK_ID]: { promptName: "audio-prompt" },
    };
    getPrompt.mockImplementation(
      answers(promptResult(audio({ mimeType: "audio/wav" }))),
    );

    const result = await getCheck().run(context);

    expect(getPrompt.mock.calls[0][1]).toEqual({ name: "audio-prompt" });
    expect(result).toMatchObject({
      status: "passed",
      details: { audioCount: 1, prompts: ["audio-prompt"] },
    });
  });

  it.each([
    ["P1 audio/wav", "audio/wav"],
    ["audio/mpeg", "audio/mpeg"],
    ["a parameter", "audio/ogg; codecs=opus"],
    ["a type that does not name audio", "application/octet-stream"],
  ])("%s passes", async (_case, mimeType) => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    getPrompt.mockImplementation(answers(promptResult(audio({ mimeType }))));

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "passed",
      details: { audioCount: 1, prompts: ["hello-prompt"] },
    });
  });

  it.each([
    ["F1 no mimeType", {}, "missing", rejectsAfter],
    ["F2 wav", { mimeType: "wav" }, "invalid", answers],
    ["an empty mimeType", { mimeType: "" }, "invalid", answers],
    ["audio/ with no subtype", { mimeType: "audio/" }, "invalid", answers],
    ["a space in front", { mimeType: " audio/wav" }, "invalid", answers],
    ["a null mimeType", { mimeType: null }, "invalid", rejectsAfter],
  ] as const)(
    "%s fails, from the raw reply",
    async (_case, fields, problem, reply) => {
      const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
      getPrompt.mockImplementation(
        reply(promptResult({ type: "text", text: "Intro" }, audio(fields))),
      );

      const result = await getCheck().run(context);

      expect(result).toMatchObject({
        status: "failed",
        details: {
          invalidAudioMimeTypes: [
            { promptName: "hello-prompt", messageIndex: 1, problem },
          ],
        },
      });
    },
  );

  it("can't grade a good MIME type in a reply the SDK rejected", async () => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    getPrompt.mockImplementation(
      rejectsAfter(
        promptResult(audio({ data: "not base64!", mimeType: "audio/wav" })),
      ),
    );

    const result = await getCheck().run(context);

    // The data is Audit-31's rule; this check cannot grade a reply the SDK
    // rejected for it, so it is not a pass here.
    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
  });

  it("an image-only prompt doesn't apply, even with a bad image MIME type", async () => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    getPrompt.mockImplementation(
      answers(
        promptResult({ type: "image", data: "SGVsbG8h", mimeType: "png" }),
      ),
    );

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  it("S1: a text-only prompt doesn't apply", async () => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    getPrompt.mockImplementation(
      answers(promptResult({ type: "text", text: "Hello!" })),
    );

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });
});
