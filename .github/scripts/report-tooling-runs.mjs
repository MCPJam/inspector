import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Preview workflows whose failures are posted to the team's tooling channel.
// Ones that run every few minutes often fail once and recover on the next
// run, so they post only after `after` failed runs on main in a row. Each
// streak posts once when it reaches `after` and once when a run succeeds.
// `warnOffMain` workflows also post when a dispatch from another branch
// succeeds, because that branch is now live.
export const TOOLING_WORKFLOWS = new Map([
  ['Jamroom previews', { path: '.github/workflows/jamroom-preview.yml', after: 3 }],
  ['Preview watchdog', { path: '.github/workflows/preview-watchdog.yml', after: 3 }],
  ['Preview reaper', { path: '.github/workflows/preview-reaper.yml', after: 2 }],
  [
    'Deploy preview router',
    { path: '.github/workflows/deploy-preview-router.yml', after: 1, warnOffMain: true },
  ],
]);
const REPOSITORY = 'MCPJam/inspector';
// Cancelled and skipped runs say nothing about whether the tool works.
const FAILED = new Set(['failure', 'timed_out', 'startup_failure']);
const COUNTED = new Set(['success', ...FAILED]);

export function candidateRun(event, repository) {
  const run = event?.workflow_run;
  const workflow = TOOLING_WORKFLOWS.get(run?.name);
  if (
    repository !== REPOSITORY ||
    event?.repository?.full_name !== repository ||
    run?.head_repository?.full_name !== repository ||
    run.event?.startsWith('pull_request') ||
    !workflow ||
    !COUNTED.has(run.conclusion) ||
    !Number.isSafeInteger(run.id) ||
    !Number.isSafeInteger(run.workflow_id) ||
    typeof run.created_at !== 'string' ||
    typeof run.head_branch !== 'string'
  ) {
    return null;
  }
  const offMain = run.head_branch !== 'main';
  if (offMain && !(workflow.warnOffMain && run.event === 'workflow_dispatch')) return null;
  return { run, offMain, workflow: { name: run.name, ...workflow } };
}

// Branch names are author-chosen; keep them from forming Slack links or
// breaking out of the code span.
function slackText(value) {
  return value
    .replace(/[`\n\r]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function leadingFailures(runs) {
  const index = runs.findIndex((run) => !FAILED.has(run.conclusion));
  return index === -1 ? runs.length : index;
}

// `earlier` holds the workflow's completed runs on main before this one,
// newest first.
export function buildToolingNotification(candidate, earlier, serverUrl) {
  const { run, offMain, workflow } = candidate;
  const url = new URL(`/${REPOSITORY}/actions/runs/${run.id}`, serverUrl);
  if (offMain) {
    if (run.conclusion !== 'success') return null;
    return `:warning: *${workflow.name}* deployed branch \`${slackText(run.head_branch)}\`, not main. Dispatch it from main to put main back.\n<${url.href}|View run>`;
  }
  const previous = earlier.filter(
    (item) => COUNTED.has(item.conclusion) && item.id !== run.id
  );
  const failedBefore = leadingFailures(previous);
  if (FAILED.has(run.conclusion)) {
    if (failedBefore + 1 !== workflow.after) return null;
    const what = workflow.after === 1 ? 'failed' : `failed ${workflow.after} runs in a row`;
    return `:warning: *${workflow.name}* ${what} on main.\n<${url.href}|View the latest run>`;
  }
  if (failedBefore >= workflow.after) {
    return `:white_check_mark: *${workflow.name}* recovered on main.\n<${url.href}|View run>`;
  }
  return null;
}

async function getGitHubJson(path, { apiUrl, token, fetchImpl }) {
  const base = new URL(apiUrl.endsWith('/') ? apiUrl : `${apiUrl}/`);
  if (base.protocol !== 'https:' || !token) {
    throw new Error('GitHub Actions API configuration is required');
  }
  const response = await fetchImpl(new URL(path, base), {
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': '2022-11-28',
    },
  });
  if (!response.ok) {
    throw new Error(`GitHub Actions API request failed with HTTP ${response.status}`);
  }
  return response.json();
}

export async function fetchToolingNotification(
  event,
  { repository, serverUrl, apiUrl, token, fetchImpl = fetch }
) {
  const candidate = candidateRun(event, repository);
  if (!candidate) return null;
  const { run, workflow } = candidate;
  const prefix = `repos/${repository}/actions`;
  const options = { apiUrl, token, fetchImpl };
  const registered = await getGitHubJson(`${prefix}/workflows/${run.workflow_id}`, options);
  if (registered.name !== workflow.name || registered.path !== workflow.path) return null;
  if (candidate.offMain) return buildToolingNotification(candidate, [], serverUrl);
  const query = new URLSearchParams({
    branch: 'main',
    status: 'completed',
    created: `<${run.created_at}`,
    per_page: '20',
  });
  const { workflow_runs: earlier } = await getGitHubJson(
    `${prefix}/workflows/${run.workflow_id}/runs?${query}`,
    options
  );
  if (!Array.isArray(earlier)) throw new Error('GitHub Actions returned an invalid run list');
  return buildToolingNotification(candidate, earlier, serverUrl);
}

export async function postSlackNotification({ token, channel, text, fetchImpl = fetch }) {
  if (!token || typeof channel !== 'string' || !/^[CG][A-Z0-9]+$/.test(channel)) {
    throw new Error('SLACK_DEPLOYS_BOT_TOKEN and SLACK_TOOLING_CHANNEL are required');
  }
  const response = await fetchImpl('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({ channel, text, unfurl_links: false, unfurl_media: false }),
  });
  if (!response.ok) throw new Error(`Slack notification failed with HTTP ${response.status}`);
  const result = await response.json();
  if (result.ok !== true) throw new Error('Slack rejected the notification');
}

async function main() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const text = await fetchToolingNotification(event, {
    repository: process.env.GITHUB_REPOSITORY,
    serverUrl: process.env.GITHUB_SERVER_URL,
    apiUrl: process.env.GITHUB_API_URL,
    token: process.env.GITHUB_TOKEN,
  });
  if (!text) return;
  await postSlackNotification({
    token: process.env.SLACK_DEPLOYS_BOT_TOKEN,
    channel: process.env.SLACK_TOOLING_CHANNEL,
    text,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
