/** Match Start release's npm check. Release handles Python parity holds independently. */
export function dailyReleaseDecision({ activeRun, unpublished, releases }) {
  if (activeRun) return { dispatch: false, reason: `Release work is already running: ${activeRun}` };
  if (unpublished.length > 0) {
    const missing = unpublished.map(({ name, newVersion }) => name + "@" + newVersion).join(", ");
    return { dispatch: false, blocked: true, reason: "Finish the existing release first. Missing from npm: " + missing };
  }
  const pending = releases.filter(({ type }) => type !== "none");
  if (pending.length === 0) return { dispatch: false, reason: "No pending changesets; nothing to release." };
  if (!pending.some(({ name }) => name === "@mcpjam/inspector")) {
    return { dispatch: false, reason: "Pending changesets do not release Inspector. A full production release needs an Inspector changeset." };
  }
  return { dispatch: true, reason: "An Inspector release is ready to start." };
}

/** Runs come from an unfiltered listing: status filters use a search index that can lag minutes behind. */
export function activeRunUrl(runs) {
  return runs.find(({ status }) => status !== "completed")?.html_url ?? null;
}

/** Use only the current push. A green parent can hide a failed continue-on-error smoke job. */
export async function checkMain(github, repo) {
  const { data: main } = await github.rest.repos.getBranch({ ...repo, branch: "main" });
  const sha = main.commit.sha;
  const list = async (workflow_id) => {
    const { data } = await github.rest.actions.listWorkflowRuns({
      ...repo, workflow_id, branch: "main", event: "push", per_page: 20,
    });
    return data.workflow_runs.find((run) => run.head_sha === sha);
  };
  const [tests, staging] = await Promise.all([list("main-tests.yml"), list("deploy-staging.yml")]);
  const holds = [];
  for (const [name, run] of [["Main Tests", tests], ["Deploy Staging", staging]]) {
    if (run?.status !== "completed" || run.conclusion !== "success") {
      holds.push(name + " " + (run?.conclusion || run?.status || "missing") + (run ? " " + run.html_url : ""));
    }
  }
  if (staging?.conclusion === "success") {
    const jobs = await github.paginate(github.rest.actions.listJobsForWorkflowRun, {
      ...repo, run_id: staging.id, filter: "latest", per_page: 100,
    });
    for (const name of ["deploy", "smoke / smoke", "smoke / e2e"]) {
      const job = jobs.find((item) => item.name === name);
      if (job?.conclusion !== "success") {
        holds.push(name + " " + (job?.conclusion || job?.status || "missing") + " " + staging.html_url);
      }
    }
  }
  return { sha, holds };
}

export async function releaseInFlight(github, repo, since) {
  for (const workflow_id of ["prepare-release.yml", "release.yml"]) {
    const { data } = await github.rest.actions.listWorkflowRuns({ ...repo, workflow_id, per_page: 100 });
    const runs = data.workflow_runs;
    // A person may have taken over while we waited for a fix. Do not start a second release.
    const url = activeRunUrl(runs) ?? runs.find((run) => {
      // A rerun keeps created_at. Metadata edits can move updated_at months later.
      const attemptStart = run.run_started_at ?? run.updated_at;
      return since && (run.created_at >= since || attemptStart >= since);
    })?.html_url;
    if (url) return url;
  }
  return null;
}

const daily = ".github/workflows/daily-release.yml";

function trustedCompletion(context) {
  const run = context.payload?.workflow_run;
  return context.eventName === "workflow_run" && run?.event === "push" &&
    run.head_repository?.full_name === "MCPJam/inspector" && run.head_branch === "main" &&
    [".github/workflows/main-tests.yml", ".github/workflows/deploy-staging.yml"].includes(run.path) &&
    ["success", "failure"].includes(run.conclusion);
}

// Only the latest actual schedule can leave work pending. Never download or
// execute an artifact. Its presence on that run is the single-use claim.
async function pendingRequest(github, context) {
  const { data } = await github.rest.actions.listWorkflowRuns({
    ...context.repo, workflow_id: "daily-release.yml", event: "schedule", branch: "main", per_page: 1,
  });
  const run = data.workflow_runs[0];
  if (!run || run.path !== daily || run.event !== "schedule" || run.head_branch !== "main" ||
      run.run_attempt !== 1 || !run.created_at) return null;
  if (context.eventName === "schedule") {
    if (run.id !== context.runId) throw new Error("The scheduled release was superseded.");
  } else {
    // A plan or notification can fail after the schedule records its request.
    // The marker must still exist and every check will run again before dispatch.
    if (!trustedCompletion(context) || run.status !== "completed" ||
        !["success", "failure"].includes(run.conclusion)) return null;
  }
  const { data: artifacts } = await github.rest.actions.listWorkflowRunArtifacts({
    ...context.repo, run_id: run.id, name: "pending-daily-release",
  });
  const marker = artifacts.artifacts.find(a => a.name === "pending-daily-release" && a.expired === false);
  return marker ? { ...run, markerId: marker.id } : null;
}

export async function checkDaily({ github, context, attempt, checkoutSha }) {
  const manual = context.eventName === "workflow_dispatch" || attempt !== 1;
  let request;
  if (!manual && context.eventName === "schedule") {
    const { data } = await github.rest.actions.getWorkflowRun({ ...context.repo, run_id: context.runId });
    request = data;
  } else if (!manual) {
    request = await pendingRequest(github, context);
  }
  if (!manual && !request) return {};
  const other = await releaseInFlight(github, context.repo, request?.created_at);
  if (other) {
    const reason = "Following existing release " + other;
    return request?.markerId && context.payload.workflow_run.conclusion === "success"
      ? { reason, requestId: request.id, retire: true } : { reason };
  }
  const { sha, holds } = await checkMain(github, context.repo);
  if (!manual && context.eventName === "workflow_run" && context.payload.workflow_run.head_sha !== sha) return {};
  const result = { requestId: request?.id };
  // Install dependencies only from a trusted main checkout that passed both workflows.
  if (checkoutSha !== sha) {
    if (manual) throw new Error("Main moved during the readiness check.");
    return { ...result, reason: "Waiting for green main after a new push." };
  }
  if (holds.length) {
    const reason = "Waiting for green main · " + sha.slice(0, 9) + " · " + holds.join(" · ");
    if (manual) throw new Error(reason);
    // A successful staging workflow can still have a failed browser smoke job.
    const notify = holds.some(hold => /failure|cancelled|timed_out|skipped/.test(hold));
    return { ...result, reason, notify };
  }
  if (!manual && context.eventName === "workflow_run" &&
      context.payload.workflow_run.conclusion !== "success") return {};
  return { ...result, sha };
}

export async function startDaily({ github, context, attempt, requestId, sha, ready }) {
  if (attempt !== 1 || context.ref !== "refs/heads/main" ||
      context.repo.owner !== "MCPJam" || context.repo.repo !== "inspector" ||
      !(context.eventName === "schedule" ||
        (trustedCompletion(context) && context.payload.workflow_run.conclusion === "success"))) {
    throw new Error("Only a scheduled request on Inspector main may start a release.");
  }
  const request = await pendingRequest(github, context);
  if (!request || request.id !== requestId) throw new Error("No matching pending daily release.");
  if (sha) {
    if (!/^[a-f0-9]{40}$/.test(sha) ||
        (context.eventName === "workflow_run" && context.payload.workflow_run.head_sha !== sha)) {
      throw new Error("Missing or stale checked commit.");
    }
    const current = await checkMain(github, context.repo);
    if (current.sha !== sha || current.holds.length) return "Waiting for green main after a change to checks or commit.";
  }
  const other = await releaseInFlight(github, context.repo, request.created_at);
  if (!sha && !other) throw new Error("Cannot close an unchecked daily release.");
  // Close empty plans and manual takeovers too. Claim before dispatch so a
  // lost response cannot turn the next completion into another start.
  await github.rest.actions.deleteArtifact({ ...context.repo, artifact_id: request.markerId });
  if (other) return "Following existing release " + other;
  if (!ready) return undefined;
  await github.rest.actions.createWorkflowDispatch({
    ...context.repo, workflow_id: "prepare-release.yml", ref: "main",
    inputs: {
      expected_main_sha: sha,
      requested_by: "daily-release",
      deploy_backend_prod: "true",
      deploy_webapp: "true",
      skip_verify: "false",
      python_ignore_deferred: "false",
    },
  });
  return "Requested a verified start.";
}
