import { readFileSync, statSync } from "node:fs";
import type { Command } from "commander";
import { resolveCloudProjectArgs } from "./cloud-scope.js";
import { JsonInputContext } from "./json-input.js";
import { usageError } from "./output.js";

export interface EnvironmentProjectSelector {
  valid: boolean;
  project?: string;
}

function optionValue(
  args: readonly string[],
  option: string,
): string | undefined {
  let value: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === option) {
      const next = args[index + 1];
      if (next !== undefined) {
        value = next;
        index += 1;
      }
    } else if (argument.startsWith(`${option}=`)) {
      value = argument.slice(option.length + 1);
    }
  }
  return value;
}

export function resolveEnvironmentProject(
  options: { project?: string },
  body: Record<string, unknown> = {},
) {
  if (body.project !== undefined && typeof body.project !== "string") {
    throw usageError('"project" must be a string when supplied in JSON input.');
  }
  return resolveCloudProjectArgs(options, {
    inputProject: body.project,
  });
}

export function projectFields(resolved: { project?: string }): {
  project?: string;
} {
  return resolved.project !== undefined ? { project: resolved.project } : {};
}

export function loadJsonObject(options: {
  file?: string;
  json?: string;
}): Record<string, unknown> | undefined {
  if (options.file !== undefined && options.json !== undefined) {
    throw usageError("Provide either --file or --json, not both.");
  }
  let base: unknown;
  if (options.file !== undefined) {
    let text: string;
    try {
      text =
        options.file === "-"
          ? readFileSync(0, "utf8")
          : readFileSync(options.file, "utf8");
    } catch (error) {
      throw usageError(`Failed to read --file "${options.file}".`, {
        source: error instanceof Error ? error.message : String(error),
      });
    }
    if (text.trim() === "") throw usageError("--file input is empty.");
    try {
      base = JSON.parse(text);
    } catch (error) {
      throw usageError("--file must contain valid JSON.", {
        source: error instanceof Error ? error.message : String(error),
      });
    }
  } else if (options.json !== undefined) {
    base = new JsonInputContext().parseJsonInputRecord(options.json, "--json");
  } else {
    return undefined;
  }
  if (typeof base !== "object" || base === null || Array.isArray(base)) {
    throw usageError("Environment input must be a JSON object.");
  }
  return base as Record<string, unknown>;
}

function inputProject(args: readonly string[]): EnvironmentProjectSelector {
  const file = optionValue(args, "--file");
  const json = optionValue(args, "--json");
  if (
    (file !== undefined && json !== undefined) ||
    file === "-" ||
    json === "-"
  ) {
    return { valid: false };
  }
  if (file !== undefined) {
    try {
      if (!statSync(file).isFile()) return { valid: false };
    } catch {
      return { valid: false };
    }
  }

  try {
    const body = loadJsonObject({
      ...(file !== undefined ? { file } : {}),
      ...(json !== undefined ? { json } : {}),
    });
    const project =
      typeof body?.project === "string" ? body.project : undefined;
    return { valid: true, ...(project !== undefined ? { project } : {}) };
  } catch {
    return { valid: false };
  }
}

export function environmentProjectSelectorFromArgv(
  argv: readonly string[],
  cloudCommand: Command,
  env: NodeJS.ProcessEnv = process.env,
): EnvironmentProjectSelector {
  const args = argv.slice(2);
  const cloudIndex = args.findIndex((argument) => argument === "cloud");
  let environmentArgs: readonly string[] = [];
  for (
    let index = cloudIndex + 1;
    cloudIndex !== -1 && index < args.length;
    index += 1
  ) {
    const argument = args[index]!;
    const command = cloudCommand.commands.find(
      (candidate) => candidate.name() === argument,
    );
    if (command) {
      if (command.name() === "environments") {
        environmentArgs = args.slice(index + 1);
      }
      break;
    }
    if (!argument.startsWith("-")) break;
    const option = cloudCommand.options.find((candidate) =>
      [candidate.long, candidate.short].some(
        (flag) =>
          flag !== undefined &&
          (argument === flag || argument.startsWith(`${flag}=`)),
      ),
    );
    if (
      option &&
      (option.required || option.optional) &&
      !argument.includes("=")
    ) {
      index += 1;
      if (option.variadic) {
        while (index + 1 < args.length && !args[index + 1]!.startsWith("-")) {
          index += 1;
        }
      }
    }
  }
  const project = optionValue(environmentArgs, "--project");
  const inputSelection = inputProject(environmentArgs);
  if (!inputSelection.valid) return inputSelection;
  try {
    const resolution = resolveCloudProjectArgs(
      project !== undefined ? { project } : {},
      {
        ...(inputSelection.project !== undefined
          ? { inputProject: inputSelection.project }
          : {}),
        env,
      },
    );
    return {
      valid: true,
      ...(resolution.project !== undefined
        ? { project: resolution.project }
        : {}),
    };
  } catch {
    return { valid: false };
  }
}
