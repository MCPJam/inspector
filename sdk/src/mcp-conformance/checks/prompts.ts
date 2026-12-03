import type { MCPClientCheckDefinition } from "../types.js";
import {
  AUTHORIZATION_REQUIRED_MESSAGE,
  authorizationRequiredDetails,
  isAuthorizationRefusal,
} from "../../conformance-authorization.js";
import {
  caughtErrorResult,
  couldNotRunResult,
  declaredListRefusal,
  failedResult,
  listErrorResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";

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
    id: "prompt-embedded-resource-uri-valid",
    category: "prompts",
    capability: "prompts",
    title: "Prompt Embedded Resource URI Valid",
    description: "Embedded prompt resources include a valid URI.",
    async run(ctx) {
      const startedAt = Date.now();
      const authorizationWarning = (error: unknown) =>
        couldNotRunResult(
          this,
          AUTHORIZATION_REQUIRED_MESSAGE,
          authorizationRequiredDetails(error)
        );
      const listingError = ctx.listingErrors?.get("prompts");
      if (isAuthorizationRefusal(listingError)) {
        return authorizationWarning(listingError);
      }

      const fixtures = ctx.config.fixtures.promptGets;
      if (fixtures.length === 0) {
        return couldNotRunResult(
          this,
          "No prompt was configured for this check. Set fixtures.promptGets to a prompt that is safe to render."
        );
      }

      const resourceUris: unknown[] = [];
      for (const fixture of fixtures) {
        try {
          const result = await ctx.manager.getPrompt(
            ctx.serverId,
            {
              name: fixture.promptName,
              ...(fixture.arguments ? { arguments: fixture.arguments } : {}),
            },
            { signal: ctx.config.signal }
          );
          for (const message of result.messages) {
            if (message.content.type === "resource") {
              resourceUris.push(message.content.resource.uri);
            }
          }
        } catch (error) {
          ctx.config.signal?.throwIfAborted();
          if (isAuthorizationRefusal(error)) {
            return authorizationWarning(error);
          }
          return caughtErrorResult(
            this,
            startedAt,
            error,
            ctx.config.checkTimeout
          );
        }
      }

      if (resourceUris.length === 0) {
        return notApplicableResult(
          this,
          "Select a prompt that returns an embedded resource to check its URI."
        );
      }

      const invalidUris = resourceUris.filter((uri) => !isValidUri(uri));
      if (invalidUris.length > 0) {
        return failedResult(
          this,
          Date.now() - startedAt,
          "Add a valid URI to every embedded resource returned by the prompt.",
          { invalidResourceCount: invalidUris.length }
        );
      }

      return passedResult(this, Date.now() - startedAt, {
        resourceCount: resourceUris.length,
      });
    },
  },
];

function isValidUri(value: unknown): value is string {
  if (typeof value !== "string" || !value || /\s/.test(value)) return false;
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}
