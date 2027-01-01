import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as script from './dependabot-auto-approve.mjs';

const repo = 'MCPJam/inspector';
const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);

const dependency = (name = 'vitest', type = 'direct:development', level = 'patch') =>
  `- dependency-name: ${name}\n  dependency-version: 1.0.1\n  dependency-type: ${type}\n  update-type: version-update:semver-${level}`;
const message = (...entries) =>
  `Bump it\n\nBumps x from 1.0.0 to 1.0.1.\n\n---\nupdated-dependencies:\n${(entries.length ? entries : [dependency()]).join('\n')}\n...\n\nSigned-off-by: dependabot[bot]`;

function commit(overrides = {}) {
  const { sha = SHA, author = 'dependabot[bot]', committer = 'web-flow', verified = true, text = message() } = overrides;
  return {
    sha,
    author: { login: author },
    committer: { login: committer },
    commit: { message: text, verification: { verified } },
  };
}

function pull(overrides = {}) {
  const { author = 'dependabot[bot]', headRepo = repo, ref = 'dependabot/npm_and_yarn/vitest-1.0.1', ...rest } = overrides;
  return {
    number: 1,
    node_id: 'PR_1',
    state: 'open',
    user: { login: author },
    head: { sha: SHA, ref, repo: { full_name: headRepo } },
    base: { ref: 'main' },
    commits: 1,
    auto_merge: null,
    ...rest,
  };
}

// A stub of the GitHub API. Every request is recorded; none leaves the process.
function github({ pr = pull(), commits = [commit()], reviews = [], comments = [], required = [], laterSha, fail, alerts = [] } = {}) {
  const calls = [];
  let reads = 0;
  let autoMerge = pr.auto_merge;
  const fetchImpl = async (url, { method, body }) => {
    const { pathname } = new URL(url);
    const path = pathname.replace(`/repos/${repo}`, '');
    const sent = body && JSON.parse(body);
    calls.push({ method, path, body: sent });
    const reply = (data) => ({ ok: true, json: async () => data });
    if (fail?.(method, path)) return { ok: false, status: 502 };
    if (path === '/graphql') {
      if (sent.query.startsWith('mutation')) {
        autoMerge = null;
        return reply({ data: {} });
      }
      return reply({ data: { repository: { vulnerabilityAlerts: { nodes: alerts } } } });
    }
    if (method === 'POST') return reply({});
    if (path === '/pulls') return reply([pr]);
    if (path === '/pulls/1') {
      reads += 1;
      const head = reads > 1 && laterSha ? { ...pr.head, sha: laterSha } : pr.head;
      return reply({ ...pr, head, auto_merge: autoMerge });
    }
    if (path === '/pulls/1/commits') return reply(commits);
    if (path === '/pulls/1/reviews') return reply(reviews);
    if (path === '/issues/1/comments') return reply(comments);
    if (path === '/rules/branches/main') {
      return reply([
        { type: 'required_status_checks', parameters: { required_status_checks: required.map((context) => ({ context })) } },
      ]);
    }
    throw new Error(`unstubbed ${method} ${path}`);
  };
  return { fetchImpl, calls };
}

async function decide(fixture, { module = script, dryRun = false, alertsToken } = {}) {
  const { fetchImpl, calls } = github(fixture);
  const api = module.createApi({ token: 'fake', fetchImpl });
  const results = await module.run({ api, repo, dryRun, alertsToken, log: () => {} });
  const writes = calls.filter((c) => c.method !== 'GET' && !c.body?.query?.startsWith('query'));
  return {
    results,
    writes,
    approvals: writes.filter((c) => c.path.endsWith('/reviews')),
    comments: writes.filter((c) => c.path.endsWith('/comments')),
  };
}

const ALL_CHECKS = ['Run Tests', ...[1, 2, 3, 4, 5, 6].map((n) => `Inspector Tests ${n}/6`)];

test('a trusted Dependabot PR is approved at the checked head', async () => {
  const { approvals, writes } = await decide({});
  assert.equal(writes.length, 1);
  assert.equal(approvals[0].body.commit_id, SHA);
  assert.equal(approvals[0].body.event, 'APPROVE');
});

// The three cases the failure controls below re-run against broken copies.
const scenarios = {
  async fork(module) {
    const { writes } = await decide({ pr: pull({ headRepo: 'someone/inspector' }) }, { module });
    assert.deepEqual(writes, []);
  },
  async lookalikeAuthor(module) {
    const { writes } = await decide({ pr: pull({ author: 'dependabot-preview[bot]' }) }, { module });
    assert.deepEqual(writes, []);
  },
  async extraHumanCommit(module) {
    // The human commit carries plausible metadata, so only the commit check stops it.
    const commits = [commit({ sha: OTHER }), commit({ author: 'mallory', committer: 'mallory' })];
    const { approvals, comments } = await decide({ pr: pull({ commits: 2 }), commits }, { module });
    assert.equal(approvals.length, 0);
    assert.match(comments[0].body.body, /not every commit/);
  },
  async headChanged(module) {
    const { writes, results } = await decide({ laterSha: OTHER }, { module });
    assert.deepEqual(writes, []);
    assert.match(results[0].outcome, /changed during the check/);
  },
};

for (const [name, scenario] of Object.entries(scenarios)) {
  test(`no approval: ${name}`, () => scenario(script));
}

const source = readFileSync(new URL('./dependabot-auto-approve.mjs', import.meta.url), 'utf8');
for (const [guard, broken, scenario] of [
  ['pr.user?.login === DEPENDABOT &&', 'true &&', 'lookalikeAuthor'],
  ['!commits.every(isDependabotCommit)', '!commits.slice(0, 1).every(isDependabotCommit)', 'extraHumanCommit'],
  ['fresh.head.sha !== sha ||', 'false ||', 'headChanged'],
]) {
  test(`failure control: without \`${guard}\` the ${scenario} case fails`, async () => {
    assert.equal(source.split(guard).length, 2, 'guard text is in the script exactly once');
    const mutant = await import(`data:text/javascript,${encodeURIComponent(source.replace(guard, broken))}`);
    await assert.rejects(scenarios[scenario](mutant), assert.AssertionError);
  });
}

for (const [name, override] of [
  ['unsigned commit', { verified: false }],
  ['Dependabot as author but a person as committer', { committer: 'mallory' }],
  ['no metadata', { text: 'Bump it' }],
  ['unreadable metadata', { text: message('- dependency-name: [a, b]') }],
  ['missing update type and no versions', { text: message(dependency().replace(/\n {2}update-type.*/, '')).replace(/Bumps x.*\n/, '') }],
  ['shell text in a dependency name', { text: message(dependency('"$(touch /tmp/pwned)"')) }],
]) {
  test(`held: ${name}`, async () => {
    const { approvals, comments } = await decide({ commits: [commit(override)] });
    assert.equal(approvals.length, 0);
    assert.equal(comments.length, 1);
    assert.doesNotMatch(comments[0].body.body, /pwned/);
  });
}

for (const [name, fixture, reason] of [
  ['electron', { commits: [commit({ text: message(dependency('electron')) })] }, /Electron/],
  ['quoted @electron-forge', { commits: [commit({ text: message(dependency(), dependency("'@electron-forge/cli'")) })] }, /Electron/],
  ['Actions update', { pr: pull({ ref: 'dependabot/github_actions/actions/checkout-7' }) }, /GitHub Actions/],
  ['runtime update without covering checks', { commits: [commit({ text: message(dependency('zod', 'direct:production')) })] }, /"Run Tests"/],
  ['major without covering checks', { commits: [commit({ text: message(dependency('vite', 'direct:development', 'major')) })] }, /major version/],
]) {
  test(`held: ${name}`, async () => {
    const { approvals, comments } = await decide(fixture);
    assert.equal(approvals.length, 0);
    assert.match(comments[0].body.body, reason);
  });
}

test('the required-check test approves once the covering checks are required', async () => {
  const major = commit({ text: message(dependency('vite', 'direct:production', 'major')) });
  assert.equal((await decide({ commits: [major], required: ALL_CHECKS })).approvals.length, 1);
  const example = pull({ ref: 'dependabot/npm_and_yarn/examples/evals/asana/vite-2.0.0' });
  const fixture = { pr: example, commits: [commit({ text: message(dependency('vite', 'direct:production', 'major')) })] };
  assert.equal((await decide({ ...fixture, required: ALL_CHECKS })).approvals.length, 0);
  assert.equal((await decide({ ...fixture, required: ['Build examples'] })).approvals.length, 1);
});

test('an omitted update type is derived from the versions', () => {
  const bare = dependency('hono', 'indirect').replace(/\n {2}update-type.*/, '');
  const levels = (text) => script.parseMetadata(text)?.map((entry) => entry['update-type'].split('-').at(-1));
  const moved = (from, to) => `Updates \`hono\` from ${from} to ${to}\n${message(bare.replace('1.0.1', to))}`;
  assert.deepEqual(levels(moved('4.13.16', '4.13.28')), ['patch']);
  assert.deepEqual(levels(moved('4.12.0', '4.13.0')), ['minor']);
  assert.deepEqual(levels(moved('3.9.0', '4.0.0')), ['major']);
  assert.equal(levels(moved('abc123', 'def456')), undefined);
});

test('a security advisory approves a runtime update when alerts can be read', async () => {
  const alerts = [
    {
      vulnerableManifestFilename: 'package.json',
      vulnerableManifestPath: 'package.json',
      vulnerableRequirements: '= 1.0.0',
      securityVulnerability: { package: { name: 'zod' } },
      securityAdvisory: { ghsaId: 'GHSA-test' },
    },
  ];
  const fixture = {
    pr: pull({ ref: 'dependabot/npm_and_yarn/zod-1.0.1' }),
    commits: [commit({ text: message(dependency('zod', 'direct:production')) })],
    alerts,
  };
  const { approvals } = await decide(fixture, { alertsToken: 'fake-alerts' });
  assert.match(approvals[0].body.body, /GHSA-test/);
});

test('a hold turns off auto-merge', async () => {
  const { writes } = await decide({
    pr: pull({ auto_merge: {} }),
    commits: [commit({ text: message(dependency('electron')) })],
  });
  assert.match(writes[0].body.query, /disablePullRequestAutoMerge/);
  assert.ok(writes.every((w) => !/merge$|mergePullRequest|enablePullRequestAutoMerge/.test(w.path + (w.body.query ?? ''))));
});

test('a head already decided gets no second review or comment', async () => {
  const bot = { login: 'github-actions[bot]' };
  for (const state of ['APPROVED', 'DISMISSED']) {
    assert.deepEqual((await decide({ reviews: [{ user: bot, commit_id: SHA, state }] })).writes, []);
  }
  assert.equal((await decide({ reviews: [{ user: bot, commit_id: OTHER, state: 'APPROVED' }] })).approvals.length, 1);
  const held = { commits: [commit({ verified: false })], comments: [{ user: bot, body: 'Held for human review: x' }] };
  assert.deepEqual((await decide(held)).writes, []);
});

for (const [name, failing] of [
  ['commits', (method, path) => path.endsWith('/commits')],
  ['required checks', (method, path) => path.startsWith('/rules/')],
  ['head recheck', (() => { let n = 0; return (method, path) => path === '/pulls/1' && ++n > 1; })()],
]) {
  test(`API failure reading ${name} approves nothing and is reported`, async () => {
    const runtime = commit({ text: message(dependency('zod', 'direct:production')) });
    const fixture = { fail: failing, commits: [name === 'required checks' ? runtime : commit()] };
    const { writes, results } = await decide(fixture);
    assert.deepEqual(writes, []);
    assert.match(results[0].error, /502/);
  });
}

test('a dry run lists decisions and makes no write call', async () => {
  for (const fixture of [{}, { pr: pull({ auto_merge: {} }), commits: [commit({ verified: false })] }]) {
    const { writes, results } = await decide(fixture, { dryRun: true });
    assert.deepEqual(writes, []);
    assert.ok(['approve', 'hold'].includes(results[0].action));
  }
});

test('the workflow runs only main, with no PR trigger', () => {
  const workflow = readFileSync(new URL('../workflows/dependabot-auto-merge.yml', import.meta.url), 'utf8');
  const code = workflow.replace(/^\s*#.*$/gm, '');
  assert.doesNotMatch(code, /pull_request_target|pull_request:|head\.(sha|ref)/);
  assert.match(code, /^permissions: \{\}$/m);
  assert.match(code, /github\.ref == 'refs\/heads\/main'/);
  for (const [, ref] of code.matchAll(/uses: \S+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/);
});
