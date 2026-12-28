import assert from "node:assert/strict";
import { test } from "node:test";
import { Command } from "commander";
import { registerHeldConnectorsCommands } from "../src/commands/held-connectors.js";
import { addPlatformOptions } from "../src/lib/platform-command.js";
import { captureProcessOutput } from "./support/cli-run.js";

test("held-connectors resolves the project and sends only the audited decision", async (t) => {
  const requests: string[] = [];
  const body = {
    leaseId: "lease",
    generation: 3,
    sendKey: "pending",
    state: "not_sent",
    reason: "Checked chat",
  };
  t.mock.method(
    globalThis,
    "fetch",
    async (target: unknown, init?: RequestInit) => {
      const path = new URL(String(target)).pathname;
      if (path.endsWith("/projects"))
        return Response.json({
          items: [{ id: "p", name: "Example", updatedAt: 2 }],
        });
      requests.push(path);
      if (init?.method === "POST") {
        assert.deepEqual(JSON.parse(String(init.body)), body);
        return Response.json({ state: body.state });
      }
      return Response.json({ leases: [] });
    },
  );
  async function run(...args: string[]) {
    const cloud = new Command("cloud").exitOverride();
    addPlatformOptions(cloud);
    registerHeldConnectorsCommands(cloud);
    const { stdout } = await captureProcessOutput(() =>
      cloud.parseAsync(
        [
          "held-connectors",
          ...args,
          "--project",
          "Example",
          "--api-key",
          "sk_test",
        ],
        { from: "user" },
      ),
    );
    return JSON.parse(stdout);
  }
  assert.deepEqual(await run("list"), { leases: [] });
  const flags = [
    "settle",
    "--lease-id",
    "lease",
    "--generation",
    "3",
    "--send-key",
    "pending",
    "--state",
    "not_sent",
    "--reason",
  ];
  await assert.rejects(run(...flags, " "));
  assert.deepEqual(await run(...flags, " Checked chat "), {
    state: "not_sent",
  });
  assert.deepEqual(requests, [
    "/api/v1/projects/p/held-connectors",
    "/api/v1/projects/p/held-connectors/settle",
  ]);
});
