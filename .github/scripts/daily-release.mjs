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

export async function waitForMain({ check, onHold, sleep, attempts }) {
  for (let i = 0; i < attempts; i++) {
    const { sha, holds } = await check();
    if (!holds.length) return sha;
    const reason = sha.slice(0, 9) + " · " + holds.join(" · ");
    if (!i) await onHold(reason);
    if (i === attempts - 1) throw new Error("Daily release blocked on " + reason);
    await sleep();
  }
}

export async function releaseInFlight(github, repo, since) {
  for (const workflow_id of ["prepare-release.yml", "release.yml"]) {
    const { data } = await github.rest.actions.listWorkflowRuns({ ...repo, workflow_id, per_page: 100 });
    const runs = data.workflow_runs;
    // A person may have taken over while we waited for a fix. Do not start a second release.
    const url = activeRunUrl(runs) ?? runs.find((run) => run.created_at >= since)?.html_url;
    if (url) return url;
  }
  return null;
}

export async function startDaily({ github, context, sha, since }) {
  if (context.eventName !== "schedule" || context.ref !== "refs/heads/main" ||
      context.repo.owner !== "MCPJam" || context.repo.repo !== "inspector" || !/^[a-f0-9]{40}$/.test(sha)) {
    throw new Error("Only the scheduled Inspector main run may start a release.");
  }
  const current = await checkMain(github, context.repo);
  if (current.sha !== sha || current.holds.length) throw new Error("Main changed or checks are no longer green.");
  const other = await releaseInFlight(github, context.repo, since);
  if (other) throw new Error("Another release took over: " + other);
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
}
