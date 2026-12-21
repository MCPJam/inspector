import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { DEPENDENCIES_FIRST } from "./publish-dependencies-first.mjs";

export function readJobs(pageAt) {
  const jobs = [];
  const ids = new Set();
  let total;
  for (let page = 1; page <= 50; page++) {
    const result = pageAt(page);
    if (page === 1) total = result.total_count;
    if (
      !Number.isSafeInteger(total) ||
      total !== result.total_count ||
      !result.jobs.length
    )
      return [];
    for (const job of result.jobs) {
      if (!Number.isSafeInteger(job.id) || ids.has(job.id)) return [];
      ids.add(job.id);
      jobs.push(job);
    }
    if (jobs.length === total) return jobs;
    if (jobs.length > total || result.jobs.length < 100) return [];
  }
  return [];
}

function didNotPublish(jobs, attempt) {
  const matching = jobs.filter(
    (job) => job.name === "publish-packages" && job.run_attempt === attempt,
  );
  if (matching.length !== 1) return false;
  const [job] = matching;
  if (job.status !== "completed" || !Array.isArray(job.steps)) return false;
  if (job.steps.length) {
    // Before the dependency exclusion, Changesets could write either package.
    const writers = [
      "Publish the evaluators and the SDK first",
      "Publish package set",
    ];
    return (
      ["failure", "cancelled"].includes(job.conclusion) &&
      writers.every((name) => {
        const steps = job.steps.filter((step) => step.name === name);
        return steps.length === 1 && steps[0].conclusion === "skipped";
      })
    );
  }
  return (
    job.conclusion === "skipped" ||
    (job.conclusion === "cancelled" &&
      job.runner_id === null &&
      job.runner_name === null &&
      Boolean(job.started_at) &&
      job.started_at === job.completed_at)
  );
}

// Release runs are serialized. A 404 alone cannot distinguish a new version
// from a lost publish response on an earlier runner. Walk back to the version
// bump, requiring positive evidence that intervening runs skipped publication.
export function firstPublication(
  { runs, runId, number, attempt, versionAt, jobsFor },
  dir,
  version,
) {
  if (
    !Number.isSafeInteger(attempt) ||
    attempt < 1 ||
    runs[0]?.id !== runId ||
    runs[0].run_number !== number ||
    runs[0].run_attempt !== attempt
  )
    return false;
  // Only completed attempts: the current attempt's job list is still growing.
  for (let i = 1; i < attempt; i++) {
    if (!didNotPublish(jobsFor(runId, i), i)) return false;
  }
  for (const run of runs.slice(1)) {
    if (
      run.run_number !== --number ||
      run.status !== "completed" ||
      run.head_branch !== "main"
    )
      return false;
    const previous = versionAt(run.head_sha, dir);
    // The package didn't exist yet at that run, so no run up to it could
    // have published it: as good as the bump to this version.
    if (previous === undefined) return /^\d+\.\d+\.\d+$/.test(version);
    if (previous !== version) {
      const stable = /^\d+\.\d+\.\d+$/;
      return (
        stable.test(previous) &&
        stable.test(version) &&
        version.localeCompare(previous, "en", { numeric: true }) > 0
      );
    }
    const jobs = jobsFor(run.id);
    if (!Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1)
      return false;
    for (let i = 1; i <= run.run_attempt; i++) {
      if (!didNotPublish(jobs, i)) return false;
    }
  }
  return false;
}

function api(path) {
  const endpoint = `repos/${process.env.GITHUB_REPOSITORY}/actions/${path}`;
  return JSON.parse(
    execFileSync("gh", ["api", endpoint], {
      encoding: "utf8",
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
    }),
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { releases } = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const permitted = [];
  const cache = new Map();
  const history = {
    runId: Number(process.env.GITHUB_RUN_ID),
    number: Number(process.env.GITHUB_RUN_NUMBER),
    attempt: Number(process.env.GITHUB_RUN_ATTEMPT),
    runs: releases.some((pkg) =>
      DEPENDENCIES_FIRST.some(({ name }) => pkg.name === name),
    )
      ? api("workflows/release.yml/runs?per_page=100").workflow_runs
      : [],
    versionAt(sha, dir) {
      execFileSync("git", ["merge-base", "--is-ancestor", sha, "HEAD"]);
      // Only a path the commit doesn't have reads as "no package yet"; any
      // other failure still stops the plan.
      const tree = execFileSync("git", ["ls-tree", "--name-only", sha, `${dir}/package.json`], {
        encoding: "utf8",
      });
      if (!tree.trim()) return undefined;
      return JSON.parse(
        execFileSync("git", ["show", `${sha}:${dir}/package.json`]),
      ).version;
    },
    jobsFor(id, attempt) {
      const path = attempt
        ? `runs/${id}/attempts/${attempt}/jobs?`
        : `runs/${id}/jobs?filter=all&`;
      if (!cache.has(path))
        cache.set(
          path,
          readJobs((page) => api(`${path}per_page=100&page=${page}`)),
        );
      return cache.get(path);
    },
  };
  for (const { name, dir } of DEPENDENCIES_FIRST) {
    const version = releases.find((pkg) => pkg.name === name)?.newVersion;
    if (version && firstPublication(history, dir, version))
      permitted.push(`${name}@${version}`);
  }
  const evidence = { run: history.runId, attempt: history.attempt, permitted };
  console.log(`first_publications=${JSON.stringify(evidence)}`);
}
