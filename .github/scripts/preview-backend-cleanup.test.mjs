import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { cleanupBackendPreviews } from './preview-backend-cleanup.mjs';

const NOW = Date.parse('2027-01-01T12:00:00Z');
const hoursAgo = (hours) => new Date(NOW - hours * 3_600_000).toISOString();

const pull = (number, ref, extra = {}) => ({
  number,
  state: 'closed',
  closed_at: hoursAgo(1),
  updated_at: hoursAgo(1),
  user: { login: 'someone' },
  head: { ref, repo: { full_name: 'test/inspector' } },
  ...extra,
});

// Stub of the GitHub API. `open` maps a repo to the branches its open PRs use,
// `current` overrides what a single-PR read returns, `fail` picks requests that
// answer 500.
function stub({ closed = [], open = {}, current = {}, fail = () => false } = {}) {
  const dispatches = [];
  const requests = [];
  const reply = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
  const fetchImpl = async (href, init) => {
    const url = new URL(href);
    requests.push({ url, init });
    if (fail(url, init)) return reply({}, 500);
    const [, , owner, name, resource, number] = url.pathname.split('/');
    const repo = `${owner}/${name}`;
    if (init.method === 'POST') {
      assert.equal(url.pathname, '/repos/test/backend/dispatches');
      dispatches.push(JSON.parse(init.body));
      return reply(null, 204);
    }
    if (!resource) return reply({ default_branch: 'main' });
    if (number) {
      return reply(current[number] ?? closed.find((pr) => pr.number === Number(number)));
    }
    if (url.searchParams.get('state') === 'closed') {
      const page = Number(url.searchParams.get('page'));
      return reply(closed.slice((page - 1) * 100, page * 100));
    }
    const head = url.searchParams.get('head');
    return reply((open[repo] ?? []).filter((ref) => head === `${owner}:${ref}`).map((ref) => ({ ref })));
  };
  return { fetchImpl, dispatches, requests };
}

const ENV = {
  INSPECTOR_REPO: 'test/inspector',
  BACKEND_REPO: 'test/backend',
  GITHUB_TOKEN: 'fake-read',
  BACKEND_GITHUB_TOKEN: 'fake-dispatch',
  DRY_RUN: '0',
};

async function run(world, env = {}, { now = NOW, cleanup = cleanupBackendPreviews } = {}) {
  const api = stub(world);
  const logs = [];
  const result = await cleanup({
    env: { ...ENV, ...env }, fetchImpl: api.fetchImpl, now, log: (line) => logs.push(line),
  });
  return { ...api, result, logs, branches: api.dispatches.map((d) => d.client_payload.branch) };
}

test('a closed PR gets exactly one request for its branch', async () => {
  const r = await run({ closed: [pull(1, 'feature')] });
  assert.deepEqual(r.dispatches, [
    { event_type: 'inspector_preview_cleanup', client_payload: { branch: 'feature', inspector_pr_number: 1 } },
  ]);
  assert.equal(r.result.failed, 0);
});

// Each scenario must send nothing. The failure controls below rerun the guarded
// ones against a copy of the script with that guard removed.
const GUARDED = {
  'a PR reopened after the branch lookup': {
    world: { closed: [pull(1, 'feature')], current: { 1: pull(1, 'feature', { state: 'open' }) } },
    guard: "if (current.state !== 'closed') {",
  },
  'a reused branch with an open Inspector PR': {
    world: { closed: [pull(1, 'feature')], open: { 'test/inspector': ['feature'] } },
    guard: 'if (await hasOpenPr(branch)) {',
  },
  'a branch with an open backend PR': {
    world: { closed: [pull(1, 'feature')], open: { 'test/backend': ['feature'] } },
    guard: 'if (await hasOpenPr(branch)) {',
  },
  'a PR closed before the window': {
    world: { closed: [pull(1, 'feature', { closed_at: hoursAgo(5) })] },
    guard: 'closedAt < since || ',
  },
};

for (const [name, { world }] of Object.entries(GUARDED)) {
  test(`${name} gets no request`, async () => {
    const r = await run(world);
    assert.deepEqual(r.dispatches, []);
    assert.equal(r.result.failed, 0);
  });
}

for (const [name, { world, guard }] of Object.entries(GUARDED)) {
  test(`failure control: without its guard, ${name} is sent`, async () => {
    const source = readFileSync(new URL('preview-backend-cleanup.mjs', import.meta.url), 'utf8');
    assert.ok(source.includes(guard), `guard not found: ${guard}`);
    const replacement = guard.startsWith('if') ? 'if (false) {' : '';
    const dir = mkdtempSync(join(tmpdir(), 'backend-cleanup-'));
    try {
      const path = join(dir, 'mutated.mjs');
      writeFileSync(path, source.replace(guard, replacement));
      const { cleanupBackendPreviews: mutated } = await import(pathToFileURL(path).href);
      const r = await run(world, {}, { cleanup: mutated });
      assert.deepEqual(r.branches, ['feature']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('fork, Dependabot, default-branch and just-closed PRs get no request', async () => {
  const r = await run({
    closed: [
      pull(1, 'fork', { head: { ref: 'fork', repo: { full_name: 'other/inspector' } } }),
      pull(2, 'deleted-fork', { head: { ref: 'deleted-fork', repo: null } }),
      pull(3, 'deps', { user: { login: 'dependabot[bot]' } }),
      pull(4, 'main'),
      pull(5, 'just-closed', { closed_at: hoursAgo(0.25) }),
      pull(6, 'wanted'),
    ],
  });
  assert.deepEqual(r.branches, ['wanted']);
});

test('shell text in a branch name stays data', async () => {
  const branch = 'x"$(touch${IFS}pwned)`id`;&head=a#';
  const r = await run({ closed: [pull(1, branch)] });
  assert.deepEqual(r.branches, [branch]);
  const lookups = r.requests.filter(({ url }) => url.searchParams.has('head'));
  assert.deepEqual(lookups.map(({ url }) => url.searchParams.get('head')), [`test:${branch}`, `test:${branch}`]);
});

test('each token goes only to its own repo', async () => {
  const r = await run({ closed: [pull(1, 'feature')] });
  for (const { url, init } of r.requests) {
    const token = url.pathname.startsWith('/repos/test/backend') ? 'fake-dispatch' : 'fake-read';
    assert.equal(init.headers.authorization, `Bearer ${token}`);
  }
});

const PER_PR_FAILURES = {
  'Inspector open-PR lookup': (url) => url.pathname === '/repos/test/inspector/pulls' && url.searchParams.get('head') === 'test:bad',
  'backend open-PR lookup': (url) => url.pathname === '/repos/test/backend/pulls' && url.searchParams.get('head') === 'test:bad',
  'recheck': (url) => url.pathname === '/repos/test/inspector/pulls/1',
  'dispatch': (url, init) => init.method === 'POST' && JSON.parse(init.body).client_payload.branch === 'bad',
};
for (const [name, fail] of Object.entries(PER_PR_FAILURES)) {
  test(`a failed ${name} sends nothing for that PR and counts as failed`, async () => {
    const r = await run({ closed: [pull(1, 'bad'), pull(2, 'good')], fail });
    assert.deepEqual(r.branches, ['good']);
    assert.equal(r.result.failed, 1);
    assert.match(r.logs.join('\n'), /::error::#1: .*HTTP 500/);
  });
}

test('a failed closed-PR list or default-branch read sends nothing at all', async () => {
  for (const fail of [
    (url) => url.searchParams.get('state') === 'closed',
    (url) => url.pathname === '/repos/test/backend',
  ]) {
    const api = stub({ closed: [pull(1, 'feature')], fail });
    await assert.rejects(cleanupBackendPreviews({ env: ENV, fetchImpl: api.fetchImpl, now: NOW }), /HTTP 500/);
    assert.deepEqual(api.dispatches, []);
  }
});

test('a dry run, also the default, sends nothing', async () => {
  for (const DRY_RUN of ['1', undefined, '']) {
    const r = await run({ closed: [pull(1, 'feature')] }, { DRY_RUN });
    assert.equal(r.requests.filter(({ init }) => init.method !== 'GET').length, 0);
    assert.equal(r.result.wouldSend, 1);
  }
});

test('paging goes on until the window is covered', async () => {
  const closed = Array.from({ length: 101 }, (_, i) => pull(i + 1, `b${i + 1}`));
  const r = await run({ closed }, { MAX_REQUESTS: '200' });
  assert.equal(r.dispatches.length, 101);
});

test('the cap holds each run, and hourly runs reach every PR', async () => {
  for (let total = 1; total <= 12; total += 1) {
    for (let cap = 1; cap <= 5; cap += 1) {
      const closed = Array.from({ length: total }, (_, i) => pull(i + 1, `b${i + 1}`));
      const sent = new Set();
      for (let hour = 0; hour < Math.ceil(total / cap); hour += 1) {
        const r = await run({ closed }, { MAX_REQUESTS: String(cap), WINDOW_HOURS: '100' }, { now: NOW + hour * 3_600_000 });
        assert.equal(r.dispatches.length, Math.min(total, cap));
        r.branches.forEach((branch) => sent.add(branch));
      }
      assert.equal(sent.size, total, `total ${total}, cap ${cap}`);
    }
  }
});

test('the script exits red on an API failure and writes no request', () => {
  const dir = mkdtempSync(join(tmpdir(), 'backend-cleanup-'));
  try {
    const preload = join(dir, 'offline.mjs');
    const log = join(dir, 'posts');
    writeFileSync(preload, `import { appendFileSync } from 'node:fs';
globalThis.fetch = async (href, init) => {
  if (init.method === 'POST') appendFileSync(${JSON.stringify(log)}, href);
  return { ok: false, status: 503 };
};
`);
    const r = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, fileURLToPath(new URL('preview-backend-cleanup.mjs', import.meta.url))], {
      encoding: 'utf8', env: { PATH: process.env.PATH, ...ENV },
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /HTTP 503/);
    assert.equal(existsSync(log), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the scheduled job runs main, dry on manual runs, with the secret on one step', () => {
  const workflow = readFileSync(new URL('../workflows/preview-reaper.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(workflow, /pull_request_target|\n {2}pull_request:/);
  assert.match(workflow, /dry_run:[\s\S]*?default: true/);
  const job = workflow.split('\n  backend-previews:\n')[1];
  assert.match(job, /ref: main\n {10}persist-credentials: false/);
  assert.match(job, /DRY_RUN: \$\{\{ inputs\.dry_run && '1' \|\| '0' \}\}/);
  assert.equal(job.match(/secrets\./g).length, 1);
  assert.match(job, /run: node \.github\/scripts\/preview-backend-cleanup\.mjs\n/);
  assert.equal(existsSync(new URL('../workflows/preview-close.yml', import.meta.url)), false);
});
