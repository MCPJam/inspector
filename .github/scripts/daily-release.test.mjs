import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { activeRunUrl, checkMain, dailyReleaseDecision, startDaily, waitForMain } from "./daily-release.mjs";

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
  eventName: "schedule", ref: "refs/heads/main", repo: { owner: "MCPJam", repo: "inspector" },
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
    await assert.rejects(waitForMain({
      check: () => checkMain(github, context.repo), attempts: 41,
      onHold: assert.fail, sleep: assert.fail,
    }), new RegExp(conclusion));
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

function fixture({ tip = sha, tests = [green], staging = [green], jobs = smoke, starts = [], releases = [] } = {}) {
  const calls = [];
  const runs = {
    "main-tests.yml": tests, "deploy-staging.yml": staging,
    "prepare-release.yml": starts, "release.yml": releases,
  };
  const github = {
    rest: {
      repos: { getBranch: async () => ({ data: { commit: { sha: tip } } }) },
      actions: {
        listWorkflowRuns: async ({ workflow_id }) => ({ data: { workflow_runs: runs[workflow_id] } }),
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
  return { github, context, sha, since, calls };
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

test("refuses manual or fork events, a moving tip, stale results and overlapping starts", async () => {
  for (const input of [
    { ...fixture(), context: { ...context, eventName: "workflow_dispatch" } },
    { ...fixture(), context: { ...context, ref: "refs/heads/topic" } },
    { ...fixture(), context: { ...context, repo: { owner: "fork", repo: "inspector" } } },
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
    fixture({ starts: [{ status: "queued", html_url: "other" }] }),
    fixture({ releases: [{ ...green, created_at: since }] }),
  ]) {
    await assert.rejects(startDaily(input));
    assert.deepEqual(input.calls, []);
  }
});

test("reports red once and rechecks the new commit after a fix", async () => {
  const { github } = fixture({ jobs: [...smoke.slice(0, 2), { ...smoke[2], conclusion: "failure" }] });
  const red = await checkMain(github, context.repo);
  const checks = [red, red, { sha: "fixed", holds: [] }];
  const holds = [];
  const result = await waitForMain({
    check: () => checks.shift(), attempts: 3, sleep: async () => {}, onHold: reason => holds.push(reason),
  });
  assert.equal(result, "fixed");
  assert.equal(holds.length, 1);
  assert.match(holds[0], /smoke \/ e2e failure/);
  await assert.rejects(waitForMain({
    check: () => red, attempts: 1, onHold: () => {},
  }), /Daily release blocked/);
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
  assert.match(prepare, /ref: refs\/heads\/main[\s\S]*git rev-parse HEAD.*!= "\$EXPECTED_SHA"[\s\S]*exit 1[\s\S]*npm ci/);
  assert.match(start, /actions: write/);
  assert.match(start, /event_name == 'schedule'.*run_attempt == '1'.*ready == 'true'/);
  assert.doesNotMatch(start, /npm ci/);
  const push = workflow("prepare-release");
  assert.match(push, /EXPECTED_MAIN_SHA: .*inputs.expected_main_sha/);
  assert.match(push, /git rev-parse origin\/main.*!= "\$EXPECTED_MAIN_SHA"[\s\S]*exit 1[\s\S]*git push/);
  const finish = workflow("release").split("\n  announce-finish:")[1];
  assert.match(finish, /needs: .*shipped/);
  assert.match(finish, /--paginate --slurp/);
  assert.match(finish, /"\$SHIPPED" != success/);
});
