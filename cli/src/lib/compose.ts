import type { Command } from "commander";
import type { ModelSelection } from "@mcpjam/sdk";
import { parseModelSelectionFlag } from "./model-selection-flags.js";
import { usageError } from "./output.js";

/**
 * A variadic selector maps to the SINGULAR op field for one value and the
 * PLURAL for several. The op rejects both together, and the singular field
 * carries the semantics (and description) callers already rely on.
 */
export function selectorField(
  singular: string,
  plural: string,
  values: string[] | undefined
): Record<string, string | string[]> {
  if (!values?.length) return {};
  return values.length === 1
    ? { [singular]: values[0]! }
    : { [plural]: values };
}

/**
 * The `--compose-*` flags as the op's `compose` object, or nothing at all.
 *
 * `--compose-host` is what MAKES it a composed run — the other axes only
 * refine a stack that already has a host — so a `--compose-computer` with no
 * host is a usage error rather than a silently ignored flag. Combining any of
 * them with `--environment`/`--host`/`--all-targets` is rejected by the op,
 * which owns that rule for every surface.
 */
export function composeField(options: {
  composeClient?: string;
  composeHost?: string;
  composeComputer?: string;
  composeModel?: string | string[];
  composeModelSelection?: string | string[];
  composeServer?: string[];
  composeServerGroup?: string;
  composeHostServers?: boolean;
  composeSkill?: string[];
  composeSecret?: string[];
  withClientDefault?: boolean;
  saveTargets?: boolean;
}): {
  compose?: {
    host: string;
    serverGroup?: string;
    server?: string;
    servers?: string[];
    models?: string[];
    modelSelections?: ModelSelection[];
    includeClientDefault?: boolean;
    saveTargets?: boolean;
    computer?: string;
    skills?: { mode: "explicit"; skillIds: string[] };
    secrets?: { mode: "explicit"; secretIds: string[] };
  };
} {
  // The composed stack runs AS a client; `--compose-host` is the same flag
  // under its pre-rename name. Both at once is a refusal, like every other
  // pair here.
  if (
    options.composeClient !== undefined &&
    options.composeHost !== undefined
  ) {
    throw usageError(
      "Use either --compose-client or its deprecated --compose-host alias, not both."
    );
  }
  const composeClient = options.composeClient ?? options.composeHost;
  // Name the flag the caller actually typed in every refusal below.
  const clientFlag =
    options.composeHost !== undefined ? "--compose-host" : "--compose-client";
  const models = Array.isArray(options.composeModel)
    ? options.composeModel
    : options.composeModel
      ? [options.composeModel]
      : undefined;
  const modelSelections = (
    Array.isArray(options.composeModelSelection)
      ? options.composeModelSelection
      : options.composeModelSelection !== undefined
        ? [options.composeModelSelection]
        : []
  ).map(
    (raw) =>
      // The server validates the selection; the flag parser only guarantees JSON.
      parseModelSelectionFlag(
        raw,
        "--compose-model-selection"
      ) as ModelSelection
  );
  const refinements =
    options.composeComputer !== undefined ||
    models !== undefined ||
    modelSelections.length > 0 ||
    (options.composeServer?.length ?? 0) > 0 ||
    options.composeServerGroup !== undefined ||
    options.composeHostServers === true ||
    (options.composeSkill?.length ?? 0) > 0 ||
    (options.composeSecret?.length ?? 0) > 0 ||
    options.withClientDefault === true ||
    options.saveTargets === true;
  if (!composeClient) {
    if (refinements) {
      throw usageError(
        "--compose-* flags need --compose-client: the client is what the composed stack runs as, and the others only refine it."
      );
    }
    return {};
  }
  // Both fill the same slot: --compose-server RESOLVES to a group. Rejected
  // here as well as in the op so the CLI names the two flags the user typed.
  if (
    options.composeServerGroup !== undefined &&
    options.composeServer?.length
  ) {
    throw usageError(
      "--compose-server and --compose-server-group both pin the run's servers. Use --compose-server with server names, or --compose-server-group with an existing group ID."
    );
  }
  // `--compose-host-servers` used to run against the client's current server
  // list. Eval runs take their servers from a server group alone now, so the
  // flag could only compose an environment with no servers, which the backend
  // refuses to launch. Refused here with the flags that replace it.
  if (options.composeHostServers === true) {
    throw usageError(
      "--compose-host-servers is no longer supported: an eval run takes its servers from a server group alone, so following the client's list would run with no servers. Use --compose-server <name> or --compose-server-group <id> instead."
    );
  }
  const pinsServers =
    options.composeServerGroup !== undefined ||
    (options.composeServer?.length ?? 0) > 0;
  // The server is what the suite is testing, so a composed run has to name it
  // as a server group.
  if (!pinsServers) {
    throw usageError(
      `${clientFlag} needs to know which servers to test: add --compose-server <name> (or --compose-server-group <id>).`
    );
  }
  return {
    compose: {
      host: composeClient,
      ...(options.composeServerGroup !== undefined
        ? { serverGroup: options.composeServerGroup }
        : {}),
      ...selectorField("server", "servers", options.composeServer),
      ...(models !== undefined ? { models } : {}),
      ...(modelSelections.length > 0 ? { modelSelections } : {}),
      ...(options.withClientDefault === true
        ? { includeClientDefault: true }
        : {}),
      ...(options.saveTargets === true ? { saveTargets: true } : {}),
      ...(options.composeComputer !== undefined
        ? { computer: options.composeComputer }
        : {}),
      ...(options.composeSkill?.length
        ? {
            skills: {
              mode: "explicit" as const,
              skillIds: options.composeSkill,
            },
          }
        : {}),
      // The credential axis. Absent means the composed cells grant NOTHING —
      // the environment is the grant boundary, so a run that needs a token
      // used to have no choice but a named environment.
      ...(options.composeSecret?.length
        ? {
            secrets: {
              mode: "explicit" as const,
              secretIds: options.composeSecret,
            },
          }
        : {}),
    },
  };
}

export type SwarmComposeOptions = Pick<
  Parameters<typeof composeField>[0],
  "composeClient" | "composeModel" | "composeServer" | "composeServerGroup"
> & { environment?: string[] };

export function addSwarmComposeOptions(command: Command): Command {
  return command
    .option(
      "--compose-client <id-or-name>",
      "Client to use instead of --environment"
    )
    .option(
      "--compose-server <id-or-name...>",
      "Project servers to pin together"
    )
    .option(
      "--compose-server-group <id>",
      "Existing group instead of --compose-server"
    )
    .option(
      "--compose-model <id...>",
      "Model overrides, up to 10. Defaults to the client's model."
    );
}

export function swarmComposeField(options: SwarmComposeOptions) {
  const field = composeField(options);
  if (field.compose && options.environment?.length) {
    throw usageError(
      "Use either --environment or --compose-* flags, not both."
    );
  }
  return field;
}
