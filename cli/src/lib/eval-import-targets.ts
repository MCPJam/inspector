/**
 * Which servers a suite file run would connect, resolved against a live
 * project with the launch's own precedence and matching rules.
 *
 * `eval-import-live-validation.ts` builds the tool-reference check on top of
 * this. A target that cannot run as named (a server the project lacks, or one
 * it has disabled) is reported from here, because it is a fact about the
 * target whether or not any case makes a deterministic call.
 */

import type { ResolvedEvalSuiteFile } from "@mcpjam/sdk";
import { suiteFilePointer } from "@mcpjam/sdk";
import {
  isPlatformApiError,
  resolveEnvironmentOperation,
  resolveSuiteHostTargets,
  type PlatformApiClient,
  type PlatformEvalSuiteDetail,
} from "@mcpjam/sdk/platform";
import { cliError } from "./output.js";

/** Refusing to launch is the same "no verdict was reached" exit a bad file gets. */
export const IMPORT_VALIDATION_EXIT_CODE = 2;

export type ImportTargetFindingCode = "SERVER_UNRESOLVED" | "SERVER_DISABLED";

/**
 * A target that cannot run as named, whatever its cases do.
 *
 * Separate from `ImportToolFinding` because it belongs to no case: a
 * prompt-only suite naming a server the project lacks has no deterministic
 * reference to hang the failure on, and it still cannot run.
 */
export type ImportTargetFinding = {
  code: ImportTargetFindingCode;
  /**
   * Path into the AUTHORED file, e.g. `["target", "servers", 0]` — absent when
   * the server came from `--server` or from an environment's resolved set.
   */
  path?: Array<string | number>;
  pointer?: string;
  /** The selector as written when unresolved; the server's name when disabled. */
  server: string;
  /** The project server's id. Absent when nothing resolved. */
  serverId?: string;
  targetLabel: string;
  message: string;
};

type TargetServer = {
  id: string;
  name: string;
  /** Unknown for a server the project's list does not carry (a plugin's). */
  enabled?: boolean;
  /** Where the AUTHORED file names this server, when it does. */
  path?: Array<string | number>;
};

type ProjectServer = Awaited<
  ReturnType<PlatformApiClient["listProjectServers"]>
>["items"][number];

/** The project's server list, read at most once per validation. */
type ServerInventory = () => Promise<ProjectServer[]>;

/** One execution target, with the closed server set a run would connect. */
export type ImportValidationTarget = {
  /** Human-readable, and stable: it lands in findings and in error text. */
  label: string;
  servers: TargetServer[];
  /** Selectors this target names that match no project server. */
  unresolved: Array<{ selector: string; path?: Array<string | number> }>;
};

/** The knobs that can move a file run off the target its file declares. */
export type ImportValidationKnobs = {
  server?: string[];
  environment?: string[];
  host?: string[];
  allTargets?: boolean;
  compose?: unknown;
  /** `--case` selectors, when the launch narrows the run. */
  case?: string[];
};

/** A server as written: by `id` when the file declares one, else by `name`. */
type ServerRef = { id?: string; name: string };

/** Every server a target names that the project lacks or has disabled. */
export function findTargetProblems(
  target: ImportValidationTarget
): ImportTargetFinding[] {
  // A selector listed twice is one missing server, located at its first entry.
  const unresolvedBySelector = new Map<
    string,
    ImportValidationTarget["unresolved"][number]
  >();
  for (const entry of target.unresolved) {
    const key = entry.selector.trim();
    if (!unresolvedBySelector.has(key)) unresolvedBySelector.set(key, entry);
  }
  const unresolved = [...unresolvedBySelector.values()].map(
    ({ selector, path }): ImportTargetFinding => ({
      code: "SERVER_UNRESOLVED",
      ...(path ? { path, pointer: suiteFilePointer(path) } : {}),
      server: selector,
      targetLabel: target.label,
      message: selector.trim()
        ? `Server "${selector}" in ${target.label} is not a server in this project.`
        : `A server in ${target.label} has a blank name. Name a server in this project, or remove the entry.`,
    })
  );
  // A file can name one server twice, by name and by id. That is one finding,
  // located at the first entry that names it.
  const disabledById = new Map<string, TargetServer>();
  for (const server of target.servers) {
    if (server.enabled === false && !disabledById.has(server.id)) {
      disabledById.set(server.id, server);
    }
  }
  const disabled = [...disabledById.values()].map(
    (server): ImportTargetFinding => ({
      code: "SERVER_DISABLED",
      ...(server.path
        ? { path: server.path, pointer: suiteFilePointer(server.path) }
        : {}),
      server: server.name,
      serverId: server.id,
      targetLabel: target.label,
      message: `Server "${server.name}" in ${target.label} is disabled in this project. Enable it or remove it from the target.`,
    })
  );
  return [...unresolved, ...disabled];
}

/**
 * Refuse a launch whose target cannot run as named, before anything is
 * written. Every selected case would fail on it, so no per-case outcome
 * (persisting a disabled case, rewriting a claim) is worth syncing first.
 */
export function refuseTargetProblems(
  findings: readonly ImportTargetFinding[]
): void {
  if (findings.length === 0) return;
  throw cliError(
    "IMPORT_TARGET_UNRESOLVED",
    `${findings.length} server(s) this run targets cannot run. Nothing was written and no run was started.\n` +
      findings
        .map(
          (found) => `  ${found.pointer ?? found.targetLabel}: ${found.message}`
        )
        .join("\n"),
    IMPORT_VALIDATION_EXIT_CODE,
    { targetFindings: findings }
  );
}

// ── resolving what the run will actually connect ─────────────────────────────

/**
 * The targets a file run would execute against, using launch's own precedence.
 *
 * Mirrors `executeEvalRunFromFile`: an explicit CLI target wins over the file's
 * `target.environment`, which wins over `target.hosts`, which wins over
 * `target.servers`. Anything else would validate against a target the run does
 * not use, which is worse than not validating at all — it reports confidence
 * about the wrong thing.
 *
 * Returns `null` when the effective target set cannot be enumerated before the
 * suite exists (`--all-targets` brings in the suite's attachments; `--compose`
 * mints an environment as a side effect of launching). Callers turn that into
 * "we could not look", never into "your file is fine".
 */
export async function resolveValidationTargets(
  client: PlatformApiClient,
  params: {
    project: { id: string; name: string };
    resolved: ResolvedEvalSuiteFile;
    knobs?: ImportValidationKnobs;
    signal?: AbortSignal;
  }
): Promise<ImportValidationTarget[] | null> {
  const knobs = params.knobs ?? {};
  const target = params.resolved.target;
  const projectId = params.project.id;

  // `--all-targets` fans out over the suite's ATTACHED environments, and
  // `--compose` mints one. Neither exists yet at the moment this check runs
  // (deliberately: the check is before any write), so neither can be
  // enumerated. Unknowable, not empty.
  if (knobs.allTargets || knobs.compose) return null;

  // Every target reads the same list, so several hosts or environments in one
  // file share a single request instead of each fetching it in parallel.
  let serverList: Promise<ProjectServer[]> | undefined;
  const inventory: ServerInventory = () =>
    (serverList ??= client
      .listProjectServers({ projectId }, { signal: params.signal })
      .then((page) => page.items));

  if (knobs.environment?.length) {
    return Promise.all(
      knobs.environment.map((selector) =>
        environmentTarget(
          client,
          projectId,
          { selector },
          inventory,
          params.signal
        )
      )
    );
  }

  if (knobs.server?.length) {
    const selectors = knobs.server;
    // EXPLICIT: `--server` is resolved at launch by `resolveByIdOrName`,
    // which requires a unique name. See `resolveServersByName`.
    const { servers, unresolved } = await resolveServersByName(
      inventory,
      selectors.map((name) => ({ name })),
      "explicit"
    );
    return [
      {
        label: `servers ${selectors.join(", ")}`,
        servers,
        unresolved: unresolved.map((index) => ({
          selector: selectors[index],
        })),
      },
    ];
  }

  // A HOST runs against its OWN configured server set, not the file's. The
  // launch contract is explicit about it — "running an attached host uses that
  // host's own configured server set, which servers cannot override"
  // (`assertRunTargetSelectorsCoherent` in sdk/src/platform/operations.ts) —
  // and validating the file's `target.servers` here instead would be wrong in
  // both directions: it could approve a tool that exists only on the file
  // target and then start a paid run on a host that cannot execute it, or
  // refuse a case the host would have run fine.
  //
  // The launch reads each selector against the suite's attachments
  // (`resolveSuiteHostTargets`): a host attached directly runs its own config,
  // and a host reached only through an attached environment runs that
  // environment. The file sync before it keeps the attachments but writes
  // `target.servers` as a server group: every environment the suite already
  // runs moves to it, and a suite the sync creates gets one environment, on
  // the project's default client, with it. So a selected environment is
  // checked against the file's servers, not the group attached now.
  if (knobs.host?.length) {
    const suite = await fileOwnedSuite(
      client,
      projectId,
      params.resolved.suite,
      params.signal
    );
    const fileGroup = target.servers?.length
      ? await fileServersTarget(inventory, target.servers)
      : undefined;
    if (!suite && fileGroup) {
      return fileClientTargets(
        client,
        projectId,
        knobs.host,
        fileGroup,
        params.signal
      );
    }
    const selected = await resolveSuiteHostTargets(
      client,
      params.project,
      suite ?? params.resolved.suite,
      suite,
      knobs.host,
      params.signal
    );
    return Promise.all([
      ...selected.environments.map((environment) =>
        environmentTarget(
          client,
          projectId,
          { id: environment.id },
          inventory,
          params.signal,
          fileGroup
        )
      ),
      ...selected.hosts.map((host) =>
        hostTarget(
          client,
          projectId,
          host.id,
          undefined,
          inventory,
          params.signal
        )
      ),
    ]);
  }

  if (target.environment) {
    return [
      await environmentTarget(
        client,
        projectId,
        { selector: target.environment },
        inventory,
        params.signal
      ),
    ];
  }

  const fileServers = target.servers ?? [];
  if (target.hosts?.length) {
    // A file host that DECLARES servers has them attached to it before launch,
    // so the declared set is what it will run. One that declares none keeps
    // whatever it already has configured, which only the platform can tell us.
    //
    // Each host is its own target: a tool present on one host's servers and
    // absent from another's is exactly the multi-target false positive a union
    // would hide.
    return Promise.all(
      target.hosts.map(async (host, hostIndex) => {
        const selector = host.id ?? host.name;
        // `undefined` and `[]` are DIFFERENT, and the suite-file contract says
        // so in as many words ("an empty set is meaningful and preserved").
        // Only an omitted list falls back to the host's current config; an
        // explicitly empty one is forwarded to `updateEvalSuiteOperation`
        // before launch and CLEARS the attachment, so treating it as omitted
        // would validate against servers the run is about to remove and let a
        // reference resolve against a set that no longer exists.
        if (host.servers === undefined) {
          return hostTarget(
            client,
            projectId,
            selector,
            host.name,
            inventory,
            params.signal
          );
        }
        const declared = host.servers;
        const pathFor = (index: number) => [
          "target",
          "hosts",
          hostIndex,
          "servers",
          index,
        ];
        const { servers, unresolved } = await resolveServersByName(
          inventory,
          declared,
          "binding",
          pathFor
        );
        return {
          label: `host ${host.name}`,
          servers,
          unresolved: unresolved.map((index) => ({
            selector: writtenSelector(declared[index]),
            path: pathFor(index),
          })),
        };
      })
    );
  }

  return [await fileServersTarget(inventory, fileServers)];
}

/** The file's `target.servers`, located where the file names each one. */
async function fileServersTarget(
  inventory: ServerInventory,
  fileServers: NonNullable<ResolvedEvalSuiteFile["target"]["servers"]>
): Promise<ImportValidationTarget> {
  const pathFor = (index: number) => ["target", "servers", index];
  const { servers, unresolved } = await resolveServersByName(
    inventory,
    fileServers,
    "binding",
    pathFor
  );
  return {
    label: "the file's target.servers",
    servers,
    unresolved: unresolved.map((index) => ({
      selector: writtenSelector(fileServers[index]),
      path: pathFor(index),
    })),
  };
}

/**
 * `--host` on a file whose suite does not exist yet. The sync creates the
 * suite with one environment on the project's default client running the
 * file's servers, and the launch resolves the selector to it.
 *
 * The API does not say which client is the default, so any client the
 * selector names is taken as it. Naming another one passes here and is
 * refused by the launch after the sync, before a run starts.
 */
async function fileClientTargets(
  client: PlatformApiClient,
  projectId: string,
  selectors: string[],
  fileGroup: ImportValidationTarget,
  signal: AbortSignal | undefined
): Promise<ImportValidationTarget[]> {
  const clients = (await client.listClients({ projectId }, { signal })).items;
  return selectors.map((selector) => {
    const resolved = resolveHostSelector(clients, selector);
    if (resolved.kind === "ambiguous" || !resolved.host) {
      throw cliError(
        "TOOL_DISCOVERY_UNAVAILABLE",
        `Client "${selector}" ${
          resolved.kind === "ambiguous"
            ? "matches more than one client in this project"
            : "is not in this project"
        }, so the run's target could not be checked. Nothing was written.`,
        IMPORT_VALIDATION_EXIT_CODE
      );
    }
    return { ...fileGroup, label: `host ${resolved.host.name}` };
  });
}

/**
 * One host's OWN configured server set.
 *
 * `config.serverIds` is the host-config v2 field the rest of the product reads
 * for exactly this question. An EMPTY array is a real answer — a host with no
 * servers attached — and is passed through as an empty target, where every
 * deterministic reference correctly fails to resolve.
 *
 * A config with no readable `serverIds` at all is a different thing, and it
 * THROWS rather than degrading to the file's servers: checking the wrong
 * inventory is how this preflight would start a paid run against a host that
 * cannot execute the case, which is the failure it exists to prevent. "We could
 * not look" is the honest answer, and a command error is how this module says
 * it.
 */
/**
 * A host selector, resolved the way THE LAUNCH resolves it.
 *
 * `resolveByIdOrName` (sdk/src/platform/operations.ts) trims the selector,
 * matches an id exactly, and otherwise takes a UNIQUE case-insensitive name
 * match — refusing outright when a name matches more than one host. Matching
 * exactly here would report `TOOL_DISCOVERY_UNAVAILABLE` for `claude code`
 * against a host named `Claude Code` and block a run that launches fine, which
 * is the same defect as the server display-name fold: a preflight stricter
 * than the thing it gates refuses good work.
 */
function resolveHostSelector<T extends { id: string; name?: string | null }>(
  items: readonly T[],
  selector: string
): { kind: "resolved"; host: T | undefined } | { kind: "ambiguous" } {
  const trimmed = selector.trim();
  const byId = items.find((item) => item.id === trimmed);
  if (byId) return { kind: "resolved", host: byId };
  const normalized = trimmed.toLocaleLowerCase();
  const byName = items.filter(
    (item) => item.name?.toLocaleLowerCase() === normalized
  );
  if (byName.length > 1) return { kind: "ambiguous" };
  return { kind: "resolved", host: byName[0] };
}

async function hostTarget(
  client: PlatformApiClient,
  projectId: string,
  selector: string,
  displayName: string | undefined,
  inventory: ServerInventory,
  signal: AbortSignal | undefined
): Promise<ImportValidationTarget> {
  const page = await client.listHosts({ projectId }, { signal });
  const resolved = resolveHostSelector(page.items, selector);
  if (resolved.kind === "ambiguous") {
    // `resolveByIdOrName` refuses an ambiguous name rather than picking one,
    // so the launch would fail here too. Saying which host is meant is more
    // use than reporting the tools of whichever one sorted first.
    throw cliError(
      "TOOL_DISCOVERY_UNAVAILABLE",
      `Host name "${selector}" matches more than one host in this project, so the suite file's deterministic tool references could not be checked against it. Name the host by id. Nothing was written.`,
      IMPORT_VALIDATION_EXIT_CODE
    );
  }
  const host = resolved.host;
  if (!host) {
    throw cliError(
      "TOOL_DISCOVERY_UNAVAILABLE",
      `Host "${selector}" is not in this project, so the suite file's deterministic tool references could not be checked against it. Nothing was written.`,
      IMPORT_VALIDATION_EXIT_CODE
    );
  }
  const detail = await client.getHost(
    { projectId, hostId: host.id },
    { signal }
  );
  const serverIds = (detail.config as { serverIds?: unknown } | undefined)
    ?.serverIds;
  if (!Array.isArray(serverIds)) {
    throw cliError(
      "TOOL_DISCOVERY_UNAVAILABLE",
      `Host "${host.name}" did not report a server set, so the suite file's deterministic tool references could not be checked against it. Nothing was written.`,
      IMPORT_VALIDATION_EXIT_CODE
    );
  }
  const pinned = serverIds.filter((id): id is string => typeof id === "string");
  // Pins are stored ids, so they resolve by id only. The display-name fallback
  // is for selectors a person wrote; applied here, a deleted pin would match
  // any server whose name happens to equal the old id.
  const byId = new Map(
    (await inventory()).map((server) => [server.id, server])
  );
  const servers = pinned.flatMap((id) => {
    const server = byId.get(id);
    return server ? [toTargetServer(server)] : [];
  });
  const missing = pinned.filter((id) => !byId.has(id));
  // A host pinning a server the project no longer has is an inconsistency in
  // the PROJECT, not in the file. Silently validating against the narrowed set
  // would still fail closed, but it would fail closed with the wrong sentence —
  // reporting "your file names a tool that does not exist" and sending the
  // author to edit YAML that is fine.
  if (missing.length > 0) {
    throw cliError(
      "TOOL_DISCOVERY_UNAVAILABLE",
      `Host "${host.name}" pins server(s) ${missing.join(
        ", "
      )} that this project no longer has, so the suite file's deterministic tool references could not be checked against it. Nothing was written.`,
      IMPORT_VALIDATION_EXIT_CODE
    );
  }
  return {
    label: `host ${displayName ?? host.name}`,
    servers,
    unresolved: [],
  };
}

async function environmentTarget(
  client: PlatformApiClient,
  projectId: string,
  environment: { selector: string } | { id: string },
  inventory: ServerInventory,
  signal: AbortSignal | undefined,
  /** The server group the file sync moves this environment to, if any. */
  group?: ImportValidationTarget
): Promise<ImportValidationTarget> {
  // The SAME resolve launch runs, so the closed server set validated here is
  // the one the run connects — including servers contributed by pinned plugin
  // versions, which a raw environment read would miss. An environment the
  // suite attaches is resolved by id, as the launch reads it: an unnamed
  // composed environment is missing from the listing a selector resolves
  // against.
  const resolvedEnvironment =
    "id" in environment
      ? await client.resolveEnvironment(
          { projectId, environmentId: environment.id },
          { signal }
        )
      : await resolveEnvironmentOperation.execute(
          { project: projectId, environment: environment.selector },
          { client, signal }
        );
  // This resolve is the generic preview: without a server group it also
  // carries the host config's servers as `selectedServerIds`. An eval launch
  // resolves `environment_only`, which connects the group (when there is one)
  // and plugin servers and nothing else. Without a group, the plugin servers
  // are the ids `effectiveServerIds` appends after `selectedServerIds`. They
  // are kept by id rather than the host's servers being subtracted: `servers`
  // is healed to live ids, so a host server deleted and re-added appears there
  // under an id `selectedServerIds` does not carry.
  const selectedIds = new Set(resolvedEnvironment.selectedServerIds);
  // A group from the file replaces every non-plugin server, so only the
  // plugin servers remain from the resolve.
  const pluginServerIds =
    group !== undefined || resolvedEnvironment.serverAttachmentId === undefined
      ? new Set(
          resolvedEnvironment.effectiveServerIds.filter(
            (id) => !selectedIds.has(id)
          )
        )
      : undefined;
  // The resolve carries no `enabled` flag, so the project's own list answers
  // it. A server missing from that list (a plugin's) stays unknown rather than
  // being reported disabled.
  const enabledById = new Map(
    (await inventory()).map((server) => [server.id, server.enabled])
  );
  return {
    label: `environment ${resolvedEnvironment.environment.name}`,
    servers: [
      ...(group?.servers ?? []),
      ...resolvedEnvironment.servers
        .filter((server) => pluginServerIds?.has(server.serverId) ?? true)
        .map((server) => {
          const enabled = enabledById.get(server.serverId);
          return {
            id: server.serverId,
            name: server.name,
            ...(enabled !== undefined ? { enabled } : {}),
          };
        }),
    ],
    unresolved: group?.unresolved ?? [],
  };
}

/**
 * The suite this file already owns, read before the sync writes it, or
 * `undefined` when the file has not been run yet.
 *
 * The suite listing carries no declared id, so details are read: suites with
 * the file's name first, because every sync renames the suite to it.
 */
async function fileOwnedSuite(
  client: PlatformApiClient,
  projectId: string,
  declared: { id: string; name: string },
  signal: AbortSignal | undefined
): Promise<PlatformEvalSuiteDetail | undefined> {
  const page = await client.listEvalSuites({ projectId }, { signal });
  const named = page.items.filter((suite) => suite.name === declared.name);
  const others = page.items.filter((suite) => suite.name !== declared.name);
  for (const candidates of [named, others]) {
    const details = await Promise.all(
      candidates.map((suite) =>
        client
          .getEvalSuite({ projectId, suiteId: suite.id }, { signal })
          .catch((error: unknown) => {
            // Deleted since the listing. Had it been the file's suite, the
            // sync would create a new one, so it is absent either way.
            if (isPlatformApiError(error) && error.status === 404) {
              return undefined;
            }
            throw error;
          })
      )
    );
    const owned = details.find((detail) => detail?.declaredId === declared.id);
    if (owned) return owned;
  }
  return undefined;
}

/**
 * Turn the file's server selectors into live project servers.
 *
 * A selector that matches nothing comes back by its index in `unresolved`, so
 * the caller can report it where it was written. Dropping it left a prompt-only
 * suite naming a server the project lacks reported valid, and blamed every
 * deterministic call on that server with "not part of the target" instead of
 * naming the missing server. A failure to READ the project's servers is not a
 * finding: it throws, because the check is unavailable.
 *
 * A blank selector is unresolved too: skipping it validated a target with
 * fewer servers than the file or command asked for. An `id` the file declares
 * matches by id only. Falling back to a name would accept a deleted server's
 * id whenever another server happened to be named that.
 */
async function resolveServersByName(
  inventory: ServerInventory,
  refs: readonly ServerRef[],
  /**
   * Which of the launch's TWO server-resolution rules this call gates.
   *
   *   - `"binding"` — a server named by the FILE (`target.servers`, or a
   *     host's declared set). The runtime resolves these with
   *     `resolveConfiguredServerIds`, which takes the first case-insensitive
   *     match and never complains about ambiguity, so this preflight must not
   *     either: refusing here would block a run that executes fine.
   *   - `"explicit"` — a server named on the COMMAND LINE via `--server`. The
   *     launch resolves these with `resolveRunServers` -> `resolveByIdOrName`,
   *     which requires a UNIQUE case-insensitive name and throws otherwise.
   *
   * The two genuinely differ, and collapsing them re-creates the defect this
   * whole preflight exists to prevent — in the direction that costs the most:
   * accepting `--server GITHUB` against project servers `GitHub` and `github`
   * would validate, sync the suite and its cases, and only THEN have the
   * launch reject the selector as ambiguous, leaving writes behind for a run
   * that never started.
   */
  rule: "binding" | "explicit",
  /** Where each selector sits in the authored file, when it came from one. */
  pathFor?: (index: number) => Array<string | number>
): Promise<{ servers: TargetServer[]; unresolved: number[] }> {
  if (refs.length === 0) return { servers: [], unresolved: [] };
  const items = await inventory();
  const byId = new Map(items.map((server) => [server.id, server]));
  const byName = new Map(items.map((server) => [server.name, server]));
  // Exact first, then folded — the order both runtime resolvers use.
  const foldedMatches = new Map<string, ProjectServer[]>();
  for (const server of items) {
    const key = foldServerName(server.name);
    const bucket = foldedMatches.get(key);
    if (bucket) bucket.push(server);
    else foldedMatches.set(key, [server]);
  }
  const resolvedServers: TargetServer[] = [];
  const unresolved: number[] = [];
  const located = (server: ProjectServer, index: number): TargetServer => ({
    ...toTargetServer(server),
    ...(pathFor ? { path: pathFor(index) } : {}),
  });
  for (const [index, ref] of refs.entries()) {
    const selector = writtenSelector(ref).trim();
    if (!selector) {
      unresolved.push(index);
      continue;
    }
    // An exact ID short-circuits under BOTH rules — every runtime resolver
    // checks ids first, and an id is unique by construction.
    const byIdHit = byId.get(selector);
    if (byIdHit) {
      resolvedServers.push(located(byIdHit, index));
      continue;
    }
    if (ref.id !== undefined) {
      unresolved.push(index);
      continue;
    }
    // An exact DISPLAY NAME short-circuits only under the binding rule.
    // `resolveByIdOrName` has no exact-name fast path: after the id check it
    // goes straight to the folded set and refuses a name matching more than
    // one server — so with `GitHub` and `github` both present, even the exact
    // spelling `--server GitHub` is ambiguous at launch. Accepting it here
    // because it matched a name exactly would sync the suite and its cases and
    // leave the launch to reject the selector afterwards.
    if (rule === "binding") {
      const byNameHit = byName.get(selector);
      if (byNameHit) {
        resolvedServers.push(located(byNameHit, index));
        continue;
      }
    }
    const folded = foldedMatches.get(foldServerName(selector)) ?? [];
    if (rule === "explicit" && folded.length > 1) {
      throw cliError(
        "TOOL_DISCOVERY_UNAVAILABLE",
        `Server name "${selector}" matches more than one server in this project, so the run's target could not be checked. The launch refuses an ambiguous --server too; name the server by id. Nothing was written.`,
        IMPORT_VALIDATION_EXIT_CODE
      );
    }
    const hit = folded[0];
    if (hit) resolvedServers.push(located(hit, index));
    else unresolved.push(index);
  }
  return { servers: resolvedServers, unresolved };
}

function writtenSelector(ref: ServerRef): string {
  return ref.id ?? ref.name;
}

function toTargetServer(server: ProjectServer): TargetServer {
  return { id: server.id, name: server.name, enabled: server.enabled };
}

/**
 * A server DISPLAY NAME, folded the way the runtime folds it.
 *
 * `resolveConfiguredServerIds` (mcpjam-inspector/server/services/evals-runner.ts)
 * trims a server reference and then matches it exactly, falling back to a
 * case-insensitive match. A preflight that only matched exactly would be
 * STRICTER THAN THE THING IT GATES: a suite naming `github` for a project
 * server called `GitHub` would have every deterministic call reported
 * unresolved and the run refused, when the runtime would have resolved it and
 * executed. Refusing a run that works is as much a defect here as approving one
 * that does not.
 *
 * IDS ARE NEVER FOLDED. An id is an exact identifier rather than a label, and
 * two ids differing only by case are two different servers.
 */
export function foldServerName(name: string): string {
  return name.trim().toLocaleLowerCase();
}
