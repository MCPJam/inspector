import assert from "node:assert/strict";
import test from "node:test";
import {
  workflows,
  parseOperation,
  blockers,
  prepareOperation,
  listJobs
} from "../src/lib/bot-actions.ts";
import { deployTimings } from "../src/lib/deploy-timings.ts";

const head = "a".repeat(40);
const ts = "1797407576.061809";
const time = (seconds) =>
  new Date(1_700_000_000_000 + seconds * 1000).toISOString();
function run(key, overrides = {}) {
  const [repo, file, event] = workflows[key];
  return {
    id: 17,
    head_sha: head,
    head_repository: { full_name: repo.slice(7) },
    head_branch: "main",
    path: ".github/workflows/" + file,
    event,
    created_at: time(0),
    run_attempt: 1,
    status: "completed",
    conclusion: "success",
    ...overrides
  };
}
const job = (name, id = 1, conclusion = "success") => ({
  id,
  name,
  status: "completed",
  conclusion
});
const setup = {
  ...job("unit", 1, "failure"),
  steps: [{ name: "Set up job", conclusion: "failure" }]
};
const rerun = {
  action: "rerun",
  workflow: "main_tests",
  runId: 17,
  attempt: 1
};
const cancel = { ...rerun, action: "cancel", ts };
const deploy = { action: "deploy", workflow: "webapp", expectedSha: head, ts };
function github(current, jobs, sha = head) {
  return async (path) => {
    if (path.endsWith("/commits/main")) return { sha };
    if (path.endsWith("/actions/runs/17")) return current;
    if (path.includes("/17/jobs?")) {
      const page = Number(
        new URL("https://github.test" + path).searchParams.get("page")
      );
      return {
        total_count: jobs.length,
        jobs: jobs.slice(50 * (page - 1), 50 * page)
      };
    }
    throw Error("unexpected " + path);
  };
}

test("strict operations require a known target, attempt or SHA and the appropriate Slack proof", () => {
  for (const op of [rerun, cancel, deploy])
    assert.deepEqual(parseOperation(op), op);
  for (const op of [
    { ...deploy, skipVerification: false },
    { ...deploy, workflow: "prepare" },
    { ...cancel, ts: undefined },
    { ...rerun, ts },
    { ...rerun, attempt: 0 },
    { ...rerun, runId: 1.5 },
    { ...rerun, workflow: "constructor" },
    { ...deploy, expectedSha: "main" },
    null,
    {}
  ])
    assert.equal(parseOperation(op), null);
});

test("page three distinguishes failed clean-install verification from a failed publish", async () => {
  const jobs = Array.from({ length: 117 }, (_, i) => job("test " + i, i + 1));
  jobs.push(job("publish-packages", 118), job("finalize", 119), {
    ...job("shipped", 120, "failure"),
    steps: [{ name: "verify", conclusion: "failure" }]
  });
  const read = github(
    run("release", { run_attempt: 3, conclusion: "failure" }),
    jobs
  );
  const { run: result } = await blockers(read, "release", 17);
  assert.equal(result.jobCount, 120);
  assert.equal(result.blockers[0].failedStep, "verify");
  assert.equal(result.milestones[0].status, "success");
  assert.equal(result.canRerun, false);
  await assert.rejects(
    listJobs(async () => ({ jobs: [], total_count: 120 }), "release", 17)
  );
});

test("only retry setup failures once, on the current push to trusted main", async () => {
  const failed = run("main_tests", { conclusion: "failure" });
  const eligible = await prepareOperation(github(failed, [setup]), rerun);
  assert.equal(
    eligible.path,
    "/repos/MCPJam/inspector/actions/runs/17/rerun-failed-jobs"
  );
  for (const patch of [
    { run_attempt: 2 },
    { head_branch: "feature" },
    { event: "pull_request" },
    { head_repository: { full_name: "foreign/inspector" } },
    { path: ".github/workflows/other.yml" },
    { status: "queued" },
    { conclusion: "cancelled" },
    { id: 18 }
  ])
    assert.equal(
      await prepareOperation(github({ ...failed, ...patch }, [setup]), rerun),
      null
    );
  for (const jobs of [
    [],
    [job("test", 1, "failure")],
    [setup, job("test", 2, "failure")],
    [
      {
        ...setup,
        steps: [...setup.steps, { name: "execute", conclusion: "failure" }]
      }
    ]
  ])
    assert.equal(await prepareOperation(github(failed, jobs), rerun), null);
  assert.equal(
    await prepareOperation(github(failed, [setup], "b".repeat(40)), rerun),
    null
  );
  const release = run("release", { conclusion: "failure" });
  const op = { ...rerun, workflow: "release" };
  const shipped = { ...setup, name: "shipped" };
  assert.equal(await prepareOperation(github(release, [shipped]), op), null);
  assert.ok(
    await prepareOperation(
      github(release, [
        shipped,
        job("finalize", 2),
        job("publish-packages", 3)
      ]),
      op
    )
  );
});

test("cancellation excludes fresh, completed, stale-attempt and publishing runs", async () => {
  const active = { status: "in_progress", conclusion: null };
  const current = run("main_tests", active);
  assert.match(
    (await prepareOperation(github(current, []), cancel)).path,
    /17\/cancel$/
  );
  for (const r of [
    run("main_tests"),
    { ...current, run_attempt: 2 },
    { ...current, created_at: new Date().toISOString() }
  ])
    assert.equal(await prepareOperation(github(r, []), cancel), null);
  assert.equal(
    await prepareOperation(github(run("release", active), [job("verified")]), {
      ...cancel,
      workflow: "release"
    }),
    null
  );
});

function deployReads({
  smoke = "success",
  active = false,
  noProof = false
} = {}) {
  return async (path) => {
    if (path.endsWith("/commits/main")) return { sha: head };
    if (path.includes("head_sha=" + head)) {
      const [key] = Object.entries(workflows).find(([, [repo, file]]) =>
        path.startsWith(repo + "/actions/workflows/" + file + "/")
      );
      return { workflow_runs: noProof ? [] : [run(key)] };
    }
    if (path.includes("/jobs?")) {
      const jobs = path.includes("mcpjam-backend")
        ? [job("test"), job("deploy-staging", 2)]
        : [
            job("deploy"),
            job("smoke / smoke", 2),
            job("smoke / e2e", 3, smoke)
          ];
      return { jobs, total_count: jobs.length };
    }
    if (path.includes("/runs?"))
      return {
        workflow_runs: active ? [run("release", { status: "queued" })] : []
      };
    throw Error("unexpected " + path);
  };
}

test("prod deploys pin the exact verified main and fail closed on partial data or conflicts", async () => {
  const web = await prepareOperation(deployReads(), deploy);
  assert.equal(
    web.path,
    "/repos/MCPJam/inspector/actions/workflows/deploy-webapp.yml/dispatches"
  );
  assert.deepEqual(web.body, {
    ref: "main",
    inputs: { ref: head, require_staging_green: "true", run_e2e: "false" }
  });
  const back = await prepareOperation(deployReads(), {
    ...deploy,
    workflow: "backend"
  });
  assert.equal(
    back.path,
    "/repos/MCPJam/mcpjam-backend/actions/workflows/deploy-production.yml/dispatches"
  );
  assert.deepEqual(back.body.inputs, { expected_sha: head });
  for (const options of [
    { smoke: "failure" },
    { smoke: "skipped" },
    { noProof: true },
    { active: true }
  ])
    assert.equal(await prepareOperation(deployReads(options), deploy), null);
  assert.equal(
    await prepareOperation(deployReads(), {
      ...deploy,
      expectedSha: "b".repeat(40)
    }),
    null
  );
  await assert.rejects(
    prepareOperation(async () => {
      throw Error("offline");
    }, deploy)
  );
});

function timing(
  recent,
  delay = 0,
  base = 300,
  patch = () => ({}),
  skip = false
) {
  const runs = Array.from({ length: 10 }, (_, i) => {
    const start = -i * 10000;
    return run("webapp", {
      id: i + 1,
      created_at: time(start),
      updated_at: time(start + (recent[i] ?? base)),
      ...patch(i)
    });
  });
  return deployTimings("webapp", runs.reverse(), async (id) => {
    const r = runs.find((r) => r.id === id);
    return [
      {
        ...job("deploy", id, skip ? "skipped" : "success"),
        started_at: time(-(id - 1) * 10000 + (id <= 3 ? delay : 0)),
        completed_at: r.updated_at
      }
    ];
  });
}

test("slower jobs and initial queue delay are separate signals", async () => {
  const slower = await timing([360, 400, 300]);
  assert.deepEqual(slower.wall, {
    recent: 360,
    baseline: 300,
    delta: 60,
    regressed: true
  });
  assert.equal(slower.status, "regression");
  assert.equal(slower.slowerJobs[0].name, "deploy");
  const queued = await timing([450, 450, 450], 150);
  assert.equal(queued.firstJobDelay.delta, 150);
  assert.equal(queued.execution.delta, 0);
  assert.deepEqual(queued.slowerJobs, []);
  assert.equal((await timing([999, 300, 300])).status, "stable");
  assert.equal((await timing([350, 350, 350])).status, "stable");
  assert.equal((await timing([60, 60, 60], 0, 25)).status, "stable");
  assert.equal((await timing([], 0, 1200)).status, "over_budget");
});

test("never report a healthy trend from incomplete history or a no-op", async () => {
  for (const patch of [
    { conclusion: "cancelled" },
    { run_attempt: 2 },
    { conclusion: "failure" },
    { updated_at: "invalid" }
  ]) {
    const result = await timing([], 0, 300, (i) => (i === 0 ? patch : {}));
    assert.equal(result.status, "insufficient_data");
  }
  assert.equal((await timing([], 0, 300, () => ({}), true)).samples.length, 0);
});

test("a failed browser smoke still blocks a successful staging run", async () => {
  const read = github(run("staging"), [
    job("deploy"),
    job("smoke / e2e", 2, "failure")
  ]);
  const result = await blockers(read, "staging", 17);
  assert.equal(result.status, "blocked");
  assert.equal(result.run.canRerun, false);
});

test("a merge while checking the deployment gates invalidates the target", async () => {
  const read = deployReads();
  let seen = false;
  const changed = async (path) => {
    if (path.endsWith("/commits/main")) {
      if (seen) return { sha: "b".repeat(40) };
      seen = true;
    }
    return read(path);
  };
  assert.equal(await prepareOperation(changed, deploy), null);
});
