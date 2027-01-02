// Scheduled triage reads PR data only. Only the merge App can submit a SHA-pinned squash.
import { appendFileSync } from 'node:fs';
import { repositoryScope } from './ci-scope.mjs';
import { pathToFileURL } from 'node:url';

const DEPENDABOT = 'dependabot[bot]';

// GitHub signs Dependabot's commits as `web-flow`. "Verified" alone only says
// the committer signed: a person can sign a commit that names Dependabot as
// its author.
const COMMITTERS = ['web-flow', DEPENDABOT];
const CORE = ['Build and Test', 'Run Tests', 'Dependency intake'];
const UPDATE_TYPES = ['major', 'minor', 'patch'].map((level) => `version-update:semver-${level}`);
const DEPENDENCY_TYPES = ['direct:production', 'direct:development', 'indirect'];

// The listPullCommits endpoint stops here, so a longer PR cannot be checked.
const MAX_COMMITS = 250;

export function createApi({ token, fetchImpl = fetch, baseUrl = 'https://api.github.com' }) {
  async function request(method, path, body) {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`${method} ${path} returned ${response.status}`);
    return response.json();
  }
  return {
    get: (path) => request('GET', path),
    put: (path, body) => request('PUT', path, body),
    async list(path) {
      const items = [];
      for (let page = 1; ; page += 1) {
        const separator = path.includes('?') ? '&' : '?';
        const batch = await request('GET', `${path}${separator}per_page=100&page=${page}`);
        items.push(...batch);
        if (batch.length < 100) return items;
      }
    },
  };
}

// The YAML block Dependabot ends each commit message with. Only the flat shape
// it writes is accepted; anything else returns null, which holds the PR.
export function parseMetadata(message) {
  const block = /^---\n([\s\S]*?)\n\.\.\.$/m.exec(String(message).replace(/\r\n/g, '\n'))?.[1];
  const [header, ...lines] = block?.split('\n') ?? [];
  if (header !== 'updated-dependencies:') return null;
  const entries = [];
  for (const line of lines) {
    const match = /^(- | {2})([a-z-]+): (?:'([^']*)'|"([^"]*)"|([^'"\s]+))$/.exec(line);
    if (!match) return null;
    const [, indent, key] = match;
    if (indent === '- ') entries.push({});
    const entry = entries.at(-1);
    if (!entry || Object.hasOwn(entry, key)) return null;
    entry[key] = match[3] ?? match[4] ?? match[5];
  }
  fillUpdateTypes(String(message), entries);
  const complete = entries.every(
    (entry) =>
      /^[\w@./:-]+$/.test(entry['dependency-name'] ?? '') &&
      DEPENDENCY_TYPES.includes(entry['dependency-type']) &&
      UPDATE_TYPES.includes(entry['update-type']),
  );
  return entries.length > 0 && complete ? entries : null;
}

// Security and some grouped updates omit `update-type`. Derive it from the
// versions as fetch-metadata does; without both versions it stays missing.
function fillUpdateTypes(message, entries) {
  const moves = [...message.matchAll(/^Updates `(\S+)` from (\S+) to (\S+)$/gm)];
  const first = /^Bumps .* from (v?\d\S*) to (v?\d\S*)\.$/m.exec(message);
  const seen = new Map();
  entries.forEach((entry, index) => {
    const name = entry['dependency-name'];
    const nth = seen.get(name) ?? 0;
    seen.set(name, nth + 1);
    if (Object.hasOwn(entry, 'update-type')) return;
    const move = moves.filter((match) => match[1] === name)[nth];
    const from = move?.[2] ?? (index === 0 ? first?.[1] : undefined);
    const to = entry['dependency-version'] ?? move?.[3] ?? (index === 0 ? first?.[2] : undefined);
    const level = changeLevel(from, to);
    if (level) entry['update-type'] = `version-update:semver-${level}`;
  });
}

function changeLevel(from, to) {
  const parts = (version) =>
    /^v?\d+(\.\d+)*([-+][\w.+-]*)?$/.test(version ?? '') && version.replace(/^v/, '').split('.');
  const [a, b] = [parts(from), parts(to)];
  if (!a || !b || from === to) return null;
  if (a[0] !== b[0]) return 'major';
  return a.length < 2 || b.length < 2 || a[1] !== b[1] ? 'minor' : 'patch';
}

const isDependabotCommit = (item) =>
  item.author?.login === DEPENDABOT &&
  COMMITTERS.includes(item.committer?.login) &&
  item.commit?.verification?.verified === true;

function classify(pr, commits) {
  const hold = (reason) => ({ action: 'hold', reason });
  if (!pr.commits || commits.at(-1)?.sha !== pr.head.sha) return hold('commit list does not match this head');
  if (pr.commits > MAX_COMMITS || commits.length !== pr.commits || !commits.every(isDependabotCommit)) {
    return hold('not every commit is by Dependabot with a verified signature');
  }
  const parsed = commits.map((item) => parseMetadata(item.commit.message));
  const ecosystem = /^dependabot\/([a-z_]+)\//.exec(pr.head.ref)?.[1];
  if (!ecosystem || parsed.some((entries) => !entries)) {
    return hold('Dependabot metadata is missing or unreadable');
  }
  const entries = parsed.flat();
  const names = entries.map((entry) => entry['dependency-name']);

  // The desktop packaging chain: no required check runs `electron-forge
  // package`, so a green PR never proves the app still packages.
  if (names.some((name) => /^(electron|sharp|@electron(-forge)?\/.*)$/.test(name))) {
    return hold('touches the Electron/native packaging chain, which no required check exercises');
  }
  // Workflows run with repository write tokens and secrets.
  if (ecosystem === 'github_actions') {
    return hold('GitHub Actions update — workflow pins are read by a person');
  }

  if (!['npm_and_yarn', 'uv'].includes(ecosystem)) return hold('unknown ecosystem');
  if (entries.some((e) => e['update-type'].endsWith('-major'))) return hold('major version');
  const routine = entries.every((e) => e['dependency-type'] === 'direct:development');
  return { action: 'review', reason: routine ? 'development update' : 'runtime update' };
}

// Use the trusted checkout's scope, never paths inferred from the branch name.
// Aggregate jobs can succeed even if their entire matrix was skipped.
function coveringChecks(pr, changes) {
  if (
    !changes.length ||
    changes.length !== pr.changed_files ||
    changes.some((f) => f.status !== 'modified' || f.previous_filename)
  )
    return null;
  const files = changes.map((f) => f.filename);
  if (
    new Set(files).size !== files.length ||
    files.some(
      (file) =>
        !/^(?:python\/(?:pyproject\.toml|uv\.lock)|(?:[\w.-]+\/)*(?:package|package-lock)\.json)$/.test(file) ||
        file.startsWith('.') ||
        (file.startsWith('examples/') && file.split('/').length !== 4),
    )
  )
    return null;
  const scope = repositoryScope(files);
  const required = [...CORE, ...scope.rest_lanes.map((l) => `Package tests (${l})`)];
  if (scope.build) {
    required.push(
      'Lint and repo checks',
      'Typecheck packages',
      'Typecheck Inspector client',
      'Typecheck Inspector server',
      'Build Inspector',
    );
  }
  if (files.some((file) => file.startsWith('examples/'))) required.push('Build examples');
  for (let n = 1; n <= scope.inspector_shards; n++) {
    required.push(n <= 6 ? `Inspector Tests ${n}/6` : `Inspector Tests (shard ${n}/18)`);
  }
  if (scope.python) {
    required.push('Python SDK', 'Python SDK (macos-latest, 3.11)');
    for (const os of ['ubuntu-latest', 'windows-latest']) {
      for (const version of ['3.11', '3.15']) required.push(`Python SDK (${os}, ${version})`);
    }
  }
  return required;
}

async function ciBlocker(api, repo, sha, required) {
  const path = `/repos/${repo}/commits/${sha}`;
  // An incomplete page cannot prove that every result was green.
  const { total_count, check_runs } = await api.get(`${path}/check-runs?filter=latest&per_page=100`);
  if (total_count !== check_runs.length) return 'incomplete check results';
  const passed = new Set();
  for (const run of check_runs) {
    if (
      run.head_sha !== sha ||
      run.status !== 'completed' ||
      !['success', 'neutral', 'skipped'].includes(run.conclusion)
    )
      return 'CI pending or failed';
    if (run.app?.id === 15368 && run.conclusion === 'success') passed.add(run.name);
  }
  const missing = required.filter((name) => !passed.has(name));
  if (missing.length) return `waiting for ${missing.join(', ')}`;
  const status = await api.get(`${path}/status?per_page=100`);
  if (status.total_count !== status.statuses.length || status.statuses.some((s) => s.state !== 'success'))
    return 'commit status pending or failed';
  return null;
}

async function approved(api, team, path, sha) {
  // GitHub lists reviews oldest first. A comment leaves the previous decision intact.
  const latest = new Map();
  for (const review of await api.list(`${path}/reviews`)) {
    if (!['PENDING', 'COMMENTED'].includes(review.state)) latest.set(review.user?.id, review);
  }
  const decisions = [...latest.values()];
  if (decisions.some((r) => r.state === 'CHANGES_REQUESTED')) return false;
  const humans = decisions.filter(
    (r) =>
      r.state === 'APPROVED' &&
      r.commit_id === sha &&
      r.user?.type === 'User' &&
      r.user.id &&
      r.user.login !== DEPENDABOT,
  );
  if (!humans.length) return false;
  return humans.some((r) => team.some((m) => m.id === r.user.id && m.type === 'User'));
}

function candidate(pr, repo) {
  return (
    pr.user?.login === DEPENDABOT &&
    pr.head?.repo?.full_name === repo &&
    pr.base?.ref === 'main' &&
    pr.state === 'open' &&
    pr.draft === false
  );
}

// A SHA-bound squash protects the head only. GitHub must enforce the base,
// checks and fresh team review even if another actor merges during this run.
function ruleBlockers(rules) {
  const blockers = [];
  const hasRule = (type, accepts) => rules.some((r) => r.type === type && accepts(r.parameters));
  if (
    !hasRule(
      'pull_request',
      (p) =>
        p.required_approving_review_count > 0 &&
        p.dismiss_stale_reviews_on_push &&
        p.require_last_push_approval &&
        p.required_reviewers?.some(
          (r) =>
            r.reviewer.type === 'Team' &&
            r.reviewer.id === 21229868 &&
            r.minimum_approvals > 0 &&
            r.file_patterns.includes('**') &&
            r.file_patterns.every((pattern) => ['**', '!docs/**'].includes(pattern)),
        ),
    )
  ) {
    blockers.push('main needs current team review enforcement');
  }
  if (
    !hasRule(
      'required_status_checks',
      (p) =>
        p.strict_required_status_checks_policy &&
        CORE.every((name) => p.required_status_checks.some((c) => c.context === name && c.integration_id === 15368)),
    )
  ) {
    blockers.push('main needs strict required Actions checks');
  }
  return blockers;
}

async function preflight(api, mergeApi, repo, appSlug) {
  const rules = await api.get(`/repos/${repo}/rules/branches/main`);
  const blockers = ruleBlockers(rules);
  let team = [];
  if (!mergeApi || appSlug !== 'mcpjam-inspector-dependabot') {
    blockers.push('dedicated App unavailable, team review unverified');
  } else {
    const access = await mergeApi.get('/installation/repositories');
    if (access.total_count !== 1 || access.repositories[0]?.full_name !== repo) {
      blockers.push('unexpected App repository scope');
    } else {
      team = await mergeApi.list('/orgs/MCPJam/teams/pr-approvers/members');
      if (!team.some((m) => m.type === 'User')) blockers.push('no visible human reviewers');
    }
  }
  return { team, blocker: blockers.join(', ') };
}

const queued = (pulls) => pulls.some((pr) => pr.auto_merge && pr.base?.ref === 'main' && pr.user?.login === DEPENDABOT);

async function processPull({ api, mergeApi, repo, number, dryRun, trustedSha, appSlug, initial, hasQueue, canarySha }) {
  const path = `/repos/${repo}/pulls/${number}`;
  const pr = await api.get(path);
  if (!candidate(pr, repo)) return { action: 'skip', reason: 'PR changed' };
  const sha = pr.head.sha;
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('Missing or invalid head SHA');
  const decision = classify(pr, await api.list(`${path}/commits`));
  const result = { sha, ...decision };
  const report = (outcome) => ({ ...result, outcome });
  if (canarySha && sha !== canarySha) return report('Outside the selected canary revision.');
  if (pr.auto_merge) return report('Existing auto-merge queue needs manual reconciliation.');
  if (decision.action === 'hold') return report('Held.');
  const required = coveringChecks(pr, await api.list(`${path}/files`));
  if (!required) return report('Incomplete or unexpected file list.');
  const blocker = await ciBlocker(api, repo, sha, required);
  if (blocker) return report(blocker);
  if (hasQueue) return report('Resolve existing Dependabot queues first.');
  if (pr.mergeable !== true || pr.mergeable_state !== 'clean') return report('Rules or conflicts block this change.');
  if (!/^[a-f0-9]{40}$/.test(trustedSha) || pr.base.sha !== trustedSha) return report('main moved since checkout.');
  const diff = await api.get(`/repos/${repo}/compare/${trustedSha}...${sha}`);
  if (diff.behind_by !== 0 || diff.status !== 'ahead') return report('Update branch to current base.');
  if (initial.blocker) return report(initial.blocker);
  if (!(await approved(api, initial.team, path, sha))) return report('Waiting for a human review on this commit.');

  const final = await preflight(api, mergeApi, repo, appSlug);
  if (final.blocker) return report(final.blocker);
  if (queued(await api.list(`/repos/${repo}/pulls?state=open`))) return report('Auto-merge queue changed.');
  const changed = await ciBlocker(api, repo, sha, required);
  if (changed) return report(changed);
  if (!(await approved(api, final.team, path, sha))) return report('Review changed.');
  const fresh = await api.get(path);
  if (fresh.head.sha !== sha || fresh.base.sha !== trustedSha || !candidate(fresh, repo) || fresh.auto_merge) {
    return report('PR changed during the check');
  }
  if (fresh.mergeable !== true || fresh.mergeable_state !== 'clean')
    return report('Rules or conflicts block this change.');
  if (dryRun) return report('eligible (dry run)');
  const response = await mergeApi.put(`${path}/merge`, { sha, merge_method: 'squash' });
  if (response.merged !== true) throw Error('GitHub declined the merge');
  return report('merged');
}

export async function run({
  api,
  mergeApi,
  repo,
  dryRun = true,
  trustedSha,
  appSlug,
  canarySha,
  requireReady = false,
  log = console.log,
}) {
  if (repo !== 'MCPJam/inspector') throw Error('Unexpected repository');
  const initial = await preflight(api, mergeApi, repo, appSlug);
  const open = await api.list(`/repos/${repo}/pulls?state=open`);
  const hasQueue = queued(open);
  log(dryRun ? 'Read-only triage' : 'Live, at most one squash');
  if (initial.blocker) log(`Activation blocked: ${initial.blocker}`);
  if (hasQueue) log('Activation blocked: reconcile existing Dependabot auto-merge requests manually.');
  if (requireReady && (initial.blocker || hasQueue))
    throw Error('Merge preflight failed. See activation blockers above.');
  const results = [];
  for (const { number } of open.filter((pr) => candidate(pr, repo))) {
    try {
      const result = await processPull({
        api,
        mergeApi,
        repo,
        number,
        dryRun,
        trustedSha,
        appSlug,
        initial,
        hasQueue,
        canarySha,
      });
      log(`#${number} @ ${result.sha ?? 'unknown'}: ${result.reason} — ${result.outcome ?? result.action}`);
      results.push({ number, ...result });
      if (result.outcome === 'merged') break;
    } catch (error) {
      log(`::error::#${number}: ${error.message}`);
      results.push({ number, error: error.message });
      // A lost response could conceal a completed merge. Never try a second PR.
      if (!dryRun) break;
    }
  }
  if (requireReady && dryRun && canarySha &&
      !results.some(r => r.sha === canarySha && r.outcome === 'eligible (dry run)')) {
    throw Error('Selected canary was missing or ineligible. Check the triage results above.');
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  const lines = [];
  const scheduled =
    env.GITHUB_EVENT_NAME === 'schedule' && env.GITHUB_RUN_ATTEMPT === '1' && env.GITHUB_REF === 'refs/heads/main';
  const results = await run({
    api: createApi({ token: env.GITHUB_TOKEN }),
    mergeApi: scheduled && env.MERGE_TOKEN ? createApi({ token: env.MERGE_TOKEN }) : undefined,
    repo: env.GITHUB_REPOSITORY,
    trustedSha: env.GITHUB_SHA,
    appSlug: env.APP_SLUG,
    canarySha: env.CANARY_SHA,
    requireReady: Boolean(env.MERGE_MODE),
    dryRun: !(scheduled && env.MERGE_MODE === 'live'),
    log: (line) => {
      console.log(line);
      lines.push(line);
    },
  });
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `\`\`\`\n${lines.join('\n')}\n\`\`\`\n`);
  if (results.some((result) => result.error)) process.exitCode = 1;
}
