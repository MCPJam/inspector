// The browser job is advisory on Deploy Staging, but required for release.
export async function stagingHolds(github, repo, run) {
  const jobs = await github.paginate(github.rest.actions.listJobsForWorkflowRun, {
    ...repo, run_id: run.id, filter: "latest", per_page: 100,
  });
  const holds = [];
  for (const name of ["deploy", "smoke / smoke", "smoke / e2e"]) {
    const matches = jobs.filter((item) => item.name === name);
    const [job] = matches;
    if (job && (matches.length !== 1 || job.head_sha !== run.head_sha ||
        !run.run_attempt || job.run_attempt !== run.run_attempt)) {
      holds.push(name + " ambiguous or stale " + run.html_url);
      continue;
    }
    if (job?.conclusion !== "success") {
      holds.push(name + " " + (job?.conclusion || job?.status || "missing") + " " + (job?.html_url || run.html_url));
    }
  }
  return holds;
}

// Never substitute a later build or an older green run for a red head.
export async function selectStagingRun(github, repo, runs, headSha, versionParent) {
  for (const sha of [headSha, versionParent].filter(Boolean)) {
    const run = runs.find(item => item.head_sha === sha);
    if (!run) continue;
    if (run.status === "completed" && run.conclusion === "success") {
      const holds = await stagingHolds(github, repo, run);
      if (!holds.length) return { green: run };
      if (sha === headSha) return { ownFailure: holds.join("; ") };
    } else if (sha === headSha && run.status === "completed") {
      return { ownFailure: (run.conclusion || "no conclusion") + " " + run.html_url };
    }
  }
  return {};
}
