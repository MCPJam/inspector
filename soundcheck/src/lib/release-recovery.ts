import { reviewedPublishers } from "./reviewed-publishers";
import { publicationClear } from "./recovery-publication";
import {
  deployGates,
  latest,
  listJobs,
  matchesRun,
  tip,
  workflows,
  type Job,
  type ReadGitHub,
  type Resume,
  type Run
} from "./bot-actions";

const repo = workflows.release[0];
const backend = workflows.backend[0];
type Target = Pick<Resume, "runId" | "attempt" | "expectedSha">;
const denied = (reason: string) => ({ eligible: false, reason });

function has(jobs: Job[], conclusion: string, ...names: string[]) {
  return names.every((name) => {
    const matches = jobs.filter((j) => j.name === name);
    return (
      matches.length === 1 &&
      matches[0].status === "completed" &&
      matches[0].conclusion === conclusion
    );
  });
}

function failedAt(jobs: Job[], name: string, step: string) {
  const failures = jobs
    .find((j) => j.name === name)
    ?.steps?.filter((s) => s.conclusion === "failure");
  return (
    has(jobs, "failure", name) &&
    failures?.length === 1 &&
    failures[0].name === step
  );
}

function recoveryKind(jobs: Job[]) {
  if (
    jobs.some(
      (j) =>
        j.status !== "completed" ||
        !["failure", "success", "skipped"].includes(j.conclusion ?? "")
    ) ||
    jobs.filter((j) => j.conclusion === "failure").length !== 2 ||
    !failedAt(jobs, "shipped", "Require that this run shipped") ||
    !has(
      jobs,
      "success",
      "preflight",
      "tests / Test scope",
      "build-and-test / Build scope",
      "staging",
      "verified",
      "ready",
      "build-packages",
      "catalog-parity",
      "build-mac / build-mac",
      "build-windows / make-windows",
      "docker-release / Build amd64",
      "docker-release / Build arm64",
      "local-harness-contract",
      "harness-consistency"
    ) ||
    !has(
      jobs,
      "skipped",
      "publish-evals-action",
      "publish-python",
      "docker-publish",
      "finalize",
      "byoc-candidate"
    )
  )
    return null;

  // A failed dispatch-and-wait step is not proof that production was untouched.
  const steps = jobs.find((j) => j.name === "deploy-backend-prod")?.steps;
  if (
    failedAt(jobs, "deploy-backend-prod", "Set up job") &&
    steps?.[0]?.name === "Set up job" &&
    steps.slice(1).every((s) => s.conclusion === "skipped") &&
    has(
      jobs,
      "skipped",
      "publish-packages",
      "deploy-webapp",
      "deploy-slack-app",
      "roll-out-hosted-template"
    ) &&
    !jobs.some(
      (j) => j.name.startsWith("deploy-") && j.conclusion === "success"
    )
  )
    return "backend";

  const publish = jobs.find((j) => j.name === "publish-packages")?.steps;
  const bulk = publish?.filter((s) => s.name === "Publish package set");
  if (
    failedAt(
      jobs,
      "publish-packages",
      "Publish the evaluators and the SDK first"
    ) &&
    bulk?.length === 1 &&
    bulk[0].conclusion === "skipped" &&
    has(
      jobs,
      "success",
      "deploy-backend-prod",
      "deploy-webapp / deploy",
      "deploy-webapp / smoke / smoke",
      "deploy-slack-app / Deploy to Railway",
      "roll-out-hosted-template"
    )
  )
    return "npm";
  return null;
}

async function stagingGreen(read: ReadGitHub, sha: string) {
  const staging = await latest(read, "staging", sha);
  if (
    !staging ||
    staging.status !== "completed" ||
    staging.conclusion !== "success"
  )
    return false;
  const jobs = await listJobs(read, "staging", staging.id);
  return has(jobs, "success", "deploy", "smoke / smoke", "smoke / e2e");
}

// Query active states, not just the first page of recent completed runs.
async function idle(read: ReadGitHub, owner: string, files: string[]) {
  const checks = await Promise.all(
    ["queued", "in_progress", "waiting", "pending", "requested"].map(
      async (status) => {
        const data = (await read(
          owner + "/actions/runs?status=" + status + "&per_page=100"
        )) as {
          total_count: number;
          workflow_runs: Run[];
        };
        return (
          Array.isArray(data.workflow_runs) &&
          data.total_count === data.workflow_runs.length &&
          data.workflow_runs.every(
            (r) =>
              typeof r.path === "string" &&
              !files.some(
                (file) => r.path === ".github/workflows/" + file + ".yml"
              )
          )
        );
      }
    )
  );
  return checks.every(Boolean);
}

function sameFailure(run: Run | null, target: Target) {
  return (
    run &&
    matchesRun("release", run) &&
    run.id === target.runId &&
    run.run_attempt === target.attempt &&
    run.head_sha === target.expectedSha &&
    run.status === "completed" &&
    run.conclusion === "failure"
  );
}

export async function recovery(read: ReadGitHub, target: Target) {
  const { runId, attempt, expectedSha } = target;
  const path = repo + "/actions/runs/" + runId;
  const run = (await read(path)) as Run;
  if (
    attempt !== 1 ||
    !sameFailure(run, target) ||
    expectedSha !== (await tip(read, repo))
  )
    return denied("Not a failed first attempt on current main.");
  const jobs = await listJobs(read, "release", runId);
  const kind = recoveryKind(jobs);
  if (!kind)
    return denied(
      "Required jobs, failure scope or deploy effects are uncertain."
    );
  if (!(await stagingGreen(read, expectedSha)))
    return denied("Exact staging deploy and browser smoke must pass.");
  if (kind === "backend" && !(await deployGates(read, "backend")).ready)
    return denied("Backend production gates are not green.");
  if (!reviewedPublishers.length)
    return denied(
      "No verified publisher and workflow combination. Inspect Actions; do not republish."
    );
  if (!(await publicationClear(read, run, kind)))
    return denied("Publication evidence is incomplete or conflicting.");
  const [quiet, backendQuiet, newest, head, current] = await Promise.all([
    idle(read, repo, [
      "release",
      "prepare-release",
      "daily-release",
      "release-trigger",
      "deploy-webapp"
    ]),
    idle(read, backend, ["deploy-production"]),
    latest(read, "release"),
    tip(read, repo),
    read(path)
  ]);
  if (
    !quiet ||
    !backendQuiet ||
    head !== expectedSha ||
    !sameFailure(newest, target) ||
    !sameFailure(current as Run, target)
  )
    return denied("Competing run or changed release target.");
  return { eligible: true, kind, ...target };
}
