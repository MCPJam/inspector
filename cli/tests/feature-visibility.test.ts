import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Command } from "commander";
import { registerCloudCommands } from "../src/commands/cloud.js";
import { registerReadinessCommands } from "../src/commands/readiness.js";
import { registerRegistryCommands } from "../src/commands/registry.js";
import {
  hideUnavailableCommands,
  unavailableCommandPaths,
} from "../src/lib/feature-visibility.js";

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

  test("the Environments group follows its organization feature", () => {
    const program = buildProgram();
    const hidden = unavailableCommandPaths(program, {});
    assert.ok(hidden.has("cloud environments"));
    assert.ok(hidden.has("cloud environments list"));

    const enabled = unavailableCommandPaths(buildProgram(), {
      environments: true,
    });
    assert.equal(enabled.has("cloud environments"), false);
    assert.equal(enabled.has("cloud environments list"), false);

    const enabledProgram = buildProgram();
    hideUnavailableCommands(enabledProgram, { environments: true });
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
});
