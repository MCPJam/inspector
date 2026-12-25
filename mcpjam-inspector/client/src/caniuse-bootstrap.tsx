// The caniuse.dev pages are public and fetch only public endpoints, so they
// boot without the app's auth, Convex and project providers.
import { StrictMode, useSyncExternalStore, type ReactNode } from "react";
import { createBrowserRouter, useParams, useRouteError } from "react-router";
// The DOM provider, so `setSearchParams(..., { flushSync })` commits inside
// the input event and controlled search inputs keep their caret.
import { RouterProvider } from "react-router/dom";
import { appRoot } from "./app-root";
import {
  beginCaniuseCatalogAnalytics,
  settleCaniuseCatalogAnalytics,
} from "./lib/host-compat/caniuse-analytics";
import { ClientPageServicesProvider } from "./components/client-workspace/client-page-services";
import { INSPECTOR_PAGE_SERVICES } from "./lib/inspector-page-services";
import { initSentry } from "./lib/sentry";
import { reportCaught } from "./lib/error-reporting";
import { ErrorBoundary } from "./components/ui/error-boundary";
import { CaniuseComparePage } from "./components/hosts/comparison/CaniuseComparePage";
import { CaniuseCapabilityPage } from "./components/hosts/comparison/CaniuseCapabilityPage";
import CaniuseLoadingScreen from "./components/CaniuseLoadingScreen";

initSentry();

function CapabilityRoute() {
  const { capabilitySlug } = useParams();
  return <CaniuseCapabilityPage capabilitySlug={capabilitySlug} />;
}

// The data router catches render errors itself; hand them to the
// ErrorBoundary below so it reports them and shows its fallback.
function RethrowRouteError(): never {
  throw useRouteError();
}

const router = createBrowserRouter([
  {
    errorElement: <RethrowRouteError />,
    children: [
      { path: "/", element: <CaniuseComparePage /> },
      { path: "/capabilities/:capabilitySlug?", element: <CapabilityRoute /> },
      {
        // Any other page belongs to the full app, which a full page load boots.
        path: "*",
        loader: ({ request }) => {
          window.location.assign(request.url);
          return new Promise<never>(() => {});
        },
        element: <CaniuseLoadingScreen />,
      },
    ],
  },
]);

// The consent banner and footer arrive with analytics, after first paint.
let consentControls: ReactNode = null;
const consentListeners = new Set<() => void>();

function showConsentControls(controls: ReactNode): void {
  consentControls = controls;
  for (const listener of consentListeners) listener();
}

function subscribeConsentControls(listener: () => void): () => void {
  consentListeners.add(listener);
  return () => consentListeners.delete(listener);
}

// The same layout the app gives these pages full-bleed: the page scrolls
// above, and the "Privacy choices" footer sits below it.
function CaniuseShell() {
  const controls = useSyncExternalStore(
    subscribeConsentControls,
    () => consentControls,
  );
  return (
    <div className="flex h-full min-w-0 max-w-full flex-col overflow-hidden bg-background">
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
        <RouterProvider router={router} />
      </div>
      {controls}
    </div>
  );
}

beginCaniuseCatalogAnalytics();
appRoot.render(
  <StrictMode>
    {/* Outside the boundary, which reports through these services. */}
    <ClientPageServicesProvider value={INSPECTOR_PAGE_SERVICES}>
      <ErrorBoundary name="caniuse">
        <CaniuseShell />
      </ErrorBoundary>
    </ClientPageServicesProvider>
  </StrictMode>,
);

// Analytics starts after the page renders so it never delays first paint.
void Promise.all([
  import("posthog-js"),
  import("./lib/PosthogUtils"),
  import("./lib/posthog-bundled-extensions"),
  import("./lib/server-feature-flags"),
  import("./lib/analytics-consent"),
  import("./components/legal/StandaloneAnalyticsConsent"),
])
  .then(
    async ([
      { default: posthog },
      utils,
      extensions,
      flags,
      consent,
      { StandaloneAnalyticsConsent },
    ]) => {
      const [, serverFlags] = await Promise.all([
        extensions.preloadPosthogBundledExtensions(),
        flags.loadBootstrapFeatureFlags(),
      ]);
      // Before init, as in app-bootstrap.tsx: posthog-js must not read back
      // a stale grant or tab id while this visitor has not answered.
      if (!utils.isPostHogDisabled) {
        consent.prepareAnalyticsConsentStorage(utils.getPostHogKey());
      }
      const sdk = posthog.init(
        utils.getPostHogKey(),
        utils.getPostHogOptions(serverFlags),
      );
      settleCaniuseCatalogAnalytics(
        !utils.isPostHogDisabled &&
          sdk.__loaded &&
          !sdk.has_opted_out_capturing(),
      );
      showConsentControls(<StandaloneAnalyticsConsent client={posthog} />);
    },
  )
  .catch((error: unknown) => {
    settleCaniuseCatalogAnalytics(false);
    reportCaught(error, { source: "caniuse_analytics_bootstrap" });
  });
