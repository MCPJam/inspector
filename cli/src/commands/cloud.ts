import type { Command } from "commander";
import { addPlatformOptions } from "../lib/platform-command.js";
import { registerAuthCommands } from "./auth.js";
import { registerCloudLinkCommands } from "./cloud-link.js";
import { registerEvalCommands } from "./eval.js";
import { registerFeedbackCommand } from "./feedback.js";
import { registerClientsCommands } from "./clients.js";
import { registerCloudConformanceCommands } from "./conformance-cloud.js";
import { registerImagesCommands } from "./images.js";
import { registerSkillsCommands } from "./skills.js";
import { registerGoalsCommands } from "./goals.js";
import { registerMocksCommands } from "./mocks.js";
import { registerReviewCommands } from "./review.js";
import { registerClimbsCommands } from "./climbs.js";
import { registerReportsCommands } from "./reports.js";
import { registerOrganizationsCommands } from "./organizations.js";
import { registerProjectsCommands } from "./projects.js";
import { registerStudiesCommands } from "./studies.js";
import { registerSecretsCommands } from "./secrets.js";
import { registerHeldConnectorsCommands } from "./held-connectors.js";
import { registerServerAccountsCommands } from "./server-accounts.js";
import { registerSessionsCommands } from "./sessions.js";
import { registerSwarmAuthoringCommands } from "./swarms.js";
import { registerTraceDestinationsCommands } from "./trace-destinations.js";
import { registerExportDestinationsCommands } from "./export-destinations.js";
import { registerTunnelCommands } from "./tunnel.js";

/**
 * Account-bound MCPJam Cloud commands. Local MCP testing stays at the program
 * root (`mcpjam server`, `mcpjam oauth login`, …). There are no compatibility
 * aliases for the old root paths.
 */
export function registerCloudCommands(program: Command): Command {
  const cloud = program
    .command("cloud")
    .description(
      "MCPJam Cloud account commands (login, projects, evals, tunnels). Local MCP testing stays at the top level — `mcpjam oauth login` is MCP OAuth; `mcpjam cloud login` is your MCPJam account."
    );

  addPlatformOptions(cloud);

  cloud.commandsGroup("Account:");
  registerAuthCommands(cloud);
  registerCloudLinkCommands(cloud);

  cloud.commandsGroup("Workspace:");
  registerOrganizationsCommands(cloud);
  registerProjectsCommands(cloud);
  registerSessionsCommands(cloud);
  registerTunnelCommands(cloud);

  cloud.commandsGroup("Eval and setup:");
  registerEvalCommands(cloud);
  registerClientsCommands(cloud);
  registerSecretsCommands(cloud);
  // Server accounts sit beside secrets: each stores a credential runs use, and
  // no command prints one.
  registerHeldConnectorsCommands(cloud);
  registerServerAccountsCommands(cloud);
  // Mock servers: authoring and the forwarding policy. Servers a mock is made from stay in Projects.
  registerMocksCommands(cloud);
  registerReviewCommands(cloud);
  registerClimbsCommands(cloud);
  registerReportsCommands(cloud);
  registerImagesCommands(cloud);
  registerSkillsCommands(cloud);

  cloud.commandsGroup("Conformance:");
  registerCloudConformanceCommands(cloud);

  cloud.commandsGroup("Observability:");
  // Organization-scoped, not project-scoped: a destination is a vendor binding
  // the whole organization streams through, and the project allowlist is a
  // filter on it rather than its owner.
  registerTraceDestinationsCommands(cloud);
  registerExportDestinationsCommands(cloud);

  cloud.commandsGroup("Swarms and user testing:");
  const goals = registerGoalsCommands(cloud);
  registerSwarmAuthoringCommands(cloud, goals);
  registerStudiesCommands(cloud);

  cloud.commandsGroup("Support:");
  // Feedback about MCPJam itself, sent to the MCPJam team. A leaf, not a
  // group: there is one thing to do with it.
  registerFeedbackCommand(cloud);
  return cloud;
}
