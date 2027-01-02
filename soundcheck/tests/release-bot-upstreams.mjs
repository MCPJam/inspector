import { recoveryUpstream } from "./recovery-upstreams.mjs";
// Loaded only by the isolated next start process in the auth smoke test.
const realFetch = globalThis.fetch;
const claimed = new Set();
let attempt = 1;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const recovery = recoveryUpstream(url, init);
  if (recovery) return recovery;
  if (url.hostname === "slack.com") {
    if (url.pathname === "/api/reactions.get") {
      const ts = url.searchParams.get("timestamp");
      const restricted = ts.endsWith(".000004");
      return Response.json({
        ok: true,
        channel: "fixture-channel",
        type: "message",
        message: {
          user: restricted ? "U789" : "fixture-operator",
          team: "T123",
          ts,
          text: restricted
            ? "Deploy the webapp, <@fixture-bot>."
            : "The staged MCP build is the one we want in production now, <@fixture-bot>."
        }
      });
    }
    if (url.pathname === "/api/reactions.add") {
      const ts = new URLSearchParams(init.body).get("timestamp");
      const response = claimed.has(ts)
        ? { ok: false, error: "already_reacted" }
        : { ok: true };
      claimed.add(ts);
      return Response.json(response);
    }
  }
  if (url.hostname === "api.github.com") {
    const repo = "/repos/MCPJam/inspector";
    const sha = "a".repeat(40);
    const run = {
      head_sha: sha,
      head_branch: "main",
      head_repository: { full_name: "MCPJam/inspector" },
      run_attempt: attempt,
      event: "push",
      status: "completed",
      conclusion: "success",
      created_at: "2026-01-01T00:00:00Z",
      path: ".github/workflows/main-tests.yml"
    };
    if (url.pathname === repo + "/commits/main") return Response.json({ sha });
    if (url.pathname === repo + "/actions/runs/123")
      return Response.json({ ...run, id: 123, conclusion: "failure" });
    if (url.pathname === repo + "/actions/runs/124")
      return Response.json({
        ...run,
        id: 124,
        status: "in_progress",
        conclusion: null
      });
    if (url.pathname === repo + "/actions/runs/123/jobs") {
      return Response.json({
        total_count: 1,
        jobs: [
          {
            id: 1,
            name: "unit",
            conclusion: "failure",
            steps: [{ name: "Set up job", conclusion: "failure" }]
          }
        ]
      });
    }
    if (url.pathname === repo + "/actions/runs/124/jobs")
      return Response.json({ total_count: 0, jobs: [] });
    if (
      url.pathname === repo + "/actions/runs/123/rerun-failed-jobs" &&
      init.method === "POST"
    ) {
      attempt++;
      return new Response(null, { status: 201 });
    }
    if (
      url.pathname === repo + "/actions/runs/124/cancel" &&
      init.method === "POST"
    )
      return new Response(null, { status: 202 });
    if (url.pathname.endsWith("/runs")) {
      const rows = url.searchParams.has("head_sha")
        ? [
            {
              ...run,
              id: 125,
              path: url.pathname
                .replace(repo + "/actions/", ".github/")
                .slice(0, -5)
            }
          ]
        : [];
      return Response.json({ workflow_runs: rows });
    }
    if (url.pathname === repo + "/actions/runs/125/jobs")
      return Response.json({
        total_count: 3,
        jobs: ["deploy", "smoke / smoke", "smoke / e2e"].map((name, id) => ({
          id,
          name,
          conclusion: "success"
        }))
      });
    if (
      url.pathname ===
        repo + "/actions/workflows/deploy-webapp.yml/dispatches" &&
      init.method === "POST"
    ) {
      const { inputs, ref } = JSON.parse(init.body);
      if (
        ref === "main" &&
        inputs.ref === sha &&
        inputs.require_staging_green === "true"
      )
        return new Response(null, { status: 204 });
    }
    const expected =
      "/repos/MCPJam/inspector/actions/workflows/deploy-mcp-prod.yml/dispatches";
    if (url.pathname === expected && init?.method === "POST") {
      const body = JSON.parse(init.body);
      if (
        body.ref === "main" &&
        body.inputs.requested_by === "Release bot" &&
        Object.keys(body.inputs).length === 1
      )
        return new Response(null, { status: 204 });
    }
  }
  if (url.hostname === "127.0.0.1" || url.hostname === "localhost")
    return realFetch(input, init);
  throw new Error("Unexpected upstream request in the Soundcheck fixture");
};
