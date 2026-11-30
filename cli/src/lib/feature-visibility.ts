/**
 * Help hides a command when every operation bound to it is unavailable to the
 * selected project's organization. `CLI_BINDINGS` names each command and its
 * feature override. A command with no bound operation, local or released, is
 * always listed, and a group is hidden only when everything under it is.
 *
 * Hidden commands remain parseable. The CLI and backend enforce access when
 * a command runs.
 */
import { Help, type Command } from "commander";
import {
  isOperationAvailable,
  resolveProject,
  type FeatureAvailability,
  type PlatformFeatureKey,
  type PlatformProject,
} from "@mcpjam/sdk/platform";
import { CLI_BINDINGS } from "./op-bindings.js";

export interface EnvironmentFeatureScope {
  organizations: ReadonlyArray<{
    organizationId: string;
    enabled: readonly string[];
  }>;
  projects: ReadonlyArray<{
    id: string;
    name: string;
    organizationId: string | null;
    updatedAt: number | null;
  }>;
  selector?: string;
  selectorValid?: boolean;
}

/** Each bound command path (flags dropped) to the operations it runs. */
function operationsByCommand(): Map<
  string,
  Array<{ operation: string; feature?: PlatformFeatureKey }>
> {
  const byCommand = new Map<
    string,
    Array<{ operation: string; feature?: PlatformFeatureKey }>
  >();
  for (const [operation, binding] of Object.entries(CLI_BINDINGS)) {
    if (!("command" in binding)) continue;
    const commandPath = binding.command
      .split(" ")
      .filter((token) => token && !token.startsWith("-"))
      .join(" ");
    byCommand.set(commandPath, [
      ...(byCommand.get(commandPath) ?? []),
      {
        operation,
        ...(binding.feature ? { feature: binding.feature } : {}),
      },
    ]);
  }
  return byCommand;
}

function bindingUnavailable(
  binding: { operation: string; feature?: PlatformFeatureKey },
  features: FeatureAvailability,
  environmentScope?: EnvironmentFeatureScope,
): boolean {
  if (binding.feature === "environments") {
    if (!environmentScope || environmentScope.selectorValid === false) return true;
    const resolution = resolveProject(
      environmentScope.projects.map(
        (project): PlatformProject => ({
          id: project.id,
          name: project.name,
          description: null,
          icon: null,
          organizationId: project.organizationId,
          visibility: null,
          createdAt: null,
          updatedAt: project.updatedAt,
        }),
      ),
      environmentScope.selector,
    );
    return (
      !resolution.ok ||
      !resolution.project.organizationId ||
      !environmentScope.organizations.some(
        (organization) =>
          organization.organizationId === resolution.project.organizationId &&
          organization.enabled.includes("environments"),
      )
    );
  }
  return binding.feature
    ? features[binding.feature] !== true
    : !isOperationAvailable(binding.operation, features);
}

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

/** The commands `features` leaves nothing to run, by path. */
export function unavailableCommandPaths(
  program: Command,
  features: FeatureAvailability,
  environmentScope?: EnvironmentFeatureScope,
): Set<string> {
  const byCommand = operationsByCommand();
  const hidden = new Set<string>();
  const visit = (command: Command): boolean => {
    const children = command.commands.map(visit);
    const own = byCommand.get(commandPathOf(command)) ?? [];
    const ownUnavailable =
      own.length > 0
        ? own.every((binding) =>
            bindingUnavailable(binding, features, environmentScope),
          )
        : children.length > 0;
    const unavailable = ownUnavailable && children.every(Boolean);
    if (unavailable) hidden.add(commandPathOf(command));
    return unavailable;
  };
  program.commands.forEach(visit);
  return hidden;
}

/** Leaves the commands `features` makes unusable out of every help listing. */
export function hideUnavailableCommands(
  program: Command,
  features: FeatureAvailability,
  environmentScope?: EnvironmentFeatureScope,
): void {
  const hidden = unavailableCommandPaths(program, features, environmentScope);
  if (hidden.size === 0) return;
  const configure = (command: Command): void => {
    command.configureHelp({
      ...command.configureHelp(),
      visibleCommands(this: Help, cmd: Command) {
        return Help.prototype.visibleCommands
          .call(this, cmd)
          .filter((sub) => !hidden.has(commandPathOf(sub)));
      },
    });
    command.commands.forEach(configure);
  };
  configure(program);
}
