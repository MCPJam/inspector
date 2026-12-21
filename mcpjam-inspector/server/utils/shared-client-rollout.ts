import { decodeJwt } from "jose";
import { HOSTED_MODE } from "../config";
import { serverRolloutAnswer } from "./analytics";
import { flagAccountEmail } from "./flag-account";

export function sharedInterfaceEnabled(trustedBearer: string): Promise<boolean> {
  return rolloutEnabled("shared-client-interface", trustedBearer);
}

export function sharedInterfaceAppsEnabled(trustedBearer: string): Promise<boolean> {
  return rolloutEnabled("plugin-extensions-enabled", trustedBearer);
}

/** Whether the v1 API and events present the session's client (HARN-266). */
export function clientPresentationApiEnabled(
  trustedBearer: string,
): Promise<boolean> {
  return rolloutEnabled("client-presentation-api", trustedBearer);
}

/**
 * Swarm runs draw the client page. Internal accounts only: its rollout
 * condition is the account's email, as the backend's gates target staff, so
 * the run's launcher sends theirs.
 */
export function clientPageSwarmsEnabled(trustedBearer: string): Promise<boolean> {
  return rolloutEnabled("client-page-swarms", trustedBearer, true);
}

/** Eval runs draw the client page. Internal accounts only, by email, as for swarm runs. */
export function clientPageEvalsEnabled(trustedBearer: string): Promise<boolean> {
  return rolloutEnabled("client-page-evals", trustedBearer, true);
}

async function rolloutEnabled(flag: string, trustedBearer: string, byEmail = false): Promise<boolean> {
  const token = trustedBearer.replace(/^Bearer /i, "");
  let subject: string | undefined;
  try {
    subject = decodeJwt(token).sub;
  } catch {
    return false;
  }
  if (!subject) return false;
  // Without an email an email condition can't match, so the flag stays off.
  const email = byEmail ? await flagAccountEmail(token, subject) : undefined;
  return (await serverRolloutAnswer(
    flag,
    subject,
    { deployment: HOSTED_MODE ? "hosted" : "self_hosted" },
    email,
  )) === true;
}
