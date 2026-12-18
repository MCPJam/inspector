import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { DEPENDENCIES_FIRST } from "./publish-dependencies-first.mjs";

// Release runs are serialized. A 404 alone cannot distinguish a new version
// from a lost publish response on an earlier runner. Walk back to the version
// bump, requiring positive evidence that intervening runs skipped publication.
export function firstPublication(
  { runs, runId, number, attempt, versionAt, jobsFor },
  dir,
  version,
) {
  if (attempt !== 1 || runs[0]?.id !== runId || runs[0].run_number !== number)
    return false;
  for (const run of runs.slice(1)) {
    if (
      run.run_number !== --number ||
      run.status !== "completed" ||
      run.head_branch !== "main"
    )
      return false;
    const previous = versionAt(run.head_sha, dir);
    if (previous !== version) {
      const stable = /^\d+\.\d+\.\d+$/;
      return (
        stable.test(previous) &&
        stable.test(version) &&
        version.localeCompare(previous, "en", { numeric: true }) > 0
      );
    }
    const jobs = jobsFor(run.id).filter(
      (job) => job.name === "publish-packages",
    );
    if (
      !jobs.length ||
      jobs.length !== run.run_attempt ||
      !jobs.every((job) => job.conclusion === "skipped") ||
      !Array.from({ length: jobs.length }, (_, i) => i + 1).every((attempt) =>
        jobs.some((job) => job.run_attempt === attempt),
      )
    )
      return false;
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
  const history = {
    runId: Number(process.env.GITHUB_RUN_ID),
    number: Number(process.env.GITHUB_RUN_NUMBER),
    attempt: Number(process.env.GITHUB_RUN_ATTEMPT),
    runs: releases.some((pkg) =>
      DEPENDENCIES_FIRST.some(({ name }) => pkg.name === name),
    )
      ? api("workflows/release.yml/runs?per_page=20").workflow_runs
      : [],
    versionAt(sha, dir) {
      execFileSync("git", ["merge-base", "--is-ancestor", sha, "HEAD"]);
      return JSON.parse(
        execFileSync("git", ["show", `${sha}:${dir}/package.json`]),
      ).version;
    },
    jobsFor(id) {
      const { jobs, total_count } = api(
        `runs/${id}/jobs?filter=all&per_page=100`,
      );
      return jobs.length === total_count ? jobs : [];
    },
  };
  for (const { name, dir } of DEPENDENCIES_FIRST) {
    const version = releases.find((pkg) => pkg.name === name)?.newVersion;
    if (version && firstPublication(history, dir, version))
      permitted.push(`${name}@${version}`);
  }
  console.log(`first_publications=${JSON.stringify(permitted)}`);
}
