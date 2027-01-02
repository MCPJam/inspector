import type { MCPClientCheckDefinition } from "../types.js";
import {
  couldNotRunResult,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";

const RFC_3986_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*$/;
const RESOURCE_LISTINGS = ["resources", "resourceTemplates"] as const;

function uriScheme(uri: string): string | undefined {
  const colon = uri.indexOf(":");
  const boundary = uri.search(/[/?#]/);
  if (colon < 0 || (boundary >= 0 && boundary < colon)) return undefined;
  return uri.slice(0, colon);
}

function templateScheme(uriTemplate: string): string | undefined {
  let inExpression = false;
  for (let index = 0; index < uriTemplate.length; index += 1) {
    const character = uriTemplate[index];
    if (character === "{") {
      inExpression = true;
      continue;
    }
    if (character === "}") {
      inExpression = false;
      continue;
    }
    if (inExpression) continue;
    if (character === ":") return uriTemplate.slice(0, index);
    if (character === "/" || character === "?" || character === "#") {
      return undefined;
    }
  }
  return undefined;
}

function literalTemplateScheme(uriTemplate: string): string | undefined {
  const scheme = templateScheme(uriTemplate);
  return scheme === undefined || /[{}]/.test(scheme) ? undefined : scheme;
}

export const RESOURCE_CUSTOM_URI_SCHEME_CHECK: MCPClientCheckDefinition = {
  id: "resource-custom-uri-scheme-rfc3986",
  category: "resources",
  capability: "resources",
  title: "Resource URI Scheme",
  description:
    "Resource URI schemes and literal resource-template scheme prefixes conform to RFC 3986.",
  async run(ctx) {
    const startedAt = Date.now();
    const invalidResourceIndexes: number[] = [];
    const resourceSchemes = ctx.availableResources.flatMap((uri, index) => {
      const scheme = uriScheme(uri);
      if (scheme === undefined) return [];
      if (!RFC_3986_SCHEME.test(scheme)) invalidResourceIndexes.push(index);
      return [scheme];
    });

    const invalidTemplateIndexes: number[] = [];
    const templateSchemes = ctx.availableResourceTemplates.flatMap(
      (uriTemplate, index) => {
        const scheme = literalTemplateScheme(uriTemplate);
        if (scheme === undefined) return [];
        if (!RFC_3986_SCHEME.test(scheme)) invalidTemplateIndexes.push(index);
        return [scheme];
      }
    );

    if (
      invalidResourceIndexes.length > 0 ||
      invalidTemplateIndexes.length > 0
    ) {
      return failedResult(
        this,
        Date.now() - startedAt,
        "One or more resource URI schemes do not conform to RFC 3986.",
        { invalidResourceIndexes, invalidTemplateIndexes }
      );
    }

    // A bad scheme in a listing that was read fails on its own. Only a pass or
    // a skip needs both listings, since a failed one may hide a bad scheme.
    const unavailableListings = RESOURCE_LISTINGS.filter(
      (listing) =>
        ctx.unlisted?.includes(listing) || ctx.listingErrors?.has(listing)
    );
    if (unavailableListings.length > 0) {
      return couldNotRunResult(
        this,
        "The resource URI schemes could not be checked because a resource listing failed.",
        { unavailableListings }
      );
    }

    if (resourceSchemes.length + templateSchemes.length === 0) {
      return notApplicableResult(
        this,
        "No literal resource URI scheme was available to check.",
        {
          resourceCount: ctx.availableResources.length,
          resourceTemplateCount: ctx.availableResourceTemplates.length,
        }
      );
    }

    return passedResult(this, Date.now() - startedAt, {
      resourceSchemeCount: resourceSchemes.length,
      resourceTemplateSchemeCount: templateSchemes.length,
    });
  },
};
