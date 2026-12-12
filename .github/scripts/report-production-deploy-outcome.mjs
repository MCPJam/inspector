import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readReleaseWebappIntent } from "./release-webapp-intent.mjs";

const PRODUCTION_REPOSITORY = "MCPJam/inspector";
const RELEASE_WEBAPP_CALL = "deploy-webapp";
const RELEASE_WEBAPP_DEPLOY = "deploy-webapp / deploy";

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
        { name: RELEASE_WEBAPP_DEPLOY, required: false },
        {
          name: "deploy-webapp / smoke / smoke",
          requiredAfter: RELEASE_WEBAPP_DEPLOY,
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
      jobs: [{ name: "Deploy to Railway", requiredStep: "Deploy" }],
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
]);

const PRODUCTION_WORKFLOWS_BY_NAME = new Map(
  [...PRODUCTION_WORKFLOWS].map(([path, workflow]) => [
    workflow.name,
    { path, ...workflow },
  ]),
);
const PRODUCTION_WORKFLOW_EVENTS = new Set(
  [...PRODUCTION_WORKFLOWS.values()].flatMap(({ events }) => events),
);

function candidateRun(event, repository) {
  const run = event?.workflow_run;
  if (
    !run ||
    repository !== PRODUCTION_REPOSITORY ||
    event?.repository?.full_name !== repository ||
    run.head_repository?.full_name !== repository ||
    run.head_branch !== "main" ||
    !PRODUCTION_WORKFLOW_EVENTS.has(run.event)
  ) {
    return null;
  }
  return run;
}

function candidateWorkflow(run, metadata) {
  const workflow = PRODUCTION_WORKFLOWS_BY_NAME.get(metadata?.name);
  if (
    metadata?.id !== run.workflow_id ||
    !workflow ||
    metadata.path !== workflow.path ||
    !workflow.events.includes(run.event)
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

function supersededByWebappSkip(job, bare) {
  return (
    bare?.conclusion === "skipped" &&
    Number.isSafeInteger(bare.run_attempt) &&
    job?.run_attempt < bare.run_attempt
  );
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
  const read = () =>
    fetchImpl(new URL(path, baseUrl), {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": "2022-11-28",
      },
    });
  let response = await read();
  if ([502, 503, 504].includes(response.status)) {
    // Retry only this read. A retry of the Slack POST could duplicate a page.
    await response.body?.cancel();
    await new Promise((resolve) => setTimeout(resolve, 1000));
    response = await read();
  }
  if (!response.ok) {
    throw new Error(
      `GitHub Actions API request failed with HTTP ${response.status}`,
    );
  }
  return response.json();
}

export function buildDeploymentNotification(
  event,
  { repository, serverUrl, workflowPath, jobs, releaseWebappIntent = "unknown" },
) {
  const run = candidateRun(event, repository);
  const workflow = PRODUCTION_WORKFLOWS.get(workflowPath);
  if (
    !run ||
    !workflow ||
    !workflow.events.includes(run.event) ||
    !Array.isArray(jobs) ||
    !Number.isSafeInteger(run.id) ||
    run.id < 1
  ) {
    return null;
  }

  const webappRequested =
    workflow.name === "Release" && releaseWebappIntent === "requested";
  if (workflow.name === "Release") {
    const bare = jobs.find((job) => job.name === RELEASE_WEBAPP_CALL);
    const deploy = jobs.find((job) => job.name === RELEASE_WEBAPP_DEPLOY);
    const unknownReplacement =
      releaseWebappIntent === "unknown" &&
      (!deploy || supersededByWebappSkip(deploy, bare));
    // Keep prior notices if all we have is a bare skip with unknown intent.
    // A later nested deploy independently establishes a new call lineage.
    if (!unknownReplacement) {
      jobs = jobs.filter(
        (job) =>
          !job.name.startsWith(RELEASE_WEBAPP_CALL + " / ") ||
          !supersededByWebappSkip(job, bare),
      );
    }
    if (
      webappRequested &&
      bare?.conclusion === "skipped" &&
      !jobs.some((job) => job.name === RELEASE_WEBAPP_DEPLOY)
    ) {
      jobs.push({ ...bare, name: RELEASE_WEBAPP_DEPLOY });
    }
  }

  const problems = [];
  for (const expectedJob of workflow.jobs) {
    const job = jobs.find((item) => item.name === expectedJob.name);
    const expected =
      (webappRequested && expectedJob.name === RELEASE_WEBAPP_DEPLOY) ||
      isExpectedJob(expectedJob, jobs);
    // Discord can finish green when its provisioning guard skips the rollout.
    const stepName = job?.conclusion === "success" && expectedJob.requiredStep;
    const outcome = stepName
      ? job.steps?.find((step) => step.name === stepName)
      : job;
    const name = stepName
      ? `${expectedJob.name} / ${stepName}`
      : expectedJob.name;
    if (!outcome) {
      if (expected) problems.push({ name, outcome: "was not reported" });
      continue;
    }
    if (outcome.conclusion === "success") continue;
    if (outcome.conclusion === "skipped") {
      if (expected) problems.push({ name, outcome: "was skipped" });
      continue;
    }
    problems.push({ name, outcome: "did not complete successfully" });
  }

  if (problems.length === 0) return null;

  const baseUrl = httpsBaseUrl(serverUrl);
  if (!baseUrl) return null;
  const runUrl = new URL(
    `/${PRODUCTION_REPOSITORY}/actions/runs/${run.id}`,
    baseUrl,
  );
  if (Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0) {
    runUrl.pathname += `/attempts/${run.run_attempt}`;
  }
  const details = problems
    .map(({ name, outcome }) => `\`${name}\` ${outcome}`)
    .join("; ");
  return {
    kind: problems.some(({ outcome }) => outcome !== "was skipped")
      ? "failed"
      : "skipped",
    text: `:rotating_light: *${workflow.name}* production deployment: ${details}.\n<${runUrl.href}|View workflow run>`,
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
  const run = candidateRun(event, repository);
  if (!run) return null;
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
  const metadata = await getGitHubJson(
    `${prefix}/workflows/${run.workflow_id}`,
    { apiUrl, token, fetchImpl },
  );
  const candidate = candidateWorkflow(run, metadata);
  if (!candidate) return null;

  const jobsByName = new Map();
  const preflights = [];
  for (let attempt = run.run_attempt; attempt >= 1; attempt -= 1) {
    const jobs = [];
    let page = 1;
    let totalCount = 0;
    do {
      // Use 30-job pages to avoid gateway failures seen with larger attempt histories.
      const jobPage = await getGitHubJson(
        `${prefix}/runs/${run.id}/attempts/${attempt}/jobs?per_page=30&page=${page}`,
        { apiUrl, token, fetchImpl },
      );
      if (
        !Array.isArray(jobPage.jobs) ||
        !Number.isSafeInteger(jobPage.total_count)
      ) {
        throw new Error(
          "GitHub Actions returned an invalid deployment job list",
        );
      }
      totalCount = jobPage.total_count;
      if (jobPage.jobs.length === 0 && jobs.length < totalCount) {
        throw new Error(
          "GitHub Actions returned an incomplete deployment job list",
        );
      }
      jobs.push(...jobPage.jobs);
      page += 1;
    } while (jobs.length < totalCount);

    if (candidate.workflow.name === "Release") {
      const entries = jobs.filter((job) => job.name === "preflight");
      if (entries.length > 0) {
        preflights.push({
          attempt,
          job: entries.length === 1 ? entries[0] : null,
        });
      }
    }
    for (const job of jobs) {
      if (!jobsByName.has(job.name)) {
        jobsByName.set(job.name, { ...job, run_attempt: attempt });
      }
    }
  }

  let releaseWebappIntent = "unknown";
  if (candidate.workflow.name === "Release") {
    const bare = jobsByName.get(RELEASE_WEBAPP_CALL);
    const nested = jobsByName.get(RELEASE_WEBAPP_DEPLOY);
    const deploy = supersededByWebappSkip(nested, bare) ? undefined : nested;
    if (!deploy || deploy.conclusion === "skipped") {
      const relevantAttempt =
        deploy?.run_attempt ??
        (bare?.conclusion === "skipped" ? bare.run_attempt : run.run_attempt);
      const preflight = preflights.find(({ attempt }) => attempt <= relevantAttempt);
      if (preflight?.job) {
        releaseWebappIntent = await readReleaseWebappIntent(
          run,
          preflight.job,
          preflight.attempt,
          { apiUrl, token, fetchImpl },
        );
      }
    }
  }
  return buildDeploymentNotification(event, {
    releaseWebappIntent,
    repository,
    serverUrl,
    workflowPath: candidate.workflow.path,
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
