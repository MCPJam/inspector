// The caniuse.dev pages are public and fetch only public endpoints, so they
// boot without the app's auth, Convex and project providers.
import { StrictMode } from "react";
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

beginCaniuseCatalogAnalytics();
appRoot.render(
  <StrictMode>
    {/* Outside the boundary, which reports through these services. */}
    <ClientPageServicesProvider value={INSPECTOR_PAGE_SERVICES}>
      <ErrorBoundary name="caniuse">
        <RouterProvider router={router} />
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
])
  .then(async ([{ default: posthog }, utils, extensions, flags]) => {
    const [, serverFlags] = await Promise.all([
      extensions.preloadPosthogBundledExtensions(),
      flags.loadBootstrapFeatureFlags(),
    ]);
    const sdk = posthog.init(
      utils.getPostHogKey(),
      utils.getPostHogOptions(serverFlags),
    );
    settleCaniuseCatalogAnalytics(
      !utils.isPostHogDisabled && sdk.__loaded && !sdk.has_opted_out_capturing(),
    );
  })
  .catch((error: unknown) => {
    settleCaniuseCatalogAnalytics(false);
    reportCaught(error, { source: "caniuse_analytics_bootstrap" });
  });
