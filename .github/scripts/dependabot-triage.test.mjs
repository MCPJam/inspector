import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as script from './dependabot-triage.mjs';

const repo = 'MCPJam/inspector';
const SHA = 'a'.repeat(40);
const human = { login: 'reviewer', type: 'User', id: 42 };
const approval = { user: human, commit_id: SHA, state: 'APPROVED' };
const green = (name) => ({ name, app: { id: 15368 }, head_sha: SHA, status: 'completed', conclusion: 'success' });
const checks = ['Run Tests', 'Build and Test', 'Dependency intake'].map(green);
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
    draft: false, mergeable: true, mergeable_state: 'clean',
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
function github({ pr = pull(), commits = [commit()], reviews = [approval], comments = [], runs = checks, laterSha, fail,
  team = [human], statuses = [], merged = true, finalReviews = reviews, finalRuns = runs, truncated = false } = {}) {
  const calls = [];
  let reads = 0, reviewReads = 0, ciReads = 0;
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
      throw Error('unexpected query');
    }
    if (method === 'PUT' && path === '/pulls/1/merge') return reply({ merged });
    if (method === 'POST') return reply({});
    if (path === '/orgs/MCPJam/teams/pr-approvers/members') return reply(team);
    if (path === `/commits/${SHA}/check-runs`) {
      const page = ciReads++ ? finalRuns : runs;
      return reply({ total_count: page.length + Number(truncated), check_runs: page });
    }
    if (path === `/commits/${SHA}/status`) return reply({ total_count: statuses.length, statuses });

    if (path === '/pulls') return reply([pr]);
    if (path === '/pulls/1') {
      reads += 1;
      const head = reads > 1 && laterSha ? { ...pr.head, sha: laterSha } : pr.head;
      return reply({ ...pr, head, auto_merge: autoMerge });
    }
    if (path === '/pulls/1/commits') return reply(commits);
    if (path === '/pulls/1/reviews') return reply(reviewReads++ ? finalReviews : reviews);
    if (path === '/issues/1/comments') return reply(comments);
    throw new Error(`unstubbed ${method} ${path}`);
  };
  return { fetchImpl, calls };
}

async function decide(fixture, { module = script, dryRun = false, app = true } = {}) {
  const { fetchImpl, calls } = github(fixture);
  const api = module.createApi({ token: 'fake', fetchImpl });
  const results = await module.run({ api, repo, dryRun, mergeApi: app ? api : undefined, log: () => {} });
  const writes = calls.filter((c) => c.method !== 'GET' && !c.body?.query?.startsWith('query'));
  return {
    results,
    merges: writes.filter((c) => c.method === "PUT"),
    writes,
    approvals: writes.filter((c) => c.path.endsWith('/reviews')),
    comments: writes.filter((c) => c.path.endsWith('/comments')),
  };
}

const ALL_CHECKS = ['Run Tests', ...[1, 2, 3, 4, 5, 6].map((n) => `Inspector Tests ${n}/6`)];

test('only the approved head is squash merged, with no bot approval or queued merge', async () => {
  const { approvals, merges, results } = await decide({});
  assert.deepEqual(approvals, []);
  assert.deepEqual(merges, [{ method: 'PUT', path: '/pulls/1/merge', body: { sha: SHA, merge_method: 'squash' } }]);
  assert.equal(results[0].outcome, 'merged');
});

for (const [name, fixture] of [
  ['no approval', { reviews: [] }],
  ['old approval', { reviews: [{ ...approval, commit_id: OTHER }] }],
  ['bot', { reviews: [{ ...approval, user: { ...human, type: 'Bot' } }] }],
  ['not in pr-approvers', { team: [] }],
  ['dismissal after CI', { finalReviews: [{ ...approval, state: 'DISMISSED' }] }],
  ['another reviewer blocks', { reviews: [approval, { state: 'CHANGES_REQUESTED', user: { id: 43 } }] }],
  ['latest review rejects', { reviews: [approval, { ...approval, state: 'CHANGES_REQUESTED' }] }],
  ['draft', { pr: pull({ draft: true }) }],
  ['other base', { pr: pull({ base: { ref: 'release' } }) }],
  ['conflict', { pr: pull({ mergeable: false }) }],
  ['rules block', { pr: pull({ mergeable_state: 'blocked' }) }],
  ['unrelated tip', { commits: [commit({ sha: OTHER })] }],
  ['mixed development and indirect dependencies', { commits: [commit({ text: message(dependency(), dependency('zod', 'indirect')) })] }],
  ['CI turns red before merge', { finalRuns: [...checks, { ...green('extra'), conclusion: 'failure' }] }],
  ['missing CI', { runs: [] }],
  ['incomplete CI', { truncated: true }],
  ['wrong provider', { runs: checks.map(r => ({ ...r, app: { id: 8 } })) }],
  ['old CI', { runs: checks.map(r => ({ ...r, head_sha: OTHER })) }],
  ['required skipped', { runs: [{ ...checks[0], conclusion: 'skipped' }, ...checks.slice(1)] }],
  ['pending status', { statuses: [{ state: 'pending' }] }],
  ['failed status', { statuses: [{ state: 'failure' }] }],
  ...['failure','cancelled','timed_out','action_required',null].map(conclusion =>
    [`additional check ${conclusion}`, { runs: [...checks, { ...green('extra'), conclusion }] }]),
]) {
  test(`no merge for ${name}`, async () => {
    const { merges, approvals, results } = await decide(fixture);
    assert.deepEqual(merges, []);
    assert.deepEqual(approvals, []);
    assert.equal(results[0]?.error, undefined);
  });
}

test('approval and CI must coincide on the same SHA across all combinations', async () => {
  for (const commit_id of [SHA, OTHER]) for (const type of ['User', 'Bot']) {
    for (const success of [true, false]) {
      const reviews = [{ ...approval, commit_id, user: { ...human, type } }, { user: human, state: 'COMMENTED' }];
      const { merges } = await decide({ reviews, runs: success ? checks : [] });
      assert.equal(merges.length, Number(commit_id === SHA && type === 'User' && success));
    }
  }
});

test('missing App credentials leave triage running without a merge', async () => {
  const { results, merges } = await decide({}, { app: false });
  assert.deepEqual(merges, []);
  assert.match(results[0].outcome, /App/);
});

test('a declined merge is a failed run', async () => {
  const { results } = await decide({ merged: false });
  assert.match(results[0].error, /declined/);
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
    const { approvals, comments, merges } = await decide({ pr: pull({ commits: 2 }), commits }, { module });
    assert.deepEqual(merges, []);
    assert.equal(approvals.length, 0);
    assert.match(comments[0].body.body, /not every commit/);
  },
  async staleReview(module) {
    const { merges } = await decide({ reviews: [{ ...approval, commit_id: OTHER }] }, { module });
    assert.deepEqual(merges, []);
  },
  async failedJob(module) {
    const { merges } = await decide({ runs: [...checks, { ...green('extra'), conclusion: 'failure' }] }, { module });
    assert.deepEqual(merges, []);
  },
  async headChanged(module) {
    const { merges, results } = await decide({ laterSha: OTHER }, { module });
    assert.deepEqual(merges, []);
    assert.match(results[0].outcome, /changed during the check/);
  },
};

for (const [name, scenario] of Object.entries(scenarios)) {
  test(`no approval: ${name}`, () => scenario(script));
}

const source = readFileSync(new URL('./dependabot-triage.mjs', import.meta.url), 'utf8');
for (const [guard, broken, scenario] of [
  ['pr.user?.login === DEPENDABOT &&', 'true &&', 'lookalikeAuthor'],
  ['!commits.every(isDependabotCommit)', '!commits.slice(0, 1).every(isDependabotCommit)', 'extraHumanCommit'],
  ['r.commit_id === sha &&', 'true &&', 'staleReview'],
  ["'success', 'neutral', 'skipped'", "'success', 'neutral', 'skipped', 'failure'", 'failedJob'],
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
    const { approvals, comments, merges } = await decide({ commits: [commit(override)] });
    assert.deepEqual(merges, []);
    assert.equal(approvals.length, 0);
    assert.equal(comments.length, 1);
    assert.doesNotMatch(comments[0].body.body, /pwned/);
  });
}

for (const [name, fixture, reason] of [
  ['electron', { commits: [commit({ text: message(dependency('electron')) })] }, /Electron/],
  ['quoted @electron-forge', { commits: [commit({ text: message(dependency(), dependency("'@electron-forge/cli'")) })] }, /Electron/],
  ['Actions update', { pr: pull({ ref: 'dependabot/github_actions/actions/checkout-7' }) }, /GitHub Actions/],
  ['runtime update without covering checks', { commits: [commit({ text: message(dependency('zod', 'direct:production')) })] }, /Inspector Tests/],
  ['major without covering checks', { commits: [commit({ text: message(dependency('vite', 'direct:development', 'major')) })] }, /Inspector Tests/],
]) {
  test(`held: ${name}`, async () => {
    const { approvals, comments, merges } = await decide(fixture);
    assert.deepEqual(merges, []);
    assert.equal(approvals.length, 0);
    assert.match(comments[0].body.body, reason);
  });
}

test('major and runtime updates require successful covering jobs on the current head', async () => {
  const major = commit({ text: message(dependency('vite', 'direct:production', 'major')) });
  const runs = [...checks, ...ALL_CHECKS.slice(1).map(green)];
  assert.equal((await decide({ commits: [major], runs })).merges.length, 1);
  const example = pull({ ref: 'dependabot/npm_and_yarn/examples/evals/asana/vite-2.0.0' });
  assert.equal((await decide({ pr: example, commits: [major], runs })).merges.length, 0);
  assert.equal((await decide({ pr: example, commits: [major], runs: [...checks, green('Build examples')] })).merges.length, 1);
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

test('a hold turns off auto-merge', async () => {
  const { writes } = await decide({
    pr: pull({ auto_merge: {} }),
    commits: [commit({ text: message(dependency('electron')) })],
  });
  assert.match(writes[0].body.query, /disablePullRequestAutoMerge/);
  assert.ok(writes.every((w) => !/merge$|mergePullRequest|enablePullRequestAutoMerge/.test(w.path + (w.body.query ?? ''))));
});

test('one triage comment per revision', async () => {
  const first = await decide({ reviews: [] });
  const comments = [{ user: { login: 'github-actions[bot]' }, body: first.comments[0].body.body }];
  assert.deepEqual((await decide({ reviews: [], comments })).writes, []);
});

for (const [name, failing] of [
  ['commits', (method, path) => path.endsWith('/commits')],
  ['checks', (method, path) => path.endsWith('/check-runs')],
  ['reviews', (method, path) => path.endsWith('/reviews')],
  ['team', (method, path) => path.endsWith('/members')],
  ['head recheck', (() => { let n = 0; return (method, path) => path === '/pulls/1' && ++n > 1; })()],
]) {
  test(`API failure reading ${name} approves nothing and is reported`, async () => {
    const fixture = { fail: failing };
    const { writes, results } = await decide(fixture);
    assert.deepEqual(writes, []);
    assert.match(results[0].error, /502/);
  });
}

test('a dry run lists decisions and makes no write call', async () => {
  for (const fixture of [{}, { pr: pull({ auto_merge: {} }), commits: [commit({ verified: false })] }]) {
    const { writes, results } = await decide(fixture, { dryRun: true });
    assert.deepEqual(writes, []);
    assert.ok(['review', 'hold'].includes(results[0].action));
  }
});

test('the workflow runs only main, with no PR trigger', () => {
  const workflow = readFileSync(new URL('../workflows/dependabot-auto-merge.yml', import.meta.url), 'utf8');
  const code = workflow.replace(/^\s*#.*$/gm, '');
  assert.doesNotMatch(code, /pull_request_target|pull_request:|head\.(sha|ref)/);
  assert.match(code, /permission-members: read/);
  assert.match(code, /MERGE_TOKEN: .*steps.app.outputs.token/);
  assert.doesNotMatch(code, /RELEASE_APP_PRIVATE_KEY|pull_request_target/);
  assert.match(code, /^permissions: \{\}$/m);
  assert.match(code, /github\.ref == 'refs\/heads\/main'/);
  for (const [, ref] of code.matchAll(/uses: \S+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/);
});
