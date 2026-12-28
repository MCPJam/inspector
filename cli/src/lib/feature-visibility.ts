/**
 * Help hides a command when every platform operation bound to it belongs to
 * a beta the caller's organization doesn't have (`CLI_BINDINGS` names each
 * operation's command; `OPERATION_FEATURES` in the SDK names its beta). A
 * command with no bound operation, local or released, is always listed, and
 * a group is hidden only when everything under it is.
 *
 * Hidden is not removed: the command still runs, and the backend refuses a
 * beta's call on its own.
 */
import { Help, type Command } from "commander";
import {
  isOperationAvailable,
  type FeatureAvailability,
} from "@mcpjam/sdk/platform";
import { CLI_BINDINGS } from "./op-bindings.js";

/** Each bound command path (flags dropped) to the operations it runs. */
function operationsByCommand(): Map<string, string[]> {
  const byCommand = new Map<string, string[]>();
  for (const [operation, binding] of Object.entries(CLI_BINDINGS)) {
    if (!("command" in binding)) continue;
    const commandPath = binding.command
      .split(" ")
      .filter((token) => token && !token.startsWith("-"))
      .join(" ");
    byCommand.set(commandPath, [
      ...(byCommand.get(commandPath) ?? []),
      operation,
    ]);
  }
  return byCommand;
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
): Set<string> {
  const byCommand = operationsByCommand();
  const hidden = new Set<string>();
  const visit = (command: Command): boolean => {
    const children = command.commands.map(visit);
    const own = byCommand.get(commandPathOf(command)) ?? [];
    const ownUnavailable =
      own.length > 0
        ? own.every((operation) => !isOperationAvailable(operation, features))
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
): void {
  const hidden = unavailableCommandPaths(program, features);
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
