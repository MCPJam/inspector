#!/usr/bin/env node
// Reports every Railway PR preview (`pr-<n>`, `pr-be-<n>`) that holds a
// variable whose name is not on the preview allowlist, and fails on one once
// RAILWAY_PREVIEW_TEMPLATE_ENVIRONMENT is set.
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

// Railway injects these into every deployment
// (docs.railway.com/variables/reference). A team can set other RAILWAY_ names
// itself, RAILWAY_TOKEN and RAILWAY_API_TOKEN among them, so those are checked
// like any other name.
export const RAILWAY_PROVIDED_NAMES = new Set([
  'RAILWAY_DEPLOYMENT_ID',
  'RAILWAY_ENVIRONMENT_ID',
  'RAILWAY_ENVIRONMENT_NAME',
  'RAILWAY_GIT_AUTHOR',
  'RAILWAY_GIT_BRANCH',
  'RAILWAY_GIT_COMMIT_MESSAGE',
  'RAILWAY_GIT_COMMIT_SHA',
  'RAILWAY_GIT_REPO_NAME',
  'RAILWAY_GIT_REPO_OWNER',
  'RAILWAY_PRIVATE_DOMAIN',
  'RAILWAY_PROJECT_ID',
  'RAILWAY_PROJECT_NAME',
  'RAILWAY_PUBLIC_DOMAIN',
  'RAILWAY_REPLICA_ID',
  'RAILWAY_REPLICA_REGION',
  'RAILWAY_SERVICE_ID',
  'RAILWAY_SERVICE_NAME',
  'RAILWAY_SNAPSHOT_ID',
  'RAILWAY_TCP_APPLICATION_PORT',
  'RAILWAY_TCP_PROXY_DOMAIN',
  'RAILWAY_TCP_PROXY_PORT',
  'RAILWAY_VOLUME_MOUNT_PATH',
  'RAILWAY_VOLUME_NAME',
]);

/** Names that are neither on the allowlist nor injected by Railway. */
export function unexpectedNames(names) {
  return [...new Set(names)]
    .filter((name) => !RAILWAY_PROVIDED_NAMES.has(name) && !PREVIEW_VARIABLE_NAMES.has(name))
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
  let payload;
  try {
    payload = await response.json();
  } catch {
    // The parse error quotes the body, which can hold variable values.
    throw new Error('Railway returned a body that is not JSON.');
  }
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

/**
 * `findings`: every preview with a name off the allowlist, as `{ environment, names }`.
 * `gone`: previews deleted between listing and reading. Values are dropped on read.
 */
export async function auditPreviewVariables({ token, projectId, serviceId, fetchImpl = fetch }) {
  const findings = [];
  const gone = [];
  for (const environment of await previewEnvironments(token, projectId, fetchImpl)) {
    let service;
    let shared;
    try {
      // Shared variables are read too: a service-scoped read does not show them.
      [service, shared] = await Promise.all([
        railway(token, `query ($p: String!, $e: String!, $s: String!) {
          variables(projectId: $p, environmentId: $e, serviceId: $s)
        }`, { p: projectId, e: environment.id, s: serviceId }, fetchImpl),
        railway(token, `query ($p: String!, $e: String!) {
          variables(projectId: $p, environmentId: $e)
        }`, { p: projectId, e: environment.id }, fetchImpl),
      ]);
    } catch (error) {
      // The reaper can delete a preview after the list was read. A failed read
      // fails the audit only while the preview is still listed.
      const listed = await previewEnvironments(token, projectId, fetchImpl);
      if (listed.some(({ id }) => id === environment.id)) throw error;
      gone.push(environment.name);
      continue;
    }
    const names = unexpectedNames([
      ...Object.keys(service.variables ?? {}),
      ...Object.keys(shared.variables ?? {}),
    ]);
    if (names.length) findings.push({ environment: environment.name, names });
  }
  return { findings, gone };
}

export const TEMPLATE_UNSET =
  'RAILWAY_PREVIEW_TEMPLATE_ENVIRONMENT is not set, so previews can still hold variables copied from staging. ' +
  'Names off the allowlist are reported without failing the run until it is set.';

/**
 * The step summary, and whether the run fails. Before
 * RAILWAY_PREVIEW_TEMPLATE_ENVIRONMENT is set every preview is expected to
 * hold staging's names, and a workflow that is red on every run gets ignored.
 */
export function report({ findings, gone }, templateEnvironment) {
  const lines = findings.length
    ? ['| Preview | Variables not on the preview allowlist |', '|---|---|',
      ...findings.map(({ environment, names }) => `| \`${environment}\` | ${names.join(', ')} |`)]
    : ['Every preview environment holds only allowlisted variable names.'];
  if (gone.length) {
    lines.push('', `Deleted while the audit ran, so not checked: ${gone.map((name) => `\`${name}\``).join(', ')}.`);
  }
  if (!templateEnvironment) lines.push('', `**${TEMPLATE_UNSET}**`);
  return {
    summary: ['### Preview variable names', '', ...lines, ''].join('\n'),
    failed: findings.length > 0 && Boolean(templateEnvironment),
  };
}

async function main() {
  const {
    RAILWAY_API_TOKEN, RAILWAY_PROJECT_ID, RAILWAY_INSPECTOR_SERVICE,
    RAILWAY_PREVIEW_TEMPLATE_ENVIRONMENT, GITHUB_STEP_SUMMARY,
  } = process.env;
  if (!RAILWAY_API_TOKEN || !RAILWAY_PROJECT_ID || !RAILWAY_INSPECTOR_SERVICE) {
    throw new Error('RAILWAY_API_TOKEN, RAILWAY_PROJECT_ID and RAILWAY_INSPECTOR_SERVICE must be set.');
  }
  const audit = await auditPreviewVariables({
    token: RAILWAY_API_TOKEN,
    projectId: RAILWAY_PROJECT_ID,
    serviceId: RAILWAY_INSPECTOR_SERVICE,
  });
  const { summary, failed } = report(audit, RAILWAY_PREVIEW_TEMPLATE_ENVIRONMENT);
  process.stdout.write(summary);
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, summary);
  if (!RAILWAY_PREVIEW_TEMPLATE_ENVIRONMENT) console.log(`::warning::${TEMPLATE_UNSET}`);
  if (failed) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  });
}
