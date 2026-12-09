import { NextResponse } from "next/server";
import { dispatchWorkflow } from "@/lib/github";

import type { DispatchRequest } from "./dispatch-client";

const ACTION_WORKFLOW: Record<DispatchRequest["action"], string | null> = {
  start: "prepare-release.yml",
  publish: "release.yml",
  none: null
};

export async function performReleaseDispatch(
  parsed: DispatchRequest,
  requestedBy: string,
  actor: { email: string } | { slack_user: string; slack_channel: string; slack_ts: string; slack_proposal_ts?: string }
) {
  const releaseWorkflow = ACTION_WORKFLOW[parsed.action];
  const runsMcp = parsed.deploy_mcp_production;
  // Skips release.yml's staging and test gates, for both actions: "start"
  // passes it on to the release it starts.
  const effectiveSkipVerify = releaseWorkflow !== null && parsed.skip_verify;
  if (!releaseWorkflow && !runsMcp) {
    return NextResponse.json(
      {
        error:
          "Nothing selected: pick a release action or enable deploy_mcp_production."
      },
      { status: 400 }
    );
  }

  // ── 3. Require the PAT to be configured ─────────────────────────────
  const writeToken = process.env.GITHUB_PAT;
  if (!writeToken) {
    return NextResponse.json(
      {
        error:
          "GITHUB_PAT not configured on the server. Set a fine-grained PAT with actions:read/write on MCPJam/inspector."
      },
      { status: 500 }
    );
  }

  // ── 4. Audit log (intent) ───────────────────────────────────────────
  // Recorded *before* dispatch so we still have an audit trail if the
  // server crashes mid-flight. A second entry after dispatch carries the
  // actual outcome — anything reasoning about what *landed* should read
  // the "outcome" event, not this one. `dispatch_id` ties the two
  // entries together; without it, concurrent dispatches from the same
  // user/action are ambiguous in the log stream.
  const dispatchId = crypto.randomUUID();
  const attemptedWorkflows = [
    releaseWorkflow,
    runsMcp ? "deploy-mcp-prod.yml" : null
  ].filter(Boolean) as string[];
  console.info(
    JSON.stringify({
      event: "soundcheck.release.dispatch.attempt",
      dispatch_id: dispatchId,
      ...actor,
      action: parsed.action,
      deploy_backend_prod: parsed.deploy_backend_prod,
      deploy_webapp: parsed.deploy_webapp,
      deploy_mcp_production: parsed.deploy_mcp_production,
      skip_verify: effectiveSkipVerify,
      workflows_attempted: attemptedWorkflows
    })
  );

  // ── 5. Dispatch ─────────────────────────────────────────────────────
  // Fire each workflow independently. If one dispatch fails and the other
  // succeeded, we report partial success so the operator knows the state
  // of the world — silently dropping the error would leave them thinking
  // both fired when only one did.
  const results: { workflow: string; ok: boolean; error?: string }[] = [];

  if (releaseWorkflow) {
    // Workflow dispatch inputs go over the wire as strings. The flags mean the
    // same thing to both workflows: prepare-release.yml passes them on to the
    // release.yml run it starts.
    const inputs: Record<string, string> = {
      deploy_backend_prod: String(parsed.deploy_backend_prod),
      deploy_webapp: String(parsed.deploy_webapp),
      skip_verify: String(effectiveSkipVerify),
      requested_by: requestedBy
    };
    try {
      await dispatchWorkflow(
        "MCPJam",
        "inspector",
        releaseWorkflow,
        "main",
        inputs,
        writeToken
      );
      results.push({ workflow: releaseWorkflow, ok: true });
    } catch (err) {
      console.error(`dispatch route: ${releaseWorkflow} dispatch failed:`, err);
      results.push({
        workflow: releaseWorkflow,
        ok: false,
        error: `Failed to dispatch ${releaseWorkflow}`
      });
    }
  }

  if (runsMcp) {
    try {
      await dispatchWorkflow(
        "MCPJam",
        "inspector",
        "deploy-mcp-prod.yml",
        "main",
        { requested_by: requestedBy },
        writeToken
      );
      results.push({ workflow: "deploy-mcp-prod.yml", ok: true });
    } catch (err) {
      console.error(
        "dispatch route: deploy-mcp-prod.yml dispatch failed:",
        err
      );
      results.push({
        workflow: "deploy-mcp-prod.yml",
        ok: false,
        error: "Failed to dispatch deploy-mcp-prod.yml"
      });
    }
  }

  const failed = results.filter((r) => !r.ok);
  const succeeded = results.filter((r) => r.ok);

  // ── 6. Audit log (outcome) ──────────────────────────────────────────
  // Use a distinct event key so log queries looking for *what actually
  // landed* don't collide with the intent entry above. Anyone reasoning
  // about ground truth reads this one — so it carries the full set of
  // inputs (not just action) to stay self-contained without having to
  // join against the attempt entry.
  console.info(
    JSON.stringify({
      event: "soundcheck.release.dispatch.outcome",
      dispatch_id: dispatchId,
      ...actor,
      action: parsed.action,
      deploy_backend_prod: parsed.deploy_backend_prod,
      deploy_webapp: parsed.deploy_webapp,
      deploy_mcp_production: parsed.deploy_mcp_production,
      skip_verify: effectiveSkipVerify,
      workflows_attempted: attemptedWorkflows,
      workflows_succeeded: succeeded.map((r) => r.workflow),
      workflows_failed: failed.map((r) => r.workflow)
    })
  );

  if (failed.length === results.length) {
    return NextResponse.json(
      {
        error:
          "All dispatches failed. Check Soundcheck server logs for details."
      },
      { status: 502 }
    );
  }

  const successLabel = succeeded.map((r) => r.workflow).join(" + ");
  const failedLabel = failed.map((r) => r.workflow).join(", ");
  const message = failed.length
    ? `${successLabel} dispatched. ${failedLabel} failed — check Soundcheck server logs.`
    : parsed.action === "start"
      ? `${successLabel} dispatched. The release starts in about two minutes.`
      : `${successLabel} dispatched. The card picks it up within about 10 seconds.`;

  return NextResponse.json({
    ok: true,
    partial: failed.length > 0,
    message
  });
}
