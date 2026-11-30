/**
 * The gated features on for the signed-in caller, cached next to the stored
 * login so help can hide a beta's commands without a network call.
 *
 * Written after `cloud login`, refreshed after any other cloud command run
 * with that login once it is an hour old, and removed by `cloud logout`. No cache, or one for
 * another deployment, means nothing on: help lists released commands only.
 * Hiding is cosmetic; the backend refuses a beta's call on its own.
 */
import { readFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import {
  featureAvailabilityFromReport,
  type FeatureAvailability,
  type PlatformProject,
} from "@mcpjam/sdk/platform";
import { getAuthFilePath, readStoredAuth } from "./auth-store.js";
import { writeFileAtomic } from "./atomic-write.js";
import { CLI_BINDINGS } from "./op-bindings.js";
import { buildPlatformClient } from "./platform-client.js";
import { platformOptionsOf } from "./platform-command.js";

const STALE_AFTER_MS = 60 * 60 * 1000;
// A refresh runs after the command's own work, so it must not hold the
// terminal for long when the server is slow.
const REFRESH_TIMEOUT_MS = 1_500;

interface CachedReport {
  apiUrl: string;
  savedAt: number;
  enabled: string[];
  organizations?: CachedOrganization[];
  projects?: CachedProject[];
}

interface CachedOrganization {
  organizationId: string;
  enabled: string[];
}

type CachedProject = Pick<
  PlatformProject,
  "id" | "name" | "organizationId" | "updatedAt"
>;

export interface CachedFeatureContext {
  features: FeatureAvailability;
  organizations: CachedOrganization[];
  projects: CachedProject[];
}

export function featureCachePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(path.dirname(getAuthFilePath({ env })), "features.json");
}

function readCache(filePath: string): CachedReport | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    // Missing or unreadable reads as no cache: released commands only.
    return null;
  }
  const { apiUrl, savedAt, enabled, organizations, projects } =
    (parsed ?? {}) as Record<string, unknown>;
  if (
    typeof apiUrl !== "string" ||
    typeof savedAt !== "number" ||
    !Array.isArray(enabled)
  ) {
    return null;
  }
  const cachedOrganizations = Array.isArray(organizations)
    ? organizations.flatMap((organization) => {
        if (!organization || typeof organization !== "object") return [];
        const row = organization as Record<string, unknown>;
        if (
          typeof row.organizationId !== "string" ||
          !Array.isArray(row.enabled)
        ) {
          return [];
        }
        return [
          {
            organizationId: row.organizationId,
            enabled: row.enabled.filter(
              (key): key is string => typeof key === "string",
            ),
          },
        ];
      })
    : undefined;
  const cachedProjects = Array.isArray(projects)
    ? projects.flatMap((project) => {
        if (!project || typeof project !== "object") return [];
        const row = project as Record<string, unknown>;
        if (
          typeof row.id !== "string" ||
          typeof row.name !== "string" ||
          (typeof row.organizationId !== "string" &&
            row.organizationId !== null) ||
          (typeof row.updatedAt !== "number" && row.updatedAt !== null)
        ) {
          return [];
        }
        return [
          {
            id: row.id,
            name: row.name,
            organizationId: row.organizationId,
            updatedAt: row.updatedAt,
          },
        ];
      })
    : undefined;
  return {
    apiUrl,
    savedAt,
    enabled: enabled.filter((key): key is string => typeof key === "string"),
    ...(cachedOrganizations !== undefined
      ? { organizations: cachedOrganizations }
      : {}),
    ...(cachedProjects !== undefined ? { projects: cachedProjects } : {}),
  };
}

/**
 * The cached features for the deployment the stored login belongs to, or
 * nothing on when there is no such cache.
 */
export function readCachedFeatureContext(
  env: NodeJS.ProcessEnv = process.env,
): CachedFeatureContext {
  const cached = readCache(featureCachePath(env));
  const apiUrl = readStoredAuth(getAuthFilePath({ env }))?.apiUrl;
  if (!cached || (apiUrl !== undefined && cached.apiUrl !== apiUrl)) {
    return { features: {}, organizations: [], projects: [] };
  }
  return {
    features: featureAvailabilityFromReport(cached),
    organizations: cached.organizations ?? [],
    projects: cached.projects ?? [],
  };
}

export function readCachedFeatures(
  env: NodeJS.ProcessEnv = process.env,
): FeatureAvailability {
  return readCachedFeatureContext(env).features;
}

/** `cloud eval run` for `mcpjam cloud eval run`. */
function commandPathOf(command: Command): string {
  const names: string[] = [];
  for (
    let current: Command | null = command;
    current?.parent;
    current = current.parent
  ) {
    names.unshift(current.name());
  }
  return names.join(" ");
}

/** What `syncFeatureCacheAfter` did, for tests and callers that care. */
export type FeatureCacheSync =
  "removed" | "written" | "fresh" | "skipped" | "unavailable";

/**
 * Keeps the cache in step with the login, after a command finishes: removed
 * on `cloud logout`, rewritten on `cloud login`, and refreshed after any
 * other cloud command when an hour old. Never fails the command.
 */
export async function syncFeatureCacheAfter(
  command: Command,
  options: { env?: NodeJS.ProcessEnv; now?: () => number } = {},
): Promise<FeatureCacheSync> {
  const env = options.env ?? process.env;
  const commandPath = commandPathOf(command);
  if (!commandPath.startsWith("cloud ")) return "skipped";
  const filePath = featureCachePath(env);
  const now = (options.now ?? Date.now)();
  try {
    if (commandPath === "cloud logout") {
      await rm(filePath, { force: true });
      return "removed";
    }
    // The command's own credential and server flags, so the cache matches
    // the deployment it just talked to.
    const { client, baseUrl, credentialKind } = buildPlatformClient(
      platformOptionsOf(command),
      { env },
    );
    // A saved login only. An API key is how scripts and CI run, where an
    // extra request and a file in the home folder would be a surprise and
    // nobody reads help.
    if (credentialKind !== "oauth") return "skipped";
    const cached = readCache(filePath);
    const fresh =
      cached?.apiUrl === baseUrl &&
      cached.organizations !== undefined &&
      cached.projects !== undefined &&
      now - cached.savedAt < STALE_AFTER_MS;
    if (fresh && commandPath !== "cloud login") return "fresh";
    const signal = AbortSignal.timeout(REFRESH_TIMEOUT_MS);
    const report = await client.getMyFeatures({ signal });
    const hasProjectOrganizationScopedFeature = Object.values(CLI_BINDINGS).some(
      (binding) =>
        "command" in binding &&
        binding.featureScope === "project-organization" &&
        binding.feature !== undefined &&
        report.enabled.includes(binding.feature),
    );
    const projectPage = hasProjectOrganizationScopedFeature
      ? await client.listProjects({}, { signal })
      : undefined;
    const contents: CachedReport = {
      apiUrl: baseUrl,
      savedAt: now,
      enabled: report.enabled,
      organizations: report.organizations.map((organization) => ({
        organizationId: organization.organizationId,
        enabled: organization.enabled,
      })),
      projects: (projectPage?.items ?? []).map((project) => ({
        id: project.id,
        name: project.name,
        organizationId: project.organizationId,
        updatedAt: project.updatedAt,
      })),
    };
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFileAtomic(filePath, `${JSON.stringify(contents)}\n`);
    return "written";
  } catch {
    // Falls back on purpose, like the update check: no credential, an older
    // deployment or a slow server keeps whatever is cached, and the next
    // cloud command tries again.
    return "unavailable";
  }
}
