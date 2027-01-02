/**
 * GET /v1/me/features — which gated features are on for the caller.
 *
 * The surfaces that list what a caller can do (the hosted MCP tool list, CLI
 * help, the in-app chat tools) read this to hide a beta from people who don't
 * have it. A planning aid, never a gate: every write still runs the backend's
 * feature check, so a wrong answer here can only show or hide something.
 *
 * The backend returns only keys that are on, and reads a PostHog outage as
 * off, so a caller can never learn the name of a beta they're not in.
 */
import { Hono } from "hono";
import {
  readFeatureReport,
  type OrganizationFeatures,
} from "../../utils/feature-report.js";
import {
  getConvexBearerForRequest,
  getDelegatedOrganizationId,
} from "../../utils/v1-convex-token.js";
import { createConvexClient } from "./convex-client.js";
import { translateConvexReadError } from "./convex-read-errors.js";
import { v1Resource } from "./envelope.js";

const meFeatures = new Hono();

// Guest-denied like `/me`: no `guest-allowed-paths.ts` rule matches, so the
// boundary check in `index.ts` rejects a guest before this handler runs.
meFeatures.get("/me/features", async (c) => {
  const token = await getConvexBearerForRequest(c);
  let rows: OrganizationFeatures[];
  try {
    rows = await readFeatureReport(createConvexClient(token));
  } catch (error) {
    throw translateConvexReadError(error, { scope: "v1.me.features" });
  }

  // The backend already clamps a delegated `sk_` token to its organization.
  // Clamping here too, as `organizations.ts` does, keeps a backend that
  // skipped it from leaking a sibling organization's betas.
  const delegatedOrganizationId = getDelegatedOrganizationId(c);
  const organizations = rows.filter(
    (row) =>
      !delegatedOrganizationId ||
      row.organizationId === delegatedOrganizationId,
  );

  // D3: a feature on in any of the caller's organizations is listed.
  const enabled = [...new Set(organizations.flatMap((row) => row.enabled))];
  return v1Resource(c, { enabled, organizations });
});

export default meFeatures;
