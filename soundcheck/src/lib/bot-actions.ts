// The client names a workflow, never a repository, ref, API path or inputs.
const inspector = "/repos/MCPJam/inspector";
const backend = "/repos/MCPJam/mcpjam-backend";
export const workflows = {
  main_tests: [inspector, "main-tests.yml", "push"],
  staging: [inspector, "deploy-staging.yml", "push"],
  prepare: [inspector, "prepare-release.yml", "workflow_dispatch"],
  release: [inspector, "release.yml", "workflow_dispatch"],
  webapp: [inspector, "deploy-webapp.yml", "workflow_dispatch"],
  backend_tests: [backend, "test.yml", "push"],
  backend_staging: [backend, "deploy-staging.yml", "push"],
  backend: [backend, "deploy-production.yml", "workflow_dispatch"],
  backend_release: [backend, "deploy-production.yml", "repository_dispatch"]
} as const;
export type Workflow = keyof typeof workflows;
export type ReadGitHub = (path: string) => Promise<unknown>;

export interface Run {
  id: number;
  path: string;
  head_branch: string;
  head_sha: string;
  head_repository: { full_name: string };
  event: string;
  status: string;
  conclusion: string | null;
  run_attempt: number;
  created_at: string;
  updated_at: string;
}

export interface Job {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
  steps?: { name: string; conclusion: string | null }[];
}

const sha = /^[0-9a-f]{40}$/;
const positive = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n > 0;

export function isWorkflow(name: unknown): name is Workflow {
  return typeof name === "string" && Object.hasOwn(workflows, name);
}

export function matchesRun(workflow: Workflow, run: Run) {
  const [repo, file, event] = workflows[workflow];
  return (
    positive(run.id) &&
    positive(run.run_attempt) &&
    run.path === ".github/workflows/" + file &&
    run.head_branch === "main" &&
    sha.test(run.head_sha) &&
    "/repos/" + run.head_repository?.full_name === repo &&
    run.event === event
  );
}

export function runUrl(workflow: Workflow, run: Run) {
  return (
    "https://github.com" +
    workflows[workflow][0].slice(6) +
    "/actions/runs/" +
    run.id
  );
}

export async function listRuns(
  read: ReadGitHub,
  workflow: Workflow,
  query: string
) {
  const [repo, file] = workflows[workflow];
  const path =
    repo + "/actions/workflows/" + file + "/runs?branch=main&" + query;
  const result = (await read(path)) as { workflow_runs: Run[] };
  if (!Array.isArray(result.workflow_runs))
    throw Error("Missing workflow runs");
  return result.workflow_runs;
}

export async function listJobs(
  read: ReadGitHub,
  workflow: Workflow,
  id: number
) {
  const jobs: Job[] = [];
  // Release regularly exceeds 100 jobs. GitHub can time out on 100-job pages.
  for (let page = 1; page <= 10; page++) {
    const path =
      workflows[workflow][0] +
      "/actions/runs/" +
      encodeURIComponent(id) +
      "/jobs?filter=latest&per_page=50&page=" +
      page;
    const data = (await read(path)) as { jobs: Job[]; total_count: number };
    jobs.push(...data.jobs);
    if (
      jobs.length === data.total_count &&
      new Set(jobs.map((j) => j.id)).size === jobs.length
    )
      return jobs;
    if (data.jobs.length < 50) break;
  }
  throw Error("Incomplete job list");
}

export async function tip(read: ReadGitHub, repo: string) {
  const { sha: head } = (await read(repo + "/commits/main")) as { sha: string };
  if (!sha.test(head)) throw Error("Missing main SHA");
  return head;
}

export async function latest(
  read: ReadGitHub,
  workflow: Workflow,
  head?: string
) {
  const [run] = await listRuns(
    read,
    workflow,
    "per_page=1&event=" +
      workflows[workflow][2] +
      (head ? "&head_sha=" + head : "")
  );
  if (!run) return null;
  if (!matchesRun(workflow, run) || (head && run.head_sha !== head))
    throw Error("Unexpected run");
  return run;
}

function passed(jobs: Job[], name: string) {
  return jobs.some((j) => j.name === name && j.conclusion === "success");
}

async function gate(
  read: ReadGitHub,
  workflow: Workflow,
  head: string,
  required: string[]
) {
  const run = await latest(read, workflow, head);
  if (!run) return { workflow, green: false, status: "missing" };
  const jobs = required.length ? await listJobs(read, workflow, run.id) : [];
  const blockers = required.filter((name) => !passed(jobs, name));
  return {
    workflow,
    url: runUrl(workflow, run),
    status: run.conclusion ?? run.status,
    blockers,
    green:
      run.status === "completed" &&
      run.conclusion === "success" &&
      !blockers.length
  };
}

export async function deployGates(
  read: ReadGitHub,
  workflow: "backend" | "webapp"
) {
  const head = await tip(read, workflows[workflow][0]);
  const checks = await Promise.all(
    workflow === "backend"
      ? [
          gate(read, "backend_tests", head, ["test"]),
          gate(read, "backend_staging", head, ["deploy-staging"])
        ]
      : [
          gate(read, "main_tests", head, []),
          gate(read, "staging", head, [
            "deploy",
            "smoke / smoke",
            "smoke / e2e"
          ])
        ]
  );
  const active = (
    await Promise.all(
      ([workflow, "release", "prepare"] as const).map(async (key) => {
        const runs = await listRuns(read, key, "per_page=20");
        return runs
          .filter((r) => r.status !== "completed")
          .map((r) => runUrl(key, r));
      })
    )
  ).flat();
  return {
    head,
    checks,
    active,
    ready: checks.every((c) => c.green) && !active.length
  };
}

function transient(workflow: Workflow, run: Run, jobs: Job[]) {
  if (
    run.status !== "completed" ||
    run.conclusion !== "failure" ||
    run.run_attempt !== 1
  )
    return false;
  const failures = jobs.filter(
    (j) => j.conclusion !== "success" && j.conclusion !== "skipped"
  );
  // A failed setup before any user steps ran is distinct from a test failure,
  // even if a test prints the same words as a runner outage.
  const setupFailed = (j: Job) =>
    j.conclusion === "failure" &&
    j.steps?.[0]?.name === "Set up job" &&
    j.steps[0].conclusion === "failure" &&
    j.steps.slice(1).every((step) => step.conclusion === "skipped");
  if (workflow === "main_tests" || workflow === "backend_tests") {
    // The backend's final 'test' job only aggregates the real checks.
    const causes = failures.filter(
      (j) => workflow !== "backend_tests" || j.name !== "test"
    );
    return causes.length > 0 && causes.every(setupFailed);
  }
  // Re-running failed jobs cannot revive skipped publication. Only allow
  // rechecking an already published release when the final check lost setup.
  return (
    workflow === "release" &&
    passed(jobs, "publish-packages") &&
    passed(jobs, "finalize") &&
    failures.length === 1 &&
    failures[0].name === "shipped" &&
    setupFailed(failures[0])
  );
}

async function inspect(read: ReadGitHub, workflow: Workflow, id?: number) {
  const repo = workflows[workflow][0];
  const run = id
    ? ((await read(repo + "/actions/runs/" + encodeURIComponent(id))) as Run)
    : await latest(read, workflow);
  if (!run || !matchesRun(workflow, run) || (id && run.id !== id)) return null;
  const jobs = await listJobs(read, workflow, run.id);
  const url = runUrl(workflow, run);
  const relevant = jobs.filter(
    (j) => j.conclusion !== "success" && j.conclusion !== "skipped"
  );
  const age = (Date.now() - Date.parse(run.created_at)) / 60000;
  const canCancel =
    ["queued", "in_progress", "waiting", "pending"].includes(run.status) &&
    age >= 15 &&
    (workflow === "main_tests" ||
      workflow === "backend_tests" ||
      (workflow === "release" &&
        run.run_attempt === 1 &&
        jobs.some((j) => j.name === "verified" && j.status !== "completed") &&
        !passed(jobs, "verified")));
  const canRerun =
    transient(workflow, run, jobs) && run.head_sha === (await tip(read, repo));
  return {
    workflow,
    runId: run.id,
    attempt: run.run_attempt,
    sha: run.head_sha,
    url,
    status: run.conclusion ?? run.status,
    canCancel,
    canRerun,
    jobCount: jobs.length,
    blockers: relevant.map((j) => ({
      name: j.name,
      status: j.conclusion ?? j.status,
      failedStep: j.steps?.find((step) => step.conclusion === "failure")?.name,
      url: url + "/job/" + j.id,
      startedAt: j.started_at
    })),
    milestones: jobs
      .filter((j) =>
        /^(preflight|staging|verified|ready|deploy-backend-prod|deploy-webapp \/ deploy|publish-packages|docker-publish \/ publish|publish-python|finalize|shipped)$/.test(
          j.name
        )
      )
      .map((j) => ({ name: j.name, status: j.conclusion ?? j.status }))
  };
}

export async function blockers(
  read: ReadGitHub,
  workflow: Workflow,
  id?: number
) {
  const [run, deploy] = await Promise.all([
    inspect(read, workflow, id),
    workflow === "backend" || workflow === "webapp"
      ? deployGates(read, workflow)
      : undefined
  ]);
  if (id && !run) return null;
  // A successful parent may contain a failed continue-on-error smoke job.
  // Separate the last deployment's outcome from the readiness of today's tip.
  const blocked =
    (run?.status === "success" && run.blockers.length > 0) ||
    deploy?.ready === false;
  return {
    status: blocked ? "blocked" : (run?.status ?? "missing"),
    run,
    deploy
  };
}

export interface Resume {
  action: "resume";
  proposalTimestamp: string;
  confirmedReply: string;
  workflow: "release";
  runId: number;
  attempt: number;
  expectedSha: string;
  ts: string;
}

export type Operation =
  | Resume
  | {
      action: "deploy";
      workflow: "webapp" | "backend";
      expectedSha: string;
      ts: string;
    }
  | ({ workflow: Workflow; runId: number; attempt: number } & (
      | { action: "cancel"; ts: string }
      | { action: "rerun" }
    ));

export function parseOperation(body: unknown): Operation | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const {
    action,
    workflow,
    ts,
    runId,
    attempt,
    expectedSha,
    proposalTimestamp,
    confirmedReply
  } = body as Record<string, unknown>;
  if (!isWorkflow(workflow)) return null;
  const only = (...keys: string[]) =>
    Object.keys(body).every((k) => ["action", "workflow", ...keys].includes(k));
  const validTs = typeof ts === "string" && /^\d{10}\.\d{6}$/.test(ts);
  if (
    action === "deploy" &&
    (workflow === "webapp" || workflow === "backend") &&
    validTs &&
    typeof expectedSha === "string" &&
    sha.test(expectedSha) &&
    only("ts", "expectedSha")
  )
    return { action, workflow, expectedSha, ts };
  if (
    !positive(runId) ||
    !positive(attempt) ||
    !["main_tests", "backend_tests", "release"].includes(workflow)
  )
    return null;
  if (
    action === "resume" &&
    workflow === "release" &&
    validTs &&
    typeof expectedSha === "string" &&
    sha.test(expectedSha) &&
    typeof proposalTimestamp === "string" &&
    /^\d{10}\.\d{6}$/.test(proposalTimestamp) &&
    typeof confirmedReply === "string" &&
    !!confirmedReply.trim() &&
    only(
      "ts",
      "runId",
      "attempt",
      "expectedSha",
      "proposalTimestamp",
      "confirmedReply"
    )
  )
    return {
      action,
      workflow,
      runId,
      attempt,
      expectedSha,
      ts,
      proposalTimestamp,
      confirmedReply
    };
  if (action === "cancel" && validTs && only("ts", "runId", "attempt"))
    return { action, workflow, runId, attempt, ts };
  if (action === "rerun" && only("runId", "attempt"))
    return { action, workflow, runId, attempt };
  return null;
}

export async function prepareOperation(
  read: ReadGitHub,
  op: Exclude<Operation, Resume>
) {
  const repo = workflows[op.workflow][0];
  if (op.action === "deploy") {
    const gates = await deployGates(read, op.workflow);
    if (!gates.ready || gates.head !== op.expectedSha) return null;
    if ((await tip(read, repo)) !== gates.head) return null;
    const inputs =
      op.workflow === "backend"
        ? { expected_sha: gates.head }
        : { ref: gates.head, require_staging_green: "true", run_e2e: "false" };
    return {
      path:
        repo +
        "/actions/workflows/" +
        workflows[op.workflow][1] +
        "/dispatches",
      body: { ref: "main", inputs }
    };
  }
  const run = await inspect(read, op.workflow, op.runId);
  if (
    !run ||
    run.attempt !== op.attempt ||
    !(op.action === "cancel" ? run.canCancel : run.canRerun)
  )
    return null;
  return {
    path:
      repo +
      "/actions/runs/" +
      encodeURIComponent(op.runId) +
      (op.action === "cancel" ? "/cancel" : "/rerun-failed-jobs"),
    body: null
  };
}
