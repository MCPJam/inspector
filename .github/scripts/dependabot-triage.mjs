// Scheduled triage reads PR data only. Only the merge App can submit a SHA-pinned squash.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const DEPENDABOT = 'dependabot[bot]';
const ACTIONS_BOT = 'github-actions[bot]';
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
    post: (path, body) => request('POST', path, body),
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
    async graphql(query, variables) {
      const result = await request('POST', '/graphql', { query, variables });
      if (result.errors?.length) throw new Error('GraphQL request failed');
      return result.data;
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
  const parts = (version) => /^v?\d+(\.\d+)*([-+][\w.+-]*)?$/.test(version ?? '') && version.replace(/^v/, '').split('.');
  const [a, b] = [parts(from), parts(to)];
  if (!a || !b || from === to) return null;
  if (a[0] !== b[0]) return 'major';
  return a.length < 2 || b.length < 2 || a[1] !== b[1] ? 'minor' : 'patch';
}

// fetch-metadata's rule for reading the directory back out of the branch name.
export function branchDirectory(ref, names, group) {
  const delimiter = ref['dependabot'.length];
  const chunks = ref.split(delimiter);
  const pieces = (name) => name.replace('/', delimiter).split(delimiter).length;
  let end = chunks.length - (delimiter === '-' ? 1 : 0);
  if (group) end -= pieces(group);
  else {
    if (names.length > 1) end -= 1;
    for (const name of names) end -= pieces(name);
  }
  return `/${chunks.slice(2, end).join('/')}`;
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

  const directory = branchDirectory(
    pr.head.ref,
    parsed[0].map((entry) => entry['dependency-name']),
    parsed[0][0]['dependency-group'],
  );
  const updateType = UPDATE_TYPES.find((type) => entries.some((e) => e['update-type'] === type));
  const level = updateType.split('-').at(-1);
  const routine = level !== 'major' && entries.every(e => e['dependency-type'] === 'direct:development');
  const reason = level === 'major' ? 'major version' : routine ? 'development update' : 'runtime update';
  // The ruleset may list no required jobs. Verify the actual jobs for this SHA.
  const extra = directory.startsWith('/examples/') ? ['Build examples']
    : routine ? [] : [1, 2, 3, 4, 5, 6].map(n => `Inspector Tests ${n}/6`);
  return { action: 'review', reason, required: [...CORE, ...extra] };
}

async function ciBlocker(api, repo, sha, required) {
  const path = `/repos/${repo}/commits/${sha}`;
  // An incomplete page cannot prove that every result was green.
  const { total_count, check_runs } = await api.get(`${path}/check-runs?filter=latest&per_page=100`);
  if (total_count !== check_runs.length) return 'incomplete check results';
  const passed = new Set();
  for (const run of check_runs) {
    if (run.head_sha !== sha || run.status !== 'completed' ||
        !['success', 'neutral', 'skipped'].includes(run.conclusion)) return 'CI pending or failed';
    if (run.app?.id === 15368 && run.conclusion === 'success') passed.add(run.name);
  }
  const missing = required.filter(name => !passed.has(name));
  if (missing.length) return `waiting for ${missing.join(', ')}`;
  const status = await api.get(`${path}/status?per_page=100`);
  if (status.total_count !== status.statuses.length ||
      status.statuses.some(s => s.state !== 'success')) return 'commit status pending or failed';
  return null;
}

async function approved(api, mergeApi, path, sha) {
  // GitHub lists reviews oldest first. A comment leaves the previous decision intact.
  const latest = new Map();
  for (const review of await api.list(`${path}/reviews`)) {
    if (!['PENDING', 'COMMENTED'].includes(review.state)) latest.set(review.user?.id, review);
  }
  const decisions = [...latest.values()];
  if (decisions.some(r => r.state === 'CHANGES_REQUESTED')) return false;
  const humans = decisions.filter(r => r.state === 'APPROVED' && r.commit_id === sha &&
    r.user?.type === 'User' && r.user.id && r.user.login !== DEPENDABOT);
  if (!humans.length) return false;
  const team = await mergeApi.list('/orgs/MCPJam/teams/pr-approvers/members');
  return humans.some(r => team.some(m => m.id === r.user.id && m.type === 'User'));
}

function candidate(pr, repo) {
  return pr.user?.login === DEPENDABOT && pr.head?.repo?.full_name === repo &&
    pr.base?.ref === 'main' && pr.state === 'open' && pr.draft === false;
}

async function processPull({ api, mergeApi, repo, number, dryRun }) {
  const path = `/repos/${repo}/pulls/${number}`;
  const pr = await api.get(path);
  if (!candidate(pr, repo)) return { action: 'skip', reason: 'PR changed' };
  const sha = pr.head.sha;
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('Missing or invalid head SHA');
  // Native auto-merge can outlive the reviewed revision. Never queue a future merge.
  if (pr.auto_merge && !dryRun) {
    await api.graphql(
      'mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { clientMutationId } }',
      { id: pr.node_id },
    );
    if ((await api.get(path)).auto_merge) throw Error('native auto-merge is still enabled');
  }

  const decision = classify(pr, await api.list(`${path}/commits`));
  const result = { sha, ...decision };
  const report = async (outcome) => {
    if (!dryRun) {
      const commentsPath = `/repos/${repo}/issues/${number}/comments`;
      const marker = `<!-- dependabot-triage:${sha} -->`;
      const comments = await api.list(commentsPath);
      if (!comments.some(c => c.user?.login === ACTIONS_BOT && c.body?.startsWith(marker))) {
        const policy = decision.action === 'hold' ? 'Manual review and merge only.'
          : 'Automatic squash requires a pr-approvers review on this commit and green CI.';
        await api.post(commentsPath, { body: `${marker}\nDependabot triage for ${sha.slice(0, 10)} — ${decision.reason}. ${policy} At triage time — ${outcome}` });
      }
    }
    return { ...result, outcome };
  };
  if (decision.action === 'hold') return report('Held.');
  const blocker = await ciBlocker(api, repo, sha, decision.required);
  if (blocker) return report(blocker);
  if (!mergeApi) return report('Merge App unavailable. A maintainer must merge manually.');
  if (!await approved(api, mergeApi, path, sha)) return report('Waiting for a human review on this commit.');
  if (dryRun) return { ...result, outcome: 'dry run' };

  // Re-read both gates. The server also checks the SHA atomically at merge time.
  const fresh = await api.get(path);
  if (fresh.head.sha !== sha || !candidate(fresh, repo) || fresh.auto_merge) {
    return { ...result, outcome: 'PR changed during the check' };
  }
  if (fresh.mergeable !== true || fresh.mergeable_state !== 'clean') return report('GitHub merge rules or conflicts block this change.');
  const changed = await ciBlocker(api, repo, sha, decision.required);
  if (changed) return report(changed);
  if (!await approved(api, mergeApi, path, sha)) return report('Review changed.');
  const response = await mergeApi.put(`${path}/merge`, { sha, merge_method: 'squash' });
  if (response.merged !== true) throw Error('GitHub declined the merge');
  return { ...result, outcome: 'merged' };
}

export async function run({ api, mergeApi, repo, dryRun = true, log = console.log }) {
  if (repo !== 'MCPJam/inspector') throw Error('Unexpected repository');
  const open = await api.list(`/repos/${repo}/pulls?state=open`);
  const results = [];
  for (const { number } of open.filter(pr => candidate(pr, repo))) {
    try {
      const result = await processPull({ api, mergeApi, repo, number, dryRun });
      log(`#${number} @ ${result.sha ?? 'unknown'}: ${result.reason} — ${result.outcome ?? result.action}`);
      results.push({ number, ...result });
    } catch (error) {
      log(`::error::#${number}: ${error.message}`);
      results.push({ number, error: error.message });
    }
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_STEP_SUMMARY, MERGE_TOKEN, DRY_RUN } = process.env;
  const lines = [];
  const results = await run({
    api: createApi({ token: GITHUB_TOKEN }),
    mergeApi: MERGE_TOKEN ? createApi({ token: MERGE_TOKEN }) : undefined,
    repo: GITHUB_REPOSITORY,
    dryRun: DRY_RUN !== '0',
    log: (line) => { console.log(line); lines.push(line); },
  });
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `\`\`\`\n${lines.join('\n')}\n\`\`\`\n`);
  if (results.some(result => result.error)) process.exitCode = 1;
}
