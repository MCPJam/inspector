import { createHmac } from "node:crypto";
// Sanitized first-attempt release shapes. All requests stay in the fixture.
const sha = "a".repeat(40);
const inspector = "/repos/MCPJam/inspector";
const backend = "/repos/MCPJam/mcpjam-backend";
export const reruns = [];
let mode;
let reply;
let claimed;
const json = (data) => Response.json(data);
const step = (name, conclusion = "failure") => ({ name, conclusion });
function releaseJobs() {
  const jobs = [];
  const add = (name, conclusion = "success", steps) =>
    jobs.push({
      id: jobs.length + 1,
      name,
      status: "completed",
      conclusion,
      steps
    });
  for (const name of [
    "preflight",
    "tests / Test scope",
    "build-and-test / Build scope",
    "verified",
    "staging",
    "build-packages",
    "catalog-parity",
    "local-harness-contract",
    "harness-consistency",
    "build-mac / build-mac",
    "build-windows / make-windows",
    "docker-release / Build amd64",
    "docker-release / Build arm64"
  ])
    add(name);
  if (mode !== 7) add("ready");
  for (const name of [
    "publish-python",
    "publish-evals-action",
    "docker-publish",
    "finalize",
    "byoc-candidate"
  ])
    add(name, "skipped");
  add("shipped", "failure", [step("Require that this run shipped")]);
  if ([1, 2, 15].includes(mode)) {
    add("deploy-backend-prod", "failure", [
      step(
        mode === 1
          ? "Dispatch and wait for backend production deployment"
          : "Set up job"
      )
    ]);
    for (const name of [
      "publish-packages",
      "deploy-webapp",
      "deploy-slack-app",
      "roll-out-hosted-template"
    ])
      add(name, "skipped");
  } else {
    for (const name of [
      "deploy-backend-prod",
      "deploy-webapp / deploy",
      "deploy-webapp / smoke / smoke",
      "deploy-slack-app / Deploy to Railway",
      "roll-out-hosted-template"
    ])
      add(name);
    add("publish-packages", "failure", [
      step("Publish the evaluators and the SDK first"),
      step("Publish package set", mode === 8 ? "success" : "skipped")
    ]);
  }
  return { jobs, total_count: jobs.length };
}

export function recoveryUpstream(url, init) {
  const ts =
    url.searchParams.get("timestamp") ??
    new URLSearchParams(init?.body).get("timestamp");
  const root = "1700000000.000123";
  if (url.hostname === "slack.com" && ts === root) {
    return json({
      ok: true,
      channel: "fixture-channel",
      type: "message",
      message: {
        ts,
        user: "fixture-bot",
        bot_id: "fixture",
        reply_count: !reply ? 1 : mode === 20 ? 4 : 3,
        latest_reply: mode === 21 ? "1799000000.000009" : reply
      }
    });
  }
  if (url.hostname === "slack.com" && ts?.split(".")[1]?.startsWith("8")) {
    mode = Number(ts.split(".")[1].slice(1));
    if (url.pathname.endsWith("add")) {
      claimed = true;
      return;
    }
    if (ts !== reply) claimed = false;
    reply = ts;
    return json({
      ok: true,
      channel: "fixture-channel",
      type: "message",
      message: {
        ts,
        user: mode === 10 ? "stranger" : "fixture-operator",
        thread_ts: root,
        text:
          mode === 28
            ? "Thanks for the update"
            : mode === 2
              ? "Retry the failed release"
              : "Go ahead"
      }
    });
  }
  if (url.hostname === "slack.com" && ts?.split(".")[1]?.startsWith("7")) {
    if (url.pathname.endsWith("add")) return;
    const signature = createHmac("sha256", "fixture-verifier")
      .update(
        [
          "resume",
          "fixture-channel",
          "fixture-bot",
          root,
          1,
          501,
          1,
          mode === 11 ? "b".repeat(40) : sha
        ].join(":")
      )
      .digest("hex")
      .slice(0, 32);
    return json({
      ok: true,
      channel: "fixture-channel",
      type: "message",
      message: {
        ts,
        thread_ts: mode === 22 ? "1700000000.000456" : root,
        user: "fixture-bot",
        bot_id: "fixture",
        text:
          mode === 23
            ? "Can I send a summary?"
            : "Resume failed jobs for Inspector release 501, attempt 1 at aaaaaaaaaaaa? Reply here to confirm. Reference: " +
              signature
      }
    });
  }
  if (!mode && url.pathname.endsWith("/runs/501")) mode = 4;
  if (!mode && !url.pathname.endsWith("/release.yml/runs")) return;
  const path = decodeURIComponent(url.pathname);
  if (url.hostname === "registry.npmjs.org") {
    const name = path.split("/").slice(1, 3).join("/");
    const visible =
      !(mode === 18 || (mode === 19 && claimed)) &&
      ["@mcpjam/sdk", "@mcpjam/evaluators"].includes(name);
    const version = visible ? "2.0.0" : "1.0.0";
    const manifest = {
      name,
      version,
      gitHead: sha,
      dist: { integrity: "fixture" }
    };
    if (path.endsWith("/2.0.0"))
      return visible ? json(manifest) : new Response(null, { status: 404 });
    if (mode === 6 && name === "@mcpjam/sdk")
      return new Response(null, { status: 503 });
    if (mode === 16 && name === "@mcpjam/sdk")
      return json({
        name,
        versions: { "1.0.0": { version: "1.0.0" } },
        "dist-tags": { latest: "1.0.0" }
      });
    return json({
      name,
      versions: { [version]: manifest },
      "dist-tags": { latest: version }
    });
  }
  if (url.hostname !== "api.github.com") return;
  if (init.method === "POST") {
    if (
      path !== inspector + "/actions/runs/501/rerun-failed-jobs" ||
      init.body ||
      !claimed
    )
      throw Error("Wrong dispatch");
    reruns.push(mode);
    if (mode === 12) throw Error("Lost receipt");
    return new Response(null, { status: 201 });
  }
  const run = (id, file, event = "push", repo = inspector) => ({
    head_sha: sha,
    head_branch: "main",
    head_repository: { full_name: repo.slice(7) },
    id,
    updated_at: "2025-01-01T00:00:00Z",
    run_attempt: 1,
    event,
    status: "completed",
    conclusion: "success",
    path: ".github/workflows/" + file + ".yml"
  });
  const release = {
    ...run(501, "release", "workflow_dispatch"),
    conclusion: "failure",
    run_number: 5,
    run_attempt: mode === 9 && claimed ? 2 : 1
  };
  if (path.endsWith("/commits/main"))
    return json({ sha: mode === 13 ? "b".repeat(40) : sha });
  if (path.endsWith("/runs/501")) {
    if (mode === 9 && claimed) claimed = false;
    return json(release);
  }
  if (path.endsWith("/runs/501/jobs")) {
    const { jobs } = releaseJobs();
    for (let i = 0; i < 101; i++)
      jobs.unshift({
        id: 1000 + i,
        name: "matrix " + i,
        status: "completed",
        conclusion: "success"
      });
    const offset = (Number(url.searchParams.get("page")) - 1) * 50;
    return json({
      jobs: jobs.slice(offset, offset + 50),
      total_count: jobs.length + (mode === 29 ? 1 : 0)
    });
  }
  if (path.includes("/contents/.github/")) {
    const pins = {
      "release.yml": "1".repeat(40),
      "publish-dependencies-first.mjs": "2".repeat(40),
      "dependency-publish-evidence.mjs": "3".repeat(40)
    };
    return json({
      sha: mode === 24 ? "a".repeat(40) : pins[path.split("/").at(-1)]
    });
  }
  if (path.includes("/compare/")) return json({ status: "ahead" });
  if (path.includes("/contents/")) {
    const name = "@mcpjam/" + path.split("/").at(-2).replace("mcpjam-", "");
    return json({
      content: Buffer.from(
        JSON.stringify({
          name,
          version:
            mode !== 25 && url.searchParams.get("ref") === "b".repeat(40)
              ? "1.0.0"
              : "2.0.0"
        })
      ).toString("base64")
    });
  }
  if (path.endsWith("/git/matching-refs/tags/v2.0.0"))
    return json(mode === 17 ? [{}] : []);
  if (path.endsWith("/actions/runs")) {
    const rows =
      mode === 14 && claimed && path.startsWith(backend)
        ? [run(800, "deploy-production", "repository_dispatch", backend)]
        : [];
    return json({ total_count: rows.length, workflow_runs: rows });
  }
  if (path.endsWith("/runs")) {
    const file = path.split("/").at(-2).split(".")[0];
    if (file === "release" && url.searchParams.get("per_page") === "2") {
      const previous = {
        ...run(500, "release", "workflow_dispatch"),
        head_sha: "b".repeat(40),
        run_number: mode === 26 ? 3 : 4
      };
      return json({ workflow_runs: [release, previous] });
    }
    if (file === "release" && mode === 27 && claimed)
      return json({ workflow_runs: [{ ...release, id: 502 }] });
    const current =
      file === "release"
        ? release
        : file === "test"
          ? run(503, file, "push", backend)
          : file === "deploy-staging"
            ? path.startsWith(backend)
              ? run(504, file, "push", backend)
              : run(502, file)
            : null;
    return json({ workflow_runs: current ? [current] : [] });
  }
  if (path.endsWith("/jobs")) {
    const names = path.endsWith("502/jobs")
      ? ["deploy", "smoke / smoke", "smoke / e2e"]
      : path.endsWith("503/jobs")
        ? ["test"]
        : ["deploy-staging"];
    const jobs = names.map((name, i) => ({
      id: i + 1,
      name,
      status: "completed",
      conclusion:
        (name === "smoke / e2e" && [1, 3].includes(mode)) ||
        (mode === 15 && name === "test")
          ? "failure"
          : "success"
    }));
    return json({ jobs, total_count: jobs.length });
  }
  throw Error("Unexpected recovery read");
}
