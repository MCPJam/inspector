import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, copyFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function run(script, args = [], extra = {}, mutate = (source) => source) {
  const dir = mkdtempSync(join(tmpdir(), 'preview-cleanup-'));
  const executable = (name, content) => writeFileSync(join(dir, name), content, { mode: 0o755 });
  for (const name of ['railway-env.sh', 'reap-preview-envs.sh']) {
    copyFileSync(new URL(name, import.meta.url), join(dir, name));
  }
  const reaper = join(dir, 'reap-preview-envs.sh');
  writeFileSync(reaper, mutate(readFileSync(reaper, 'utf8')));
  executable('curl', `#!${process.execPath}
const args = process.argv.slice(2);
const payload = JSON.parse(args.includes('--data') ? args[args.indexOf('--data') + 1] : '{}');
const url = args.at(-1);
const preview = (name) => ({node:{id:name,name,createdAt:process.env.CREATED_AT || new Date().toISOString(),serviceInstances:{edges:[{node:{domains:{serviceDomains:process.env.NO_DOMAIN === '1' ? [] : [{domain:name+'.up.railway.app'}],customDomains:[]}}}]}}});
let body;
if (args.includes('--data')) {
  if (payload.query.includes('mutation D')) body = {data:{environmentDelete:process.env.DELETE_OK !== '0'}};
  else if (process.env.LIST_ERROR === '1') body = {errors:[{message:'Unauthorized'}]};
  else body = {data:{project:{environments:{edges: process.env.ENVIRONMENTS
    ? JSON.parse(process.env.ENVIRONMENTS).map(({name, createdAt, custom}) => ({node:{id:name,name,createdAt,serviceInstances:{edges:[{node:{domains:{serviceDomains:[{domain:name+'.up.railway.app'}],customDomains:custom ? [{domain:'example.test'}] : []}}}]}}}))
    : ['production','staging','pr-1','pr-2','pr-be-3'].map(preview)}}}};
  process.stdout.write(JSON.stringify(body));
} else {
  body = url.includes('state=open') ? JSON.parse(process.env.OPEN_PRS || '[]') : {state:process.env.PR_STATE || 'closed',closed_at:'2020-01-01T00:00:00Z'};
  require('node:fs').writeFileSync(args[args.indexOf('-o')+1],JSON.stringify(body));
  process.stdout.write(url.includes('state=open') && url.includes('test/inspector/') ? (process.env.INSPECTOR_LIST_HTTP || process.env.PR_HTTP || '200') : (process.env.PR_HTTP || '200'));
}
`);
  executable('workos-cleanup.sh', '#!/bin/bash\nif [ "$1" = --count ]; then echo 10; exit "${WORKOS_COUNT_FAIL:-0}"; fi\nexit "${WORKOS_FAIL:-0}"\n');
  executable('railway-retry.sh', '#!/bin/bash\nprintf "%s\\n" "$*" >> "$DELETE_LOG"\n"$@"\n');
  const log = join(dir, 'deletes');
  try {
    const result = spawnSync('bash', [join(dir, script), ...args], {
      encoding: 'utf8', env: {
        ...process.env, PATH: `${dir}:${process.env.PATH}`, DELETE_LOG: log,
        RAILWAY_API_TOKEN:'test',RAILWAY_PROJECT_ID:'test',GITHUB_TOKEN:'test',
        INSPECTOR_REPO:'test/inspector',BACKEND_REPO:'test/backend',BACKEND_GITHUB_TOKEN:'test',
        STAGING_WORKOS_API_KEY:'test',DRY_RUN:'0',GRACE_MINUTES:'0',
        ...extra,
      },
    });
    let deletes = '';
    try { deletes = readFileSync(log, 'utf8'); } catch {}
    return {...result, deletes};
  } finally { rmSync(dir, { recursive:true, force:true }); }
}

test('targeted close deletes only its exact preview', () => {
  const r = run('reap-preview-envs.sh', [], {TARGET_ENVIRONMENT:'pr-1'});
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.deletes, /delete pr-1\n/);
  assert.doesNotMatch(r.deletes, /pr-2|pr-be|production|staging/);
});
test('backend target deletes only the closed backend preview', () => {
  const r = run('reap-preview-envs.sh', [], {TARGET_ENVIRONMENT:'pr-be-3'});
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.deletes, /delete pr-be-3\n/);
  assert.doesNotMatch(r.deletes, /delete pr-[12]/);
});
test('a reopened PR is preserved even if absent from the open-list snapshot', () => {
  const r = run('reap-preview-envs.sh', [], {TARGET_ENVIRONMENT:'pr-1',PR_STATE:'open'});
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.deletes, '');
});
test('WorkOS failure prevents deletion and fails cleanup', () => {
  const r = run('reap-preview-envs.sh', [], {TARGET_ENVIRONMENT:'pr-1',WORKOS_FAIL:'1'});
  assert.equal(r.status, 1);
  assert.equal(r.deletes, '');
});
test('PR lookup failure never deletes an environment', () => {
  const r = run('reap-preview-envs.sh', [], {TARGET_ENVIRONMENT:'pr-1',PR_HTTP:'403'});
  assert.equal(r.status, 1);
  assert.equal(r.deletes, '');
});
test('non-preview target is rejected', () => {
  const r = run('reap-preview-envs.sh', [], {TARGET_ENVIRONMENT:'production'});
  assert.equal(r.status, 2);
  assert.equal(r.deletes, '');
});
test('dry run cannot delete', () => {
  const r = run('reap-preview-envs.sh', [], {TARGET_ENVIRONMENT:'pr-1',DRY_RUN:'1'});
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.deletes, '');
});
test('Railway lookup errors do not masquerade as already deleted', () => {
  const r = run('railway-env.sh', ['delete','pr-1'], {LIST_ERROR:'1'});
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stdout, /nothing to delete/);
});
test('Railway must confirm the deletion mutation', () => {
  const r = run('railway-env.sh', ['delete','pr-1'], {DELETE_OK:'0'});
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stdout, /deleted environment/);
});
test('an absent preview is idempotent', () => {
  const r = run('railway-env.sh', ['delete','pr-999']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /nothing to delete/);
});

test('an absent target needs no WorkOS access', () => {
  const r = run('reap-preview-envs.sh', [], {TARGET_ENVIRONMENT:'pr-999',WORKOS_FAIL:'1'});
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.deletes, '');
});
test('scheduled reconciliation keeps its deletion cap', () => {
  const r = run('reap-preview-envs.sh', [], {MAX_DELETIONS:'1'});
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.deletes.trim().split('\n').length, 1);
  assert.match(r.stdout, /deferred 2/);
});
test('a preview past the age limit is reaped while its PR is open', () => {
  const r = run('reap-preview-envs.sh', [], {
    MAX_AGE_DAYS:'7',CREATED_AT:'2026-01-01T00:00:00.123Z',PR_STATE:'open',
    OPEN_PRS:JSON.stringify([{number:1},{number:2},{number:3}]),
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.deletes, /delete pr-1\n/);
  assert.match(r.deletes, /delete pr-2\n/);
  assert.match(r.deletes, /delete pr-be-3\n/);
  assert.doesNotMatch(r.deletes, /production|staging/);
  assert.match(r.stdout, /reaped 3 \(3 past max age\)/);
});
test('a preview inside the age limit is kept while its PR is open', () => {
  const r = run('reap-preview-envs.sh', [], {
    MAX_AGE_DAYS:'7',PR_STATE:'open',
    OPEN_PRS:JSON.stringify([{number:1},{number:2},{number:3}]),
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.deletes, '');
  assert.match(r.stdout, /3 kept \(PR open\)/);
});
test('without an age limit an old preview of an open PR is kept', () => {
  const r = run('reap-preview-envs.sh', [], {
    CREATED_AT:'2026-01-01T00:00:00.123Z',PR_STATE:'open',
    OPEN_PRS:JSON.stringify([{number:1},{number:2},{number:3}]),
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.deletes, '');
});
test('an age limit with a leading zero is read as decimal', () => {
  const r = run('reap-preview-envs.sh', [], {
    MAX_AGE_DAYS:'08',CREATED_AT:'2026-01-01T00:00:00.123Z',PR_STATE:'open',
    OPEN_PRS:JSON.stringify([{number:1},{number:2},{number:3}]),
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /older than 8d/);
  assert.match(r.stdout, /reaped 3 \(3 past max age\)/);
});
test('a non-numeric age limit is rejected', () => {
  const r = run('reap-preview-envs.sh', [], {MAX_AGE_DAYS:'7d'});
  assert.equal(r.status, 2);
  assert.equal(r.deletes, '');
});

test('a preview without a URL can be deleted during a WorkOS outage', () => {
  const r = run('reap-preview-envs.sh', [], {
    TARGET_ENVIRONMENT:'pr-1',NO_DOMAIN:'1',WORKOS_COUNT_FAIL:'1',WORKOS_FAIL:'1',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.deletes, /delete pr-1\n/);
});
test('targeted backend cleanup does not depend on listing inspector PRs', () => {
  const r = run('reap-preview-envs.sh', [], {
    TARGET_ENVIRONMENT:'pr-be-3',INSPECTOR_LIST_HTTP:'403',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.deletes, /delete pr-be-3\n/);
});

const OLD = '2026-01-01T00:00:00Z';
const mixedAges = (extra = {}, mutate) => {
  const fresh = new Date().toISOString();
  const environment = (name, createdAt, custom) => ({name, createdAt, custom});
  return run('reap-preview-envs.sh', [], {
    MAX_AGE_DAYS:'7', PR_STATE:'open',
    OPEN_PRS:JSON.stringify([1,2,3,12].map((number) => ({number}))),
    ENVIRONMENTS:JSON.stringify([
      environment('production', OLD), environment('staging', OLD),
      environment('personal-pr-1', OLD), environment('pr-1x', OLD),
      environment('pr-1', OLD), environment('pr-2', fresh), environment('pr-12', fresh),
      environment('pr-be-1', fresh), environment('pr-3', OLD, true),
    ]),
    ...extra,
  }, mutate);
};
const deleted = (r) => r.deletes.trim().split('\n').filter(Boolean).map((line) => line.split(' ').at(-1));

test('a mixed-age sweep deletes only the expired preview', () => {
  const r = mixedAges();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(deleted(r), ['pr-1']);
});
test('a mixed-age dry run deletes nothing', () => {
  const r = mixedAges({DRY_RUN:'1'});
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(deleted(r), []);
  assert.match(r.stdout, /would reap pr-1 /);
});
test('failure control: without the age check, fresh previews are deleted', () => {
  const guard = '[ "$CREATED_AT" -lt "$EXPIRES_BEFORE" ]';
  const r = mixedAges({}, (source) => {
    assert.ok(source.includes(guard));
    return source.replace(guard, 'true');
  });
  assert.deepEqual(deleted(r), ['pr-1','pr-2','pr-12','pr-be-1']);
});
