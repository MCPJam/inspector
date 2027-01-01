import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { activeRunUrl, checkDaily, dailyReleaseDecision, startDaily } from "./daily-release.mjs";

const ready = {
  activeRun: null,
  unpublished: [],
  releases: [{ name: "@mcpjam/inspector", type: "patch" }],
};

test("selects a pending Inspector release", () => {
  assert.equal(dailyReleaseDecision(ready).dispatch, true);
});

test("stays quiet while release work is running", () => {
  const url = "https://github.com/MCPJam/inspector/actions/runs/1";
  const decision = dailyReleaseDecision({ ...ready, activeRun: url });
  assert.equal(decision.dispatch, false);
  const match = decision.reason.match(/https:\/\/\S+/);
  assert.ok(match);
  assert.equal(new URL(match[0]).href, new URL(url).href);
});

test("leaves unpublished versions for the existing release to complete", () => {
  assert.equal(dailyReleaseDecision({
    ...ready,
    unpublished: [{ name: "@mcpjam/inspector", newVersion: "1.2.3" }],
  }).dispatch, false);
});

test("skips empty, no-op and packages-only plans without inventing a version bump", () => {
  for (const releases of [
    [],
    [{ name: "@mcpjam/inspector", type: "none" }],
    [{ name: "@mcpjam/sdk", type: "patch" }],
  ]) {
    assert.equal(dailyReleaseDecision({ ...ready, releases }).dispatch, false);
  }
});

test("treats any unfinished run as active release work", () => {
  const url = "https://github.com/MCPJam/inspector/actions/runs/2";
  for (const status of ["queued", "in_progress", "waiting", "pending", "requested"]) {
    assert.equal(activeRunUrl([{ status: "completed", html_url: "done" }, { status, html_url: url }]), url);
  }
  assert.equal(activeRunUrl([{ status: "completed", html_url: "done" }]), null);
  assert.equal(activeRunUrl([]), null);
});

const sha = "a".repeat(40);
const context = {
  eventName: "schedule", runId: 42, ref: "refs/heads/main", repo: { owner: "MCPJam", repo: "inspector" },
};
const since = "2026-12-16T00:50:00Z";
const green = { head_sha: sha, run_attempt: 1, id: 7, status: "completed", conclusion: "success", html_url: "run" };
const smoke = ["deploy", "smoke / smoke", "smoke / e2e"].map((name) => ({ name, head_sha: sha, run_attempt: 1, conclusion: "success" }));

test("verified webapp releases require successful jobs, not just a green staging parent", async () => {
  const workflow = readFileSync(new URL("../workflows/release.yml", import.meta.url), "utf8");
  const gate = workflow.split("\n  staging:")[1].split("\n  preflight:")[0];
  assert.match(gate, /await selectStagingRun\(github, context.repo, runs, headSha, versionParent\)/);
  const { selectStagingRun } = await import("./staging-gate.mjs");
  for (const conclusion of ["failure", "cancelled", "skipped", null, "missing"]) {
    const jobs = smoke.slice(0, 2);
    if (conclusion !== "missing") jobs.push({ ...smoke[2], conclusion });
    const { github } = fixture({ jobs });
    const result = await selectStagingRun(github, context.repo, [green], sha);
    assert.equal(result.green, undefined);
    assert.match(result.ownFailure, /smoke \/ e2e/);
    const parent = await selectStagingRun(github, context.repo, [green], "version");
    assert.equal(parent.ownFailure, undefined);
    assert.equal(parent.green, undefined);
  }
});

test("a superseded push fails promptly, even beside a green replacement", async () => {
  const { selectStagingRun } = await import("./staging-gate.mjs");
  for (const conclusion of ["cancelled", "skipped", "stale", "timed_out"]) {
    const runs = [{ ...green, head_sha: "later" }, { ...green, conclusion }, green];
    const { github } = fixture({ staging: runs });
    const result = await selectStagingRun(github, context.repo, runs, sha, "later");
    assert.equal(result.green, undefined);
    assert.match(result.ownFailure, new RegExp(conclusion));
    const daily = await checkDaily(fixture({ staging: runs }));
    assert.equal(daily.sha, undefined);
    assert.match(daily.reason, new RegExp(conclusion));
  }
  const { github } = fixture();
  const running = { ...green, status: "in_progress", conclusion: null };
  assert.deepEqual(await selectStagingRun(github, context.repo, [running, green], sha), {});
});

test("only the checked SHA or its proven version parent counts", async () => {
  const { selectStagingRun } = await import("./staging-gate.mjs");
  const { github } = fixture();
  const runs = [{ ...green, id: 8, head_sha: "later" }, green];
  assert.equal((await selectStagingRun(github, context.repo, runs, sha)).green, green);
  assert.equal((await selectStagingRun(github, context.repo, runs, "version", sha)).green, green);
  assert.equal((await selectStagingRun(github, context.repo, runs, "earlier")).green, undefined);
  const failed = { ...green, conclusion: "failure" };
  assert.match((await selectStagingRun(github, context.repo, [failed], sha)).ownFailure, /run/);
});

const schedule = {
  id: 42, created_at: since, path: ".github/workflows/daily-release.yml",
  event: "schedule", head_branch: "main", run_attempt: 1, status: "completed", conclusion: "success",
};
function completion(changes = {}) {
  return {
    ...context, runId: 99, eventName: "workflow_run", payload: { workflow_run: {
      event: "push", head_branch: "main", head_sha: sha, head_repository: { full_name: "MCPJam/inspector" },
      path: ".github/workflows/main-tests.yml", conclusion: "success",
      updated_at: "2026-12-16T10:51:00Z", ...changes,
    } },
  };
}

function fixture({ tip = sha, tests = [green], staging = [green], jobs = smoke, starts = [], releases = [] } = {}) {
  const calls = [];
  const artifacts = [{ name: "pending-daily-release", id: 67, expired: false }];
  const runs = {
    "daily-release.yml": [schedule], "main-tests.yml": tests, "deploy-staging.yml": staging,
    "prepare-release.yml": starts, "release.yml": releases,
  };
  const github = {
    rest: {
      repos: { getBranch: async () => ({ data: { commit: { sha: tip } } }) },
      actions: {
        getWorkflowRun: async () => ({ data: schedule }),
        listWorkflowRuns: async ({ workflow_id, event, branch, per_page }) => {
          if (workflow_id === "daily-release.yml") assert.deepEqual([event, branch, per_page], ["schedule", "main", 1]);
          return { data: { workflow_runs: runs[workflow_id] } };
        },
        listWorkflowRunArtifacts: async ({ run_id }) => {
          assert.equal(run_id, 42);
          return { data: { artifacts } };
        },
        deleteArtifact: async ({ artifact_id }) => {
          assert.equal(artifact_id, artifacts[0].id);
          artifacts.shift();
        },
        listJobsForWorkflowRun: () => {},
        createWorkflowDispatch: async (request) => calls.push(request),
      },
    },
    paginate: async (fn, params) => {
      assert.equal(fn, github.rest.actions.listJobsForWorkflowRun);
      assert.equal(params.run_id, 7);
      return jobs;
    },
  };
  return { github, context, sha, checkoutSha: tip, attempt: 1, requestId: 42, ready: true, calls, artifacts, runs };
}

test("a scheduled start requests the existing verified production path on the checked tip", async () => {
  const input = fixture();
  await startDaily(input);
  assert.deepEqual(input.calls, [{
    ...context.repo, workflow_id: "prepare-release.yml", ref: "main",
    inputs: {
      expected_main_sha: sha, requested_by: "daily-release", deploy_backend_prod: "true",
      deploy_webapp: "true", skip_verify: "false", python_ignore_deferred: "false",
    },
  }]);
});

test("refuses manual, rerun, fork and unrelated events even with a pending request", async () => {
  for (const input of [
    { ...fixture(), context: { ...context, eventName: "workflow_dispatch" } },
    { ...fixture(), context: { ...context, ref: "refs/heads/topic" } },
    { ...fixture(), context: { ...context, repo: { owner: "fork", repo: "inspector" } } },
    { ...fixture(), attempt: 2 },
    { ...fixture(), context: completion({ head_repository: { full_name: "fork/inspector" } }) },
    { ...fixture(), context: completion({ event: "pull_request" }) },
    { ...fixture(), context: completion({ head_branch: "other" }) },
    { ...fixture(), context: completion({ path: ".github/workflows/other.yml" }) },
    { ...fixture(), context: completion({ conclusion: "failure" }) },
    { ...fixture(), context: completion({ head_sha: "b".repeat(40) }) },
    { ...fixture(), context: completion(), requestId: 41 },
  ]) {
    await assert.rejects(startDaily(input));
    assert.deepEqual(input.calls, []);
    assert.equal(input.artifacts.length, 1);
  }
});

test("keeps the request pending if the tip or its checks change during planning", async () => {
  for (const input of [
    fixture({ tip: "b".repeat(40) }),
    fixture({ tests: [{ ...green, head_sha: "old" }] }),
    fixture({ tests: [{ ...green, status: "in_progress", conclusion: null }, green] }),
    fixture({ tests: [{ ...green, conclusion: "failure" }] }),
    fixture({ staging: [] }),
    fixture({ jobs: [...smoke, smoke[0]] }),
    fixture({ jobs: smoke.map(j => ({ ...j, run_attempt: 2 })) }),
    ...smoke.map(job => fixture({ jobs: smoke.map(j => j === job ? { ...j, head_sha: "old" } : j) })),
    fixture({ jobs: smoke.slice(0, 2) }),
    fixture({ jobs: smoke.map(j => j.name.endsWith("e2e") ? { ...j, conclusion: "failure" } : j) }),
  ]) {
    assert.match(await startDaily(input), /Waiting for green main/);
    assert.deepEqual(input.calls, []);
    assert.equal(input.artifacts.length, 1);
  }
});

test("a red evening can recover the next morning with either check finishing last", async () => {
  for (const path of [".github/workflows/main-tests.yml", ".github/workflows/deploy-staging.yml"]) {
    const old = "b".repeat(40);
    const input = fixture({ tip: old, tests: [{ ...green, head_sha: old, conclusion: "failure" }] });
    const hold = await checkDaily(input);
    assert.match(hold.reason, /Main Tests failure/);
    assert.equal(hold.requestId, schedule.id);
    assert.equal(hold.sha, undefined);
    input.context = completion({ path });
    input.checkoutSha = sha;
    input.github.rest.repos.getBranch = async () => ({ data: { commit: { sha } } });
    input.runs["main-tests.yml"] = [green];
    const checked = await checkDaily(input);
    assert.deepEqual(checked, { requestId: 42, sha });
    await startDaily({ ...input, ...checked });
    assert.equal(input.calls.length, 1);
    assert.equal(input.calls[0].inputs.expected_main_sha, sha);
    assert.equal(input.calls[0].inputs.skip_verify, "false");
    assert.deepEqual(await checkDaily(input), {});
    await assert.rejects(startDaily(input), /No matching/);
    assert.equal(input.calls.length, 1);
  }
});

test("moving main before planning leaves the request pending without installing dependencies", async () => {
  const input = { ...fixture(), checkoutSha: "b".repeat(40) };
  const result = await checkDaily(input);
  assert.equal(result.requestId, 42);
  assert.equal(result.sha, undefined);
  assert.match(result.reason, /new push/);
  await assert.rejects(checkDaily({ ...input, attempt: 2 }), /Main moved/);
});

test("a hidden smoke failure wakes the investigation without dispatching", async () => {
  const jobs = [...smoke.slice(0, 2), { ...smoke[2], conclusion: "failure" }];
  const result = await checkDaily({ ...fixture({ jobs }), context: completion() });
  assert.match(result.reason, /smoke \/ e2e failure/);
  assert.equal(result.notify, true);
  assert.equal(result.sha, undefined);
});

test("a failed plan or notification preserves only an unclaimed request", async () => {
  const input = { ...fixture(), context: completion() };
  input.runs["daily-release.yml"] = [{ ...schedule, conclusion: "failure" }];
  input.runs["main-tests.yml"] = [{ ...green, conclusion: "failure" }];
  assert.equal((await checkDaily(input)).sha, undefined);
  assert.match(await startDaily(input), /Waiting for green main/);
  assert.equal(input.calls.length, 0);
  input.runs["main-tests.yml"] = [green];
  assert.deepEqual(await checkDaily(input), { requestId: 42, sha });
  await startDaily(input);
  assert.deepEqual(await checkDaily(input), {});
  await assert.rejects(startDaily(input), /No matching/);
  assert.equal(input.calls.length, 1);
});

test("a stale completion or missing, superseded, cancelled or rerun schedule cannot authorize a start", async () => {
  const input = { ...fixture(), context: completion() };
  assert.deepEqual(await checkDaily({ ...input, context: completion({ head_sha: "old" }) }), {});
  for (const override of [{ run_attempt: 2 }, { conclusion: "cancelled" }, { status: "queued" },
    { event: "workflow_dispatch" }, { head_branch: "other" }, { path: "wrong" }]) {
    input.runs["daily-release.yml"] = [{ ...schedule, ...override }];
    assert.deepEqual(await checkDaily(input), {});
    await assert.rejects(startDaily(input));
  }
  input.runs["daily-release.yml"] = [{ ...schedule, id: 43 }];
  await assert.rejects(startDaily({ ...input, context }), /superseded/);
  input.runs["daily-release.yml"] = [schedule];
  input.artifacts[0].expired = true;
  assert.deepEqual(await checkDaily(input), {});
  input.runs["daily-release.yml"] = [];
  assert.deepEqual(await checkDaily(input), {});
  assert.deepEqual(input.calls, []);
});

test("metadata updates to old runs do not retire a held schedule", async () => {
  const old = {
    ...green, head_sha: "b".repeat(40), created_at: "2026-09-10T05:05:24Z",
    run_started_at: "2026-09-10T05:05:24Z", updated_at: "2026-12-16T08:33:52Z",
  };
  for (const history of [{ starts: [old] }, { releases: [old] }]) {
    const input = fixture({ ...history, tests: [{ ...green, conclusion: "failure" }] });
    input.context = completion({ path: ".github/workflows/deploy-staging.yml" });
    const hold = await checkDaily(input);
    assert.match(hold.reason, /Main Tests failure/);
    assert.equal(hold.retire, undefined);
    assert.equal(input.artifacts.length, 1);
    assert.deepEqual(input.calls, []);

    input.runs["main-tests.yml"] = [green];
    input.context = completion();
    const checked = await checkDaily(input);
    assert.deepEqual(checked, { requestId: 42, sha });
    await startDaily({ ...input, ...checked });
    assert.equal(input.calls.length, 1);
    assert.equal(input.calls[0].inputs.skip_verify, "false");
    assert.deepEqual(await checkDaily(input), {});
  }
});

test("an empty plan or operator takeover closes the request permanently", async () => {
  for (const input of [
    { ...fixture(), ready: false },
    fixture({ starts: [{ status: "queued", html_url: "other" }] }),
    fixture({ releases: [{ ...green, created_at: since }] }),
    fixture({ releases: [{ ...green, run_attempt: 2, created_at: "2026-12-15", run_started_at: since }] }),
    fixture({ releases: [{ ...green, created_at: "2026-12-15", updated_at: since }] }),
  ]) {
    input.context = completion();
    const checked = await checkDaily(input);
    await startDaily({ ...input, sha: checked.sha });
    assert.deepEqual(input.artifacts, []);
    assert.deepEqual(input.calls, []);
    assert.deepEqual(await checkDaily(input), {});
  }
});

test("an ambiguous dispatch cannot be retried by another green event", async () => {
  const input = { ...fixture(), context: completion() };
  input.github.rest.actions.createWorkflowDispatch = async () => { throw new Error("lost response"); };
  await assert.rejects(startDaily(input), /lost response/);
  assert.deepEqual(await checkDaily(input), {});
});

test("manual checks and reruns never arm a request", async () => {
  for (const input of [{ ...fixture(), attempt: 2 }, { ...fixture(), context: { ...context, eventName: "workflow_dispatch" } }]) {
    assert.equal((await checkDaily(input)).requestId, undefined);
    input.runs["main-tests.yml"] = [];
    await assert.rejects(checkDaily(input), /Waiting for green main/);
  }
});

test("the workflow isolates dispatch, pins scheduled preparation and waits for shipped", () => {
  // lint.yml runs this suite before installing dependencies.
  const workflow = name => readFileSync(new URL("../workflows/" + name + ".yml", import.meta.url), "utf8");
  const daily = workflow("daily-release");
  assert.match(daily, /cron: "50 16 \* \* 0-5"\s+timezone: America\/Los_Angeles/);
  const [prepare, rest] = daily.split("\n  start:");
  const [start] = rest.split("\n  report:");
  assert.match(prepare, /actions: read/);
  assert.doesNotMatch(prepare, /actions: write|python: true/);
  assert.match(prepare, /workflows: \[Main Tests, Deploy Staging\]/);
  assert.match(prepare, /queue: max/);
  assert.match(prepare, /event_name == 'schedule' && github.run_attempt == '1'.*steps.check.outputs.request != ''\s+with:\s+name: pending-daily-release/);
  assert.doesNotMatch(prepare, /waitForMain|attempts: scheduled|download-artifact/);
  assert.match(prepare, /ref: refs\/heads\/main[\s\S]*checkoutSha: .*"rev-parse", "HEAD"[\s\S]*if: steps.check.outputs.sha != ''\s+run: \|\s+npm ci/);
  assert.doesNotMatch(daily, /ref: .*\$\{\{/);
  assert.match(start, /actions: write/);
  assert.match(start, /event_name == 'schedule'.*event_name == 'workflow_run'[\s\S]*run_attempt == '1'.*outputs.request != ''/);
  assert.match(start, /ready: process.env.READY === "true"/);
  assert.doesNotMatch(start, /npm ci/);
  const push = workflow("prepare-release");
  assert.match(push, /EXPECTED_MAIN_SHA: .*inputs.expected_main_sha/);
  assert.match(push, /git rev-parse origin\/main.*!= "\$EXPECTED_MAIN_SHA"[\s\S]*exit 1[\s\S]*git push/);
  const finish = workflow("release").split("\n  announce-finish:")[1];
  assert.match(finish, /needs: .*shipped/);
  assert.match(finish, /--paginate --slurp/);
  assert.match(finish, /"\$SHIPPED" != success/);
});
