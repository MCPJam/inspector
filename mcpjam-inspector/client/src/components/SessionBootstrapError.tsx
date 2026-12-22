import { type ReactElement } from "react";
import { NetworkAccessError } from "./NetworkAccessError";
import { AccessRequired } from "./AccessRequired";
import {
  SessionTokenError,
  isAccessLinkRequired,
  isSessionTokenHostDenied,
} from "@/lib/session-token";

/**
 * The generic "couldn't establish a session" screen shown at bootstrap for a
 * GENUINE failure (transport error, 5xx, malformed response) — not the expected
 * host-denial 403, which gets `NetworkAccessError` instead.
 *
 * Self-contained inline styles for the same reason as NetworkAccessError: this
 * renders before the app/providers mount. The app CSS, Tailwind's preflight
 * included, is already loaded, so the logo is a block box and needs auto margins.
 */
const BOOTSTRAP_RELOAD_KEY = "mcpjam:bootstrap-reload-attempts";

function readReloadAttempts(): number {
  try {
    return Number(window.sessionStorage.getItem(BOOTSTRAP_RELOAD_KEY) || "0");
  } catch {
    return 0;
  }
}

function recordReloadAttempt(): void {
  try {
    window.sessionStorage.setItem(
      BOOTSTRAP_RELOAD_KEY,
      String(readReloadAttempts() + 1),
    );
  } catch {
    // sessionStorage may be unavailable in restricted contexts
  }
}

export function GenericBootstrapError() {
  const alreadyReloaded = readReloadAttempts() > 0;
  return (
    <div
      style={{
        boxSizing: "border-box",
        padding: "2rem",
        fontFamily: "system-ui",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        // Bound to the viewport and scroll internally: #root is overflow:hidden
        // and this renders before app layout, so an unbounded minHeight:100vh
        // element would grow past the clipped root and strand the Restart button
        // on short/mobile viewports. Mirrors NetworkAccessError.
        minHeight: "100vh",
        maxHeight: "100vh",
        overflowY: "auto",
        // Explicit light surface so it stays legible under a dark page theme
        // (renders before the app applies the stored theme).
        backgroundColor: "#ffffff",
        color: "#18181b",
      }}
    >
      <div style={{ margin: "auto 0", maxWidth: "420px", textAlign: "center" }}>
        <img
          src="/mcp_jam.svg"
          alt="MCPJam Logo"
          style={{
            width: "120px",
            height: "auto",
            display: "block",
            margin: "0 auto 1.5rem",
          }}
        />
        <h1 style={{ color: "#dc2626", marginBottom: "0.5rem" }}>
          MCPJam couldn't start
        </h1>
        <p style={{ color: "#52525b", fontSize: "0.9375rem", lineHeight: 1.5 }}>
          {alreadyReloaded
            ? "MCPJam still can't reach its server after reloading. Check the status page or contact support."
            : "MCPJam couldn't connect to its server. Check your connection and reload to try again."}
        </p>
        <div
          style={{
            marginTop: "1.5rem",
            display: "flex",
            gap: "0.625rem",
            justifyContent: "center",
            flexWrap: "wrap",
          }}
        >
          <button
            onClick={() => {
              recordReloadAttempt();
              location.reload();
            }}
            style={{
              padding: "0.75rem 1.5rem",
              cursor: "pointer",
              backgroundColor: "#18181b",
              color: "#fff",
              border: "none",
              borderRadius: "0.5rem",
              fontSize: "1rem",
              fontWeight: 500,
            }}
          >
            Reload MCPJam
          </button>
          {alreadyReloaded ? (
            <>
              <a
                href="https://status.mcpjam.com"
                target="_blank"
                rel="noreferrer"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  padding: "0.75rem 1.125rem",
                  backgroundColor: "var(--background)",
                  color: "var(--foreground)",
                  border: "1px solid var(--border)",
                  borderRadius: "0.5rem",
                  fontSize: "0.9375rem",
                  fontWeight: 500,
                  textDecoration: "none",
                }}
              >
                Check status
              </a>
              <a
                href="mailto:support@mcpjam.com"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  padding: "0.75rem 1.125rem",
                  backgroundColor: "var(--background)",
                  color: "var(--foreground)",
                  border: "1px solid var(--border)",
                  borderRadius: "0.5rem",
                  fontSize: "0.9375rem",
                  fontWeight: 500,
                  textDecoration: "none",
                }}
              >
                Contact support
              </a>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/**
 * Decide what the session-token bootstrap catch should do with an init failure:
 * which screen to render, and whether to report the error.
 *
 * - The Inspector asking for the access link (401 `ACCESS_LINK_REQUIRED`): show
 *   `AccessRequired`, and do NOT report.
 * - Expected host-denial 403 `HOST_NOT_ALLOWED` (a self-hosted user reaching
 *   the inspector over the network): show `NetworkAccessError`, and do NOT
 *   report — these 403s were the bulk of the Sentry noise this feature set out
 *   to remove.
 * - Anything else (transport error, 5xx, malformed response, either code under
 *   another status): show the generic
 *   screen AND report, so a real regression isn't invisible. A
 *   `SessionTokenError` reports its status and content type as `extra`, the
 *   facts Sentry's strict boundary keeps, so the event names what answered.
 *
 * Extracted from `main.tsx` (which self-executes on import and so can't be
 * unit-tested) so this branch — the actual claim of BB-118 — is covered.
 */
export function resolveBootstrapErrorScreen(error: unknown): {
  report: boolean;
  element: ReactElement;
  extra?: { httpStatus: number; contentType?: string };
} {
  if (isAccessLinkRequired(error)) {
    return {
      report: false,
      element: <AccessRequired restarted={error.restarted} />,
    };
  }
  if (isSessionTokenHostDenied(error)) {
    return { report: false, element: <NetworkAccessError /> };
  }
  return {
    report: true,
    element: <GenericBootstrapError />,
    ...(error instanceof SessionTokenError && {
      extra: {
        httpStatus: error.status,
        ...(error.contentType && { contentType: error.contentType }),
      },
    }),
  };
}
