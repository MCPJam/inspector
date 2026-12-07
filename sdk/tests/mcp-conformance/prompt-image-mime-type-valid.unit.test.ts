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
import { isMediaType } from "../../src/mcp-conformance/checks/mime-type-format.js";

const CHECK_ID = "prompt-image-mime-type-valid";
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

function image(fields: Record<string, unknown>) {
  return { type: "image", data: "SGVsbG8h", ...fields };
}

describe("isMediaType", () => {
  it.each([
    "image/png",
    "image/svg+xml",
    "image/vnd.microsoft.icon",
    "IMAGE/PNG",
    "application/octet-stream",
    "image/x-custom",
    "image/png;foo=bar",
    'image/png; name="a b"',
    'image/png; name="a\tb"',
    'image/png; name="a\\"b"',
    'image/png; name="caf\u00e9"',
    // RFC 9110 allows an empty parameter after a `;`.
    "image/png;",
    "image/png; ",
    "image/png;;foo=bar",
  ])("accepts %j", (value) => {
    expect(isMediaType(value)).toBe(true);
  });

  it.each([
    "png",
    "",
    "image/",
    "/png",
    "image",
    " image/png",
    "image/png ",
    "image/png/extra",
    "image /png",
    "image/p ng",
    "image/png; foo",
    "image/png; foo=",
    "ímage/png",
    "image/.png",
    // RFC 9110 allows no control character but HTAB in a quoted value.
    'image/png; name="a\u0000b"',
    'image/png; name="a\u007fb"',
    'image/png; name="a\\\u0000"',
    'image/png; name="a\rb"',
  ])("rejects %j", (value) => {
    expect(isMediaType(value)).toBe(false);
  });

  it("rejects a name longer than 127 characters", () => {
    expect(isMediaType(`image/${"a".repeat(127)}`)).toBe(true);
    expect(isMediaType(`image/${"a".repeat(128)}`)).toBe(false);
  });

  it("rejects a long run of empty parameters and spaces quickly", () => {
    const value = `image/png${"; ".repeat(50_000)}!`;
    const startedAt = Date.now();
    expect(isMediaType(value)).toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(1000);
  });

  it("rejects non-strings", () => {
    expect(isMediaType(undefined)).toBe(false);
    expect(isMediaType(null)).toBe(false);
    expect(isMediaType(42)).toBe(false);
  });
});

describe("prompt-image-mime-type-valid", () => {
  it("is listed, title-cased, and runs on all rubric revisions", () => {
    const check = getCheck();

    expect(MCP_CHECK_IDS.map(String)).toContain(CHECK_ID);
    expect(check.title).toBe("Prompt Image MIME Type Valid");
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
      [CHECK_ID]: { promptName: "image-prompt" },
    };
    getPrompt.mockImplementation(
      answers(promptResult(image({ mimeType: "image/png" }))),
    );

    const result = await getCheck().run(context);

    expect(getPrompt.mock.calls[0][1]).toEqual({ name: "image-prompt" });
    expect(result).toMatchObject({
      status: "passed",
      details: { imageCount: 1, prompts: ["image-prompt"] },
    });
  });

  it.each([
    ["P1 image/png", "image/png"],
    ["image/svg+xml", "image/svg+xml"],
    ["a type that does not name an image", "application/octet-stream"],
  ])("%s passes", async (_case, mimeType) => {
    const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
    getPrompt.mockImplementation(answers(promptResult(image({ mimeType }))));

    const result = await getCheck().run(context);

    expect(result).toMatchObject({
      status: "passed",
      details: { imageCount: 1, prompts: ["hello-prompt"] },
    });
  });

  it.each([
    ["F1 no mimeType", {}, "missing", rejectsAfter],
    ["F2 png", { mimeType: "png" }, "invalid", answers],
    ["an empty mimeType", { mimeType: "" }, "invalid", answers],
    ["image/ with no subtype", { mimeType: "image/" }, "invalid", answers],
    ["a null mimeType", { mimeType: null }, "invalid", rejectsAfter],
  ] as const)(
    "%s fails, from the raw reply",
    async (_case, fields, problem, reply) => {
      const { context, getPrompt } = makeContext({ promptGets: ONE_PROMPT });
      getPrompt.mockImplementation(
        reply(promptResult({ type: "text", text: "Intro" }, image(fields))),
      );

      const result = await getCheck().run(context);

      expect(result).toMatchObject({
        status: "failed",
        details: {
          invalidImageMimeTypes: [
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
        promptResult(image({ data: "not base64!", mimeType: "image/png" })),
      ),
    );

    const result = await getCheck().run(context);

    // The data is Audit-29's rule; this check cannot grade a reply the SDK
    // rejected for it, so it is not a pass here.
    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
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
