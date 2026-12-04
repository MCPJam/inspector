import type { MCPClientCheckDefinition } from "../types.js";
import { AUTHORIZATION_REQUIRED_MESSAGE, isAuthorizationRefusal } from "../../conformance-authorization.js";
import { loginRequiredDetails } from "../../conformance-login.js";
import { needsSetupDetails } from "../../conformance-input.js";
import { RawPromptResultCapture } from "../../mcp-client-manager/prompt-response-observer.js";
import {
  declaredListRefusal,
  couldNotRunResult,
  failedResult,
  listErrorResult,
  notApplicableResult,
  passedResult,
  undeclaredCapabilityResult,
  errorMessage,
} from "./helpers.js";

const PROMPT_IMAGE_DATA_CHECK_ID = "prompt-image-data-base64" as const;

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

type InvalidPromptImage = { promptName: string; messageIndex: number };
type PromptRequestFailure = { promptName: string; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function inspectPromptResult(
  result: unknown,
  promptName: string,
): {
  invalidImages: InvalidPromptImage[];
  requestFailures: PromptRequestFailure[];
  validImageCount: number;
} {
  const invalidImages: InvalidPromptImage[] = [];
  const requestFailures: PromptRequestFailure[] = [];
  let validImageCount = 0;
  if (!isRecord(result) || !Array.isArray(result.messages)) {
    return {
      invalidImages,
      requestFailures: [
        { promptName, message: "The prompt response did not contain a messages array." },
      ],
      validImageCount,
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
    if (content.type !== "image") return;
    if (typeof content.data !== "string") {
      requestFailures.push({
        promptName,
        message: "The prompt image did not contain string data.",
      });
      return;
    }
    if (!isStandardBase64(content.data)) {
      invalidImages.push({ promptName, messageIndex });
      return;
    }
    validImageCount += 1;
  });

  return { invalidImages, requestFailures, validImageCount };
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
    id: PROMPT_IMAGE_DATA_CHECK_ID,
    category: "prompts",
    title: "Prompt Image Data Base64",
    description: "Prompt image data uses standard Base64 encoding.",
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

      const selected = ctx.config.promptOverrides?.[PROMPT_IMAGE_DATA_CHECK_ID];
      const fixtures = selected ? [selected] : ctx.config.fixtures.promptGets;
      if (fixtures.length === 0) {
        return couldNotRunResult(
          this,
          "No prompt is configured for this check.",
          needsSetupDetails("promptSelection"),
        );
      }

      const invalidImages: InvalidPromptImage[] = [];
      const requestFailures: PromptRequestFailure[] = [];
      let authFailure: unknown;
      let validImageCount = 0;

      for (const fixture of fixtures) {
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
          const inspected = inspectPromptResult(
            rawResponse.hasResponse ? rawResponse.response : result,
            fixture.promptName,
          );
          invalidImages.push(...inspected.invalidImages);
          requestFailures.push(...inspected.requestFailures);
          validImageCount += inspected.validImageCount;
        } catch (error) {
          if (rawResponse.hasResponse) {
            const inspected = inspectPromptResult(
              rawResponse.response,
              fixture.promptName,
            );
            invalidImages.push(...inspected.invalidImages);
            requestFailures.push(...inspected.requestFailures);
            validImageCount += inspected.validImageCount;
          }
          if (isAuthorizationRefusal(error)) authFailure ??= error;
          requestFailures.push({
            promptName: fixture.promptName,
            message: errorMessage(error),
          });
        }
      }

      if (invalidImages.length > 0) {
        return failedResult(
          this,
          Date.now() - startedAt,
          "A prompt returned image data that is not valid Base64.",
          { invalidImages },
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
      if (validImageCount > 0) {
        return passedResult(this, Date.now() - startedAt, {
          imageBlockCount: validImageCount,
          prompts: fixtures.map(({ promptName }) => promptName),
        });
      }
      return notApplicableResult(
        this,
        "The prompt response contained no image content.",
        { prompts: fixtures.map(({ promptName }) => promptName) },
      );
    },
  },
];
