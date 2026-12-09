/**
 * The gated features on for the caller, read from the backend's
 * `featureAvailability:getMyFeatures`. Shared by `GET /v1/me/features` and the
 * in-app chat tools, so both read the answer the same way.
 *
 * A planning aid, never a gate: every write still runs the backend's feature
 * check, so a wrong answer here can only show or hide something.
 */
import type { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import {
  featureAvailabilityFromReport,
  type FeatureAvailability,
} from "@mcpjam/sdk/platform";

export type OrganizationFeatures = {
  organizationId: string;
  enabled: string[];
};

// Mirrors mcpjam-backend `convex/featureAvailability.ts` by hand. The result is
// `unknown` here on purpose: it is checked row by row below.
const getMyFeatures = makeFunctionReference<
  "query",
  Record<string, never>,
  unknown
>("featureAvailability:getMyFeatures");

function toOrganizationFeatures(row: unknown): OrganizationFeatures | null {
  if (!row || typeof row !== "object") return null;
  const { organizationId, enabled } = row as Record<string, unknown>;
  if (typeof organizationId !== "string" || !Array.isArray(enabled)) {
    return null;
  }
  return {
    organizationId,
    enabled: enabled.filter((key): key is string => typeof key === "string"),
  };
}

/**
 * Each organization's features. Malformed rows and keys are dropped; a null
 * answer reads as no organizations. Errors from Convex propagate.
 */
export async function readFeatureReport(
  client: ConvexHttpClient,
): Promise<OrganizationFeatures[]> {
  const result = await client.query(getMyFeatures, {});
  const rows = (result as { organizations?: unknown } | null)?.organizations;
  return (Array.isArray(rows) ? rows : [])
    .map(toOrganizationFeatures)
    .filter((row): row is OrganizationFeatures => row !== null);
}

/** The features on in one organization, for a surface working in one project. */
export async function organizationFeatureAvailability(
  client: ConvexHttpClient,
  organizationId: string,
): Promise<FeatureAvailability> {
  const row = (await readFeatureReport(client)).find(
    (entry) => entry.organizationId === organizationId,
  );
  return featureAvailabilityFromReport({ enabled: row?.enabled ?? [] });
}
