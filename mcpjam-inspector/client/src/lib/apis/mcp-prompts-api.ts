import type { MCPPrompt } from "@mcpjam/sdk/browser";
import { authFetch } from "@/lib/session-token";
import {
  getHostedPrompt,
  listHostedPrompts,
  listHostedPromptsMulti,
} from "@/lib/apis/web/prompts-api";
import { resolveHostedServerId } from "@/lib/apis/web/context";
import { runByMode } from "@/lib/apis/mode-client";
import { WebApiError } from "@/lib/apis/web/base";
import {
  McpRequestError,
  authChallengeFromError,
  parseAuthChallenge,
  parseInsufficientScopeChallenge,
} from "@/lib/apis/insufficient-scope";

export interface PromptContentResponse {
  content: any;
}

export interface BatchPromptsResponse {
  prompts: Record<string, MCPPrompt[]>;
  errors?: Record<string, string>;
}

/** SEP-2549 cache-serve provenance (§11.2) — present ONLY on an actual hit. */
export type ServedFromCache = { ageMs: number };

/**
 * `listPrompts` keeps its historical bare-array return shape (many callers
 * destructure it directly); provenance is attached as a non-enumerable-ish
 * extra property so it survives without forcing every call site to unwrap an
 * envelope. Present ONLY when a hit actually occurred.
 */
export type PromptListWithProvenance = MCPPrompt[] & {
  servedFromCache?: ServedFromCache;
};

function withPromptListProvenance(
  prompts: MCPPrompt[],
  servedFromCache?: ServedFromCache,
): PromptListWithProvenance {
  const result = prompts as PromptListWithProvenance;
  if (servedFromCache) {
    Object.defineProperty(result, "servedFromCache", {
      value: servedFromCache,
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
  return result;
}

export async function listPrompts(
  serverId: string,
  opts?: { forceHosted?: boolean; cursor?: string; refresh?: boolean },
): Promise<PromptListWithProvenance> {
  const page = await listPromptsPage(serverId, opts);
  return withPromptListProvenance(page.prompts, page.servedFromCache);
}

export async function listPromptsForConformancePicker(
  serverId: string,
  opts?: { forceHosted?: boolean; cursor?: string; refresh?: boolean },
): Promise<PromptListWithProvenance> {
  const prompts: MCPPrompt[] = [];
  const requestedCursor = opts?.cursor;
  const hasRequestedCursor = requestedCursor !== undefined;
  const seenCursors = new Set<string>();
  let cursor = requestedCursor;
  let servedFromCache: ServedFromCache | undefined;

  do {
    const page = await listPromptsPage(serverId, {
      forceHosted: opts?.forceHosted,
      refresh: opts?.refresh,
      ...(cursor !== undefined ? { cursor } : {}),
    });
    prompts.push(...page.prompts);
    servedFromCache ??= page.servedFromCache;
    if (hasRequestedCursor || page.nextCursor === undefined) break;
    if (seenCursors.has(page.nextCursor)) {
      throw new Error("Couldn't load more prompts. Try again.");
    }
    seenCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  } while (true);

  return withPromptListProvenance(prompts, servedFromCache);
}

// Cursor-aware variant used by the conformance picker to load every prompt.
export async function listPromptsPage(
  serverId: string,
  opts?: { forceHosted?: boolean; cursor?: string; refresh?: boolean },
): Promise<{
  prompts: MCPPrompt[];
  nextCursor?: string;
  servedFromCache?: ServedFromCache;
}> {
  return runByMode({
    forceHosted: opts?.forceHosted,
    hosted: async () => {
      const body = await listHostedPrompts({
        serverNameOrId: serverId,
        cursor: opts?.cursor,
      });
      // Hosted direct-ops always bypass the response cache server-side, so no
      // provenance is ever attached here.
      return {
        prompts: Array.isArray(body?.prompts)
          ? (body.prompts as MCPPrompt[])
          : [],
        ...(typeof body?.nextCursor === "string"
          ? { nextCursor: body.nextCursor }
          : {}),
      };
    },
    local: async () => {
      const res = await authFetch("/api/mcp/prompts/list", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serverId,
          // Presence, not truthiness: `""` is a valid continuation cursor.
          ...(opts?.cursor !== undefined ? { cursor: opts.cursor } : {}),
          ...(opts?.refresh === true ? { refresh: true } : {}),
        }),
      });

      let body: any = null;
      try {
        body = await res.json();
      } catch {}

      if (!res.ok) {
        const message = body?.error || `List prompts failed (${res.status})`;
        throw new Error(message);
      }

      return {
        prompts: Array.isArray(body?.prompts)
          ? (body.prompts as MCPPrompt[])
          : [],
        ...(typeof body?.nextCursor === "string"
          ? { nextCursor: body.nextCursor }
          : {}),
        ...(body?.servedFromCache
          ? { servedFromCache: body.servedFromCache as ServedFromCache }
          : {}),
      };
    },
  });
}

export async function getPrompt(
  serverId: string,
  name: string,
  args?: Record<string, string>,
): Promise<PromptContentResponse> {
  return runByMode({
    hosted: async () => {
      try {
        return (await getHostedPrompt({
          serverNameOrId: serverId,
          promptName: name,
          arguments: args,
        })) as PromptContentResponse;
      } catch (error) {
        // SEP-2350: rethrow as an McpRequestError carrying the challenge the
        // hosted 403 forwarded on `details.insufficientScope`.
        const insufficientScope =
          error instanceof WebApiError
            ? parseInsufficientScopeChallenge(
                (error.details as any)?.insufficientScope,
              )
            : undefined;
        const message = error instanceof Error ? error.message : String(error);
        throw new McpRequestError(message, {
          insufficientScope,
          authChallenge: authChallengeFromError(error),
          status: error instanceof WebApiError ? error.status : undefined,
        });
      }
    },
    local: async () => {
      const res = await authFetch("/api/mcp/prompts/get", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serverId, name, args }),
      });

      let body: any = null;
      try {
        body = await res.json();
      } catch {}

      if (!res.ok) {
        const message = body?.error || `Get prompt failed (${res.status})`;
        // SEP-2350: the /prompts/get route serializes a 403 challenge onto
        // `mcpError.insufficientScope` (via jsonError). Surface it for step-up.
        throw new McpRequestError(message, {
          insufficientScope: parseInsufficientScopeChallenge(
            body?.mcpError?.insufficientScope,
          ),
          authChallenge: parseAuthChallenge(body?.mcpError?.authChallenge),
          status: res.status,
        });
      }

      return body as PromptContentResponse;
    },
  });
}

export async function listPromptsForServers(
  serverIds: string[],
): Promise<BatchPromptsResponse> {
  return runByMode({
    hosted: async () => {
      const body = await listHostedPromptsMulti({
        serverNamesOrIds: serverIds,
      });
      const remappedPrompts: Record<string, MCPPrompt[]> = {};
      const remappedErrors: Record<string, string> = {};
      const reverseMap = Object.fromEntries(
        serverIds.map((serverName) => [
          resolveHostedServerId(serverName),
          serverName,
        ]),
      );

      for (const [serverId, prompts] of Object.entries(
        (body?.prompts ?? {}) as Record<string, MCPPrompt[]>,
      )) {
        remappedPrompts[reverseMap[serverId] ?? serverId] = prompts;
      }

      for (const [serverId, message] of Object.entries(
        (body?.errors ?? {}) as Record<string, string>,
      )) {
        remappedErrors[reverseMap[serverId] ?? serverId] = message;
      }

      return {
        prompts: remappedPrompts,
        errors:
          Object.keys(remappedErrors).length > 0 ? remappedErrors : undefined,
      };
    },
    local: async () => {
      const res = await authFetch("/api/mcp/prompts/list-multi", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serverIds }),
      });

      let body: any = null;
      try {
        body = await res.json();
      } catch {}

      if (!res.ok) {
        const message =
          body?.error || `Batch list prompts failed (${res.status})`;
        throw new Error(message);
      }

      return {
        prompts: (body?.prompts ?? {}) as Record<string, MCPPrompt[]>,
        errors: body?.errors as Record<string, string> | undefined,
      };
    },
  });
}
