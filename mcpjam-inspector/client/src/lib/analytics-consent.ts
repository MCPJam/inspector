import { useSyncExternalStore } from "react";
import { ANALYTICS_CONSENT_COOKIE } from "../../../shared/analytics-consent-cookie";
import { POSTHOG_TAB_STORAGE_KEY } from "./posthog-tab-storage";

declare global {
  interface Window {
    __MCPJAM_ANALYTICS_CONSENT_REQUIRED__?: boolean;
  }
}

export type AnalyticsConsent = "granted" | "denied";

/** The parts of a posthog-js instance a consent choice drives. */
export interface AnalyticsConsentClient {
  opt_in_capturing: (options?: { captureEventName?: false }) => void;
  opt_out_capturing: () => void;
  is_capturing: () => boolean;
  clear_opt_in_out_capturing: () => void;
  set_config: (config: {
    disable_conversations: boolean;
    opt_out_capturing_by_default: boolean;
    opt_out_persistence_by_default: boolean;
  }) => void;
  sessionRecording?: { startIfEnabledOrStop: () => void };
  conversations?: { reset: () => void };
}

const STORAGE_KEY = "mcpjam-analytics-consent";
const listeners = new Set<() => void>();
// A choice the browser refused to store. It wins over storage, so it holds on
// this page instead of the stale stored one.
let pageChoice: AnalyticsConsent | null = null;
// The PostHog instance a choice made in another tab is applied to.
let followedClient: AnalyticsConsentClient | null = null;
// When optional analytics last became allowed on this page, and whether they
// were allowed after the last change. 0 means from the start of the page.
let consentedSince = 0;
let consentedAfterLastChange: boolean | null = null;

/**
 * Whether this visitor must opt in before optional analytics and session
 * replay run. The server decides from the visitor's country
 * (server/utils/analytics-consent.ts); a document it did not write into, such
 * as the Vite dev server's, counts as an unknown location and needs consent.
 */
export function isAnalyticsConsentRequired(): boolean {
  return (
    typeof window === "undefined" ||
    window.__MCPJAM_ANALYTICS_CONSENT_REQUIRED__ !== false
  );
}

export function getAnalyticsConsent(): AnalyticsConsent | null {
  if (pageChoice !== null) return pageChoice;
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return stored === "granted" || stored === "denied" ? stored : null;
  } catch (error) {
    // Blocked storage reads as "no choice yet": the banner asks again and
    // analytics stay off, which is the safe side.
    console.debug("[analytics-consent] could not read the stored choice", error);
    return null;
  }
}

/**
 * Whether optional analytics may run for this visitor right now. A stored
 * refusal holds even where the server would not ask, so a visitor who declined
 * is not tracked after their location changes.
 */
export function hasAnalyticsConsent(): boolean {
  const consent = getAnalyticsConsent();
  if (consent !== null) return consent === "granted";
  return !isAnalyticsConsentRequired();
}

function mustStillAnswer(): boolean {
  return isAnalyticsConsentRequired() && getAnalyticsConsent() === null;
}

export function setAnalyticsConsent(
  client: AnalyticsConsentClient,
  consent: AnalyticsConsent,
): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, consent);
    pageChoice = null;
    mirrorChoiceToServer(consent, true);
  } catch (error) {
    // The choice still applies to this page; it is asked again next visit.
    pageChoice = consent;
    console.debug("[analytics-consent] could not store the choice", error);
    // Storage that refuses writes may still allow removal. Dropping the earlier
    // grant keeps it from deciding the next visit. The cookie reaches every
    // tab's requests, so a grant held by this page alone stays out of it.
    if (consent === "denied") {
      forgetStoredChoice();
      mirrorChoiceToServer(consent, false);
    }
  }
  applyToClient(client, consent);
  notify();
}

/**
 * The server sends its own events for some actions (`captureServerEvent`) and
 * reads the choice from this cookie (server/utils/analytics-consent.ts).
 * Without a choice it is removed, and the server applies the location's
 * default as this page does. A refusal the browser would not store lasts only
 * for this browser session.
 */
function mirrorChoiceToServer(
  consent: AnalyticsConsent | null,
  persist: boolean,
): void {
  if (typeof document === "undefined") return;
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  const lifetime =
    consent === null ? "; Max-Age=0" : persist ? "; Max-Age=31536000" : "";
  try {
    document.cookie = `${ANALYTICS_CONSENT_COOKIE}=${consent ?? ""}; Path=/; SameSite=Lax${lifetime}${secure}`;
  } catch (error) {
    console.debug("[analytics-consent] could not share the choice with the server", error);
  }
}

function forgetStoredChoice(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch (error) {
    console.debug("[analytics-consent] could not remove the stored choice", error);
  }
}

function applyToClient(
  client: AnalyticsConsentClient,
  consent: AnalyticsConsent | null,
): void {
  // Without a choice, this location's default decides.
  const refused =
    consent === null ? isAnalyticsConsentRequired() : consent !== "granted";
  if (consent === "denied") client.opt_out_capturing();
  else if (consent === "granted") {
    client.opt_in_capturing({ captureEventName: false });
  }
  // posthog-js read these getters once at init. A remote config that lands
  // later would reload Conversations, and `reset()` deletes the stored choice
  // and falls back to the opt-out defaults, unless the live config carries
  // the current choice. Persistence off also removes what PostHog stored.
  client.set_config({
    disable_conversations: refused,
    opt_out_capturing_by_default: refused,
    opt_out_persistence_by_default: refused,
  });
  // posthog-js keeps the choice it stored for an earlier document, and one it
  // could not store leaves it reading the earlier one. Removing that leaves
  // the default set above in charge.
  if (consent === null || client.is_capturing() === refused) {
    client.clear_opt_in_out_capturing();
  }
  if (!refused) {
    // posthog-js pauses batched delivery while capture is off and resumes it
    // only from `opt_in_capturing` while capturing. Capture that resumes
    // through the default above, or through a grant it could not store, needs
    // this call to send what it queues.
    client.opt_in_capturing({ captureEventName: false });
    // That stores a grant; a location's default is not the visitor's choice.
    if (consent === null) client.clear_opt_in_out_capturing();
    return;
  }
  forgetTabWindowId();
  // Outside cookieless mode, opting out leaves a running recorder and a
  // loaded Conversations widget in place. Re-checking stops the recorder
  // now that capture is off; reset removes the widget and its stored session.
  client.sessionRecording?.startIfEnabledOrStop();
  client.conversations?.reset();
}

// posthog-js keeps this tab's window id in sessionStorage after persistence
// is turned off, and reads it back on the next load.
function forgetTabWindowId(): void {
  try {
    window.sessionStorage.removeItem(`${POSTHOG_TAB_STORAGE_KEY}_window_id`);
  } catch (error) {
    console.debug("[analytics-consent] could not remove the tab window id", error);
  }
}

function notify(): void {
  const consented = hasAnalyticsConsent();
  if (consented && consentedAfterLastChange !== true) consentedSince = Date.now();
  consentedAfterLastChange = consented;
  for (const listener of listeners) listener();
}

/**
 * Whether something observed at `timestamp` (ms) happened before optional
 * analytics were last allowed on this page. posthog-js reports a dead click
 * seconds after the click, so one clicked before Allow, or before a
 * withdrawal and a new grant, would otherwise go out under the later grant.
 */
export function predatesAnalyticsConsent(timestamp: number): boolean {
  return timestamp < consentedSince;
}

/**
 * Call before posthog-js initializes. A grant posthog-js stored for an
 * earlier document turns its persistence on before `loaded` runs, and it
 * reads back this tab's window id from an earlier visit, while this visitor
 * has not yet allowed analytics. Where the visitor need not opt in, an opt-out
 * stored by posthog-js alone is left in force.
 */
export function prepareAnalyticsConsentStorage(token: string): void {
  if (mustStillAnswer()) {
    try {
      window.localStorage.removeItem(`__ph_opt_in_out_${token}`);
    } catch (error) {
      console.debug("[analytics-consent] could not remove the SDK's stored choice", error);
    }
    forgetSdkConsentCookie(`__ph_opt_in_out_${token}`);
  }
  if (!hasAnalyticsConsent()) forgetTabWindowId();
}

// Older posthog-js builds kept the choice in a cookie, which initialization
// moves into localStorage. It sits on this host or, with cross-subdomain
// cookies, on a parent domain; browsers ignore a public-suffix domain.
function forgetSdkConsentCookie(name: string): void {
  const labels = window.location.hostname.split(".");
  const domains = [""];
  for (let i = 0; i < labels.length - 1; i += 1) {
    domains.push(`; Domain=.${labels.slice(i).join(".")}`);
  }
  try {
    for (const domain of domains) {
      document.cookie = `${name}=; Path=/; Max-Age=0${domain}`;
    }
  } catch (error) {
    console.debug("[analytics-consent] could not remove the SDK's consent cookie", error);
  }
}

/**
 * posthog-js `reset()` returns consent to its default, which may be opted out
 * from a refusal made earlier. Restore a grant the visitor made, wherever
 * they are now.
 */
export function reapplyAnalyticsConsent(client: AnalyticsConsentClient): void {
  if (getAnalyticsConsent() === "granted") {
    client.opt_in_capturing({ captureEventName: false });
  }
}

/**
 * Applies a choice made in another open tab to `client` here too, so a
 * withdrawal there also stops this tab's recorder and replay. Call it once
 * posthog-js has loaded.
 */
export function followAnalyticsConsentAcrossTabs(
  client: AnalyticsConsentClient,
): void {
  followedClient = client;
  // A choice posthog-js stored for an earlier document, possibly in another
  // region, must not stand in for the answer this visitor still owes.
  if (mustStillAnswer()) client.clear_opt_in_out_capturing();
}

// Some test and embedded hosts stand in a `window` without events.
if (
  typeof window !== "undefined" &&
  typeof window.addEventListener === "function"
) {
  // A choice stored before the server read it, or storage cleared since,
  // reaches the server's events from this page load on.
  mirrorChoiceToServer(getAnalyticsConsent(), true);
  window.addEventListener("storage", (event) => {
    // `key` is null when another tab cleared all of storage.
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    pageChoice = null;
    mirrorChoiceToServer(getAnalyticsConsent(), true);
    // A cleared store applies this location's default without storing it as
    // a choice: off where the visitor must opt in, on where they need not.
    if (followedClient) applyToClient(followedClient, getAnalyticsConsent());
    notify();
  });
}

/** Calls `listener` after every choice, made in this tab or another. */
export function subscribeAnalyticsConsent(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAnalyticsConsent(): AnalyticsConsent | null {
  return useSyncExternalStore(
    subscribeAnalyticsConsent,
    getAnalyticsConsent,
    () => null,
  );
}
