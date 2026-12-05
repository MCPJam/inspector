import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditPreviewVariables, unexpectedNames } from './preview-variable-names.mjs';

const SECRET = 'value-that-must-never-be-reported';

function railway({ environments, service = {}, shared = {}, errors }) {
  const requests = [];
  const fetchImpl = async (_endpoint, init) => {
    const { query, variables } = JSON.parse(init.body);
    requests.push(variables);
    let data;
    if (query.includes('environments')) {
      data = { project: { environments: {
        pageInfo: { endCursor: null, hasNextPage: false },
        edges: environments.map((name) => ({ node: { id: `id-${name}`, name } })),
      } } };
    } else {
      const name = variables.e.slice(3);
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

test('a preview copied from staging is reported by name only', async () => {
  const findings = await audit({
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
  const findings = await audit({ environments: ['pr-3'], shared: { 'pr-3': { E2B_API_KEY: SECRET } } });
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
