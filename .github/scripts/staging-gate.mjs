// The browser job is advisory on Deploy Staging, but required for release.
export async function stagingHolds(github, repo, run) {
  const jobs = await github.paginate(github.rest.actions.listJobsForWorkflowRun, {
    ...repo, run_id: run.id, filter: "latest", per_page: 100,
  });
  const holds = [];
  for (const name of ["deploy", "smoke / smoke", "smoke / e2e"]) {
    const job = jobs.find((item) => item.name === name);
    if (job?.conclusion !== "success") {
      holds.push(name + " " + (job?.conclusion || job?.status || "missing") + " " + (job?.html_url || run.html_url));
    }
  }
  return holds;
}

// The caller filters to eligible main pushes, including version parents.
export async function selectStagingRun(github, repo, runs, headSha) {
  let ownFailure;
  for (const run of runs) {
    if (run.conclusion === "success") {
      const holds = await stagingHolds(github, repo, run);
      if (!holds.length) return { green: run };
      if (run.head_sha === headSha) ownFailure ??= holds.join("; ");
    } else if (run.head_sha === headSha && run.conclusion === "failure") {
      ownFailure ??= run.html_url;
    }
  }
  return { ownFailure };
}
