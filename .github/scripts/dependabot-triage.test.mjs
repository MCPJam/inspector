import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as script from './dependabot-triage.mjs';

const repo = 'MCPJam/inspector';
const SHA = 'a'.repeat(40);
const human = { login: 'reviewer', type: 'User', id: 42 };
const approval = { user: human, commit_id: SHA, state: 'APPROVED' };
const green = (name) => ({ name, app: { id: 15368 }, head_sha: SHA, status: 'completed', conclusion: 'success' });
const core = ['Run Tests', 'Build and Test', 'Dependency intake'];
const lanes = ['cli', 'sdk-1', 'sdk-2', 'sdk-3'].map((l) => green(`Package tests (${l})`));
const checks = [
  ...core,
  'Package tests (rest)',
  'Lint and repo checks',
  'Typecheck packages',
  'Typecheck Inspector client',
  'Typecheck Inspector server',
  'Build Inspector',
].map(green);
const python = [
  'Python SDK',
  'Python SDK (macos-latest, 3.11)',
  ...['ubuntu-latest', 'windows-latest'].flatMap((os) => ['3.11', '3.15'].map((v) => `Python SDK (${os}, ${v})`)),
].map(green);
const inspector = Array.from({ length: 18 }, (_, i) =>
  green(i < 6 ? `Inspector Tests ${i + 1}/6` : `Inspector Tests (shard ${i + 1}/18)`),
);
const all = [...checks, ...lanes, ...python, ...inspector, green('Build examples')];
const rules = [
  {
    type: 'pull_request',
    parameters: {
      required_approving_review_count: 1,
      dismiss_stale_reviews_on_push: true,
      require_last_push_approval: true,
      required_reviewers: [
        { reviewer: { type: 'Team', id: 21229868 }, minimum_approvals: 1, file_patterns: ['**', '!docs/**'] },
      ],
    },
  },
  {
    type: 'required_status_checks',
    parameters: {
      strict_required_status_checks_policy: true,
      required_status_checks: core.map((context) => ({ context, integration_id: 15368 })),
    },
  },
];
const OTHER = 'b'.repeat(40);

const dependency = (name = 'vitest', type = 'direct:development', level = 'patch') =>
  `- dependency-name: ${name}\n  dependency-version: 1.0.1\n  dependency-type: ${type}\n  update-type: version-update:semver-${level}`;
const message = (...entries) =>
  `Bump it\n\nBumps x from 1.0.0 to 1.0.1.\n\n---\nupdated-dependencies:\n${(entries.length ? entries : [dependency()]).join('\n')}\n...\n\nSigned-off-by: dependabot[bot]`;

function commit(overrides = {}) {
  const {
    sha = SHA,
    author = 'dependabot[bot]',
    committer = 'web-flow',
    verified = true,
    text = message(),
  } = overrides;
  return {
    sha,
    author: { login: author },
    committer: { login: committer },
    commit: { message: text, verification: { verified } },
  };
}

function pull(overrides = {}) {
  const {
    author = 'dependabot[bot]',
    headRepo = repo,
    ref = 'dependabot/npm_and_yarn/vitest-1.0.1',
    ...rest
  } = overrides;
  return {
    number: 1,
    draft: false,
    mergeable: true,
    mergeable_state: 'clean',
    node_id: 'PR_1',
    state: 'open',
    user: { login: author },
    head: { sha: SHA, ref, repo: { full_name: headRepo } },
    base: { ref: 'main', sha: OTHER },
    changed_files: 1,
    commits: 1,
    auto_merge: null,
    ...rest,
  };
}

// A stub of the GitHub API. Every request is recorded; none leaves the process.
function github({
  pr = pull(),
  commits = [commit()],
  reviews = [approval],
  runs = [...checks, ...lanes, ...python],
  laterSha,
  fail,
  files = ['python/uv.lock'],
  baseRules = rules,
  laterBase,
  behind = false,
  otherQueue = false,
  second = false,
  repoCount = 1,
  finalRules = baseRules,
  team = [human],
  statuses = [],
  merged = true,
  finalReviews = reviews,
  finalRuns = runs,
  truncated = false,
} = {}) {
  const calls = [];
  let ruleReads = 0,
    reads = 0,
    reviewReads = 0,
    ciReads = 0;

  const fetchImpl = async (url, { method, body }) => {
    const { pathname } = new URL(url);
    const path = pathname.replace(`/repos/${repo}`, '');
    const sent = body && JSON.parse(body);
    calls.push({ method, path, body: sent });
    const reply = (data) => ({ ok: true, json: async () => data });
    if (fail?.(method, path)) return { ok: false, status: 502 };
    if (method === 'PUT' && path === '/pulls/1/merge') return reply({ merged });
    if (path === '/orgs/MCPJam/teams/pr-approvers/members') return reply(team);
    if (path === `/commits/${SHA}/check-runs`) {
      const page = ciReads++ ? finalRuns : runs;
      return reply({ total_count: page.length + Number(truncated), check_runs: page });
    }
    if (path === `/commits/${SHA}/status`) return reply({ total_count: statuses.length, statuses });

    if (path === '/pulls')
      return reply(otherQueue ? [pr, pull({ number: 2, auto_merge: {} })] : second ? [pr, pull({ number: 2 })] : [pr]);
    if (path === '/rules/branches/main') return reply(ruleReads++ ? finalRules : baseRules);
    if (path === '/installation/repositories')
      return reply({ total_count: repoCount, repositories: [{ full_name: repo }] });
    if (path === '/pulls/1/files') return reply(files.map((filename) => ({ filename, status: 'modified' })));
    if (path === `/compare/${OTHER}...${SHA}`)
      return reply({ status: behind ? 'diverged' : 'ahead', behind_by: behind ? 1 : 0 });
    if (path === '/pulls/1') {
      reads += 1;
      const head = reads > 1 && laterSha ? { ...pr.head, sha: laterSha } : pr.head;
      return reply({
        ...pr,
        head,
        base: reads > 1 && laterBase ? { ...pr.base, sha: laterBase } : pr.base,
        auto_merge: pr.auto_merge,
      });
    }
    if (path === '/pulls/1/commits') {
      const offset = (Number(new URL(url).searchParams.get('page')) - 1) * 100;
      return reply(commits.slice(offset, offset + 100));
    }
    if (path === '/pulls/1/reviews') return reply(reviewReads++ ? finalReviews : reviews);
    throw new Error(`unstubbed ${method} ${path}`);
  };
  return { fetchImpl, calls };
}

async function decide(
  fixture,
  {
    module = script,
    dryRun = false,
    app = true,
    canarySha,
    requireReady,
    trustedSha = OTHER,
    appSlug = 'mcpjam-inspector-dependabot',
  } = {},
) {
  const { fetchImpl, calls } = github(fixture);
  const api = module.createApi({ token: 'fake', fetchImpl });
  const results = await module.run({
    api,
    repo,
    dryRun,
    canarySha,
    requireReady,
    trustedSha,
    appSlug,
    mergeApi: app ? api : undefined,
    log: () => {},
  });
  const writes = calls.filter((c) => c.method !== 'GET');
  return {
    results,
    merges: writes.filter((c) => c.method === 'PUT'),
    writes,
    approvals: writes.filter((c) => c.path.endsWith('/reviews')),
    calls,
  };
}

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
  [
    'runtime without Inspector coverage',
    { files: ['package-lock.json'], commits: [commit({ text: message(dependency(), dependency('zod', 'indirect')) })] },
  ],
  ['CI turns red before merge', { finalRuns: [...all, { ...green('extra'), conclusion: 'failure' }] }],
  ['missing CI', { runs: [] }],
  ['incomplete CI', { truncated: true }],
  ['wrong provider', { runs: all.map((r) => ({ ...r, app: { id: 8 } })) }],
  ['old CI', { runs: all.map((r) => ({ ...r, head_sha: OTHER })) }],
  ['required skipped', { runs: [{ ...all[0], conclusion: 'skipped' }, ...all.slice(1)] }],
  ['pending status', { statuses: [{ state: 'pending' }] }],
  ['failed status', { statuses: [{ state: 'failure' }] }],
  ...['failure', 'cancelled', 'timed_out', 'action_required', null].map((conclusion) => [
    `additional check ${conclusion}`,
    { runs: [...all, { ...green('extra'), conclusion }] },
  ]),
]) {
  test(`no merge for ${name}`, async () => {
    const { merges, approvals, results } = await decide(fixture);
    assert.deepEqual(merges, []);
    assert.deepEqual(approvals, []);
    assert.equal(results[0]?.error, undefined);
  });
}

test('approval and CI must coincide on the same SHA across all combinations', async () => {
  for (const commit_id of [SHA, OTHER])
    for (const type of ['User', 'Bot']) {
      for (const success of [true, false]) {
        const reviews = [
          { ...approval, commit_id, user: { ...human, type } },
          { user: human, state: 'COMMENTED' },
        ];
        const { merges } = await decide({ reviews, runs: success ? all : [] });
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

// The cases the failure controls below re-run against broken copies.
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
    const { approvals, results, merges } = await decide({ pr: pull({ commits: 2 }), commits }, { module });
    assert.deepEqual(merges, []);
    assert.equal(approvals.length, 0);
    assert.match(results[0].reason, /not every commit/);
  },
  async staleReview(module) {
    const { merges } = await decide({ reviews: [{ ...approval, commit_id: OTHER }] }, { module });
    assert.deepEqual(merges, []);
  },
  async failedJob(module) {
    const { merges } = await decide({ runs: [...all, { ...green('extra'), conclusion: 'failure' }] }, { module });
    assert.deepEqual(merges, []);
  },
  async baseChanged(module) {
    const { merges } = await decide({ laterBase: SHA }, { module });
    assert.deepEqual(merges, []);
  },
  async dryRun(module) {
    const { writes } = await decide({}, { module, dryRun: true });
    assert.deepEqual(writes, []);
  },
  async staleRules(module) {
    const { merges } = await decide({ finalRules: [] }, { module });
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
  ['fresh.base.sha !== trustedSha ||', 'false ||', 'baseChanged'],
  ['if (dryRun) return report', 'if (false) return report', 'dryRun'],
  ['if (final.blocker)', 'if (false)', 'staleRules'],
  ['fresh.head.sha !== sha ||', 'false ||', 'headChanged'],
]) {
  test(`failure control: without \`${guard}\` the ${scenario} case fails`, async () => {
    assert.equal(source.split(guard).length, 2, 'guard text is in the script exactly once');
    const mutant = await import(
      `data:text/javascript,${encodeURIComponent(
        source
          .replace(guard, broken)
          .replace("'./ci-scope.mjs'", JSON.stringify(new URL('./ci-scope.mjs', import.meta.url).href)),
      )}`
    );
    await assert.rejects(scenarios[scenario](mutant), assert.AssertionError);
  });
}

for (const [name, override] of [
  ['unsigned commit', { verified: false }],
  ['Dependabot as author but a person as committer', { committer: 'mallory' }],
  ['no metadata', { text: 'Bump it' }],
  ['unreadable metadata', { text: message('- dependency-name: [a, b]') }],
  [
    'missing update type and no versions',
    { text: message(dependency().replace(/\n {2}update-type.*/, '')).replace(/Bumps x.*\n/, '') },
  ],
  ['shell text in a dependency name', { text: message(dependency('"$(touch /tmp/pwned)"')) }],
]) {
  test(`held: ${name}`, async () => {
    const { approvals, results, merges } = await decide({ commits: [commit(override)] });
    assert.deepEqual(merges, []);
    assert.equal(approvals.length, 0);
    assert.equal(results[0].action, 'hold');
    assert.doesNotMatch(results[0].reason, /pwned/);
  });
}

for (const [name, fixture, reason] of [
  ['electron', { commits: [commit({ text: message(dependency('electron')) })] }, /Electron/],
  [
    'quoted @electron-forge',
    { commits: [commit({ text: message(dependency(), dependency("'@electron-forge/cli'")) })] },
    /Electron/,
  ],
  ['Actions update', { pr: pull({ ref: 'dependabot/github_actions/actions/checkout-7' }) }, /GitHub Actions/],
  [
    'runtime update without covering checks',
    {
      files: ['package-lock.json'],
      runs: all.filter((r) => !r.name.startsWith('Inspector')),
      commits: [commit({ text: message(dependency('zod', 'direct:production')) })],
    },
    /Inspector Tests/,
  ],
  [
    'major even with covering checks',
    { commits: [commit({ text: message(dependency('vite', 'direct:development', 'major')) })], runs: all },
    /major/,
  ],
]) {
  test(`held: ${name}`, async () => {
    const { approvals, results, merges } = await decide(fixture);
    assert.deepEqual(merges, []);
    assert.equal(approvals.length, 0);
    assert.match(results[0].reason + ' ' + results[0].outcome, reason);
  });
}

test('an omitted update type is derived from the versions', () => {
  const bare = dependency('hono', 'indirect').replace(/\n {2}update-type.*/, '');
  const levels = (text) => script.parseMetadata(text)?.map((entry) => entry['update-type'].split('-').at(-1));
  const moved = (from, to) => `Updates \`hono\` from ${from} to ${to}\n${message(bare.replace('1.0.1', to))}`;
  assert.deepEqual(levels(moved('4.13.16', '4.13.28')), ['patch']);
  assert.deepEqual(levels(moved('4.12.0', '4.13.0')), ['minor']);
  assert.deepEqual(levels(moved('3.9.0', '4.0.0')), ['major']);
  assert.equal(levels(moved('abc123', 'def456')), undefined);
});

for (const [name, failing] of [
  ['commits', (method, path) => path.endsWith('/commits')],
  ['checks', (method, path) => path.endsWith('/check-runs')],
  ['reviews', (method, path) => path.endsWith('/reviews')],
  [
    'head recheck',
    (() => {
      let n = 0;
      return (method, path) => path === '/pulls/1' && ++n > 1;
    })(),
  ],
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
  assert.doesNotMatch(
    code,
    /private-key|secrets\.|MCPJAM_BOT|RELEASE_APP|continue-on-error|contents: write|pull-requests: write/,
  );
  assert.match(code, /github\.event_name == 'schedule'/);
  assert.match(code, /github\.run_attempt == 1/);
  assert.match(code, /vars\.DEPENDABOT_MERGE_MODE == 'live'/);
  assert.match(code, /permission-members: read/);
  assert.match(code, /repositories: inspector/);
  assert.match(code, /^permissions: \{\}$/m);
  assert.match(code, /github\.ref == 'refs\/heads\/main'/);
  for (const [, ref] of code.matchAll(/uses: \S+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/);
});

test('all selected jobs must actually run, including every Python leg, shard and package lane', async () => {
  const files = ['package-lock.json', 'examples/evals/asana/package.json', 'python/uv.lock'];
  const pr = pull({ changed_files: 3 });
  assert.equal((await decide({ pr, files, runs: all })).merges.length, 1);
  for (const omitted of all) {
    const runs = all.map((r) => (r === omitted ? { ...r, conclusion: 'skipped' } : r));
    const { merges, results } = await decide({ pr, files, runs });
    assert.deepEqual(merges, [], omitted.name);
    assert.ok(results[0].outcome.includes(omitted.name), omitted.name);
  }
});

test('Python runtime needs Python legs and no unrelated Inspector shards', async () => {
  const fixture = {
    pr: pull({ ref: 'dependabot/uv/python/group' }),
    commits: [commit({ text: message(dependency('httpx', 'direct:production')) })],
  };
  assert.equal((await decide(fixture)).merges.length, 1);
  assert.equal((await decide({ ...fixture, runs: [...checks, ...lanes, green('Python SDK')] })).merges.length, 0);
});

test('an example outside the branch prefix still needs its build', async () => {
  const files = ['examples/evals/asana/package.json'];
  assert.equal((await decide({ files, runs: all.slice(0, -1) })).merges.length, 0);
  assert.equal((await decide({ files, runs: all })).merges.length, 1);
});

for (const [name, fixture, pattern] of [
  ['queue', { pr: pull({ auto_merge: {} }) }, /queue|auto-merge/i],
  ['other queue', { otherQueue: true }, /queue|auto-merge/i],
  ['changed base', { laterBase: SHA }, /changed/i],
  ['outdated base', { behind: true }, /behind|base/i],
  ['conflict', { pr: pull({ mergeable: false }) }, /conflict/i],
  ['dismissal', { finalReviews: [] }, /review/i],
  ['check rerun', { finalRuns: [] }, /waiting/i],
  ['empty file list', { files: [] }, /file/i],
  ['truncated file list', { pr: pull({ changed_files: 2 }) }, /file/i],
  ['workflow in mixed update', { files: ['.github/workflows/test.yml'] }, /file/i],
  ['unknown change', { files: ['anything.sh'] }, /file/i],
  ['too many App repositories', { repoCount: 2 }, /App/],
  ['team rule lost before merge', { finalRules: [] }, /review/],
  ['no strict checks', { baseRules: rules.slice(0, 1) }, /check/i],
  ['no current team rule', { baseRules: rules.slice(1) }, /review/i],
]) {
  test(`same hold live and dry with no writes: ${name}`, async () => {
    for (const dryRun of [true, false]) {
      const { writes, results } = await decide(fixture, { dryRun });
      assert.deepEqual(writes, []);
      assert.match(results[0].outcome, pattern);
    }
  });
}

test('default report cannot claim readiness or write without the dedicated App', async () => {
  for (const options of [{ app: false }, { appSlug: 'shared' }, { trustedSha: SHA }]) {
    const { writes, results } = await decide({}, options);
    assert.deepEqual(writes, []);
    assert.match(results[0].outcome, /App|main/);
  }
});

test('a membership outage fails preflight before processing any changes', async () => {
  await assert.rejects(decide({ fail: (_, path) => path.endsWith('/members') }), /502/);
});

test('eligible dry run repeats gates without writes', async () => {
  const { calls, writes, results } = await decide({}, { dryRun: true });
  assert.equal(results[0].outcome, 'eligible (dry run)');
  assert.deepEqual(writes, []);
  for (const suffix of ['/reviews', '/check-runs', '/members', '/rules/branches/main']) {
    assert.ok(calls.filter((c) => c.path.endsWith(suffix)).length >= 2, suffix);
  }
});

test('a successful or uncertain squash ends the scan before the next PR', async () => {
  for (const lost of [false, true]) {
    const { calls, results } = await decide({ second: true, fail: (method) => lost && method === 'PUT' });
    assert.equal(calls.filter((c) => c.method === 'PUT').length, 1);
    assert.ok(!calls.some((c) => c.path === '/pulls/2'));
    if (lost) assert.match(results[0].error, /502/);
    else assert.equal(results[0].outcome, 'merged');
  }
});

test('each weakened main rule independently prevents a squash', async () => {
  for (const weaken of [
    (p) => {
      p[0].dismiss_stale_reviews_on_push = false;
    },
    (p) => {
      p[0].require_last_push_approval = false;
    },
    (p) => {
      p[0].required_reviewers[0].reviewer.id = 0;
    },
    (p) => {
      p[0].required_reviewers[0].file_patterns.push('!python/**');
    },
    (p) => {
      p[1].strict_required_status_checks_policy = false;
    },
    (p) => {
      p[1].required_status_checks[0].integration_id = 0;
    },
    (p) => {
      p[1].required_status_checks.pop();
    },
  ]) {
    const baseRules = structuredClone(rules);
    weaken(baseRules.map((r) => r.parameters));
    const { writes, results } = await decide({ baseRules });
    assert.deepEqual(writes, []);
    assert.match(results[0].outcome, /main needs/);
  }
});

test('a configured canary permits only the selected head', async () => {
  for (const canarySha of [SHA, OTHER, 'malformed']) {
    const { merges } = await decide({}, { canarySha });
    assert.equal(merges.length, Number(canarySha === SHA));
  }
});

test('opt-in verification fails without App, enforced rules, or a reconciled queue', async () => {
  const options = { dryRun: true, requireReady: true };
  await assert.rejects(decide({}, { ...options, app: false }), /preflight/);
  await assert.rejects(decide({ baseRules: [] }, options), /preflight/);
  await assert.rejects(decide({ otherQueue: true }, options), /preflight/);
});

test('the commits API limit never admits an incomplete history', async () => {
  const commits = Array.from({ length: 250 }, () => commit());
  const { results, writes } = await decide({ pr: pull({ commits: 251 }), commits });
  assert.equal(results[0].action, 'hold');
  assert.deepEqual(writes, []);
});

test('canary verification fails unless that exact revision reaches the final gate', async () => {
  const verify = { dryRun: true, requireReady: true, canarySha: SHA };
  await assert.rejects(decide({}, { ...verify, canarySha: OTHER }), /canary/i);
  await assert.rejects(decide({ finalRules: [] }, verify), /canary/i);
  await assert.rejects(decide({ finalReviews: [] }, verify), /canary/i);
  const { results, writes } = await decide({}, verify);
  assert.deepEqual(writes, []);
  assert.equal(results[0].outcome, 'eligible (dry run)');
});
