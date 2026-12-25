import type { PostHog } from "posthog-js";
import { PostHogProvider } from "posthog-js/react";
import { AnalyticsConsentBanner, AnalyticsConsentFooter } from "./AnalyticsConsent";

/**
 * The consent banner and the "Privacy choices" footer for a page that boots
 * posthog-js itself instead of under the app's PostHogProvider, such as the
 * caniuse.dev pages (caniuse-bootstrap.tsx).
 */
export function StandaloneAnalyticsConsent({ client }: { client: PostHog }) {
  return (
    <PostHogProvider client={client}>
      <AnalyticsConsentBanner />
      <AnalyticsConsentFooter />
    </PostHogProvider>
  );
}
