/**
 * GET /v1/organizations — the organizations the caller belongs to.
 *
 * Closes an ergonomic hole rather than adding a capability: `/v1/projects`
 * takes an `organizationId` filter and `POST /v1/projects` takes one in its
 * body, but no machine surface could DISCOVER an organization id. `/v1/me`
 * returns none, and the only reader of `organizations:getMyOrganizations` was
 * the browser app shell.
 *
 * READ-ONLY, and deliberately the whole story: organization, member, invite,
 * role and billing WRITES stay off every machine surface. The enterprise path
 * for programmatic membership is SCIM with its own admin credential, not an
 * API key that also happens to be able to run evals.
 *
 * Not a Convex-public-API proxy like `catalog.ts` — the backing query has no
 * `/v1/*` route on the Convex side — so this is an Inspector Convex-client
 * route in the shape of `projects.ts`.
 */
import { Hono } from "hono";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import type { PlatformOrganization } from "@mcpjam/sdk/platform";
import {
  getConvexBearerForRequest,
  getDelegatedOrganizationId,
} from "../../utils/v1-convex-token.js";
import { ErrorCode, WebRouteError } from "../web/errors.js";
import { translateConvexReadError } from "./convex-read-errors.js";
import { v1PageJson } from "./envelope.js";

const organizations = new Hono();

const getMyOrganizations = makeFunctionReference<
  "query",
  Record<string, never>,
  Array<Record<string, unknown>> | null
>("organizations:getMyOrganizations");

const getBillingStatus = makeFunctionReference<
  "query",
  { organizationId: string },
  { paymentState: string; canManageBilling: boolean } | null
>("billing:getOrganizationBillingStatus");

function convexClient(token: string): ConvexHttpClient {
  const url = process.env.CONVEX_URL;
  if (!url) {
    throw new WebRouteError(
      500,
      ErrorCode.INTERNAL_ERROR,
      "Server missing CONVEX_URL configuration"
    );
  }
  const client = new ConvexHttpClient(url);
  client.setAuth(token);
  return client;
}

/**
 * The public projection.
 *
 * Hand-written, and NOT a pass-through of the query result: that payload is
 * shaped for the app shell's org switcher and carries Stripe ids, trial and
 * dunning clocks, billing intervals and seat counts. Listing the fields here
 * means a column added to the organizations table cannot silently become part
 * of a public API response.
 */
function toOrganizationDto(row: Record<string, unknown>): PlatformOrganization {
  return {
    id: String(row._id ?? row.id ?? ""),
    name: String(row.name ?? ""),
    plan: typeof row.plan === "string" ? row.plan : null,
    myRole: typeof row.myRole === "string" ? row.myRole : null,
    isCreator: row.isCreator === true,
    logoUrl: typeof row.logoUrl === "string" ? row.logoUrl : null,
    createdAt: typeof row.createdAt === "number" ? row.createdAt : null,
  };
}

// GET /v1/organizations — organizations the caller belongs to.
//
// Guests are default-denied: no `guest-allowed-paths.ts` rule matches, which
// is the same treatment `/me` gets. A guest belongs to no organization worth
// naming, and the boundary check in `index.ts` rejects the request before it
// reaches this handler.
organizations.get("/organizations", async (c) => {
  const token = await getConvexBearerForRequest(c);
  const delegatedOrganizationId = getDelegatedOrganizationId(c);
  try {
    const client = convexClient(token);
    // Direct Convex call, so the shared read-error classifier applies: Convex's
    // failure text is written for us and can quote function names and argument
    // validator output. It goes to the log, redacted; the caller gets a code.
    const rows = (await client.query(getMyOrganizations, {})) ?? [];

    // The backing query answers for the acting human. Intersect with the
    // key's scope before reading additional state for any organization.
    const items = await Promise.all(
      rows.map(async (row): Promise<PlatformOrganization | null> => {
        const organization = toOrganizationDto(row);
        if (
          delegatedOrganizationId &&
          organization.id !== delegatedOrganizationId
        ) {
          return null;
        }
        // Use the same eligibility and payment state as the Billing page.
        // Only rows with a possible failed payment need the additional read.
        if (row.seatPending === true || row.stripeSubscriptionStatus !== "past_due") {
          return organization;
        }
        const billing = await client.query(getBillingStatus, {
          organizationId: organization.id,
        });
        if (billing?.paymentState !== "past_due") return organization;
        return {
          ...organization,
          paymentState: "past_due",
          paymentAction: billing.canManageBilling
            ? "update_payment_method"
            : organization.myRole === "owner"
              ? "contact_support"
              : "contact_organization_owner",
        };
      })
    );
    return v1PageJson(c, items.filter((organization) => organization !== null));
  } catch (error) {
    throw translateConvexReadError(error, { scope: "v1.organizations" });
  }
});

export default organizations;
