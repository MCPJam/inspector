import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Command } from "commander";
import { registerCloudCommands } from "../src/commands/cloud.js";
import { registerReadinessCommands } from "../src/commands/readiness.js";
import { registerRegistryCommands } from "../src/commands/registry.js";
import {
  hideUnavailableCommands,
  unavailableCommandPaths,
} from "../src/lib/feature-visibility.js";
import {
  environmentProjectSelectorFromArgv,
  loadJsonObject,
} from "../src/lib/environment-project-selector.js";

function buildProgram(): Command {
  const program = new Command().name("mcpjam").exitOverride();
  program.command("server").description("A local command with no operation.");
  registerCloudCommands(program);
  registerReadinessCommands(program);
  registerRegistryCommands(program);
  return program;
}

function child(command: Command, name: string): Command {
  const found = command.commands.find((candidate) => candidate.name() === name);
  assert.ok(found, name);
  return found;
}

const environmentOrganizations = [
  { organizationId: "org-disabled", enabled: [] },
  { organizationId: "org-enabled", enabled: ["environments"] },
];

const environmentProjects = [
  {
    id: "proj-disabled",
    name: "Disabled project",
    organizationId: "org-disabled",
    updatedAt: 2,
  },
  {
    id: "proj-enabled",
    name: "Enabled project",
    organizationId: "org-enabled",
    updatedAt: 1,
  },
];

function projectOrganizationScope(selector?: string, selectorValid = true) {
  return {
    organizations: environmentOrganizations,
    projects: environmentProjects,
    selector,
    selectorValid,
  };
}

describe("commands hidden by the features report", () => {
  test("a beta's commands are hidden, with the group they fill", () => {
    const hidden = unavailableCommandPaths(buildProgram(), {});
    assert.ok(hidden.has("cloud mocks create"));
    assert.ok(hidden.has("cloud mocks"));
    assert.ok(hidden.has("readiness submission create"));
  });

  test("released and local commands are never hidden", () => {
    const hidden = unavailableCommandPaths(buildProgram(), {});
    for (const path of [
      "server",
      "cloud",
      "cloud projects list",
      "readiness",
    ]) {
      assert.equal(hidden.has(path), false, path);
    }
  });

  test("a command bound to a released operation as well stays listed", () => {
    // `registry install` installs from the directory (a beta) by default and
    // from a card (released) with --card.
    assert.equal(
      unavailableCommandPaths(buildProgram(), {}).has("registry install"),
      false,
    );
  });

  test("a beta's commands are listed where the beta is on", () => {
    const hidden = unavailableCommandPaths(buildProgram(), {
      "mock-servers": true,
    });
    assert.equal(hidden.has("cloud mocks"), false);
    assert.equal(hidden.has("cloud mocks create"), false);
  });

  test("global feature visibility is unchanged by project scope", () => {
    const hidden = unavailableCommandPaths(
      buildProgram(),
      { "mock-servers": true },
      projectOrganizationScope("proj-disabled"),
    );
    assert.equal(hidden.has("cloud mocks"), false);
    assert.equal(hidden.has("cloud mocks create"), false);
  });

  test("the Environments group follows its organization feature", () => {
    const program = buildProgram();
    const hidden = unavailableCommandPaths(program, {});
    assert.ok(hidden.has("cloud environments"));
    assert.ok(hidden.has("cloud environments list"));

    const enabled = unavailableCommandPaths(
      buildProgram(),
      { environments: true },
      projectOrganizationScope("proj-enabled"),
    );
    assert.equal(enabled.has("cloud environments"), false);
    assert.equal(enabled.has("cloud environments list"), false);

    const enabledProgram = buildProgram();
    hideUnavailableCommands(
      enabledProgram,
      { environments: true },
      projectOrganizationScope("proj-enabled"),
    );
    assert.match(
      child(child(enabledProgram, "cloud"), "environments").helpInformation(),
      /Usage: mcpjam cloud environments/
    );
  });

  test("help leaves hidden commands out, and they still parse", () => {
    const program = buildProgram();
    hideUnavailableCommands(program, {});
    const cloud = child(program, "cloud");
    assert.doesNotMatch(cloud.helpInformation(), /^\s+mocks\b/m);
    assert.match(cloud.helpInformation(), /^\s+projects\b/m);
    assert.ok(child(cloud, "mocks"));
  });

  test("environment help names existing Cloud commands", () => {
    const program = buildProgram();
    const environments = child(child(program, "cloud"), "environments");
    const ensureAdhocHelp = child(
      environments,
      "ensure-adhoc",
    )
      .helpInformation()
      .replace(/\s+/g, " ");
    const restoreHelp = child(environments, "restore")
      .helpInformation()
      .replace(/\s+/g, " ");

    assert.match(ensureAdhocHelp, /mcpjam cloud secrets list/);
    assert.doesNotMatch(ensureAdhocHelp, /mcpjam secrets list/);
    assert.match(
      restoreHelp,
      /mcpjam cloud environments list --include-archived/,
    );
    assert.doesNotMatch(restoreHelp, /environments get --include-archived/);
  });

  test("Environments help follows the selected project's organization", () => {
    const helpFor = (args: string[]): string => {
      const program = buildProgram();
      const cloud = child(program, "cloud");
      const selector = environmentProjectSelectorFromArgv(
        ["node", "mcpjam", ...args],
        cloud,
        {},
      );
      hideUnavailableCommands(
        program,
        { environments: true },
        projectOrganizationScope(selector.project, selector.valid),
      );
      return child(program, "cloud").helpInformation();
    };

    assert.doesNotMatch(
      helpFor([
        "cloud",
        "environments",
        "list",
        "--project",
        "proj-disabled",
        "--help",
      ]),
      /^\s+environments\b/m,
    );
    assert.match(
      helpFor([
        "cloud",
        "environments",
        "list",
        "--project",
        "proj-enabled",
        "--help",
      ]),
      /^\s+environments\b/m,
    );
    assert.match(
      helpFor([
        "cloud",
        "--api-key",
        "sk_test_parent",
        "environments",
        "list",
        "--project",
        "proj-enabled",
        "--help",
      ]),
      /^\s+environments\b/m,
    );
    assert.doesNotMatch(
      helpFor([
        "cloud",
        "--api-key",
        "sk_test_parent",
        "environments",
        "list",
        "--project",
        "proj-disabled",
        "--help",
      ]),
      /^\s+environments\b/m,
    );
    assert.match(
      helpFor([
        "cloud",
        "environments",
        "create",
        "--json",
        JSON.stringify({ project: "proj-enabled" }),
        "--help",
      ]),
      /^\s+environments\b/m,
    );
    assert.doesNotMatch(
      helpFor([
        "cloud",
        "environments",
        "create",
        "--json",
        JSON.stringify({ project: "proj-enabled" }),
        "--project",
        "proj-disabled",
        "--help",
      ]),
      /^\s+environments\b/m,
    );
    assert.doesNotMatch(
      helpFor([
        "cloud",
        "environments",
        "create",
        "--json",
        "{",
        "--help",
      ]),
      /^\s+environments\b/m,
    );
  });

  test("help selection does not consume a streamed --file input", async (t) => {
    if (process.platform === "win32") {
      t.skip("named pipes require a POSIX host");
      return;
    }
    const directory = mkdtempSync(path.join(tmpdir(), "mcpjam-project-file-"));
    const file = path.join(directory, "input");
    execFileSync("mkfifo", [file]);
    const writer = spawn(
      process.execPath,
      [
        "-e",
        "const fs = require('node:fs'); const fd = fs.openSync(process.argv[1], 'w'); fs.writeSync(fd, JSON.stringify({ project: 'proj-enabled' })); fs.closeSync(fd);",
        file,
      ],
      { stdio: "ignore" },
    );
    const writerExit = once(writer, "exit");
    const cloud = child(buildProgram(), "cloud");

    try {
      assert.deepEqual(
        environmentProjectSelectorFromArgv(
          ["node", "mcpjam", "cloud", "environments", "create", "--file", file],
          cloud,
          {},
        ),
        { valid: false },
      );
      assert.deepEqual(loadJsonObject({ file }), {
        project: "proj-enabled",
      });
      const [exitCode] = await writerExit;
      assert.equal(exitCode, 0);
    } finally {
      if (writer.exitCode === null) writer.kill();
      await writerExit;
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
