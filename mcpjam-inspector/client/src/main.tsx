// Must stay first; OAuth modules and SDKs retain window.fetch at load time.
import "./lib/install-telemetry-transport";
import { capturePromoIntent, watchPromoIntent } from "./lib/promo-intent";
import {
  consumeAccessLinkFromUrl,
  watchForAccessLinks,
} from "./lib/access-link";
import { captureOAuthCallbackFromUrl } from "./lib/oauth-callback-inbox";
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { appRoot } from "./app-root";
import LoadingScreen from "./components/LoadingScreen";
import CaniuseLoadingScreen from "./components/CaniuseLoadingScreen";
import {
  isCaniuseLandingHost,
  isCaniuseSitePage,
} from "./lib/vanity-landing-hosts";
import { Button } from "@mcpjam/design-system/button";
// Bundled rather than fetched from Google Fonts, which would send every
// visitor's IP address to Google before any consent.
import "@fontsource/caveat/400.css";
import "@fontsource/caveat/500.css";
import "@fontsource/caveat/600.css";
import "@fontsource/caveat/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "@fontsource/ibm-plex-mono/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/600.css";
import "./index.css";
import { buildElectronMcpCallbackUrl } from "./lib/electron-mcp-callback";
import OAuthDesktopReturnNotice from "./components/oauth/OAuthDesktopReturnNotice";
import { Loader2, Circle } from "lucide-react";
import {
  FIRST_RUN_OAUTH_OVERLAY_READY_EVENT,
  getFirstRunOAuthReturnServerName,
} from "./lib/first-run-oauth-return";

function FirstRunOAuthReturnBootScreen({ serverName }: { serverName: string }) {
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-background p-4 text-foreground">
      <div className="fixed inset-0 bg-overlay backdrop-blur-sm" aria-hidden />
      <div
        className="relative z-10 w-full max-w-[408px] rounded-xl border border-border bg-card p-6"
        role="status"
        aria-label={`Connecting to ${serverName}`}
      >
        <h1 className="text-[17px] leading-6 font-bold tracking-[-0.02em] text-card-foreground">
          Connecting to {serverName}
        </h1>
        <p className="mt-1 text-[12.5px] leading-[1.55] text-muted-foreground">
          Checking the connection before MCPJam opens the playground.
        </p>
        <ol className="mt-5 grid gap-2.5" aria-label="Connection progress">
          {["Connect server", "Negotiate MCP compatibility", "Load tools"].map(
            (label, index) => (
              <li
                key={label}
                className="rounded-md border border-border bg-muted/25 px-3 py-2.5 text-left"
              >
                <div className="flex items-center gap-3">
                  <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
                    {index === 0 ? (
                      <Loader2
                        className="size-4 animate-spin text-primary"
                        aria-hidden
                      />
                    ) : (
                      <Circle className="size-3" aria-hidden />
                    )}
                  </span>
                  <span
                    className={
                      index === 0
                        ? "text-[12px] leading-5 font-medium text-card-foreground"
                        : "text-[12px] leading-5 text-muted-foreground"
                    }
                  >
                    {label}
                  </span>
                </div>
              </li>
            ),
          )}
        </ol>
      </div>
    </div>
  );
}

consumeAccessLinkFromUrl();
capturePromoIntent();
watchPromoIntent();
watchForAccessLinks();
// After the access link, whose `#token=` it would otherwise drop wholesale
// along with any other fragment it cannot vouch for; before anything that
// reads the callback (the desktop hand-off just below) and before
// `app-bootstrap` starts Sentry and PostHog, so the one-time code never
// reaches either. See `oauth-callback-inbox.ts`.
captureOAuthCallbackFromUrl();

// Reads the answer from the inbox, so the browser tab's URL is already
// scrubbed whether or not this load hands off to the desktop app.
const electronMcpReturnUrl = buildElectronMcpCallbackUrl();
if (electronMcpReturnUrl) {
  // The browser owns no app session here. Do not initialize auth, Convex,
  // guest sessions or onboarding before handing this result to Electron.
  appRoot.render(
    <StrictMode>
      <OAuthDesktopReturnNotice returnToElectronUrl={electronMcpReturnUrl} />
    </StrictMode>,
  );
} else {
  const firstRunOAuthReturnServerName = getFirstRunOAuthReturnServerName();
  let oauthBootRoot: Root | null = null;
  let oauthBootHost: HTMLDivElement | null = null;
  let oauthBootTimeoutId: number | null = null;
  let oauthBootErrorObserver: MutationObserver | null = null;
  const dismissOAuthBootScreen = () => {
    if (oauthBootTimeoutId !== null) {
      window.clearTimeout(oauthBootTimeoutId);
      oauthBootTimeoutId = null;
    }
    window.removeEventListener(
      FIRST_RUN_OAUTH_OVERLAY_READY_EVENT,
      dismissOAuthBootScreen,
    );
    oauthBootErrorObserver?.disconnect();
    oauthBootErrorObserver = null;
    const rootToUnmount = oauthBootRoot;
    const hostToRemove = oauthBootHost;
    oauthBootRoot = null;
    oauthBootHost = null;
    // The ready event fires from the app root's layout effect. Unmounting a
    // different root in that commit triggers a React cross-root warning.
    queueMicrotask(() => {
      rootToUnmount?.unmount();
      hostToRemove?.remove();
    });
  };

  if (firstRunOAuthReturnServerName) {
    oauthBootHost = document.createElement("div");
    oauthBootHost.id = "first-run-oauth-boot-overlay";
    document.body.append(oauthBootHost);
    oauthBootRoot = createRoot(oauthBootHost);
    oauthBootRoot.render(
      <FirstRunOAuthReturnBootScreen
        serverName={firstRunOAuthReturnServerName}
      />,
    );
    window.addEventListener(
      FIRST_RUN_OAUTH_OVERLAY_READY_EVENT,
      dismissOAuthBootScreen,
      { once: true },
    );
    const appHost = document.getElementById("root");
    if (appHost) {
      oauthBootErrorObserver = new MutationObserver(() => {
        // An auth/bootstrap error must not sit behind the callback card.
        if (appHost.querySelector('[role="alert"]')) dismissOAuthBootScreen();
      });
      oauthBootErrorObserver.observe(appHost, { childList: true, subtree: true });
    }
    // If auth or project setup fails before the onboarding overlay mounts,
    // expose the app's recovery UI instead of covering it indefinitely.
    oauthBootTimeoutId = window.setTimeout(dismissOAuthBootScreen, 20_000);
  }

  // Keep the callback card in its own root while the real app hydrates below
  // it. The onboarding overlay dismisses that card only after its equivalent
  // connection surface is mounted, avoiding a modal -> loader -> modal flash.
  appRoot.render(
    isCaniuseLandingHost(window.location.hostname) ? (
      <CaniuseLoadingScreen />
    ) : (
      <LoadingScreen />
    ),
  );
  const bootstrap = isCaniuseSitePage(
    window.location.hostname,
    window.location.pathname,
  )
    ? import("./caniuse-bootstrap")
    : import("./app-bootstrap");
  void bootstrap.catch((error: unknown) => {
    console.error("MCPJam app bootstrap failed", error);
    dismissOAuthBootScreen();
    appRoot.render(
      <div
        role="alert"
        className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background p-4 text-foreground"
      >
        <p>MCPJam couldn't load. Check your connection and try again.</p>
        <Button onClick={() => window.location.reload()}>Reload MCPJam</Button>
      </div>,
    );
    // Reporting must not prevent recovery if the network also blocks this chunk.
    void import("./lib/error-reporting")
      .then(({ reportCaught }) =>
        reportCaught(error, { source: "app_bootstrap" }),
      )
      .catch(() => {});
  });
}
