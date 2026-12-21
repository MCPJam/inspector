import type { Command } from "commander";
import {
  listHeldConnectorsOperation,
  settleHeldSendOperation,
  settleHeldSendSchema,
} from "@mcpjam/sdk/platform";
import {
  bindOperation,
  parseRequiredIntegerOption,
  type PlatformOptions,
} from "../lib/platform-command.js";
import { usageError } from "../lib/output.js";

type Scope = PlatformOptions & { project: string };
type Decision = Scope & {
  leaseId: string;
  generation: string;
  sendKey: string;
  state: string;
  reason: string;
};

export function registerHeldConnectorsCommands(cloud: Command) {
  const group = cloud
    .command("held-connectors")
    .description("Inspect and settle held sends as a project admin");
  const command = (name: string, description: string) =>
    group
      .command(name)
      .description(description)
      .requiredOption("--project <id-or-name>", "Project name or ID");
  bindOperation(
    command("list", listHeldConnectorsOperation.description),
    listHeldConnectorsOperation,
    ({ project }: Scope) => ({ project }),
  );
  bindOperation(
    command("settle", settleHeldSendOperation.description)
      .requiredOption("--lease-id <id>", "Held lease ID")
      .requiredOption("--generation <number>", "Lease generation")
      .requiredOption("--send-key <key>", "Pending send key")
      .requiredOption("--state <state>", "sent or not_sent")
      .requiredOption("--reason <text>", "Audit reason (1 to 500 characters)"),
    settleHeldSendOperation,
    ({ project, leaseId, generation, sendKey, state, reason }: Decision) => {
      const body = settleHeldSendSchema.safeParse({
        leaseId,
        generation: parseRequiredIntegerOption(generation, "--generation", {
          min: 0,
        }),
        sendKey,
        state,
        reason,
      });
      if (!body.success) throw usageError(body.error.issues[0].message);
      return { project, ...body.data };
    },
  );
}
