const PLAN = "Compute release plan";
const PLAN_COMMAND =
  'node .github/scripts/release-plan.mjs "$RUNNER_TEMP/unpublished.json"';
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const MAX_LINE_LENGTH = 64 * 1024;
const GITHUB_API = "https://api.github.com";
const RELEASE_REPO = "MCPJam/inspector";
const RELEASE_PATH = ".github/workflows/release.yml";

function stepWindow(run, job, attempt) {
  if (
    run.repository?.full_name !== RELEASE_REPO ||
    run.head_repository?.full_name !== RELEASE_REPO ||
    run.head_branch !== "main" ||
    run.event !== "workflow_dispatch" ||
    run.status !== "completed" ||
    run.path !== RELEASE_PATH ||
    !Number.isSafeInteger(run.id) ||
    run.id < 1 ||
    !Number.isSafeInteger(run.run_attempt) ||
    !/^[a-f0-9]{40}$/.test(run.head_sha ?? "") ||
    !Number.isSafeInteger(attempt) ||
    attempt < 1 ||
    attempt > run.run_attempt ||
    job?.name !== "preflight" ||
    job.run_id !== run.id ||
    job.head_sha !== run.head_sha ||
    job.run_attempt !== attempt ||
    !Number.isSafeInteger(job.id) ||
    job.id < 1
  )
    return null;
  const steps = Array.isArray(job.steps)
    ? job.steps.filter((step) => step?.name === PLAN)
    : [];
  if (steps.length !== 1 || steps[0].conclusion !== "success") return null;
  const start = Date.parse(steps[0].started_at);
  const end = Date.parse(steps[0].completed_at);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end)
    return null;
  // GitHub rounds the Jobs API's step timestamps to seconds, unlike log lines.
  return { start, end: end + 1000 };
}

function githubLogStorage(location) {
  if (!location) return null;
  const url = new URL(location);
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    !/^[a-z0-9-]+\.(?:actions\.githubusercontent\.com|blob\.core\.windows\.net)$/.test(
      url.hostname,
    )
  )
    return null;
  return url;
}

function planFields(window) {
  let header,
    body,
    invalid = false,
    commandCount = 0;
  const fields = new Map();
  function field(key, value) {
    if (fields.has(key) || !["true", "false"].includes(value)) invalid = true;
    else fields.set(key, value === "true");
  }
  return {
    line(row) {
      const match =
        /^\uFEFF?(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z) (.*)$/.exec(
          row,
        );
      if (!match) return;
      const time = Date.parse(match[1]);
      if (!(time >= window.start && time < window.end)) return;
      const line = match[2].replace(/\x1b\[[\d;]*m/g, "");
      if (line === PLAN_COMMAND) {
        commandCount += 1;
        if (!header || header.env) invalid = true;
        else header.command = true;
        return;
      }
      if (line.startsWith("##[group]")) {
        if (header?.command) invalid = true;
        header = line.startsWith("##[group]Run ")
          ? { command: false, env: false }
          : undefined;
        body = false;
      } else if (line === "##[endgroup]") {
        body = header?.command && header.env;
        if (header?.command && !body) invalid = true;
        header = undefined;
      } else if (header?.command) {
        if (line.startsWith("##[")) invalid = true;
        if (line === "env:") {
          if (header.env) invalid = true;
          header.env = true;
        }
        if (line.startsWith("  DEPLOY_WEBAPP:")) {
          if (!header.env || !line.startsWith("  DEPLOY_WEBAPP: "))
            invalid = true;
          else field("input", line.slice("  DEPLOY_WEBAPP: ".length));
        }
      } else if (body) {
        for (const key of ["publish_inspector", "desktop_only"]) {
          if (line.startsWith(key + "="))
            field(key, line.slice(key.length + 1));
        }
      }
    },
    decision() {
      if (invalid || commandCount !== 1 || fields.size !== 3) return "unknown";
      const input = fields.get("input");
      const inspector = fields.get("publish_inspector");
      const desktop = fields.get("desktop_only");
      if ((inspector && desktop) || (input && !inspector && !desktop))
        return "unknown";
      return input && inspector ? "requested" : "not_requested";
    },
  };
}

async function parseLog(body, window) {
  const plan = planFields(window);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0,
    pending = "";
  function scan(text) {
    const lines = pending + text;
    let start = 0;
    let end;
    while ((end = lines.indexOf("\n", start)) !== -1) {
      if (end - start > MAX_LINE_LENGTH) return false;
      plan.line(lines.slice(start, end).replace(/\r$/, ""));
      start = end + 1;
    }
    pending = lines.slice(start);
    return pending.length <= MAX_LINE_LENGTH;
  }
  for await (const chunk of body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_LOG_BYTES || !scan(decoder.decode(chunk, { stream: true })))
      return "unknown";
  }
  if (!scan(decoder.decode())) return "unknown";
  plan.line(pending);
  return plan.decision();
}

export async function readReleaseWebappIntent(
  run,
  job,
  attempt,
  { apiUrl, token, fetchImpl },
) {
  try {
    const window = stepWindow(run, job, attempt);
    if (!window || new URL(apiUrl).href !== GITHUB_API + "/" || !token)
      return "unknown";
    const signal = AbortSignal.timeout(10_000);
    const request = { redirect: "manual", credentials: "omit", signal };
    const response = await fetchImpl(
      new URL(`/repos/${RELEASE_REPO}/actions/jobs/${job.id}/logs`, GITHUB_API),
      {
        ...request,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "x-github-api-version": "2022-11-28",
        },
      },
    );
    await response.body?.cancel();
    if (response.status !== 302) return "unknown";
    const storage = githubLogStorage(response.headers.get("location"));
    if (!storage) return "unknown";
    // A signed download URL authorizes the download itself, not a second bearer request.
    const download = await fetchImpl(storage, request);
    if (
      download.status !== 200 ||
      !download.body ||
      Number(download.headers.get("content-length")) > MAX_LOG_BYTES
    ) {
      await download.body?.cancel();
      return "unknown";
    }
    return await parseLog(download.body, window);
  } catch {
    // Optional intent evidence must not replace the job outcomes.
    return "unknown";
  }
}
