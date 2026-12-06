import type { MCPClientCheckDefinition } from "../types.js";
import {
  declaredListRefusal,
  failedResult,
  listErrorResult,
  passedResult,
} from "./helpers.js";
import { RESOURCE_CUSTOM_URI_SCHEME_CHECK } from "./resource-custom-uri-scheme.js";

export const RESOURCE_CHECKS: MCPClientCheckDefinition[] = [
  {
    id: "resources-list",
    category: "resources",
    capability: "resources",
    title: "Resources List",
    description: "Server lists resources with uri and name.",
    async run(ctx) {
      const startedAt = Date.now();
      try {
        const refusal = declaredListRefusal(
          ctx.initializationInfo?.serverCapabilities?.resources !== undefined,
        );
        const result = await ctx.manager.listResources(
          ctx.serverId,
          undefined,
          {
            cacheMode: "bypass",
            signal: ctx.config.signal,
            onMethodUnavailable: refusal.onMethodUnavailable,
          }
        );
        refusal.rethrow();
        const invalidResources = (result.resources ?? [])
          .map((resource, index) => ({ resource, index }))
          .filter(({ resource }) => !resource.uri || !resource.name)
          .map(({ index }) => index);

        if (invalidResources.length > 0) {
          return failedResult(
            this,
            Date.now() - startedAt,
            `Invalid resource definitions at indexes: ${invalidResources.join(", ")}`,
            {
              resourceCount: result.resources?.length ?? 0,
            },
          );
        }

        return passedResult(this, Date.now() - startedAt, {
          resourceCount: result.resources?.length ?? 0,
          resourceUris: (result.resources ?? []).map((resource) => resource.uri),
        });
      } catch (error) {
        return listErrorResult(this, startedAt, error, {
          era: ctx.config.era,
          method: "resources/list",
          timeoutMs: ctx.config.checkTimeout,
        });
      }
    },
  },
  // After Resources List: it sends nothing, so it must not be the first
  // applicable check that carries a failed connect.
  RESOURCE_CUSTOM_URI_SCHEME_CHECK,
];
