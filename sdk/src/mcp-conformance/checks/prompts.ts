import { PROTOCOL_CHECK_CATALOG } from "../../conformance-catalog.js";
import type {
  MCPCheckResult,
  MCPClientCheckContext,
  MCPClientCheckDefinition,
} from "../types.js";
import {
  AUTHORIZATION_REQUIRED_MESSAGE,
  isAuthorizationRefusal,
} from "../../conformance-authorization.js";
import { loginRequiredDetails } from "../../conformance-login.js";
import { needsSetupDetails } from "../../conformance-input.js";
import { RawPromptResultCapture } from "../../mcp-client-manager/prompt-response-observer.js";
import {
  couldNotRunResult,
  declaredListRefusal,
  errorMessage,
  failedResult,
  listErrorResult,
  notApplicableResult,
  passedResult,
  undeclaredCapabilityResult,
} from "./helpers.js";
import { isRfc3986Uri } from "./uri-format.js";
import { isStandardBase64 } from "../../base64.js";
import { isMediaType } from "./mime-type-format.js";

const PROMPT_RESOURCE_URI_CHECK_ID =
  "prompt-embedded-resource-uri-valid" as const;
const PROMPT_EMBEDDED_RESOURCE_MIME_CHECK_ID =
  "prompt-embedded-resource-mime-type" as const;
const PROMPT_RESOURCE_CONTENT_CHECK_ID =
  "prompt-embedded-resource-text-or-blob" as const;
const PROMPT_IMAGE_DATA_CHECK_ID = "prompt-image-data-base64" as const;
const PROMPT_AUDIO_DATA_CHECK_ID = "prompt-audio-data-base64" as const;
const PROMPT_IMAGE_MIME_CHECK_ID = "prompt-image-mime-type-valid" as const;
const PROMPT_AUDIO_MIME_CHECK_ID = "prompt-audio-mime-type-valid" as const;

type PromptRequestFailure = { promptName: string; message: string };
type MissingPromptArguments = { promptName: string; argumentNames: string[] };
type ResourceProblem = "missing" | "invalid";
type InvalidEmbeddedResource = {
  promptName: string;
  messageIndex: number;
  problem: ResourceProblem;
};
/**
 * Grades one graded block (an embedded resource, or an image content block):
 * its problem, or undefined when it passes.
 */
type ResourceGrade = (
  resource: Record<string, unknown>,
) => ResourceProblem | undefined;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const gradeResourceUri: ResourceGrade = (resource) => {
  if (!("uri" in resource)) return "missing";
  return isRfc3986Uri(resource.uri) ? undefined : "invalid";
};

// The spec asks for "the appropriate MIME type"; we check only that it is a
// nonblank string, not which type it names.
const gradeResourceMimeType: ResourceGrade = (resource) => {
  const { mimeType } = resource;
  if (typeof mimeType === "string" && mimeType.trim()) return undefined;
  return "mimeType" in resource ? "invalid" : "missing";
};

// Either schema shape passes: a string `text`, or a Base64 `blob`.
const gradeResourceContent: ResourceGrade = (resource) => {
  if (typeof resource.text === "string") return undefined;
  if (typeof resource.blob === "string" && isStandardBase64(resource.blob)) {
    return undefined;
  }
  return "text" in resource || "blob" in resource ? "invalid" : "missing";
};

// Standard Base64 (RFC 4648) with its padding, the same rule as the
// text-or-blob check. Empty data is valid Base64; the image is not decoded.
// Audio blocks use it too: the spec gives audio the same rule.
const gradeImageData: ResourceGrade = (image) => {
  if (typeof image.data === "string" && isStandardBase64(image.data)) {
    return undefined;
  }
  return "data" in image ? "invalid" : "missing";
};

// "A valid MIME type": `type/subtype` by RFC 6838, so `png` or `image/` fails.
// Any well-formed type passes; we don't check that it names an image format.
// Audio blocks use it too: the spec gives audio the same rule.
const gradeImageMimeType: ResourceGrade = (image) => {
  if (isMediaType(image.mimeType)) return undefined;
  return "mimeType" in image ? "invalid" : "missing";
};

/**
 * The required arguments a prompt pick leaves out. Every spec revision has the
 * server refuse that call (`-32602`), so it is setup to fix, not a server
 * fault. An empty string still counts as given.
 */
function missingRequiredArguments(
  required: readonly string[] | undefined,
  given: Readonly<Record<string, string>> | undefined,
): string[] {
  return (required ?? []).filter(
    (name) => !given || !Object.hasOwn(given, name),
  );
}

function missingArgumentsMessage(missing: MissingPromptArguments[]): string {
  const prompts = missing
    .map(
      ({ promptName, argumentNames }) =>
        `"${promptName}" (${argumentNames.join(", ")})`,
    )
    .join(", ");
  return `Add the required arguments for ${prompts}, then run again.`;
}

/**
 * Reads the raw `prompts/get` result, so a block the SDK rejected (for example
 * a resource with no `uri`, a `null` `mimeType`, or no text and no blob, or an
 * image whose data is not Base64) is still graded. `blockType` picks the
 * blocks the rule grades: each embedded `resource`, or each `image` or
 * `audio` block.
 * Anything malformed that the rule doesn't cover is a request failure: it
 * can't be graded, and it is not a Fail.
 */
function inspectPromptResources(
  result: unknown,
  promptName: string,
  gradeResource: ResourceGrade,
  blockType: GradedBlockType,
): {
  invalidResources: InvalidEmbeddedResource[];
  requestFailures: PromptRequestFailure[];
  validResourceCount: number;
} {
  const invalidResources: InvalidEmbeddedResource[] = [];
  const requestFailures: PromptRequestFailure[] = [];
  let validResourceCount = 0;
  if (!isRecord(result) || !Array.isArray(result.messages)) {
    return {
      invalidResources,
      requestFailures: [
        {
          promptName,
          message: "The prompt response did not contain a messages array.",
        },
      ],
      validResourceCount,
    };
  }

  result.messages.forEach((message, messageIndex) => {
    const content = isRecord(message) ? message.content : undefined;
    if (!isRecord(content) || !("type" in content)) {
      requestFailures.push({
        promptName,
        message: "The prompt response contained an invalid content block.",
      });
      return;
    }
    if (content.type !== blockType) return;
    if (blockType !== "resource") {
      const problem = gradeResource(content);
      if (problem) {
        invalidResources.push({ promptName, messageIndex, problem });
        return;
      }
      validResourceCount += 1;
      return;
    }
    if (!isRecord(content.resource)) {
      requestFailures.push({
        promptName,
        message: "The embedded resource block did not contain a resource.",
      });
      return;
    }
    const problem = gradeResource(content.resource);
    if (problem) {
      invalidResources.push({ promptName, messageIndex, problem });
      return;
    }
    validResourceCount += 1;
  });

  return { invalidResources, requestFailures, validResourceCount };
}

type GradedBlockType = "resource" | "image" | "audio";

/** The details key that counts the blocks a passing rule graded. */
function countKey(blockType: GradedBlockType | undefined) {
  if (blockType === "image") return "imageCount";
  if (blockType === "audio") return "audioCount";
  return "resourceCount";
}

interface EmbeddedResourceRule {
  gradeResource: ResourceGrade;
  /** The content blocks this rule grades. Defaults to embedded resources. */
  blockType?: GradedBlockType;
  /** The details key that lists the blocks that broke the rule. */
  detailsKey:
    | "invalidUris"
    | "missingMimeType"
    | "invalidResources"
    | "invalidImages"
    | "invalidAudio"
    | "invalidImageMimeTypes"
    | "invalidAudioMimeTypes";
  failMessage: string;
  notApplicableMessage: string;
}

/**
 * Runs one embedded-resource rule on the prompt picked for the check (or the
 * shared fixtures). A resource that breaks the rule fails it; a login wall, a
 * missing pick, or a rejection the rule doesn't explain is Not run.
 */
async function runEmbeddedResourceCheck(
  check: MCPClientCheckDefinition,
  ctx: MCPClientCheckContext,
  rule: EmbeddedResourceRule,
): Promise<MCPCheckResult> {
  const startedAt = Date.now();
  const credentials = {
    accessToken: ctx.config.accessToken,
    headers: ctx.config.customHeaders,
  };
  const listError = ctx.listingErrors?.get("prompts");
  if (listError && isAuthorizationRefusal(listError)) {
    return couldNotRunResult(
      check,
      AUTHORIZATION_REQUIRED_MESSAGE,
      loginRequiredDetails(listError, credentials),
    );
  }

  const capabilityMissing = undeclaredCapabilityResult(
    check,
    ctx.initializationInfo?.serverCapabilities,
    "prompts",
  );
  if (capabilityMissing) return capabilityMissing;

  // The prompt picked for this check wins over the shared fixtures.
  const selected = ctx.config.promptOverrides?.[check.id];
  const fixtures = selected ? [selected] : ctx.config.fixtures.promptGets;
  if (fixtures.length === 0) {
    return couldNotRunResult(
      check,
      "No prompt is configured for this check.",
      needsSetupDetails("promptSelection"),
    );
  }

  const invalidResources: InvalidEmbeddedResource[] = [];
  const requestFailures: PromptRequestFailure[] = [];
  const missingArguments: MissingPromptArguments[] = [];
  let authFailure: unknown;
  let validResourceCount = 0;
  const addInspection = (raw: unknown, promptName: string) => {
    const inspected = inspectPromptResources(
      raw,
      promptName,
      rule.gradeResource,
      rule.blockType ?? "resource",
    );
    invalidResources.push(...inspected.invalidResources);
    requestFailures.push(...inspected.requestFailures);
    validResourceCount += inspected.validResourceCount;
  };

  for (const fixture of fixtures) {
    const argumentNames = missingRequiredArguments(
      ctx.requiredPromptArguments?.[fixture.promptName],
      fixture.arguments,
    );
    if (argumentNames.length > 0) {
      missingArguments.push({ promptName: fixture.promptName, argumentNames });
      continue;
    }
    const rawResponse = new RawPromptResultCapture();
    try {
      const result = await ctx.manager.getPrompt(
        ctx.serverId,
        {
          name: fixture.promptName,
          ...(fixture.arguments ? { arguments: fixture.arguments } : {}),
        },
        {
          signal: ctx.config.signal,
          cacheMode: "bypass",
          rawResponseCapture: rawResponse,
        },
      );
      addInspection(
        rawResponse.hasResponse ? rawResponse.response : result,
        fixture.promptName,
      );
    } catch (error) {
      // The SDK rejects a malformed result after the raw one arrived, so
      // grade what the server sent. The rejection itself stays a request
      // failure: it is never a Fail on its own.
      if (rawResponse.hasResponse) {
        addInspection(rawResponse.response, fixture.promptName);
      }
      if (isAuthorizationRefusal(error)) authFailure ??= error;
      requestFailures.push({
        promptName: fixture.promptName,
        message: errorMessage(error),
      });
    }
  }

  const prompts = fixtures.map(({ promptName }) => promptName);
  if (invalidResources.length > 0) {
    return failedResult(check, Date.now() - startedAt, rule.failMessage, {
      [rule.detailsKey]: invalidResources,
    });
  }
  if (authFailure) {
    return couldNotRunResult(
      check,
      AUTHORIZATION_REQUIRED_MESSAGE,
      loginRequiredDetails(authFailure, credentials),
    );
  }
  if (requestFailures.length > 0) {
    return couldNotRunResult(
      check,
      "One or more requested prompts could not be evaluated.",
      { requestFailures },
    );
  }
  // Like a tool fixture with bad arguments: gray, no point lost, and not a
  // pass even when another prompt was graded.
  if (missingArguments.length > 0) {
    const text = missingArgumentsMessage(missingArguments);
    return couldNotRunResult(check, text, {
      missingArguments,
      ...needsSetupDetails("promptSelection", text),
    });
  }
  if (validResourceCount > 0) {
    return passedResult(check, Date.now() - startedAt, {
      [countKey(rule.blockType)]: validResourceCount,
      prompts,
    });
  }
  return notApplicableResult(check, rule.notApplicableMessage, { prompts });
}

export const PROMPT_CHECKS: MCPClientCheckDefinition[] = [
  {
    id: "prompts-list",
    category: "prompts",
    capability: "prompts",
    title: "Prompts List",
    description: "Server lists prompts with name and description.",
    async run(ctx) {
      const startedAt = Date.now();
      try {
        const refusal = declaredListRefusal(
          ctx.initializationInfo?.serverCapabilities?.prompts !== undefined,
        );
        const result = await ctx.manager.listPrompts(ctx.serverId, undefined, {
          cacheMode: "bypass",
          signal: ctx.config.signal,
          onMethodUnavailable: refusal.onMethodUnavailable,
        });
        refusal.rethrow();
        const invalidPrompts = (result.prompts ?? [])
          .map((prompt, index) => ({ prompt, index }))
          .filter(({ prompt }) => !prompt.name)
          .map(({ index }) => index);

        if (invalidPrompts.length > 0) {
          return failedResult(
            this,
            Date.now() - startedAt,
            `Invalid prompt definitions at indexes: ${invalidPrompts.join(", ")}`,
            {
              promptCount: result.prompts?.length ?? 0,
            },
          );
        }

        return passedResult(this, Date.now() - startedAt, {
          promptCount: result.prompts?.length ?? 0,
          promptNames: (result.prompts ?? []).map((prompt) => prompt.name),
        });
      } catch (error) {
        return listErrorResult(this, startedAt, error, {
          era: ctx.config.era,
          method: "prompts/list",
          timeoutMs: ctx.config.checkTimeout,
        });
      }
    },
  },
  {
    id: PROMPT_RESOURCE_URI_CHECK_ID,
    category: "prompts",
    capability: "prompts",
    title: "Prompt Embedded Resource URI Valid",
    description: "Embedded prompt resources include a valid URI.",
    run(ctx) {
      return runEmbeddedResourceCheck(this, ctx, {
        gradeResource: gradeResourceUri,
        detailsKey: "invalidUris",
        failMessage: "Add a valid URI to each embedded resource listed below.",
        notApplicableMessage:
          "Select a prompt that returns an embedded resource to check its URI.",
      });
    },
  },
  {
    id: PROMPT_EMBEDDED_RESOURCE_MIME_CHECK_ID,
    category: "prompts",
    capability: "prompts",
    ...PROTOCOL_CHECK_CATALOG[PROMPT_EMBEDDED_RESOURCE_MIME_CHECK_ID],
    run(ctx) {
      return runEmbeddedResourceCheck(this, ctx, {
        gradeResource: gradeResourceMimeType,
        detailsKey: "missingMimeType",
        failMessage:
          "Add a nonblank MIME type to each embedded resource listed below.",
        notApplicableMessage:
          "Select a prompt that returns an embedded resource to check its MIME type.",
      });
    },
  },
  {
    id: PROMPT_RESOURCE_CONTENT_CHECK_ID,
    category: "prompts",
    capability: "prompts",
    ...PROTOCOL_CHECK_CATALOG[PROMPT_RESOURCE_CONTENT_CHECK_ID],
    run(ctx) {
      return runEmbeddedResourceCheck(this, ctx, {
        gradeResource: gradeResourceContent,
        detailsKey: "invalidResources",
        failMessage:
          "Add text or valid Base64 blob data to each embedded resource listed below.",
        notApplicableMessage:
          "Select a prompt that returns an embedded resource to check its text or blob.",
      });
    },
  },
  {
    id: PROMPT_IMAGE_DATA_CHECK_ID,
    category: "prompts",
    capability: "prompts",
    ...PROTOCOL_CHECK_CATALOG[PROMPT_IMAGE_DATA_CHECK_ID],
    run(ctx) {
      return runEmbeddedResourceCheck(this, ctx, {
        gradeResource: gradeImageData,
        blockType: "image",
        detailsKey: "invalidImages",
        failMessage:
          "Encode the data of each image listed below as standard Base64.",
        notApplicableMessage:
          "Select a prompt that returns an image to check its Base64 data.",
      });
    },
  },
  {
    id: PROMPT_AUDIO_DATA_CHECK_ID,
    category: "prompts",
    capability: "prompts",
    ...PROTOCOL_CHECK_CATALOG[PROMPT_AUDIO_DATA_CHECK_ID],
    run(ctx) {
      return runEmbeddedResourceCheck(this, ctx, {
        gradeResource: gradeImageData,
        blockType: "audio",
        detailsKey: "invalidAudio",
        failMessage:
          "Encode the data of each audio block listed below as standard Base64.",
        notApplicableMessage:
          "Select a prompt that returns audio to check its Base64 data.",
      });
    },
  },
  {
    id: PROMPT_IMAGE_MIME_CHECK_ID,
    category: "prompts",
    capability: "prompts",
    ...PROTOCOL_CHECK_CATALOG[PROMPT_IMAGE_MIME_CHECK_ID],
    run(ctx) {
      return runEmbeddedResourceCheck(this, ctx, {
        gradeResource: gradeImageMimeType,
        blockType: "image",
        detailsKey: "invalidImageMimeTypes",
        failMessage:
          "Give each image listed below a valid MIME type, such as image/png.",
        notApplicableMessage:
          "Select a prompt that returns an image to check its MIME type.",
      });
    },
  },
  {
    id: PROMPT_AUDIO_MIME_CHECK_ID,
    category: "prompts",
    capability: "prompts",
    ...PROTOCOL_CHECK_CATALOG[PROMPT_AUDIO_MIME_CHECK_ID],
    run(ctx) {
      return runEmbeddedResourceCheck(this, ctx, {
        gradeResource: gradeImageMimeType,
        blockType: "audio",
        detailsKey: "invalidAudioMimeTypes",
        failMessage:
          "Give each audio block listed below a valid MIME type, such as audio/wav.",
        notApplicableMessage:
          "Select a prompt that returns audio to check its MIME type.",
      });
    },
  },
];
