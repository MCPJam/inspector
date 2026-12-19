/**
 * Binding a run's servers to the member's local servers (EFTW-139). The CLI
 * names each local server after the suite server it stands in for
 * (`--local echo=http://localhost:9090/mcp`); the launch swaps that server's
 * id for the local row's, keeping every name, so the run's cases resolve as
 * they always do and the backend can check the pairing.
 */
import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";

export type LocalServerBinding = { name: string; serverId: string };

/** The run's servers as `{ serverName, projectServerId }` pairs, in order. */
export function pairServerNames(
  serverIds: readonly string[],
  serverNames: readonly string[] | undefined,
): Array<{ serverName: string; projectServerId: string }> {
  if (!serverNames || serverNames.length !== serverIds.length) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "A run with --local servers needs a name for each of its servers.",
    );
  }
  return serverIds.map((projectServerId, index) => ({
    serverName: serverNames[index] as string,
    projectServerId,
  }));
}

const sameName = (a: string) => (b: string) =>
  a.toLowerCase() === b.toLowerCase();

/**
 * The launch's servers with each bound name pointing at its local row. A
 * name the suite declares but the project hasn't saved (a suite file's
 * server that so far only runs on the member's machine) joins the run; an
 * environment's set is closed, so there only its own names bind. A name the
 * suite doesn't use is refused with the names it does.
 */
export function bindLocalServers<
  T extends {
    serverIds: string[];
    serverNames: string[] | undefined;
    suite?: { environment?: { servers?: unknown } };
    environmentLaunch?: unknown;
  },
>(bindings: readonly LocalServerBinding[] | undefined, launch: T): T {
  if (!bindings?.length) return launch;
  const declared = launch.environmentLaunch
    ? []
    : launch.suite?.environment?.servers;
  const declaredNames = Array.isArray(declared)
    ? declared.filter((name): name is string => typeof name === "string")
    : [];
  const serverNames = [...(launch.serverNames ?? [])];
  const serverIds = [...launch.serverIds];
  for (const binding of bindings) {
    const index = serverNames.findIndex(sameName(binding.name));
    if (index >= 0) {
      serverIds[index] = binding.serverId;
      continue;
    }
    const unsaved = declaredNames.find(sameName(binding.name));
    if (unsaved) {
      serverIds.push(binding.serverId);
      serverNames.push(unsaved);
      continue;
    }
    const names = [...new Set([...serverNames, ...declaredNames])];
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      names.length > 0
        ? `This suite has no server named "${binding.name}". Its servers are: ${names.join(", ")}. Name a --local server after one of them.`
        : `This suite has no servers for "${binding.name}" to stand in for. Give the suite a server named "${binding.name}" first.`,
    );
  }
  return { ...launch, serverIds, serverNames };
}

/**
 * A replay of a run against a member's machine: there is nothing stored to
 * replay from, and switching to a saved server would test the wrong copy.
 */
export function refuseLocalReplay(
  localServers: ReadonlyArray<{ name: string }> | undefined,
): void {
  if (!localServers?.length) return;
  const names = localServers.map((server) => `"${server.name}"`).join(", ");
  throw new WebRouteError(
    409,
    ErrorCode.CONFLICT,
    `This run used ${names} on a member's own machine, so it can't be replayed. Run the suite again from that machine with mcpjam cloud eval rerun --local.`,
  );
}

/**
 * The source run's local rows, so a rerun reaches the same machine or is
 * refused by name; never the saved servers of the same names. A local row
 * is a binding the suite's current selection doesn't hold.
 */
export function localBindingsOfRun(
  run: {
    localServers?: ReadonlyArray<{ name: string }>;
    configSnapshot?: { environment?: unknown };
  },
  currentServerIds: readonly string[],
): LocalServerBinding[] | undefined {
  if (!run.localServers?.length) return undefined;
  const bindings = (
    run.configSnapshot?.environment as
      | { serverBindings?: Array<{ serverName?: string; projectServerId?: string }> }
      | undefined
  )?.serverBindings;
  const local = run.localServers.flatMap((server) => {
    const binding = bindings?.find(
      (candidate) => candidate.serverName?.toLowerCase() === server.name.toLowerCase(),
    );
    const serverId = binding?.projectServerId;
    return serverId && !currentServerIds.includes(serverId)
      ? [{ name: server.name, serverId }]
      : [];
  });
  return local.length > 0 ? local : undefined;
}
