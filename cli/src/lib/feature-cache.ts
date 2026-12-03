/**
 * The gated features on for a cloud caller, cached so help can hide a beta's
 * commands without a network call. API-key entries store only a SHA-256 key
 * fingerprint, never the key itself.
 *
 * An API-key caller gets flag-scoped help after its first successful cloud
 * command; later commands refresh the cache once an hour old. `cloud login`
 * writes it and `cloud logout` removes it. Help never fetches: a missing,
 * mismatched, or unavailable cache means nothing on, so first-use/offline help
 * lists released commands only.
 * Hiding is cosmetic; the backend refuses a beta's call on its own.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import {
  featureAvailabilityFromReport,
  type FeatureAvailability,
  type PlatformProject,
} from "@mcpjam/sdk/platform";
import { getAuthFilePath } from "./auth-store.js";
import { writeFileAtomic } from "./atomic-write.js";
import { CLI_BINDINGS } from "./op-bindings.js";
import { platformCredentialKind } from "./platform-auth.js";
import { buildPlatformClient, resolveCliDeployment } from "./platform-client.js";
import { platformOptionsOf, type PlatformOptions } from "./platform-command.js";

const STALE_AFTER_MS = 60 * 60 * 1000;
// A refresh runs after the command's own work, so it must not hold the
// terminal for long when the server is slow.
const REFRESH_TIMEOUT_MS = 1_500;

interface CachedReport {
  apiUrl: string;
  savedAt: number;
  enabled: string[];
  credentialKind?: "api-key" | "oauth";
  apiKeyHash?: string;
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

export type FeatureCacheReadOptions = Pick<
  PlatformOptions,
  "apiKey" | "apiUrl"
>;

function emptyFeatureContext(): CachedFeatureContext {
  return { features: {}, organizations: [], projects: [] };
}

function apiKeyHash(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex");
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
  const {
    apiUrl,
    savedAt,
    enabled,
    credentialKind,
    apiKeyHash,
    organizations,
    projects,
  } =
    (parsed ?? {}) as Record<string, unknown>;
  if (
    typeof apiUrl !== "string" ||
    typeof savedAt !== "number" ||
    !Array.isArray(enabled) ||
    (credentialKind !== undefined &&
      credentialKind !== "api-key" &&
      credentialKind !== "oauth") ||
    (apiKeyHash !== undefined && typeof apiKeyHash !== "string")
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
    ...(credentialKind !== undefined ? { credentialKind } : {}),
    ...(typeof apiKeyHash === "string" ? { apiKeyHash } : {}),
    ...(cachedOrganizations !== undefined
      ? { organizations: cachedOrganizations }
      : {}),
    ...(cachedProjects !== undefined ? { projects: cachedProjects } : {}),
  };
}

/** The cached features for the caller's deployment and credential, if present. */
export function readCachedFeatureContext(
  env: NodeJS.ProcessEnv = process.env,
  options: FeatureCacheReadOptions = {},
): CachedFeatureContext {
  const cached = readCache(featureCachePath(env));
  if (!cached) return emptyFeatureContext();

  const credentialKind = platformCredentialKind(options, env);
  const apiKey =
    credentialKind === "api-key"
      ? options.apiKey?.trim() || env.MCPJAM_API_KEY?.trim()
      : undefined;
  if (credentialKind === "api-key" && !apiKey) return emptyFeatureContext();
  const fingerprint = apiKey ? apiKeyHash(apiKey) : undefined;

  let apiUrl: string;
  try {
    apiUrl = resolveCliDeployment(
      { apiUrl: options.apiUrl, credential: credentialKind },
      { env },
    ).apiUrl;
  } catch {
    return emptyFeatureContext();
  }
  if (cached.apiUrl !== apiUrl) return emptyFeatureContext();

  if (credentialKind === "api-key") {
    if (
      cached.credentialKind !== "api-key" ||
      cached.apiKeyHash !== fingerprint
    ) {
      return emptyFeatureContext();
    }
  } else if (cached.credentialKind === "api-key") {
    return emptyFeatureContext();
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
 * Keeps the cache in step with the caller, after a command finishes: removed
 * on `cloud logout`, rewritten on `cloud login`, and refreshed after
 * API-backed cloud commands when an hour old for the same deployment and
 * credential.
 * API keys are represented by a SHA-256 fingerprint. Never fails the command.
 */
export async function syncFeatureCacheAfter(
  command: Command,
  options: { env?: NodeJS.ProcessEnv; now?: () => number } = {},
): Promise<FeatureCacheSync> {
  const env = options.env ?? process.env;
  const commandPath = commandPathOf(command);
  if (!commandPath.startsWith("cloud ")) return "skipped";
  if (commandPath === "cloud status") return "skipped";
  const filePath = featureCachePath(env);
  const now = (options.now ?? Date.now)();
  try {
    if (commandPath === "cloud logout") {
      await rm(filePath, { force: true });
      return "removed";
    }
    // The command's own credential and server flags, so the cache matches
    // the deployment it just talked to.
    const platformOptions = platformOptionsOf<
      PlatformOptions & { project?: string }
    >(command);
    if (
      commandPath === "cloud eval validate" &&
      !platformOptions.project?.trim()
    ) {
      return "skipped";
    }
    const { client, baseUrl, credentialKind } = buildPlatformClient(
      platformOptions,
      { env },
    );
    const apiKey =
      credentialKind === "api-key"
        ? platformOptions.apiKey?.trim() || env.MCPJAM_API_KEY?.trim()
        : undefined;
    if (credentialKind === "api-key" && !apiKey) return "unavailable";
    const fingerprint = apiKey ? apiKeyHash(apiKey) : undefined;
    const cached = readCache(filePath);
    const sameCredential =
      credentialKind === "api-key"
        ? cached?.credentialKind === "api-key" &&
          cached.apiKeyHash === fingerprint
        : cached?.credentialKind !== "api-key";
    const fresh =
      cached?.apiUrl === baseUrl &&
      sameCredential &&
      cached.organizations !== undefined &&
      cached.projects !== undefined &&
      now - cached.savedAt < STALE_AFTER_MS;
    if (fresh && commandPath !== "cloud login") return "fresh";
    const report = await client.getMyFeatures({
      signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    });
    const hasProjectOrganizationScopedFeature = Object.values(CLI_BINDINGS).some(
      (binding) =>
        "command" in binding &&
        binding.featureScope === "project-organization" &&
        binding.feature !== undefined &&
        report.enabled.includes(binding.feature),
    );
    const projectPage = hasProjectOrganizationScopedFeature
      ? await client.listProjects(
          {},
          { signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS) },
        )
      : undefined;
    const contents: CachedReport = {
      apiUrl: baseUrl,
      savedAt: now,
      enabled: report.enabled,
      credentialKind,
      ...(fingerprint ? { apiKeyHash: fingerprint } : {}),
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
    await writeFileAtomic(filePath, `${JSON.stringify(contents)}\n`, {
      mode: 0o600,
    });
    return "written";
  } catch {
    // Falls back on purpose, like the update check: no credential, an older
    // deployment or a slow server keeps whatever is cached, and the next
    // cloud command tries again.
    return "unavailable";
  }
}
