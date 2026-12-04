/**
 * `mcpjam cloud swarms judge`: grade a swarm run's sessions again, the ones
 * without a verdict or only those named, optionally on another judge.
 */
import type { Command } from "commander";
import { requestSwarmRunJudgeOperation } from "@mcpjam/sdk/platform";
import {
  addProjectOption,
  bindOperation,
  type PlatformOptions,
} from "../lib/platform-command.js";

type JudgeOptions = PlatformOptions & {
  project?: string;
  session?: string[];
  model?: string;
};

const collect = (value: string, previous: string[] = []) => [
  ...previous,
  value,
];

export function registerSwarmRunJudgeCommand(swarms: Command): void {
  bindOperation(
    addProjectOption(
      swarms
        .command("judge")
        .description(
          "Grade a swarm run's sessions that have no verdict (no grade, or a failed one) again. Spends credits on each grade. Read the grades with `swarms sessions`."
        )
        .argument("<swarm-run>", "Swarm run ID")
        .option(
          "--session <id>",
          "Grade only this session of the swarm run. Repeatable, up to 200.",
          collect
        )
        .option("--model <id>", "Judge model for these grades only")
    ),
    requestSwarmRunJudgeOperation,
    (options: JudgeOptions, swarmRun = "") => ({
      project: options.project,
      swarmRun,
      ...(options.session ? { sessions: options.session } : {}),
      ...(options.model !== undefined ? { model: options.model } : {}),
    })
  );
}
