import type { GetPromptResult } from "@modelcontextprotocol/client";
import { Ajv, addFormats } from "@modelcontextprotocol/client/validators/ajv";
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

const PROMPT_RESOURCE_URI_CHECK_ID =
  "prompt-embedded-resource-uri-valid" as const;
const PROMPT_RESOURCE_CONTENT_CHECK_ID =
  "prompt-embedded-resource-text-or-blob" as const;
const PROMPT_EMBEDDED_RESOURCE_MIME_CHECK_ID =
  "prompt-embedded-resource-mime-type" as const;

// The spec defines a resource URI by RFC 3986, and every schema revision marks
// `uri` as `format: uri`. ajv-formats checks exactly that; `new URL()` follows
// the WHATWG URL Standard instead (it rejects `hello://host:99999` and accepts
// `hello:{x}`).
const uriFormat = new Ajv({ strict: false });
addFormats(uriFormat);
const isRfc3986Uri = uriFormat.compile({ type: "string", format: "uri" });

// Standard Base64 (RFC 4648) with its padding. The same helper as Audit-29's
// image check; keep one copy when both land. Unlike `atob()` it rejects
// missing padding and spaces, and unlike ajv-formats' `byte` regex a newline
// can't sneak bad data past it and large blobs can't overflow the stack.
function isStandardBase64(data: string): boolean {
  if (data.length % 4 !== 0) return false;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  const contentLength = data.length - padding;
  for (let index = 0; index < contentLength; index += 1) {
    const code = data.charCodeAt(index);
    if (
      !(
        (code >= 0x41 && code <= 0x5a) ||
        (code >= 0x61 && code <= 0x7a) ||
        (code >= 0x30 && code <= 0x39) ||
        code === 0x2b ||
        code === 0x2f
      )
    ) {
      return false;
    }
  }
  return true;
}

type PromptRequestFailure = { promptName: string; message: string };
type MissingPromptArguments = { promptName: string; argumentNames: string[] };
type ResourceProblem = "missing" | "invalid";
type InvalidEmbeddedResource = {
  promptName: string;
  messageIndex: number;
  problem: ResourceProblem;
};
/** Grades one embedded resource: its problem, or undefined when it passes. */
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

// Either schema shape passes: a string `text`, or a Base64 `blob`.
const gradeResourceContent: ResourceGrade = (resource) => {
  if (typeof resource.text === "string") return undefined;
  if (typeof resource.blob === "string" && isStandardBase64(resource.blob)) {
    return undefined;
  }
  return "text" in resource || "blob" in resource ? "invalid" : "missing";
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
 * Reads the raw `prompts/get` result, so a resource the SDK rejected (for
 * example one with no `uri`, or no text and no blob) is still graded.
 * Anything malformed that the rule doesn't cover is a request failure: it
 * can't be graded, and it is not a Fail.
 */
function inspectPromptResources(
  result: unknown,
  promptName: string,
  gradeResource: ResourceGrade,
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
    if (content.type !== "resource") return;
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

interface EmbeddedResourceRule {
  gradeResource: ResourceGrade;
  /** The details key that lists the resources that broke the rule. */
  detailsKey: "invalidUris" | "invalidResources";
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
      resourceCount: validResourceCount,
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
    async run(ctx) {
      const startedAt = Date.now();
      const credentials = {
        accessToken: ctx.config.accessToken,
        headers: ctx.config.customHeaders,
      };
      const listError = ctx.listingErrors?.get("prompts");
      if (listError && isAuthorizationRefusal(listError)) {
        return couldNotRunResult(
          this,
          AUTHORIZATION_REQUIRED_MESSAGE,
          loginRequiredDetails(listError, credentials),
        );
      }

      const capabilityMissing = undeclaredCapabilityResult(
        this,
        ctx.initializationInfo?.serverCapabilities,
        "prompts",
      );
      if (capabilityMissing) return capabilityMissing;

      const selected =
        ctx.config.promptOverrides?.[PROMPT_EMBEDDED_RESOURCE_MIME_CHECK_ID];
      const promptGets = selected ? [selected] : ctx.config.fixtures.promptGets;
      if (promptGets.length === 0) {
        return couldNotRunResult(
          this,
          "Select a prompt for this check, then run again.",
          needsSetupDetails("promptSelection"),
        );
      }

      const promptNames = promptGets.map(({ promptName }) => promptName);
      let embeddedResourceCount = 0;
      const missingMimeType: Array<{
        promptName: string;
        messageIndex: number;
      }> = [];
      const unreadPromptNames: string[] = [];
      const missingArguments: MissingPromptArguments[] = [];
      let authorizationRefusal: unknown;

      for (const prompt of promptGets) {
        const argumentNames = missingRequiredArguments(
          ctx.requiredPromptArguments?.[prompt.promptName],
          prompt.arguments,
        );
        if (argumentNames.length > 0) {
          missingArguments.push({
            promptName: prompt.promptName,
            argumentNames,
          });
          continue;
        }
        let result: GetPromptResult;
        try {
          result = await ctx.manager.getPrompt(
            ctx.serverId,
            {
              name: prompt.promptName,
              ...(prompt.arguments ? { arguments: prompt.arguments } : {}),
            },
            { cacheMode: "bypass", signal: ctx.config.signal },
          );
        } catch (error) {
          if (isAuthorizationRefusal(error)) {
            authorizationRefusal ??= error;
            continue;
          }
          // Any other failure, including a reply the client's schema rejects,
          // leaves this prompt unread; schema errors are the wire check's job.
          unreadPromptNames.push(prompt.promptName);
          continue;
        }
        result.messages.forEach((message, messageIndex) => {
          if (message.content.type !== "resource") return;
          const mimeType = message.content.resource.mimeType;
          embeddedResourceCount += 1;
          if (typeof mimeType !== "string" || mimeType.trim().length === 0) {
            missingMimeType.push({
              promptName: prompt.promptName,
              messageIndex,
            });
          }
        });
      }

      // A violation seen in one prompt wins over a login wall on another,
      // like Audit-105; login alone still makes this Not run.
      if (missingMimeType.length > 0) {
        return failedResult(
          this,
          Date.now() - startedAt,
          "Add a nonblank MIME type to each embedded resource listed below.",
          { missingMimeType },
        );
      }

      if (authorizationRefusal !== undefined) {
        return couldNotRunResult(
          this,
          AUTHORIZATION_REQUIRED_MESSAGE,
          loginRequiredDetails(authorizationRefusal, credentials),
        );
      }

      if (unreadPromptNames.length > 0) {
        return couldNotRunResult(
          this,
          "Could not read every selected prompt to check its embedded resources.",
          { unreadPromptNames },
        );
      }

      // Setup to fix, like Audit-105: gray, no point lost, never a pass.
      if (missingArguments.length > 0) {
        const text = missingArgumentsMessage(missingArguments);
        return couldNotRunResult(this, text, {
          missingArguments,
          ...needsSetupDetails("promptSelection", text),
        });
      }

      if (embeddedResourceCount === 0) {
        return notApplicableResult(
          this,
          "Successful prompt results contained no embedded resource block.",
          { promptNames },
        );
      }

      return passedResult(this, Date.now() - startedAt, {
        promptNames,
        embeddedResourceCount,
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
];
