import { PROTOCOL_CHECK_CATALOG } from "../../conformance-catalog.js";
import {
  AUTHORIZATION_REQUIRED_MESSAGE,
  isAuthorizationRefusal,
} from "../../conformance-authorization.js";
import { loginRequiredDetails } from "../../conformance-login.js";
import type { MCPClientCheckDefinition } from "../types.js";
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
import { RESOURCE_CUSTOM_URI_SCHEME_CHECK } from "./resource-custom-uri-scheme.js";

const RESOURCE_URI_CHECK_ID = "resource-uri-valid" as const;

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
          ctx.initializationInfo?.serverCapabilities?.resources !== undefined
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
            }
          );
        }

        return passedResult(this, Date.now() - startedAt, {
          resourceCount: result.resources?.length ?? 0,
          resourceUris: (result.resources ?? []).map(
            (resource) => resource.uri
          ),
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
  {
    id: RESOURCE_URI_CHECK_ID,
    category: "resources",
    capability: "resources",
    ...PROTOCOL_CHECK_CATALOG[RESOURCE_URI_CHECK_ID],
    // Grades the run's own resources/list; it sends nothing itself.
    async run(ctx) {
      const startedAt = Date.now();
      const listError = ctx.listingErrors?.get("resources");
      if (listError && isAuthorizationRefusal(listError)) {
        return couldNotRunResult(
          this,
          AUTHORIZATION_REQUIRED_MESSAGE,
          loginRequiredDetails(listError, {
            accessToken: ctx.config.accessToken,
            headers: ctx.config.customHeaders,
          }),
        );
      }

      const capabilityMissing = undeclaredCapabilityResult(
        this,
        ctx.initializationInfo?.serverCapabilities,
        "resources",
      );
      if (capabilityMissing) return capabilityMissing;

      // A failed listing could hide a bad URI, so it stays untested rather
      // than excused, like the completion check.
      if (listError !== undefined || ctx.unlisted?.includes("resources")) {
        return couldNotRunResult(
          this,
          "Could not list the server's resources, so their URIs went unchecked.",
          listError !== undefined
            ? { listingError: errorMessage(listError) }
            : undefined,
        );
      }

      const uris = ctx.availableResources;
      if (uris.length === 0) {
        return notApplicableResult(
          this,
          "The server lists no resources, so there is no URI to check.",
        );
      }

      const invalidUris = uris.flatMap((uri, index) =>
        isRfc3986Uri(uri) ? [] : [{ index, uri }],
      );
      if (invalidUris.length > 0) {
        return failedResult(
          this,
          Date.now() - startedAt,
          "Use a valid URI for each resource listed below.",
          { invalidUris },
        );
      }
      return passedResult(this, Date.now() - startedAt, {
        resourceCount: uris.length,
      });
    },
  },
  // After Resources List: it sends nothing, so it must not be the first
  // applicable check that carries a failed connect.
  RESOURCE_CUSTOM_URI_SCHEME_CHECK,
];
