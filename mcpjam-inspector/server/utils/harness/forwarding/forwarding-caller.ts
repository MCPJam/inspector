import type { ManagerCallerContext } from "../../../routes/web/auth.js";
import { getConvexBearerForDelegation } from "../../v1-convex-token.js";

/** What the forwarding authorize names: the grant's user, and their job token. */
export interface AuthorizedForwardingCaller {
  externalId: string;
  organizationId: string;
  credentials?: { bearer: string; bearerExpiresAt: number };
}

/**
 * How one forwarded request reaches the backend as the grant's user. The
 * authorize answer carries a job token for that user, held to the grant's
 * project and server and ending with the grant, so the request sends it as a
 * bearer. A backend that predates the token sends none; the request then names
 * the user with the service credential, as it did before.
 */
export function forwardingCaller(caller: AuthorizedForwardingCaller): {
  managerCaller: ManagerCallerContext;
  bearer: string;
  inputCredential:
    { bearer: string } | { externalId: string; organizationId: string };
  /** For writes after the connection, such as a hosted task's record. */
  convexBearer: () => Promise<string>;
} {
  const token = caller.credentials?.bearer;
  if (token) {
    return {
      managerCaller: {},
      bearer: token,
      inputCredential: { bearer: token },
      convexBearer: async () => token,
    };
  }
  return {
    managerCaller: {
      authMethod: "workos_api_key",
      workosUserId: caller.externalId,
      mcpjamOrganizationId: caller.organizationId,
    },
    bearer: "",
    inputCredential: {
      externalId: caller.externalId,
      organizationId: caller.organizationId,
    },
    convexBearer: () =>
      getConvexBearerForDelegation(caller.externalId, caller.organizationId),
  };
}
