// Decides APPROVE or HOLD for every open Dependabot PR in this repository.
// Run by .github/workflows/dependabot-auto-merge.yml, from main's code only.
// It never merges and never checks out a PR: everything is read over the API,
// and PR text is only ever data.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const DEPENDABOT = 'dependabot[bot]';
const ACTIONS_BOT = 'github-actions[bot]';
// GitHub signs Dependabot's commits as `web-flow`. "Verified" alone only says
// the committer signed: a person can sign a commit that names Dependabot as
// its author.
const COMMITTERS = ['web-flow', DEPENDABOT];
const HOLD_PREFIX = 'Held for human review:';
const UPDATE_TYPES = ['major', 'minor', 'patch'].map((level) => `version-update:semver-${level}`);
const DEPENDENCY_TYPES = ['direct:production', 'direct:development', 'indirect'];

// The listPullCommits endpoint stops here, so a longer PR cannot be checked.
const MAX_COMMITS = 250;

export function createApi({ token, fetchImpl = fetch, baseUrl = 'https://api.github.com' }) {
  async function request(method, path, body, bearer = token) {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${bearer}`,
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
    async list(path) {
      const items = [];
      for (let page = 1; ; page += 1) {
        const separator = path.includes('?') ? '&' : '?';
        const batch = await request('GET', `${path}${separator}per_page=100&page=${page}`);
        items.push(...batch);
        if (batch.length < 100) return items;
      }
    },
    async graphql(query, variables, bearer) {
      const result = await request('POST', '/graphql', { query, variables }, bearer);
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

// The GHSA of the first updated dependency, matched as fetch-metadata's
// alert-lookup matches it. GITHUB_TOKEN cannot read alerts.
async function findAdvisory({ api, repo, alertsToken, name, message, directory }) {
  const [owner, repository] = repo.split('/');
  const escaped = name.replace(/[.]/g, '\\.');
  const previous =
    new RegExp(`^Updates \`${escaped}\` from (\\S+) to `, 'm').exec(message)?.[1] ??
    /^Bumps .* from (v?\d\S*) to v?\d\S*\.$/m.exec(message)?.[1];
  const data = await api.graphql(
    `query($owner: String!, $repository: String!) {
      repository(owner: $owner, name: $repository) {
        vulnerabilityAlerts(first: 100) {
          nodes {
            vulnerableManifestFilename vulnerableManifestPath vulnerableRequirements
            securityVulnerability { package { name } }
            securityAdvisory { ghsaId }
          }
        }
      }
    }`,
    { owner, repository },
    alertsToken,
  );
  const trim = (path) => path.replace(/^\/+|\/+$/g, '');
  const alert = data.repository.vulnerabilityAlerts.nodes.find(
    (node) =>
      (!previous || node.vulnerableRequirements === `= ${previous}`) &&
      trim(node.vulnerableManifestPath) === trim(`${directory}/${node.vulnerableManifestFilename}`) &&
      node.securityVulnerability.package.name === name,
  );
  return alert?.securityAdvisory.ghsaId;
}

async function classify({ api, repo, alertsToken, pr, commits }) {
  const hold = (reason) => ({ action: 'hold', reason });
  const approve = (reason) => ({ action: 'approve', reason });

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
  if (alertsToken) {
    const ghsa = await findAdvisory({
      api, repo, alertsToken, directory, name: names[0], message: commits[0].commit.message,
    });
    if (ghsa) return approve(`security update (${ghsa})`);
  }

  const updateType = UPDATE_TYPES.find((type) => entries.some((e) => e['update-type'] === type));
  const dependencyType = DEPENDENCY_TYPES.find((type) => entries.some((e) => e['dependency-type'] === type));
  const level = updateType.split('-').at(-1);
  if (dependencyType === 'direct:development' && level !== 'major') {
    return approve(`dev-dependency ${level} update`);
  }

  let kind = level === 'major' ? 'major version update' : 'runtime dependency update';
  if (level !== 'major' && !alertsToken) {
    kind += ' (security detection off — no DEPENDABOT_ALERTS_TOKEN)';
  }
  // The checks that exercise this update. Names must match the job names in
  // test.yml and examples-build.yml; a stale name fails safe, as a hold.
  const covering = directory.startsWith('/examples/')
    ? ['Build examples']
    : ['Run Tests', ...[1, 2, 3, 4, 5, 6].map((shard) => `Inspector Tests ${shard}/6`)];
  const rules = await api.list(`/repos/${repo}/rules/branches/${encodeURIComponent(pr.base.ref)}`);
  const required = rules
    .filter((rule) => rule.type === 'required_status_checks')
    .flatMap((rule) => rule.parameters.required_status_checks.map((check) => check.context));
  const missing = covering.filter((check) => !required.includes(check));
  if (missing.length === 0) return approve(kind);
  return hold(
    `${kind}; auto-approval for this class waits until the checks that exercise it are required on ${pr.base.ref}: ${missing.map((check) => `"${check}"`).join(', ')}`,
  );
}

async function holdPr({ api, repo, pr, reason }) {
  const path = `/repos/${repo}/pulls/${pr.number}`;
  // Dependabot rewrites a PR in place, so an auto-merge a person queued for an
  // earlier head would merge what is now held.
  if (pr.auto_merge) {
    await api.graphql(
      `mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { clientMutationId } }`,
      { id: pr.node_id },
    );
    if ((await api.get(path)).auto_merge) throw new Error(`PR #${pr.number} is held but auto-merge is still on`);
  }
  // One hold comment per PR: Dependabot rebases often.
  const comments = await api.list(`/repos/${repo}/issues/${pr.number}/comments`);
  if (comments.some((c) => c.user?.login === ACTIONS_BOT && c.body?.startsWith(HOLD_PREFIX))) {
    return 'already commented';
  }
  await api.post(`/repos/${repo}/issues/${pr.number}/comments`, {
    body: `${HOLD_PREFIX} ${reason}. See .github/scripts/dependabot-auto-approve.mjs for what is approved on its own.`,
  });
  return 'commented';
}

async function approvePr({ api, repo, pr, reason }) {
  const path = `/repos/${repo}/pulls/${pr.number}`;
  const sha = pr.head.sha;
  const reviews = await api.list(`${path}/reviews`);
  // A dismissed approval counts as decided: a person took it back.
  const decided = reviews.some(
    (r) => r.user?.login === ACTIONS_BOT && r.commit_id === sha && ['APPROVED', 'DISMISSED'].includes(r.state),
  );
  if (decided) return 'already approved this head';
  const fresh = await api.get(path);
  if (fresh.head.sha !== sha || fresh.state !== 'open') return 'not approved: the PR changed during the check';
  await api.post(`${path}/reviews`, {
    commit_id: sha,
    event: 'APPROVE',
    body: `Auto-approved: ${reason}. Merge it once the required checks pass.`,
  });
  return 'approved';
}

export async function run({ api, repo, dryRun, alertsToken, log = console.log }) {
  const open = await api.list(`/repos/${repo}/pulls?state=open`);
  const candidates = open.filter(
    (pr) => pr.user?.login === DEPENDABOT && pr.head?.repo?.full_name === repo,
  );
  log(`${candidates.length} open Dependabot PR(s)${dryRun ? ' — dry run, nothing is written' : ''}`);
  const results = [];
  for (const { number } of candidates) {
    let result = { number };
    try {
      const pr = await api.get(`/repos/${repo}/pulls/${number}`);
      const commits = await api.list(`/repos/${repo}/pulls/${number}/commits`);
      const decision = await classify({ api, repo, alertsToken, pr, commits });
      result = { number, sha: pr.head.sha, ...decision };
      if (!dryRun) {
        const apply = decision.action === 'approve' ? approvePr : holdPr;
        result.outcome = await apply({ api, repo, pr, reason: decision.reason });
      }
      log(`#${number} @ ${result.sha}: ${result.action} — ${result.reason}${result.outcome ? ` [${result.outcome}]` : ''}`);
    } catch (error) {
      // No decision for this one; the others still get theirs, and the run is red.
      result = { ...result, error: error.message };
      log(`::error::#${number}: ${error.message}`);
    }
    results.push(result);
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_API_URL, GITHUB_STEP_SUMMARY } = process.env;
  const lines = [];
  const results = await run({
    api: createApi({ token: GITHUB_TOKEN, baseUrl: GITHUB_API_URL }),
    repo: GITHUB_REPOSITORY,
    // Writes need an explicit "0".
    dryRun: process.env.DRY_RUN !== '0',
    alertsToken: process.env.DEPENDABOT_ALERTS_TOKEN,
    log: (line) => {
      console.log(line);
      lines.push(line);
    },
  });
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `\`\`\`\n${lines.join('\n')}\n\`\`\`\n`);
  if (results.some((result) => result.error)) process.exitCode = 1;
}
