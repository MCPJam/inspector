/**
 * POST /api/release/dispatch
 *
 * Single dispatch route for every production deploy Soundcheck triggers:
 *
 *   - action "start": prepare-release.yml, which versions the pending
 *     changesets, pushes the version commit to main and starts release.yml.
 *   - action "publish": release.yml directly. The retry path, for versions
 *     already on main whose run failed or never started.
 *   - deploy-mcp-prod.yml when deploy_mcp_production === true, alongside
 *     either or on its own (action "none").
 *
 * Re-checks WorkOS sign-in + lockdown server-side (defense in depth — the
 * middleware already blocks unauthenticated calls) before exposing the
 * write-scoped PAT.
 *
 * Write auth:
 *   - Reads `GITHUB_PAT` (same fine-grained token used for reads).
 *   - Scoped to `MCPJam/inspector` with `actions:read/write`. The same
 *     token covers every workflow — no separate MCP token needed.
 *
 * Audit:
 *   - Logs the signed-in email + dispatched inputs + which workflows fired
 *     to stdout. Railway retains these; WorkOS retains the sign-in side.
 *
 * Reviewer gate for MCP production:
 *   - Lives on the `mcp-production` GitHub Environment. If configured,
 *     GitHub holds the dispatched run pending approval; this route still
 *     returns ok: true because *dispatch* succeeded.
 */

import { NextResponse } from "next/server";
import { withAuth } from "@workos-inc/authkit-nextjs";
import { isAllowedEmployeeEmail } from "@/lib/lockdown";
import { performReleaseDispatch } from "@/lib/perform-release-dispatch";
import type { DispatchRequest } from "@/lib/dispatch-client";

export const dynamic = "force-dynamic";

/**
 * Same-origin sentinel. A plain HTML form (the classic CSRF vector)
 * can't set custom request headers, and a cross-origin `fetch` with a
 * custom header triggers a CORS preflight against this origin — which
 * this route doesn't respond to, so the browser blocks the request.
 * WorkOS AuthKit cookies with SameSite=None would otherwise attach to
 * cross-site POSTs, so `withAuth` alone isn't sufficient.
 */
const EXPECTED_DISPATCH_HEADER = "x-soundcheck-action";
const EXPECTED_DISPATCH_VALUE = "release-dispatch";

function isAction(value: unknown): value is DispatchRequest["action"] {
  return value === "start" || value === "publish" || value === "none";
}

function parseBody(raw: unknown): DispatchRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const body = raw as Record<string, unknown>;
  if (!isAction(body.action)) return null;
  if (typeof body.deploy_backend_prod !== "boolean") return null;
  if (typeof body.deploy_webapp !== "boolean") return null;
  if (typeof body.deploy_mcp_production !== "boolean") return null;
  if (
    body.skip_verify !== undefined &&
    typeof body.skip_verify !== "boolean"
  ) {
    return null;
  }
  return {
    action: body.action,
    deploy_backend_prod: body.deploy_backend_prod,
    deploy_webapp: body.deploy_webapp,
    deploy_mcp_production: body.deploy_mcp_production,
    skip_verify: body.skip_verify ?? false
  };
}

export async function POST(request: Request) {
  // ── 0. Same-origin guard (cheap defense-in-depth) ───────────────────
  if (
    request.headers.get(EXPECTED_DISPATCH_HEADER) !== EXPECTED_DISPATCH_VALUE
  ) {
    return NextResponse.json(
      { error: "Invalid dispatch request" },
      { status: 403 }
    );
  }

  // ── 1. Enforce employee-only — unconditionally ──────────────────────
  // Unlike the read tiles (which follow the MCPJAM_NONPROD_LOCKDOWN flag),
  // this route hands out the write-scoped PAT and dispatches production.
  // A forgotten/flipped lockdown env var must NOT open it up to every
  // WorkOS tenant user. The employee-email gate is required regardless of
  // lockdown mode.
  const { user } = await withAuth({ ensureSignedIn: true });
  let allowed = false;
  try {
    allowed = isAllowedEmployeeEmail(user.email);
  } catch (err) {
    console.error("dispatch route: lockdown misconfigured:", err);
    return NextResponse.json(
      { error: "Server lockdown env not configured" },
      { status: 500 }
    );
  }
  if (!allowed) {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }

  // ── 2. Parse + validate body ────────────────────────────────────────
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = parseBody(raw);
  if (!parsed) {
    return NextResponse.json(
      {
        error:
          "Expected { action, deploy_backend_prod, deploy_webapp, deploy_mcp_production } with optional boolean skip_verify"
      },
      { status: 400 }
    );
  }

  const firstName = user.firstName?.trim();
  return performReleaseDispatch(
    parsed,
    firstName ? `${firstName} via Soundcheck` : "Soundcheck",
    { email: user.email }
  );
}
