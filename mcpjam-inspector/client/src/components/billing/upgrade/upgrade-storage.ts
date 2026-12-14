import type { BillingInterval } from "@/hooks/useOrganizationBilling";
import type { UpgradeTier } from "./upgrade-params";

// Stripe keeps a Checkout Session open for 24 hours; reuse it well before then.
const SESSION_MAX_AGE_MS = 30 * 60 * 1000;
const TICKET_MAX_AGE_MS = 60 * 60 * 1000;
// Per user: sessionStorage is per tab, and another account can sign in to it.
const ticketKey = (userId: string) => `mcpjam:upgrade-return:${userId}`;

type Stored<T> = T & { savedAt: number };

function read<T>(key: string, maxAgeMs: number): T | null {
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as Stored<T>;
    if (Date.now() - value.savedAt > maxAgeMs) {
      remove(key);
      return null;
    }
    return value;
  } catch {
    return null;
  }
}

/** False when storage is full or blocked; checkout then runs without reuse. */
function write(key: string, value: object): boolean {
  try {
    window.sessionStorage.setItem(
      key,
      JSON.stringify({ ...value, savedAt: Date.now() }),
    );
    return true;
  } catch {
    return false;
  }
}

function remove(key: string): boolean {
  try {
    window.sessionStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export type CheckoutSessionKey = {
  organizationId: string;
  tier: UpgradeTier;
  interval: BillingInterval;
  /** Stripe sends the buyer here after paying, so it is part of the match. */
  returnUrl: string;
};
export type StoredCheckoutSession = {
  clientSecret: string;
  publishableKey: string;
};

const sessionKey = (key: CheckoutSessionKey) =>
  `mcpjam:upgrade-checkout:${key.organizationId}:${key.tier}:${key.interval}`;

/** An open Checkout Session for this org, plan and interval, if one is fresh. */
export function readCheckoutSession(key: CheckoutSessionKey) {
  const stored = read<StoredCheckoutSession & { returnUrl?: string }>(
    sessionKey(key),
    SESSION_MAX_AGE_MS,
  );
  return stored?.returnUrl === key.returnUrl ? stored : null;
}

export function saveCheckoutSession(
  key: CheckoutSessionKey,
  session: StoredCheckoutSession,
) {
  write(sessionKey(key), { ...session, returnUrl: key.returnUrl });
}

export function clearCheckoutSession(key: CheckoutSessionKey) {
  remove(sessionKey(key));
}

export type UpgradeOrgState = "free" | "trial" | "paid";

export type UpgradeReturnTicket = {
  userId: string;
  organizationId: string;
  tier: UpgradeTier;
  fromPlan: string;
  fromInterval: BillingInterval | null;
  /** Where the org started, since a return from Stripe reloads the page. */
  fromState: UpgradeOrgState;
  paid?: { total: string; tax: string | null; taxMinor: number | null };
  /** Stripe's preview charged tax; set when Stripe's portal takes the payment. */
  taxed?: boolean;
  // A bank redirect may return after the 30-minute reuse entry expires.
  session?: StoredCheckoutSession;
};

/** Written just before payment so `done=1` alone can't claim a purchase. */
export function saveUpgradeReturnTicket(ticket: UpgradeReturnTicket) {
  write(ticketKey(ticket.userId), ticket);
}

export function readUpgradeReturnTicket(userId: string) {
  return read<UpgradeReturnTicket>(ticketKey(userId), TICKET_MAX_AGE_MS);
}

export function clearUpgradeReturnTicket(userId: string) {
  remove(ticketKey(userId));
}
