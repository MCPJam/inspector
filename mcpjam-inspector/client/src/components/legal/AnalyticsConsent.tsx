import { useId, useSyncExternalStore } from "react";
import { usePostHog } from "posthog-js/react";
import { Button } from "@mcpjam/design-system/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@mcpjam/design-system/popover";
import { Switch } from "@mcpjam/design-system/switch";
import { isPostHogDisabled } from "@/lib/PosthogUtils";
import {
  isAnalyticsConsentRequired,
  setAnalyticsConsent,
  useAnalyticsConsent,
} from "@/lib/analytics-consent";
import { PRIVACY_POLICY_URL } from "@/lib/legal-links";

function consentApplies(): boolean {
  return !isPostHogDisabled && isAnalyticsConsentRequired();
}

// The app renders the banner outside the page tree, so this count tells it
// whether the page offers the "Privacy choices" footer instead of Settings.
let mountedFooters = 0;
const footerListeners = new Set<() => void>();

function subscribeFooters(listener: () => void): () => void {
  footerListeners.add(listener);
  return () => footerListeners.delete(listener);
}

// A footer subscribes for as long as it is mounted; that is the count.
function trackFooter(): () => void {
  mountedFooters += 1;
  for (const listener of footerListeners) listener();
  return () => {
    mountedFooters -= 1;
    for (const listener of footerListeners) listener();
  };
}

/** Asks a visitor who must opt in whether optional analytics may run. */
export function AnalyticsConsentBanner() {
  const posthog = usePostHog();
  const consent = useAnalyticsConsent();
  const hasFooter = useSyncExternalStore(
    subscribeFooters,
    () => mountedFooters > 0,
  );
  if (!posthog || !consentApplies() || consent !== null) return null;

  // Both buttons share one style: declining must be as easy as allowing.
  return (
    <section
      aria-label="Analytics consent"
      className="fixed inset-x-4 bottom-4 z-50 max-w-md space-y-3 rounded-lg border border-border bg-popover p-4 text-sm text-popover-foreground shadow-md sm:right-auto"
    >
      <p>
        Can MCPJam use analytics and session replay to see how the app is
        used? They stay off unless you allow them. You can change this later
        {hasFooter
          ? " from Privacy choices at the bottom of the page."
          : " in Settings, under About."}{" "}
        <a
          href={PRIVACY_POLICY_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-4"
        >
          Privacy Policy
        </a>
      </p>
      <div className="flex justify-end gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => setAnalyticsConsent(posthog, "denied")}
        >
          Decline
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setAnalyticsConsent(posthog, "granted")}
        >
          Allow
        </Button>
      </div>
    </section>
  );
}

/**
 * Lets a visitor who had to opt in change their answer, including one whose
 * stored answer still holds after their location stopped requiring it.
 */
export function AnalyticsConsentSetting() {
  const posthog = usePostHog();
  const consent = useAnalyticsConsent();
  const id = useId();
  if (!posthog || isPostHogDisabled) return null;
  if (!isAnalyticsConsentRequired() && consent === null) return null;

  return (
    <div className="flex items-center justify-between gap-4 py-4 text-sm">
      <label htmlFor={id} className="space-y-1">
        <span className="block font-medium text-accent-foreground">
          Analytics and session replay
        </span>
        <span className="block text-muted-foreground">
          Helps us see how MCPJam is used. Off unless you allow it.
        </span>
      </label>
      <Switch
        id={id}
        checked={consent === "granted"}
        onCheckedChange={(checked) =>
          setAnalyticsConsent(posthog, checked ? "granted" : "denied")
        }
      />
    </div>
  );
}

/**
 * Pages outside the app shell have no Settings: the public ones (caniuse.dev,
 * score.mcpjam.com), whose app links lead to another origin with its own
 * stored answer, and tester links. They offer the choice on the page itself.
 */
export function AnalyticsConsentFooter() {
  const posthog = usePostHog();
  const consent = useAnalyticsConsent();
  // Counted before the visitor answers, while the banner still shows.
  useSyncExternalStore(trackFooter, () => true);
  if (!posthog || isPostHogDisabled || consent === null) return null;

  return (
    <footer className="flex shrink-0 justify-end border-t border-border px-4 py-1">
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" className="text-xs">
            Privacy choices
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 py-0">
          <AnalyticsConsentSetting />
        </PopoverContent>
      </Popover>
    </footer>
  );
}
