/**
 * Who a local web client turn runs for, and whether it may. A local Inspector
 * always has a web client environment, so each turn asks about the member who
 * sent it: `web-clients-enabled` from PostHog, unless a flag file answers.
 * Playground, evals and swarms all build their environment through here.
 */
import { WEB_CLIENT_DISPLAY_NAMES, type WebClientVendor } from "@/shared/web-clients";
import { verifiedFlagSubject } from "../../utils/flag-identity.js";
import { webClientsEnabledFor } from "./endpoint-auth.js";
import { WebClientRunError } from "./web-client-harness-turn.js";

export type LocalTurnGate = (
  bearer: string | undefined,
  vendor: WebClientVendor,
) => Promise<string | undefined>;

/**
 * The member's PostHog distinct id when the flag is on for them, or
 * `undefined` when a flag file lets a turn run with no member. The id is a
 * WorkOS user id, never the run's Convex actor id, which PostHog doesn't know.
 * A guest is not asked about: only a flag file runs a turn without a member.
 */
export function createLocalTurnGate(
  deps: {
    subjectOf?: typeof verifiedFlagSubject;
    enabledFor?: typeof webClientsEnabledFor;
  } = {},
): LocalTurnGate {
  const subjectOf = deps.subjectOf ?? verifiedFlagSubject;
  const enabledFor = deps.enabledFor ?? webClientsEnabledFor;
  return async (bearer, vendor) => {
    const token = bearer?.replace(/^Bearer\s+/i, "").trim();
    const identity = token ? await subjectOf(token) : undefined;
    const member =
      identity?.kind === "id" && identity.member === true
        ? identity.distinctId
        : undefined;
    // A failed PostHog lookup reads as off for this turn only; the next
    // turn asks again.
    if (await enabledFor(member)) return member;
    const name = WEB_CLIENT_DISPLAY_NAMES[vendor];
    const message = member
      ? `${name} isn't turned on for this MCPJam account. Ask the MCPJam team to turn it on, then send again.`
      : `Sign in to use ${name}.`;
    throw new WebClientRunError(
      { kind: "not_enabled", step: "sign_in_check", message },
      message,
    );
  };
}

export const localTurnGate = createLocalTurnGate();
