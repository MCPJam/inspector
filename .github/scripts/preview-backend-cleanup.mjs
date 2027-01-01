// Asks the backend to delete the Convex preview of each recently closed
// Inspector PR. Runs hourly from preview-reaper.yml, from main's code only.
//
// The backend deletes by branch name, so a branch is sent only when no open PR
// in either repo uses it, it is neither repo's default branch, and its PR is
// still closed. A failed lookup sends nothing for that PR and fails the run.
// No state is kept: a PR is sent again on each run while it is in the window,
// which the backend treats as a no-op once its preview is gone.

import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const HOUR = 3_600_000;
const MINUTE = 60_000;

function wholeNumber(env, name, fallback) {
  const value = env[name] ?? String(fallback);
  if (!/^[0-9]+$/.test(value)) throw new Error(`${name} must be a whole number`);
  return Number(value);
}

function required(env, name) {
  if (!env[name]) throw new Error(`${name} must be set`);
  return env[name];
}

async function github(fetchImpl, token, path, body) {
  const response = await fetchImpl(`https://api.github.com/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': '2022-11-28',
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GitHub request failed with HTTP ${response.status}`);
  return body ? null : response.json();
}

async function list(get, path) {
  const items = await get(path);
  if (!Array.isArray(items)) throw new Error('GitHub returned an invalid PR list');
  return items;
}

// Closed PRs, newest update first. `closed_at` is never after `updated_at`, so
// paging can stop at the first page that reaches back past the window.
async function closedSince(get, repo, since) {
  const pulls = [];
  for (let page = 1; ; page += 1) {
    const items = await list(
      get,
      `repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`
    );
    pulls.push(...items);
    if (items.length < 100 || Date.parse(items.at(-1).updated_at) < since) return pulls;
  }
}

// Over the cap, the starting point moves each hour so that a bulk close does not
// send the same PRs every run while the rest age out of the window.
function withinCap(candidates, cap, now) {
  if (candidates.length <= cap) return candidates;
  const start = (Math.floor(now / HOUR) * cap) % candidates.length;
  return [...candidates.slice(start), ...candidates.slice(0, start)].slice(0, cap);
}

export async function cleanupBackendPreviews({ env, fetchImpl = fetch, now = Date.now(), log = console.log }) {
  const inspector = required(env, 'INSPECTOR_REPO');
  const backend = required(env, 'BACKEND_REPO');
  const readToken = required(env, 'GITHUB_TOKEN');
  const backendToken = required(env, 'BACKEND_GITHUB_TOKEN');
  const dryRun = env.DRY_RUN !== '0';
  const since = now - wholeNumber(env, 'WINDOW_HOURS', 4) * HOUR;
  const until = now - wholeNumber(env, 'GRACE_MINUTES', 30) * MINUTE;
  const cap = wholeNumber(env, 'MAX_REQUESTS', 30);
  const get = (path) => github(fetchImpl, readToken, path);
  const getBackend = (path) => github(fetchImpl, backendToken, path);
  const repos = [
    [inspector, get],
    [backend, getBackend],
  ];

  const defaultBranches = new Set();
  for (const [repo, read] of repos) {
    const { default_branch: name } = await read(`repos/${repo}`);
    if (!name) throw new Error(`Could not read the default branch of ${repo}`);
    defaultBranches.add(name);
  }

  const byBranch = new Map();
  for (const pr of await closedSince(get, inspector, since)) {
    const closedAt = Date.parse(pr.closed_at);
    if (closedAt < since || closedAt > until) continue;
    // Forks and Dependabot never get a preview.
    if (pr.head.repo?.full_name !== inspector || pr.user?.login === 'dependabot[bot]') continue;
    byBranch.set(pr.head.ref, pr.number);
  }
  const candidates = [...byBranch].sort((a, b) => a[1] - b[1]);
  const selected = withinCap(candidates, cap, now);

  const result = { sent: 0, wouldSend: 0, kept: 0, failed: 0, deferred: candidates.length - selected.length };
  const keep = (number, why) => {
    result.kept += 1;
    log(`kept #${number}: ${why}`);
  };
  const hasOpenPr = async (branch) => {
    for (const [repo, read] of repos) {
      const head = `${repo.split('/')[0]}:${branch}`;
      const query = new URLSearchParams({ state: 'open', head, per_page: '1' });
      if ((await list(read, `repos/${repo}/pulls?${query}`)).length > 0) return true;
    }
    return false;
  };

  for (const [branch, number] of selected) {
    try {
      if (defaultBranches.has(branch)) {
        keep(number, 'head is a default branch');
        continue;
      }
      if (await hasOpenPr(branch)) {
        keep(number, 'an open PR uses this branch');
        continue;
      }
      // Last read before sending, so a reopen during this run is seen.
      const current = await get(`repos/${inspector}/pulls/${number}`);
      if (current.state !== 'closed') {
        keep(number, 'reopened');
        continue;
      }
      if (dryRun) {
        result.wouldSend += 1;
        log(`would request cleanup of ${JSON.stringify(branch)} (#${number})`);
        continue;
      }
      await github(fetchImpl, backendToken, `repos/${backend}/dispatches`, {
        event_type: 'inspector_preview_cleanup',
        client_payload: { branch, inspector_pr_number: number },
      });
      result.sent += 1;
      log(`requested cleanup of ${JSON.stringify(branch)} (#${number})`);
    } catch (error) {
      result.failed += 1;
      log(`::error::#${number}: ${error.message}`);
    }
  }
  return result;
}

async function main() {
  const result = await cleanupBackendPreviews({ env: process.env });
  const summary = `### Backend preview cleanup\n\n${result.sent} requested, ${result.wouldSend} would be requested (dry run), ${result.kept} kept, ${result.deferred} deferred by the cap, ${result.failed} failed.`;
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  if (result.failed > 0) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
