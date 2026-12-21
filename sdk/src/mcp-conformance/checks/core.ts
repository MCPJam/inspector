import { ownOrShared } from "../own-probe.js";
import {
  ProtocolError,
  ResourceNotFoundError,
  SdkHttpError,
  isJSONRPCErrorResponse,
} from "@modelcontextprotocol/client";
import { isRequestTimeoutError } from "../../conformance-timeout.js";
import { UTF8_CHECK } from "./messages-utf8.js";
import {
  META_KEY_PREFIX_CHECK,
  pingForMetadata,
  withRecordedMetaPrefixes,
} from "./meta-key-prefix-format.js";
import {
  META_PREFIX_LABEL_EDGES_CHECK,
  gradeMetaPrefixLabelEdges,
} from "./meta-prefix-label-edges.js";
import { DECLARED_LIST_ANSWERED_CHECK } from "./declared-list-answered.js";
import { META_PREFIX_CHECK, gradeMetaPrefixes } from "./meta-prefix.js";
import {
  META_KEY_NAME_CHECK,
  withRecordedMetaKeys,
} from "./meta-key-name-edges.js";
import type { ObservedWireMessage } from "../wire-observations.js";
import { needsSetupDetails } from "../../conformance-input.js";
import { LoggingMessageNotificationMethod } from "../../mcp-client-manager/notification-handlers.js";
import type {
  MCPCheckResult,
  MCPClientCheckContext,
  MCPClientCheckDefinition,
} from "../types.js";
import {
  askUndeclaredListings,
  firstUnanswered,
} from "./capability-listings.js";
import {
  caughtErrorResult,
  couldNotRunResult,
  errorMessage,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";

const INVALID_PARAMS = -32602;
const METHOD_NOT_FOUND = -32601;
const LOGGING_CAPABILITY_COULD_NOT_RUN =
  "Could not verify the logging capability. Select a tool that sends logs and check the server connection, then try again.";

/**
 * The variable names in an RFC 6570 URI template, in order: `{id}` gives `id`,
 * `{+path}` gives `path`, `{?page,size*}` gives `page` and `size`.
 */
export function templateVariableNames(uriTemplate: string): string[] {
  const names: string[] = [];
  for (const [, expression] of uriTemplate.matchAll(/\{([^}]*)\}/g)) {
    for (const spec of expression!.replace(/^[+#./;?&]/, "").split(",")) {
      const name = spec.replace(/(\*|:\d+)$/, "").trim();
      if (name) names.push(name);
    }
  }
  return names;
}

/**
 * Completion completes an argument the server declared: a listed prompt's own
 * argument, or a listed template's own variable. A name the server never
 * declared earns a correct -32602, and that would be MCPJam's mistake.
 */
function selectCompletionReference(
  ctx: Parameters<MCPClientCheckDefinition["run"]>[0]
) {
  for (const name of ctx.availablePrompts) {
    const argument = ctx.promptArguments?.[name]?.[0];
    if (argument) {
      return {
        ref: { type: "ref/prompt" as const, name },
        argument: { name: argument, value: "par" },
      };
    }
  }

  for (const uri of ctx.availableResourceTemplates) {
    const variable = templateVariableNames(uri)[0];
    if (variable) {
      return {
        ref: { type: "ref/resource" as const, uri },
        argument: { name: variable, value: "123" },
      };
    }
  }

  return undefined;
}

export function rpcErrorCode(error: unknown): number | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "number" ? code : undefined;
}

/** The JSON-RPC error code in the body an HTTP transport error kept. */
export function httpRpcErrorCode(error: unknown): number | undefined {
  if (!(error instanceof SdkHttpError) || typeof error.data.text !== "string") {
    return undefined;
  }

  try {
    const response: unknown = JSON.parse(error.data.text);
    return isJSONRPCErrorResponse(response) ? response.error.code : undefined;
  } catch {
    return undefined;
  }
}

function checkCapabilityConsistency(
  caps: Record<string, unknown>,
  ctx: MCPClientCheckContext,
  mismatches: string[]
) {
  const hasToolsCap = !!caps.tools;
  const hasTools = ctx.availableTools.length > 0;
  if (hasTools && !hasToolsCap) {
    mismatches.push(
      "Server returned tools but does not advertise capabilities.tools"
    );
  }

  const hasPromptsCap = !!caps.prompts;
  const hasPrompts = ctx.availablePrompts.length > 0;
  if (hasPrompts && !hasPromptsCap) {
    mismatches.push(
      "Server returned prompts but does not advertise capabilities.prompts"
    );
  }

  const hasResourcesCap = !!caps.resources;
  const hasResources =
    ctx.availableResources.length > 0 ||
    ctx.availableResourceTemplates.length > 0;
  if (hasResources && !hasResourcesCap) {
    mismatches.push(
      "Server returned resources but does not advertise capabilities.resources"
    );
  }
}

export const CORE_CHECKS: MCPClientCheckDefinition[] = [
  {
    id: "server-initialize",
    category: "core",
    title: "Server Initialize",
    description: "Server responds to initialize and reports capabilities.",
    async run(ctx) {
      // The handshake already happened on connect; report how long it took.
      const durationMs = ctx.connectDurationMs ?? 0;
      const info = ctx.initializationInfo;
      if (!info) {
        return failedResult(
          this,
          durationMs,
          "Initialization info is unavailable after connecting to the server"
        );
      }

      return passedResult(this, durationMs, {
        protocolVersion: info.protocolVersion,
        transport: info.transport,
        serverCapabilities: info.serverCapabilities as Record<string, unknown>,
        serverVersion: info.serverVersion as Record<string, unknown>,
      });
    },
  },
  {
    id: "ping",
    category: "core",
    title: "Ping",
    description: "Server responds to ping requests.",
    async run(ctx) {
      const startedAt = Date.now();
      try {
        const result = await pingForMetadata(ctx);
        return passedResult(this, Date.now() - startedAt, {
          result: result as Record<string, unknown>,
        });
      } catch (error) {
        return caughtErrorResult(
          this,
          startedAt,
          error,
          ctx.config.checkTimeout
        );
      }
    },
  },
  META_KEY_PREFIX_CHECK,
  META_PREFIX_LABEL_EDGES_CHECK,
  META_PREFIX_CHECK,
  META_KEY_NAME_CHECK,
  {
    id: "logging-set-level",
    category: "core",
    title: "Logging Set Level",
    description: "Server accepts logging/setLevel requests.",
    async run(ctx) {
      const startedAt = Date.now();
      if (!ctx.initializationInfo?.serverCapabilities?.logging) {
        return {
          ...this,
          status: "skipped" as const,
          skipReason: "not-applicable" as const,
          durationMs: 0,
          error: {
            message:
              "Server does not advertise the optional logging capability",
          },
        };
      }

      try {
        // The managed client resolves `setLoggingLevel` to `void` (upstream
        // returns an `EmptyResult` the manager discards). A clean resolve —
        // no thrown JSON-RPC error — is the pass condition; there is no
        // result body to inspect.
        await ctx.client.setLoggingLevel("info", { signal: ctx.config.signal });

        return passedResult(this, Date.now() - startedAt, {
          level: "info",
        });
      } catch (error) {
        return caughtErrorResult(
          this,
          startedAt,
          error,
          ctx.config.checkTimeout
        );
      }
    },
  },
  {
    id: "logging-capability-declared",
    category: "core",
    title: "Logging capability declared",
    description:
      "Servers that send log messages must declare the logging capability.",
    async run(ctx) {
      const startedAt = Date.now();
      const probe = ownOrShared(
        ctx.config.loggingCapabilityProbe,
        ctx.config.logProbe
      );
      if (!probe) {
        return couldNotRunResult(
          this,
          LOGGING_CAPABILITY_COULD_NOT_RUN,
          needsSetupDetails("logProbe", LOGGING_CAPABILITY_COULD_NOT_RUN)
        );
      }

      const capabilityDeclared = Boolean(
        ctx.initializationInfo?.serverCapabilities?.logging
      );
      let logMessageCount = 0;
      let logLevelSetupFailed = false;
      const onLogMessage = () => {
        logMessageCount += 1;
      };
      const details = () => ({
        probedTool: probe.toolName,
        logMessageCount,
      });
      const resultForObservedLogs = () =>
        capabilityDeclared
          ? passedResult(this, Date.now() - startedAt, details())
          : failedResult(
              this,
              Date.now() - startedAt,
              "The server sent a log message without declaring the logging capability. Declare the capability and try again.",
              details()
            );

      ctx.manager.onLogMessage(ctx.serverId, onLogMessage);
      if (ctx.config.era === "modern") {
        ctx.manager.setPerRequestLogLevel(ctx.serverId, "debug");
      }

      try {
        if (ctx.config.era === "legacy" && capabilityDeclared) {
          try {
            await ctx.client.setLoggingLevel("debug", {
              signal: ctx.config.signal,
            });
          } catch {
            logLevelSetupFailed = true;
            ctx.config.signal?.throwIfAborted();
          }
        }

        const result = await ctx.client.callTool(
          {
            name: probe.toolName,
            arguments: probe.arguments ?? {},
          },
          { signal: ctx.config.signal }
        );

        if (logMessageCount > 0) {
          return resultForObservedLogs();
        }
        if (result.isError || logLevelSetupFailed) {
          return couldNotRunResult(
            this,
            LOGGING_CAPABILITY_COULD_NOT_RUN,
            details()
          );
        }
        return notApplicableResult(
          this,
          "The server sent no log messages.",
          details()
        );
      } catch {
        ctx.config.signal?.throwIfAborted();
        if (logMessageCount > 0) {
          return resultForObservedLogs();
        }
        return couldNotRunResult(
          this,
          LOGGING_CAPABILITY_COULD_NOT_RUN,
          details()
        );
      } finally {
        ctx.manager.removeNotificationHandler(
          ctx.serverId,
          LoggingMessageNotificationMethod,
          onLogMessage
        );
        if (ctx.config.era === "modern") {
          ctx.manager.setPerRequestLogLevel(ctx.serverId, undefined);
        }
      }
    },
  },
  {
    id: "completion-complete",
    category: "core",
    title: "Completion Complete",
    description: "Server responds to completion/complete requests.",
    async run(ctx) {
      const startedAt = Date.now();
      if (!ctx.initializationInfo?.serverCapabilities?.completions) {
        return {
          ...this,
          status: "skipped" as const,
          skipReason: "not-applicable" as const,
          durationMs: 0,
          error: {
            message:
              "Server does not advertise the optional completions capability",
          },
        };
      }

      const completionReference = selectCompletionReference(ctx);
      if (!completionReference) {
        // Only a listing that was really read shows "nothing to complete". A
        // failed listing could be hiding the very prompt or template, so that
        // case stays untested rather than excused.
        const unread = (ctx.unlisted ?? []).some(
          (listing) => listing === "prompts" || listing === "resourceTemplates"
        );
        const listedAny =
          ctx.availablePrompts.length > 0 ||
          ctx.availableResourceTemplates.length > 0;
        return {
          ...this,
          status: "skipped" as const,
          skipReason: unread
            ? ("could-not-run" as const)
            : ("not-applicable" as const),
          durationMs: 0,
          error: {
            message: unread
              ? "Could not list the server's prompts or resource templates, so there was nothing to complete"
              : listedAny
                ? "No prompt declares an argument and no resource template has a variable, so there is nothing to complete."
                : "The server has no prompts or resource templates, so there is nothing to complete.",
          },
        };
      }

      try {
        const result = await ctx.client.complete(completionReference, {
          signal: ctx.config.signal,
        });
        if (!Array.isArray(result.completion.values)) {
          return failedResult(
            this,
            Date.now() - startedAt,
            "completion/complete did not return a values array",
            {
              result: result as Record<string, unknown>,
            }
          );
        }

        return passedResult(this, Date.now() - startedAt, {
          completion: result.completion as Record<string, unknown>,
        });
      } catch (error) {
        // -32602 is the answer the spec gives for a request the server cannot
        // use, "missing required arguments" among them. MCPJam sends one
        // argument and no `context`, so a prompt that needs its other
        // arguments refuses rightly: the requirement went untested.
        // The SDK also exposes resource-not-found replies as -32602.
        if (
          !(error instanceof ResourceNotFoundError) &&
          rpcErrorCode(error) === INVALID_PARAMS
        ) {
          const asked =
            completionReference.ref.type === "ref/prompt"
              ? `argument "${completionReference.argument.name}" of prompt "${completionReference.ref.name}"`
              : `variable "${completionReference.argument.name}" of template "${completionReference.ref.uri}"`;
          return couldNotRunResult(
            this,
            `The server refused the completion request with -32602 (invalid params). MCPJam asked about ${asked}; the server may need other arguments MCPJam did not send.`,
            {
              serverAnswered: true,
              ref: completionReference.ref,
              argument: completionReference.argument,
              error: errorMessage(error),
            }
          );
        }
        return caughtErrorResult(
          this,
          startedAt,
          error,
          ctx.config.checkTimeout
        );
      }
    },
  },
  {
    id: "completions-capability-declared",
    category: "core",
    title: "Completions Capability Declared",
    description:
      "Servers that support completions must declare the completions capability.",
    async run(ctx) {
      const startedAt = Date.now();
      const completionReference = selectCompletionReference(ctx);
      if (!completionReference) {
        const unread = (ctx.unlisted ?? []).some(
          (listing) => listing === "prompts" || listing === "resourceTemplates"
        );
        const listedAny =
          ctx.availablePrompts.length > 0 ||
          ctx.availableResourceTemplates.length > 0;
        const message = unread
          ? "Could not list the server's prompts or resource templates, so there was nothing to complete"
          : listedAny
            ? "No prompt declares an argument and no resource template has a variable, so there is nothing to complete."
            : "The server has no prompts or resource templates, so there is nothing to complete.";
        return unread
          ? couldNotRunResult(this, message)
          : notApplicableResult(this, message);
      }

      const capabilityDeclared = Boolean(
        ctx.initializationInfo?.serverCapabilities?.completions
      );
      const details = {
        completionsCapabilityDeclared: capabilityDeclared,
        completionReference,
      };

      try {
        await ctx.client.complete(completionReference, {
          signal: ctx.config.signal,
        });
        if (!capabilityDeclared) {
          return failedResult(
            this,
            Date.now() - startedAt,
            "The server returned a completion result without declaring the completions capability.",
            details
          );
        }

        return passedResult(this, Date.now() - startedAt, details);
      } catch (error) {
        const httpErrorCode = httpRpcErrorCode(error);
        const errorCode = rpcErrorCode(error) ?? httpErrorCode;
        const serverAnswered =
          (error instanceof ProtocolError && !isRequestTimeoutError(error)) ||
          httpErrorCode !== undefined;
        const errorDetails = {
          ...details,
          errorCode,
          ...(serverAnswered ? { serverAnswered: true } : {}),
        };
        if (capabilityDeclared) {
          return notApplicableResult(
            this,
            "The server declared completions but returned an error, so S006 is not applicable.",
            errorDetails
          );
        }
        if (errorCode === METHOD_NOT_FOUND) {
          return notApplicableResult(
            this,
            "The server did not declare completions and returned -32601, so the method is not applicable.",
            errorDetails
          );
        }
        return couldNotRunResult(
          this,
          "The server did not declare completions and returned another error, so support could not be determined.",
          errorDetails
        );
      }
    },
  },
  {
    id: "modern-client-handshake",
    category: "core",
    title: "Modern Client Handshake",
    description:
      "The official client negotiates the modern revision and receives the server's capabilities.",
    async run(ctx) {
      const startedAt = Date.now();
      const info = ctx.initializationInfo;
      if (!info) {
        return failedResult(
          this,
          Date.now() - startedAt,
          "Initialization info is unavailable after connecting to the server"
        );
      }

      // The modern era has no `initialize`; discovery is what the client
      // performed to get here, so this is the client-provable half of the
      // discovery requirement. The wire-level half (`server/discover`'s exact
      // result shape) is asserted by `modern-server-discover`.
      const problems: string[] = [];
      if (info.protocolVersion !== ctx.config.protocolVersion) {
        problems.push(
          `negotiated protocol version ${String(info.protocolVersion)} does not match the pinned ${String(ctx.config.protocolVersion)}`
        );
      }
      if (!info.serverCapabilities) {
        problems.push("server capabilities are missing");
      }
      // The server's name is NOT one of them. On 2026-07-28 the identity rides
      // in `_meta` as `io.modelcontextprotocol/serverInfo`, which servers
      // SHOULD include and the schema types optional (basic/index.mdx:397-403,
      // schema.ts:157). A server that leaves it out completed the handshake.
      // The Server Identity advice says so; a malformed one fails Server
      // Discover.

      if (problems.length > 0) {
        return failedResult(
          this,
          Date.now() - startedAt,
          `Modern handshake is incomplete: ${problems.join("; ")}`,
          {
            protocolVersion: info.protocolVersion,
            serverVersion: info.serverVersion as Record<string, unknown>,
          }
        );
      }

      return passedResult(this, Date.now() - startedAt, {
        protocolVersion: info.protocolVersion,
        transport: info.transport,
        serverCapabilities: info.serverCapabilities as Record<string, unknown>,
        // `null` when the server sent none, so a silent server is visible in
        // the report without being scored as a failure.
        serverVersion: (info.serverVersion ?? null) as Record<
          string,
          unknown
        > | null,
      });
    },
  },
  {
    id: "capabilities-consistent",
    category: "core",
    title: "Capabilities Consistent",
    description:
      "Advertised server capabilities match the features actually exposed: a tools, prompts or resources listing the server did not declare is asked for and returns nothing.",
    async run(ctx) {
      const startedAt = Date.now();
      const caps = ctx.initializationInfo?.serverCapabilities;
      if (!caps) {
        return failedResult(
          this,
          Date.now() - startedAt,
          "Server capabilities are unavailable after initialization"
        );
      }

      const mismatches: string[] = [];
      checkCapabilityConsistency(caps, ctx, mismatches);
      const undeclared = await askUndeclaredListings(ctx, caps);
      mismatches.push(...undeclared.mismatches);
      // Whether a DECLARED listing answers is S007's rule
      // (`modern-declared-list-answered`), graded there only.
      const details = {
        advertisedCapabilities: Object.keys(caps),
        undeclaredListings: undeclared.answers,
      };

      if (mismatches.length > 0) {
        return failedResult(
          this,
          Date.now() - startedAt,
          `Capability mismatches: ${mismatches.join("; ")}`,
          { mismatches, ...details }
        );
      }

      // Without a usable list, a declaration alone cannot establish a pass.
      const unanswered = firstUnanswered(undeclared.answers);
      if (unanswered) {
        return couldNotRunResult(
          this,
          `${unanswered.method} got no usable list to compare with the declaration (${unanswered.message}), so this check could not run`,
          details
        );
      }

      return passedResult(this, Date.now() - startedAt, details);
    },
  },
  DECLARED_LIST_ANSWERED_CHECK,
  UTF8_CHECK,
];

// Wait for every probe before grading keys in later replies and notifications.
export function withRecordedMetadata(
  checks: MCPCheckResult[],
  observations: readonly ObservedWireMessage[],
  protocolVersion?: string
): MCPCheckResult[] {
  return withRecordedMetaPrefixes(checks, observations).map((check) => {
    switch (check.id) {
      case "meta-key-prefix-label-edges":
        return gradeMetaPrefixLabelEdges(check, observations, protocolVersion);
      case "meta-key-prefix-label-chars":
        return gradeMetaPrefixes(check, observations, protocolVersion);
      case "meta-key-name-edges":
        return withRecordedMetaKeys(check, observations, protocolVersion);
      default:
        return check;
    }
  });
}
