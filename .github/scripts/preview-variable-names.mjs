#!/usr/bin/env node
// Fails when a Railway PR preview (`pr-<n>`, `pr-be-<n>`) holds a variable
// whose name is not on the preview allowlist.
//
// Previews used to be duplicated from staging, which copied every staging
// variable into them, including a production SENTRY_AUTH_TOKEN, on previews
// anyone could reach. Each name below is one CI or Jamroom writes with a
// preview-only value; any other name means the environment inherited a
// variable from somewhere else, so this reports names and never values.
import { pathToFileURL } from 'node:url';
import { appendFileSync } from 'node:fs';

const ENDPOINT = 'https://backboard.railway.app/graphql/v2';
const PREVIEW_ENVIRONMENT = /^pr-(be-)?[0-9]+$/;

export const PREVIEW_VARIABLE_NAMES = new Set([
  'ALLOWED_ORIGINS',
  'AUTHKIT_DOMAIN',
  'CONVEX_HTTP_URL',
  'CONVEX_URL',
  'DO_NOT_TRACK',
  'ENVIRONMENT',
  'GUEST_SESSION_HASH_PEPPER',
  'INSPECTOR_SERVICE_TOKEN',
  'MCPJAM_ALLOWED_HOSTS',
  'MCPJAM_ALLOW_WILDCARD_ORIGINS',
  'MCPJAM_FEATURE_FLAGS',
  'MCPJAM_GUEST_AUTHORITY',
  'MCPJAM_GUEST_SESSION_SHARED_SECRET',
  'MCPJAM_INSPECTOR_FRONTEND_URL',
  'MCPJAM_LOCAL_DOORBELL_MS',
  'PREVIEW_EDGE_SECRET',
  'VITE_CONVEX_URL',
  'VITE_ENVIRONMENT',
  'VITE_MCPJAM_HOSTED_MODE',
  'VITE_WORKOS_CLIENT_ID',
  'WEB_ALLOWED_ORIGINS',
  'WORKOS_CLIENT_ID',
]);

/** Names outside the allowlist. Railway's own `RAILWAY_*` names are injected, not inherited. */
export function unexpectedNames(names) {
  return [...new Set(names)]
    .filter((name) => !name.startsWith('RAILWAY_') && !PREVIEW_VARIABLE_NAMES.has(name))
    .sort();
}

async function railway(token, query, variables, fetchImpl) {
  const response = await fetchImpl(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Railway returned HTTP ${response.status}.`);
  const payload = await response.json();
  // Provider errors can echo variable values, so none of their text is kept.
  if (payload.errors?.length || !payload.data) throw new Error('Railway refused the variable query.');
  return payload.data;
}

async function previewEnvironments(token, projectId, fetchImpl) {
  const environments = [];
  let after = null;
  do {
    const { project } = await railway(token, `query ($id: String!, $after: String) {
      project(id: $id) { environments(first: 100, after: $after) {
        pageInfo { endCursor hasNextPage }
        edges { node { id name } }
      } }
    }`, { id: projectId, after }, fetchImpl);
    const page = project.environments;
    environments.push(...page.edges.map(({ node }) => node));
    if (page.pageInfo.hasNextPage && !page.pageInfo.endCursor) throw new Error('Incomplete Railway environment list.');
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  return environments.filter(({ name }) => PREVIEW_ENVIRONMENT.test(name));
}

/** Every preview with a name off the allowlist, as `{ environment, names }`. Values are dropped on read. */
export async function auditPreviewVariables({ token, projectId, serviceId, fetchImpl = fetch }) {
  const findings = [];
  for (const environment of await previewEnvironments(token, projectId, fetchImpl)) {
    // Shared variables are read too: a service-scoped read does not show them.
    const [service, shared] = await Promise.all([
      railway(token, `query ($p: String!, $e: String!, $s: String!) {
        variables(projectId: $p, environmentId: $e, serviceId: $s)
      }`, { p: projectId, e: environment.id, s: serviceId }, fetchImpl),
      railway(token, `query ($p: String!, $e: String!) {
        variables(projectId: $p, environmentId: $e)
      }`, { p: projectId, e: environment.id }, fetchImpl),
    ]);
    const names = unexpectedNames([
      ...Object.keys(service.variables ?? {}),
      ...Object.keys(shared.variables ?? {}),
    ]);
    if (names.length) findings.push({ environment: environment.name, names });
  }
  return findings;
}

async function main() {
  const { RAILWAY_API_TOKEN, RAILWAY_PROJECT_ID, RAILWAY_INSPECTOR_SERVICE, GITHUB_STEP_SUMMARY } = process.env;
  if (!RAILWAY_API_TOKEN || !RAILWAY_PROJECT_ID || !RAILWAY_INSPECTOR_SERVICE) {
    throw new Error('RAILWAY_API_TOKEN, RAILWAY_PROJECT_ID and RAILWAY_INSPECTOR_SERVICE must be set.');
  }
  const findings = await auditPreviewVariables({
    token: RAILWAY_API_TOKEN,
    projectId: RAILWAY_PROJECT_ID,
    serviceId: RAILWAY_INSPECTOR_SERVICE,
  });
  const lines = findings.length
    ? ['| Preview | Variables not on the preview allowlist |', '|---|---|',
      ...findings.map(({ environment, names }) => `| \`${environment}\` | ${names.join(', ')} |`)]
    : ['Every preview environment holds only allowlisted variable names.'];
  const summary = ['### Preview variable names', '', ...lines, ''].join('\n');
  process.stdout.write(summary);
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, summary);
  if (findings.length) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  });
}
