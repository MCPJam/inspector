import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditPreviewVariables, report, TEMPLATE_UNSET, unexpectedNames } from './preview-variable-names.mjs';

const SECRET = 'value-that-must-never-be-reported';

// `relisted` is the environment list Railway returns on every read after the
// first; `failing` names previews whose variable query returns an error.
function railway({ environments, relisted = environments, service = {}, shared = {}, failing = [], errors, body }) {
  const requests = [];
  let listings = 0;
  const fetchImpl = async (_endpoint, init) => {
    const { query, variables } = JSON.parse(init.body);
    requests.push(variables);
    if (body) return { ok: true, json: async () => JSON.parse(body) };
    let data;
    if (query.includes('environments')) {
      const names = listings++ === 0 ? environments : relisted;
      data = { project: { environments: {
        pageInfo: { endCursor: null, hasNextPage: false },
        edges: names.map((name) => ({ node: { id: `id-${name}`, name } })),
      } } };
    } else {
      const name = variables.e.slice(3);
      if (failing.includes(name)) return { ok: true, json: async () => ({ errors: [{ message: 'not found' }] }) };
      data = { variables: variables.s ? service[name] ?? {} : shared[name] ?? {} };
    }
    return { ok: true, json: async () => (errors ? { errors } : { data }) };
  };
  return { fetchImpl, requests };
}

const audit = (fixture) =>
  auditPreviewVariables({ token: 't', projectId: 'p', serviceId: 's', ...railway(fixture) });

test('allowlisted and Railway-injected names pass', () => {
  assert.deepEqual(unexpectedNames(['WORKOS_CLIENT_ID', 'RAILWAY_PUBLIC_DOMAIN', 'VITE_CONVEX_URL']), []);
});

test('RAILWAY_ names that Railway does not inject are reported', () => {
  assert.deepEqual(
    unexpectedNames(['RAILWAY_ENVIRONMENT_NAME', 'RAILWAY_TOKEN', 'RAILWAY_API_TOKEN']),
    ['RAILWAY_API_TOKEN', 'RAILWAY_TOKEN'],
  );
});

test('a preview copied from staging is reported by name only', async () => {
  const { findings } = await audit({
    environments: ['production', 'staging', 'pr-1', 'pr-be-2'],
    service: {
      'pr-1': { SENTRY_AUTH_TOKEN: SECRET, WORKOS_API_KEY: SECRET, VITE_ENVIRONMENT: 'preview' },
      'pr-be-2': { VITE_ENVIRONMENT: 'preview' },
      staging: { SENTRY_AUTH_TOKEN: SECRET },
    },
  });
  assert.deepEqual(findings, [{ environment: 'pr-1', names: ['SENTRY_AUTH_TOKEN', 'WORKOS_API_KEY'] }]);
  assert.doesNotMatch(JSON.stringify(findings), new RegExp(SECRET));
});

test('shared variables count as inherited', async () => {
  const { findings } = await audit({ environments: ['pr-3'], shared: { 'pr-3': { E2B_API_KEY: SECRET } } });
  assert.deepEqual(findings, [{ environment: 'pr-3', names: ['E2B_API_KEY'] }]);
});

test('production and staging are never read', async () => {
  const { fetchImpl, requests } = railway({ environments: ['production', 'staging', 'pr-4'] });
  await auditPreviewVariables({ token: 't', projectId: 'p', serviceId: 's', fetchImpl });
  const read = requests.filter((variables) => variables.e).map((variables) => variables.e);
  assert.deepEqual([...new Set(read)], ['id-pr-4']);
});

test('a Railway error fails without echoing its text', async () => {
  await assert.rejects(
    audit({ environments: [], errors: [{ message: `bad value ${SECRET}` }] }),
    (error) => !error.message.includes(SECRET),
  );
});

test('a body that is not JSON fails without echoing it', async () => {
  await assert.rejects(
    audit({ environments: [], body: `{"variables":{"SENTRY_AUTH_TOKEN":"${SECRET}"` }),
    (error) => error.message === 'Railway returned a body that is not JSON.',
  );
});

test('a preview deleted during the audit is skipped and noted', async () => {
  const result = await audit({
    environments: ['pr-5', 'pr-6'],
    relisted: ['pr-6'],
    failing: ['pr-5'],
    service: { 'pr-6': { SENTRY_AUTH_TOKEN: SECRET } },
  });
  assert.deepEqual(result, {
    findings: [{ environment: 'pr-6', names: ['SENTRY_AUTH_TOKEN'] }],
    gone: ['pr-5'],
  });
});

test('a failed read of a preview that still exists fails the audit', async () => {
  await assert.rejects(audit({ environments: ['pr-7'], failing: ['pr-7'] }), /Railway refused/);
});

const findings = [{ environment: 'pr-1', names: ['SENTRY_AUTH_TOKEN'] }];

test('findings fail the run once the preview template is set', () => {
  const { summary, failed } = report({ findings, gone: [] }, 'template-id');
  assert.equal(failed, true);
  assert.match(summary, /\| `pr-1` \| SENTRY_AUTH_TOKEN \|/);
  assert.doesNotMatch(summary, /RAILWAY_PREVIEW_TEMPLATE_ENVIRONMENT/);
});

test('without the preview template, findings are reported and the unset variable named', () => {
  const { summary, failed } = report({ findings, gone: ['pr-5'] }, '');
  assert.equal(failed, false);
  assert.match(summary, /\| `pr-1` \| SENTRY_AUTH_TOKEN \|/);
  assert.match(summary, /not checked: `pr-5`/);
  assert.ok(summary.includes(TEMPLATE_UNSET));
});
