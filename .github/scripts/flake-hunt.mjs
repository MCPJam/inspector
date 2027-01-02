// Finds the tests that fail CI and then pass when the same commit runs again.
//
//   node .github/scripts/flake-hunt.mjs [--days 14] [--workflow test.yml]...
//       [--cache <dir>] [--max-calls 1000]
//
// It reads GitHub Actions runs through `gh api`, groups every attempt of every
// run by workflow, event and head SHA, and treats a job that failed on one try
// and passed on a later try of the same commit as flaked. It downloads those
// jobs' logs, pulls out the failing tests, and ranks them by how many flaked
// jobs they appeared in.
//
// Logs, finished attempts' job lists and run lists are cached under --cache
// (default: <tmpdir>/mcpjam-flake-hunt), so a second run the same day refetches
// only recent run lists and reads the job lists and logs that are new.
// --max-calls stops the hunt before it spends more of the shared 5,000-an-hour
// API limit; the report then says it is partial and how far it got.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs as parseFlags } from "node:util";
import { findFlakedJobs, formatReport, parseLog, rankFlakes } from "./flake-hunt-report.mjs";

const REPO = "MCPJam/inspector";
const DAY_MS = 24 * 60 * 60 * 1000;
// A day's run list can still change while its runs are being retried.
const RECENT_DAY_TTL_MS = 60 * 60 * 1000;
// GitHub lets a run be re-run for 30 days, which changes its attempt and
// conclusion, so until then a day's run list is refetched daily.
const RERUN_WINDOW_MS = 30 * DAY_MS;

export function parseArgs(args) {
  const { values } = parseFlags({
    args,
    options: {
      days: { type: "string", default: "14" },
      workflow: { type: "string", multiple: true, default: ["test.yml"] },
      cache: { type: "string", default: join(tmpdir(), "mcpjam-flake-hunt") },
      "max-calls": { type: "string", default: "1000" },
    },
  });
  const count = (flag) => {
    const parsed = Number(values[flag]);
    if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`--${flag} needs a positive whole number`);
    return parsed;
  };
  return { days: count("days"), workflows: values.workflow, cache: values.cache, maxCalls: count("max-calls") };
}

class BudgetSpent extends Error {}

/** `gh api` with a call counter that refuses to pass `maxCalls`. */
export function createGitHub({ maxCalls, run = runGh }) {
  let calls = 0;
  const spend = () => {
    if (calls >= maxCalls) throw new BudgetSpent(`spent the ${maxCalls}-call budget`);
    calls += 1;
  };
  return {
    get calls() {
      return calls;
    },
    async json(path) {
      spend();
      return JSON.parse(await run(["api", path]));
    },
    // Job logs hold colour codes, which newer `gh` versions refuse to print
    // without this flag and older ones do not know.
    async log(path) {
      spend();
      try {
        return await run(["api", "--allow-escape-sequences", path]);
      } catch (error) {
        if (!/unknown flag/.test(error.message)) throw error;
        return run(["api", path]);
      }
    },
  };
}

function runGh(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("gh", args, { stdio: ["ignore", "pipe", "pipe"] });
    const out = [];
    const err = [];
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(out).toString("utf8"));
      else reject(new Error(`gh ${args.join(" ")} exited ${code}: ${Buffer.concat(err).toString("utf8").trim()}`));
    });
  });
}

function createCache(root) {
  for (const dir of ["runs", "jobs", "logs"]) mkdirSync(join(root, dir), { recursive: true });
  return {
    read(kind, key, maxAgeMs = Infinity) {
      const path = join(root, kind, key);
      if (!existsSync(path)) return null;
      if (Date.now() - statSync(path).mtimeMs > maxAgeMs) return null;
      return readFileSync(path, "utf8");
    },
    write(kind, key, text) {
      writeFileSync(join(root, kind, key), text);
    },
  };
}

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** The UTC days from `days` ago to today, oldest first. */
export function windowDays(days, now = Date.now()) {
  return Array.from({ length: days + 1 }, (_, index) => isoDay(now - (days - index) * DAY_MS));
}

// The run list endpoint returns at most 1,000 runs per query, so the window
// is read one day at a time.
async function listRuns(github, cache, { workflow, day, today }) {
  const key = `${workflow.replace(/[^\w.-]/g, "_")}-${day}.json`;
  const age = Date.parse(today) - Date.parse(day);
  const ageLimit = age > RERUN_WINDOW_MS ? Infinity : age > 2 * DAY_MS ? DAY_MS : RECENT_DAY_TTL_MS;
  const cached = cache.read("runs", key, ageLimit);
  if (cached) return JSON.parse(cached);
  const runs = [];
  for (let page = 1; ; page += 1) {
    const body = await github.json(
      `repos/${REPO}/actions/workflows/${workflow}/runs?created=${day}..${day}&per_page=100&page=${page}`,
    );
    if (body.total_count > 1000) {
      process.stderr.write(`warning: ${workflow} has ${body.total_count} runs on ${day}; GitHub lists only 1,000\n`);
    }
    runs.push(
      ...body.workflow_runs.map((run) => ({
        id: run.id,
        workflow,
        event: run.event,
        headSha: run.head_sha,
        attempt: run.run_attempt,
        status: run.status,
        conclusion: run.conclusion,
        createdAt: run.created_at,
      })),
    );
    if (body.workflow_runs.length < 100 || runs.length >= Math.min(body.total_count, 1000)) break;
  }
  cache.write("runs", key, JSON.stringify(runs));
  return runs;
}

async function listJobs(github, cache, runId, attempt) {
  const key = `${runId}-${attempt}.json`;
  const cached = cache.read("jobs", key);
  if (cached) return JSON.parse(cached);
  const jobs = [];
  for (let page = 1; ; page += 1) {
    const body = await github.json(
      `repos/${REPO}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=${page}`,
    );
    jobs.push(
      ...body.jobs.map((job) => ({
        id: job.id,
        name: job.name,
        status: job.status,
        conclusion: job.conclusion,
        url: job.html_url,
        startedAt: job.started_at,
        completedAt: job.completed_at,
      })),
    );
    if (body.jobs.length < 100 || jobs.length >= body.total_count) break;
  }
  if (jobs.every((job) => job.status === "completed")) cache.write("jobs", key, JSON.stringify(jobs));
  return jobs;
}

async function jobLog(github, cache, jobId) {
  const key = `${jobId}.log`;
  const cached = cache.read("logs", key);
  if (cached !== null) return cached;
  let text;
  try {
    text = await github.log(`repos/${REPO}/actions/jobs/${jobId}/logs`);
  } catch (error) {
    // GitHub drops some jobs' logs; the job still counts, under this reason.
    const gone = /HTTP (404|410)/.exec(error.message);
    if (!gone) throw error;
    text = `##[error]log unavailable (HTTP ${gone[1]})`;
  }
  cache.write("logs", key, text);
  return text;
}

// The completed runs of each workflow, event and commit that CI tried more
// than once. A push and a pull_request run on one SHA can run different jobs,
// so they are not compared.
function retriedCommits(runs) {
  const groups = new Map();
  for (const run of runs) {
    if (run.status !== "completed") continue;
    const key = `${run.workflow}\u0000${run.event}\u0000${run.headSha}`;
    groups.set(key, [...(groups.get(key) ?? []), run]);
  }
  return [...groups.values()].filter((group) => group.length > 1 || group[0].attempt > 1);
}

// Every attempt of every run on one commit, with its job list. A successful
// attempt's jobs are fetched too: a job it skipped or did not run did not pass.
// A cancelled attempt can hold jobs that finished before the cancel.
async function triesOf(github, cache, group) {
  const tries = [];
  for (const run of group) {
    for (let attempt = 1; attempt <= run.attempt; attempt += 1) {
      const final = attempt === run.attempt;
      if (final && !["success", "failure", "timed_out", "cancelled"].includes(run.conclusion)) continue;
      const jobs = await listJobs(github, cache, run.id, attempt);
      const starts = jobs.map((job) => job.startedAt).filter(Boolean).sort();
      const startedAt = starts[0] ?? run.createdAt;
      const endedAt = jobs.map((job) => job.completedAt ?? "").sort().at(-1) ?? "";
      // The workflow's concurrency group cancels a run when a newer one starts.
      // A job that hits its time limit also leaves the run "cancelled", so that
      // alone is not enough. The run list holds only the last attempt's conclusion.
      const superseded =
        final &&
        run.conclusion === "cancelled" &&
        group.some(({ id, createdAt }) => id !== run.id && createdAt >= run.createdAt && createdAt <= endedAt);
      tries.push({ attempt, startedAt, superseded, jobs });
    }
  }
  return { workflow: group[0].workflow, tries };
}

// Runs `step` and reports whether it stopped at the call budget.
async function untilBudget(step) {
  try {
    await step();
    return false;
  } catch (error) {
    if (!(error instanceof BudgetSpent)) throw error;
    return true;
  }
}

const flakeEvent = (job, workflow, log) => ({
  url: job.url,
  jobName: job.name,
  workflow,
  date: job.completedAt ?? "",
  ...parseLog(log),
});

export async function hunt(options, github = createGitHub(options)) {
  const cache = createCache(options.cache);
  const days = windowDays(options.days);
  const today = days.at(-1);
  const runs = [];
  let runListsRead = 0;
  let retried = [];
  const commits = [];
  const events = [];
  let stage = "listing runs";
  let budgetHit = await untilBudget(async () => {
    for (const workflow of options.workflows) {
      for (const day of days) {
        runs.push(...(await listRuns(github, cache, { workflow, day, today })));
        runListsRead += 1;
      }
    }
    stage = "reading attempts";
    retried = retriedCommits(runs);
    for (const group of retried) commits.push(await triesOf(github, cache, group));
  });
  const found = commits.flatMap(({ workflow, tries }) =>
    findFlakedJobs(tries).map((job) => ({ job, workflow })),
  );
  const flaked = found.filter(({ job }) => !job.repeat);
  if (!budgetHit) {
    stage = "reading logs";
    // One at a time: several `gh` processes at once can exhaust a Windows
    // machine's resources, and each finished log stays counted on a budget stop.
    budgetHit = await untilBudget(async () => {
      for (const { job, workflow } of flaked) {
        events.push(flakeEvent(job, workflow, await jobLog(github, cache, job.id)));
      }
    });
  }
  // Flaked jobs found before a budget stop still rank, under their job name.
  for (const { job, workflow } of flaked.slice(events.length)) {
    events.push(flakeEvent(job, workflow, "##[error]log not read (call budget spent)"));
  }
  const summary = {
    repo: REPO,
    since: days[0],
    until: today,
    workflows: options.workflows,
    runs: runs.filter((run) => run.status === "completed").length,
    runListsRead,
    runLists: options.workflows.length * days.length,
    retriedCommits: retried.length,
    commitsRead: commits.length,
    flakedJobs: events.length,
    repeats: found.length - flaked.length,
    apiCalls: github.calls,
    budgetHit,
    stoppedWhile: budgetHit ? stage : null,
  };
  return { summary, ranking: rankFlakes(events) };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const limits = JSON.parse(await runGh(["api", "rate_limit"])).resources.core;
  if (limits.remaining < options.maxCalls) {
    throw new Error(
      `Only ${limits.remaining} GitHub API calls left this hour (resets ${new Date(limits.reset * 1000).toISOString()}); lower --max-calls or wait.`,
    );
  }
  const { summary, ranking } = await hunt(options);
  process.stdout.write(`${formatReport(ranking, summary)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
}
