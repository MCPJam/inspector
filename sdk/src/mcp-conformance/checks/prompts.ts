import type { GetPromptResult } from "@modelcontextprotocol/client";
import { Ajv, addFormats } from "@modelcontextprotocol/client/validators/ajv";
import { PROTOCOL_CHECK_CATALOG } from "../../conformance-catalog.js";
import type { MCPClientCheckDefinition } from "../types.js";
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
const PROMPT_EMBEDDED_RESOURCE_MIME_CHECK_ID =
  "prompt-embedded-resource-mime-type" as const;

// The spec defines a resource URI by RFC 3986, and every schema revision marks
// `uri` as `format: uri`. ajv-formats checks exactly that; `new URL()` follows
// the WHATWG URL Standard instead (it rejects `hello://host:99999` and accepts
// `hello:{x}`).
const uriFormat = new Ajv({ strict: false });
addFormats(uriFormat);
const isRfc3986Uri = uriFormat.compile({ type: "string", format: "uri" });

type PromptRequestFailure = { promptName: string; message: string };
type MissingPromptArguments = { promptName: string; argumentNames: string[] };
type InvalidResourceUri = {
  promptName: string;
  messageIndex: number;
  problem: "missing" | "invalid";
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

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
 * example one with no `uri`) is still graded. Anything malformed that is not
 * about the URI is a request failure: it can't be graded, not a URI Fail.
 */
function inspectPromptResources(
  result: unknown,
  promptName: string,
): {
  invalidUris: InvalidResourceUri[];
  requestFailures: PromptRequestFailure[];
  validResourceCount: number;
} {
  const invalidUris: InvalidResourceUri[] = [];
  const requestFailures: PromptRequestFailure[] = [];
  let validResourceCount = 0;
  if (!isRecord(result) || !Array.isArray(result.messages)) {
    return {
      invalidUris,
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
    if (!("uri" in content.resource)) {
      invalidUris.push({ promptName, messageIndex, problem: "missing" });
      return;
    }
    if (!isRfc3986Uri(content.resource.uri)) {
      invalidUris.push({ promptName, messageIndex, problem: "invalid" });
      return;
    }
    validResourceCount += 1;
  });

  return { invalidUris, requestFailures, validResourceCount };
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

      // The prompt picked for this check wins over the shared fixtures.
      const selected = ctx.config.promptOverrides?.[PROMPT_RESOURCE_URI_CHECK_ID];
      const fixtures = selected ? [selected] : ctx.config.fixtures.promptGets;
      if (fixtures.length === 0) {
        return couldNotRunResult(
          this,
          "No prompt is configured for this check.",
          needsSetupDetails("promptSelection"),
        );
      }

      const invalidUris: InvalidResourceUri[] = [];
      const requestFailures: PromptRequestFailure[] = [];
      const missingArguments: MissingPromptArguments[] = [];
      let authFailure: unknown;
      let validResourceCount = 0;
      const addInspection = (
        inspected: ReturnType<typeof inspectPromptResources>,
      ) => {
        invalidUris.push(...inspected.invalidUris);
        requestFailures.push(...inspected.requestFailures);
        validResourceCount += inspected.validResourceCount;
      };

      for (const fixture of fixtures) {
        const argumentNames = missingRequiredArguments(
          ctx.requiredPromptArguments?.[fixture.promptName],
          fixture.arguments,
        );
        if (argumentNames.length > 0) {
          missingArguments.push({
            promptName: fixture.promptName,
            argumentNames,
          });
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
            inspectPromptResources(
              rawResponse.hasResponse ? rawResponse.response : result,
              fixture.promptName,
            ),
          );
        } catch (error) {
          // The SDK rejects a malformed result after the raw one arrived, so
          // grade what the server sent. The rejection itself stays a request
          // failure: it is never a URI Fail on its own.
          if (rawResponse.hasResponse) {
            addInspection(
              inspectPromptResources(rawResponse.response, fixture.promptName),
            );
          }
          if (isAuthorizationRefusal(error)) authFailure ??= error;
          requestFailures.push({
            promptName: fixture.promptName,
            message: errorMessage(error),
          });
        }
      }

      const prompts = fixtures.map(({ promptName }) => promptName);
      if (invalidUris.length > 0) {
        return failedResult(
          this,
          Date.now() - startedAt,
          "Add a valid URI to each embedded resource listed below.",
          { invalidUris },
        );
      }
      if (authFailure) {
        return couldNotRunResult(
          this,
          AUTHORIZATION_REQUIRED_MESSAGE,
          loginRequiredDetails(authFailure, credentials),
        );
      }
      if (requestFailures.length > 0) {
        return couldNotRunResult(
          this,
          "One or more requested prompts could not be evaluated.",
          { requestFailures },
        );
      }
      // Like a tool fixture with bad arguments: gray, no point lost, and not a
      // pass even when another prompt was graded.
      if (missingArguments.length > 0) {
        const text = missingArgumentsMessage(missingArguments);
        return couldNotRunResult(this, text, {
          missingArguments,
          ...needsSetupDetails("promptSelection", text),
        });
      }
      if (validResourceCount > 0) {
        return passedResult(this, Date.now() - startedAt, {
          resourceCount: validResourceCount,
          prompts,
        });
      }
      return notApplicableResult(
        this,
        "Select a prompt that returns an embedded resource to check its URI.",
        { prompts },
      );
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
];
