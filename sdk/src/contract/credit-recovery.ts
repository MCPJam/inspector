/**
 * The next step on an MCPJam credit refusal, read from the backend's
 * structured `recovery` field and rendered as the one sentence every surface
 * shows: the run notes, a skipped trial, a decision summary's next action,
 * the CLI, the error describer.
 *
 * The backend's `error` copy already leads with the step, but prose loses it:
 * the swarm scrubber strips URLs, and an agent relaying a refusal tended to
 * relay "wait N hours" instead of the upgrade link. Rendering from the field
 * keeps the link and the order the same everywhere.
 *
 * Twin of `mcpjam-backend/convex/lib/spendRecovery.ts` (`SpendRecovery`).
 * Browser-safe, no node-only deps.
 */
import { z } from "zod";
import { MCPJAM_CLOUD_BASE_URL } from "../deployment/address.js";

export const CREDIT_RECOVERY_ACTIONS = [
  "upgrade_plan",
  "buy_credits",
  "ask_admin",
  "raise_budget",
  "contact_support",
  "wait",
] as const;
export type CreditRecoveryAction = (typeof CREDIT_RECOVERY_ACTIONS)[number];

export const CREDIT_RECOVERY_ACTORS = [
  "caller",
  "owner_or_admin",
  "support",
] as const;
export type CreditRecoveryActor = (typeof CREDIT_RECOVERY_ACTORS)[number];

/** Not strict: a field a newer backend adds must not discard the step. */
export const creditRecoverySchema = z.object({
  version: z.literal(1),
  reason: z.string().min(1),
  action: z.enum(CREDIT_RECOVERY_ACTIONS),
  actor: z.enum(CREDIT_RECOVERY_ACTORS),
  url: z.string().optional(),
  plan: z.string().min(1).optional(),
  resetAt: z.number().finite().positive().optional(),
});

export type CreditRecovery = {
  version: 1;
  reason: string;
  action: CreditRecoveryAction;
  actor: CreditRecoveryActor;
  /**
   * Only ever a normalized https URL on an MCPJam app origin; see
   * {@link parseCreditRecovery}.
   */
  url?: string;
  /** The plan tier to upgrade to, e.g. `pro`. */
  plan?: string;
  /**
   * Epoch ms when the allowance resets, or for `holds_committed`, when the
   * in-flight requests should have released their holds.
   */
  resetAt?: number;
};

/**
 * The app origins a recovery link may point at: MCPJam Cloud and staging. The
 * link is handed to a person as MCPJam's own instruction, so any other host,
 * subdomain included, is not shown.
 */
const MCPJAM_APP_HOSTS: ReadonlySet<string> = new Set([
  new URL(MCPJAM_CLOUD_BASE_URL).hostname,
  "staging.mcpjam.com",
]);

/** Whitespace or a control character anywhere in the raw string. */
const UNSAFE_URL_CHARACTERS = /[\s\u0000-\u001f\u007f]/;

/**
 * The URL in its normalized form when it is an https link on an MCPJam app
 * origin, otherwise `undefined`. The normalized `href` is what gets emitted,
 * and a raw string that does not already equal it is refused rather than
 * repaired: the difference is where a forged link hides.
 */
function mcpjamAppUrl(value: string): string | undefined {
  if (UNSAFE_URL_CHARACTERS.test(value)) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return undefined;
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.port !== "" ||
    !MCPJAM_APP_HOSTS.has(parsed.hostname) ||
    parsed.href !== value.trim()
  ) {
    return undefined;
  }
  return parsed.href;
}

/**
 * The recovery, or `undefined` for anything that is not a v1 recovery. Never
 * throws: an old backend sends none, and a malformed one must not cost the
 * caller the refusal it came with. A URL off an MCPJam app origin, or a
 * `resetAt` no `Date` can hold, is dropped and the step kept.
 */
export function parseCreditRecovery(
  value: unknown
): CreditRecovery | undefined {
  const parsed = creditRecoverySchema.safeParse(value);
  if (!parsed.success) return undefined;
  const { version, reason, action, actor, url, plan, resetAt } = parsed.data;
  const appUrl = url === undefined ? undefined : mcpjamAppUrl(url);
  const representableResetAt = validResetAt(resetAt);
  return {
    version,
    reason,
    action,
    actor,
    ...(appUrl !== undefined ? { url: appUrl } : {}),
    ...(plan !== undefined ? { plan } : {}),
    ...(representableResetAt !== undefined
      ? { resetAt: representableResetAt }
      : {}),
  };
}

/**
 * A refusal envelope: the object itself, or a string that is wholly one JSON
 * object (a raw response body). Text that merely contains JSON is not one.
 */
function envelopeOf(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "string") {
    const text = value.trim();
    if (!text.startsWith("{")) return undefined;
    try {
      return envelopeOf(JSON.parse(text));
    } catch {
      return undefined;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Where a refusal's `recovery` may sit, outermost first: the envelope itself,
 * or the envelope one `details` or `message` down when that field is wholly
 * one (an error carrying the response body, or `{ message, details }` holding
 * the raw body). Never nested values or free-form error text, where a third
 * party's body could plant one.
 */
export function refusalEnvelopes(
  refusal: unknown
): Record<string, unknown>[] {
  const envelope = envelopeOf(refusal);
  if (!envelope) return [];
  return [
    envelope,
    envelopeOf(envelope.details),
    envelopeOf(envelope.message),
  ].filter((value) => value !== undefined);
}

/**
 * The `recovery` on MCPJam's refusal envelope, from {@link refusalEnvelopes}.
 * Callers pass only a refusal already known to be MCPJam's own.
 */
export function creditRecoveryOfRefusal(
  refusal: unknown
): CreditRecovery | undefined {
  for (const envelope of refusalEnvelopes(refusal)) {
    const recovery = parseCreditRecovery(envelope.recovery);
    if (recovery) return recovery;
  }
  return undefined;
}

/**
 * A run's recovery: the first trial whose infrastructure failure carries one.
 * A credit stop records it on the trial that hit the refusal; every later
 * trial was skipped and carries none.
 */
export function creditRecoveryOfIterations(
  iterations: readonly { infraError?: { recovery?: unknown } | null }[]
): CreditRecovery | undefined {
  for (const iteration of iterations) {
    const recovery = parseCreditRecovery(iteration.infraError?.recovery);
    if (recovery) return recovery;
  }
  return undefined;
}

const PLAN_NAMES: Readonly<Record<string, string>> = Object.freeze({
  free: "Free",
  pro: "Pro",
  team: "Team",
  enterprise: "Enterprise",
});

function stepSentence(recovery: CreditRecovery): string {
  // A URL ends its sentence with no period, so a copied link stays exact.
  const link = recovery.url ? `: ${recovery.url}` : ".";
  const forwarded = recovery.actor === "owner_or_admin";
  // A member can't act, so the step is to pass the link on.
  const sendLink = recovery.url
    ? ` Send them this link: ${recovery.url}`
    : " Ask one of them.";
  switch (recovery.action) {
    case "upgrade_plan": {
      const plan =
        recovery.plan && Object.hasOwn(PLAN_NAMES, recovery.plan)
          ? PLAN_NAMES[recovery.plan]
          : "a paid plan";
      return forwarded
        ? `Only an organization owner or admin can upgrade to ${plan}.${sendLink}`
        : `Upgrade to ${plan} to keep going${link}`;
    }
    case "buy_credits":
      return forwarded
        ? `Only an organization owner or admin can buy credits.${sendLink}`
        : `Buy credits to keep going${link}`;
    case "raise_budget":
      return forwarded
        ? `Only an organization owner or admin can raise the spend budget.${sendLink}`
        : `Raise the organization's spend budget${link}`;
    case "ask_admin":
      return "Ask an organization owner or admin to arrange more MCPJam credits.";
    case "contact_support":
      // A locked wallet can still hold credits; support lifts the lock.
      return recovery.reason === "wallet_locked"
        ? "Contact MCPJam support to review the wallet lock."
        : "Contact MCPJam support to arrange more credits.";
    case "wait":
      return "Retry once the MCPJam allowance resets.";
  }
}

/** The latest epoch ms a `Date` can hold; past it, `toISOString` throws. */
const MAX_DATE_MS = 8.64e15;

function validResetAt(value: number | undefined): number | undefined {
  return value !== undefined &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= MAX_DATE_MS
    ? value
    : undefined;
}

/**
 * An absolute time, not "in 17 hours": this text is stored on the run and
 * read long after it was written. Rounded up to the unit shown, so the
 * printed time is never before the real one.
 */
function formatResetAt(resetAt: number, unitMs: 1_000 | 60_000): string {
  const shown = Math.ceil(resetAt / unitMs) * unitMs;
  const length = unitMs === 1_000 ? 19 : 16;
  return `${new Date(shown).toISOString().slice(0, length).replace("T", " ")} UTC`;
}

/**
 * The recovery as the text every surface shows. A step is shown alone:
 * agents offered "upgrade, BYOK, or wait" chose to wait, so BYOK and the
 * reset time stay in the structured fields. Only a `wait` names the reset
 * time; `options.resetAt` stands in for a recovery that carries none.
 */
export function formatCreditRecovery(
  recovery: CreditRecovery,
  options: { resetAt?: number } = {}
): string {
  const resetAt = validResetAt(recovery.resetAt ?? options.resetAt);
  // Requests still in flight hold the credits for a few seconds; nothing is
  // reset, and a minute-precision time could already be past.
  if (recovery.action === "wait" && recovery.reason === "holds_committed") {
    const held = "In-flight MCPJam requests are holding the remaining credits.";
    return resetAt === undefined
      ? `${held} Retry in a few seconds.`
      : `${held} Retry after ${formatResetAt(resetAt, 1_000)}.`;
  }
  if (recovery.action === "wait") {
    return resetAt === undefined
      ? stepSentence(recovery)
      : `Retry after the MCPJam allowance resets at ${formatResetAt(resetAt, 60_000)}.`;
  }
  return stepSentence(recovery);
}
