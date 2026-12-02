import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const PRODUCTION_REPOSITORY = "MCPJam/inspector";

const PRODUCTION_WORKFLOWS = new Map([
  [
    ".github/workflows/release.yml",
    {
      name: "Release",
      events: ["workflow_dispatch"],
      jobs: [
        { name: "publish-evals-action", required: false },
        { name: "publish-packages", required: false },
        { name: "docker-release / prepare", required: false },
        { name: "docker-release / Build amd64", required: false },
        { name: "docker-release / Build arm64", required: false },
        { name: "docker-release / publish", required: false },
        { name: "docker-publish / prepare", required: false },
        { name: "docker-publish / publish", required: false },
        { name: "build-mac / build-mac", required: false },
        { name: "build-windows / make-windows", required: false },
        { name: "finalize", required: false },
        { name: "shipped", required: false },
        { name: "deploy-backend-prod", required: false },
        { name: "deploy-webapp / deploy", required: false },
        {
          name: "deploy-webapp / smoke / smoke",
          requiredAfter: "deploy-webapp / deploy",
        },
        {
          name: "deploy-slack-app / Deploy to Railway",
          requiredAfter: "deploy-webapp / smoke / smoke",
        },
        {
          name: "roll-out-hosted-template",
          requiredAfter: "deploy-webapp / smoke / smoke",
        },
      ],
    },
  ],
  [
    ".github/workflows/deploy-webapp.yml",
    {
      name: "Deploy Webapp",
      events: ["workflow_dispatch"],
      jobs: [{ name: "deploy" }],
    },
  ],
  [
    ".github/workflows/deploy-mcp-prod.yml",
    {
      name: "Deploy MCP Production",
      events: ["workflow_dispatch"],
      jobs: [
        {
          name: "deploy",
          gatedBy: ["verify-staging", "eval-gate / run-suite"],
        },
      ],
    },
  ],
  [
    ".github/workflows/deploy-slack-app.yml",
    {
      name: "Deploy Slack app",
      events: ["push", "workflow_dispatch"],
      jobs: [{ name: "Deploy to Railway" }],
    },
  ],
  [
    ".github/workflows/deploy-discord-app.yml",
    {
      name: "Deploy Discord app",
      events: ["push", "workflow_dispatch"],
      jobs: [{ name: "Deploy to Railway" }],
    },
  ],
  [
    ".github/workflows/deploy-soundcheck.yml",
    {
      name: "Deploy Soundcheck",
      events: ["push", "workflow_dispatch"],
      jobs: [{ name: "Deploy to Railway" }],
    },
  ],
  [
    ".github/workflows/deploy-preview-router.yml",
    {
      name: "Deploy preview router",
      events: ["push", "workflow_dispatch"],
      jobs: [{ name: "deploy" }],
    },
  ],
]);

const PRODUCTION_WORKFLOWS_BY_NAME = new Map(
  [...PRODUCTION_WORKFLOWS].map(([path, workflow]) => [
    workflow.name,
    { path, ...workflow },
  ]),
);

function candidateWorkflow(event, repository) {
  const run = event?.workflow_run;
  const workflow = PRODUCTION_WORKFLOWS_BY_NAME.get(run?.name);
  if (
    !run ||
    repository !== PRODUCTION_REPOSITORY ||
    event?.repository?.full_name !== repository ||
    run.head_repository?.full_name !== repository ||
    run.head_branch !== "main" ||
    !workflow?.events.includes(run.event)
  ) {
    return null;
  }
  return { run, workflow };
}

function isExpectedJob(expectedJob, jobs) {
  if (expectedJob.required === false) return false;
  if (expectedJob.requiredAfter) {
    return jobs.some(
      (job) =>
        job.name === expectedJob.requiredAfter && job.conclusion === "success",
    );
  }
  if (expectedJob.gatedBy) {
    const [stagingName, evalGateName] = expectedJob.gatedBy;
    const staging = jobs.find((job) => job.name === stagingName);
    const evalGate = jobs.find((job) => job.name === evalGateName);
    if (staging && staging.conclusion !== "success") return false;
    if (evalGate && !["success", "skipped"].includes(evalGate.conclusion)) {
      return false;
    }
  }
  return true;
}

function httpsBaseUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    return null;
  }
  return url.href.endsWith("/") ? url : new URL(`${url.href}/`);
}

async function getGitHubJson(path, { apiUrl, token, fetchImpl }) {
  const baseUrl = httpsBaseUrl(apiUrl || "https://api.github.com");
  if (!baseUrl || typeof token !== "string" || token.length === 0) {
    throw new Error("GitHub Actions API configuration is required");
  }
  const response = await fetchImpl(new URL(path, baseUrl), {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
    },
  });
  if (!response.ok) {
    throw new Error(
      `GitHub Actions API request failed with HTTP ${response.status}`,
    );
  }
  return response.json();
}

export function buildDeploymentNotification(
  event,
  { repository, serverUrl, workflowPath, jobs },
) {
  const candidate = candidateWorkflow(event, repository);
  if (
    !candidate ||
    candidate.workflow.path !== workflowPath ||
    !Array.isArray(jobs) ||
    !Number.isSafeInteger(candidate.run.id) ||
    candidate.run.id < 1
  ) {
    return null;
  }

  const problems = [];
  for (const expectedJob of candidate.workflow.jobs) {
    const job = jobs.find((item) => item.name === expectedJob.name);
    const expected = isExpectedJob(expectedJob, jobs);
    if (!job) {
      if (expected) {
        problems.push({ name: expectedJob.name, outcome: "was not reported" });
      }
      continue;
    }
    if (job.conclusion === "success") continue;
    if (job.conclusion === "skipped") {
      if (expected) {
        problems.push({ name: expectedJob.name, outcome: "was skipped" });
      }
      continue;
    }
    problems.push({
      name: expectedJob.name,
      outcome: "did not complete successfully",
    });
  }

  if (problems.length === 0) return null;

  const baseUrl = httpsBaseUrl(serverUrl);
  if (!baseUrl) return null;
  const runUrl = new URL(
    `/${PRODUCTION_REPOSITORY}/actions/runs/${candidate.run.id}`,
    baseUrl,
  );
  const details = problems
    .map(({ name, outcome }) => `\`${name}\` ${outcome}`)
    .join("; ");
  return {
    kind: problems.some(({ outcome }) => outcome !== "was skipped")
      ? "failed"
      : "skipped",
    text: `:rotating_light: *${candidate.workflow.name}* production deployment: ${details}.\n<${runUrl.href}|View workflow run>`,
  };
}

export async function fetchDeploymentNotification(
  event,
  {
    repository,
    serverUrl,
    apiUrl = "https://api.github.com",
    token,
    fetchImpl = fetch,
  },
) {
  const candidate = candidateWorkflow(event, repository);
  if (!candidate) return null;
  const run = candidate.run;
  if (
    !Number.isSafeInteger(run.id) ||
    run.id < 1 ||
    !Number.isSafeInteger(run.workflow_id) ||
    run.workflow_id < 1 ||
    !Number.isSafeInteger(run.run_attempt) ||
    run.run_attempt < 1
  ) {
    throw new Error("GitHub workflow run identifiers are invalid");
  }

  const prefix = `repos/${PRODUCTION_REPOSITORY}/actions`;
  const workflow = await getGitHubJson(
    `${prefix}/workflows/${run.workflow_id}`,
    { apiUrl, token, fetchImpl },
  );
  if (
    workflow.id !== run.workflow_id ||
    workflow.name !== candidate.workflow.name ||
    workflow.path !== candidate.workflow.path
  ) {
    return null;
  }

  const jobs = [];
  let page = 1;
  let totalCount = null;
  do {
    const path =
      run.run_attempt > 1
        ? `${prefix}/runs/${run.id}/jobs?filter=all&per_page=100&page=${page}`
        : `${prefix}/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`;
    const jobPage = await getGitHubJson(path, {
      apiUrl,
      token,
      fetchImpl,
    });
    if (
      !Array.isArray(jobPage.jobs) ||
      !Number.isSafeInteger(jobPage.total_count)
    ) {
      throw new Error("GitHub Actions returned an invalid deployment job list");
    }
    totalCount ??= jobPage.total_count;
    jobs.push(...jobPage.jobs);
    if (run.run_attempt === 1) break;
    page += 1;
  } while (jobs.length < totalCount);

  if (jobs.length < totalCount) {
    throw new Error(
      "GitHub Actions returned an incomplete deployment job list",
    );
  }

  const jobsByName = new Map();
  for (const job of jobs) {
    if (
      run.run_attempt > 1 &&
      (!Number.isSafeInteger(job.run_attempt) ||
        job.run_attempt > run.run_attempt)
    ) {
      continue;
    }
    const previous = jobsByName.get(job.name);
    const jobAttempt = Number.isSafeInteger(job.run_attempt)
      ? job.run_attempt
      : 0;
    const previousAttempt = Number.isSafeInteger(previous?.run_attempt)
      ? previous.run_attempt
      : 0;
    if (!previous || jobAttempt >= previousAttempt) {
      jobsByName.set(job.name, job);
    }
  }

  return buildDeploymentNotification(event, {
    repository,
    serverUrl,
    workflowPath: workflow.path,
    jobs: [...jobsByName.values()],
  });
}

export async function postSlackNotification({
  token,
  channel,
  text,
  fetchImpl = fetch,
}) {
  if (
    typeof token !== "string" ||
    token.length === 0 ||
    typeof channel !== "string" ||
    !/^[CG][A-Z0-9]+$/.test(channel) ||
    typeof text !== "string" ||
    text.length === 0
  ) {
    throw new Error(
      "SLACK_DEPLOYS_BOT_TOKEN, SLACK_INFRA_CHANNEL and a notification are required",
    );
  }

  const response = await fetchImpl("https://slack.com/api/chat.postMessage", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({
      channel,
      text,
      unfurl_links: false,
      unfurl_media: false,
    }),
  });
  if (!response.ok) {
    throw new Error(
      `Slack deployment notification failed with HTTP ${response.status}`,
    );
  }
  const result = await response.json();
  if (result.ok !== true) {
    throw new Error("Slack rejected the deployment notification");
  }
}

async function main() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath) throw new Error("GITHUB_EVENT_PATH is required");
  const event = JSON.parse(readFileSync(eventPath, "utf8"));
  const notification = await fetchDeploymentNotification(event, {
    repository: process.env.GITHUB_REPOSITORY,
    serverUrl: process.env.GITHUB_SERVER_URL,
    apiUrl: process.env.GITHUB_API_URL,
    token: process.env.GH_TOKEN,
  });
  if (!notification) return;
  await postSlackNotification({
    token: process.env.SLACK_DEPLOYS_BOT_TOKEN,
    channel: process.env.SLACK_INFRA_CHANNEL,
    text: notification.text,
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  await main();
}
