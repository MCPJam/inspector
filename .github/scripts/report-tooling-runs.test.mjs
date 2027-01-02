import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  buildToolingNotification,
  candidateRun,
  fetchToolingNotification,
  postSlackNotification,
  TOOLING_WORKFLOWS,
} from './report-tooling-runs.mjs';

const repository = 'MCPJam/inspector';
const serverUrl = 'https://github.com';
const runs = (...conclusions) => conclusions.map((conclusion, i) => ({ id: 100 - i, conclusion }));

function event(name, conclusion, overrides = {}) {
  return {
    repository: { full_name: repository },
    workflow_run: {
      id: 500,
      workflow_id: 77,
      name,
      conclusion,
      event: 'schedule',
      head_branch: 'main',
      head_repository: { full_name: repository },
      created_at: '2026-12-02T08:00:00Z',
      ...overrides,
    },
  };
}

function notify(name, conclusion, earlier, overrides) {
  const candidate = candidateRun(event(name, conclusion, overrides), repository);
  assert.ok(candidate);
  return buildToolingNotification(candidate, earlier, serverUrl);
}

test('a frequent workflow posts once, at three failures in a row', () => {
  assert.equal(notify('Preview watchdog', 'failure', runs('failure', 'success')), null);
  const text = notify('Preview watchdog', 'failure', runs('failure', 'failure', 'success'));
  assert.match(text, /\*Preview watchdog\* failed 3 runs in a row on main/);
  assert.match(text, /github\.com\/MCPJam\/inspector\/actions\/runs\/500/);
  assert.equal(notify('Preview watchdog', 'failure', runs('failure', 'failure', 'failure')), null);
});

test('recovery posts only after a reported streak, skipping cancelled runs', () => {
  assert.match(
    notify('Preview reaper', 'success', runs('cancelled', 'failure', 'failure', 'success')),
    /recovered on main/
  );
  assert.equal(notify('Preview reaper', 'success', runs('failure', 'success')), null);
});

test('a router deploy from a branch warns when it succeeds, with the name escaped', () => {
  const branch = { head_branch: 'fix/<!here>`&', event: 'workflow_dispatch' };
  const text = notify('Deploy preview router', 'success', [], branch);
  assert.match(text, /deployed branch `fix\/&lt;!here&gt;&amp;`, not main/);
  assert.equal(notify('Deploy preview router', 'failure', [], branch), null);
  assert.match(notify('Deploy preview router', 'failure', runs('success')), /failed on main/);
});

test('other branches, pull requests, forks and unknown workflows are ignored', () => {
  for (const [name, overrides] of [
    ['Preview watchdog', { head_branch: 'feature/x', event: 'workflow_dispatch' }],
    ['Deploy preview router', { head_branch: 'feature/x', event: 'push' }],
    ['Preview watchdog', { event: 'pull_request' }],
    ['Preview watchdog', { head_repository: { full_name: 'attacker/inspector' } }],
    ['Release', {}],
  ]) {
    assert.equal(candidateRun(event(name, 'failure', overrides), repository), null);
  }
  assert.equal(candidateRun(event('Preview watchdog', 'cancelled'), repository), null);
});

test('a workflow whose registered path differs is refused', async () => {
  const fetchImpl = async () =>
    new Response(JSON.stringify({ name: 'Preview watchdog', path: '.github/workflows/x.yml' }));
  const result = await fetchToolingNotification(event('Preview watchdog', 'failure'), {
    repository,
    serverUrl,
    apiUrl: 'https://api.github.com',
    token: 'token',
    fetchImpl,
  });
  assert.equal(result, null);
});

test('only earlier completed runs on main are read', async () => {
  const requested = [];
  const fetchImpl = async (url) => {
    requested.push(url.href);
    return new Response(
      JSON.stringify(
        url.pathname.endsWith('/runs')
          ? { workflow_runs: runs('failure', 'failure', 'success') }
          : { name: 'Jamroom previews', path: '.github/workflows/jamroom-preview.yml' }
      )
    );
  };
  const text = await fetchToolingNotification(event('Jamroom previews', 'failure'), {
    repository,
    serverUrl,
    apiUrl: 'https://api.github.com',
    token: 'token',
    fetchImpl,
  });
  assert.match(text, /failed 3 runs in a row/);
  const query = new URL(requested[1]).searchParams;
  assert.equal(query.get('branch'), 'main');
  assert.equal(query.get('status'), 'completed');
  assert.equal(query.get('created'), '<2026-12-02T08:00:00Z');
});

test('Slack posting needs a token and a channel id', async () => {
  await assert.rejects(postSlackNotification({ token: '', channel: 'C1', text: 'x' }));
  await assert.rejects(postSlackNotification({ token: 't', channel: '#tooling', text: 'x' }));
});

test('the listener and the script name the same workflows', () => {
  const listener = readFileSync('.github/workflows/tooling-run-notifications.yml', 'utf8');
  const block = listener.slice(listener.indexOf('workflows:'), listener.indexOf('types:'));
  const listed = [...block.matchAll(/^ {6}- (.+)$/gm)].map(([, name]) => name);
  assert.deepEqual(listed, [...TOOLING_WORKFLOWS.keys()]);
  for (const [name, { path }] of TOOLING_WORKFLOWS) {
    assert.match(readFileSync(path, 'utf8'), new RegExp(`^name: ${name}$`, 'm'));
  }
});
