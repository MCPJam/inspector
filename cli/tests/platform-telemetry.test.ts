import assert from "node:assert/strict";
import test from "node:test";
import { Command } from "commander";
import { checkProperty } from "@mcpjam/testing/property";
import { withCliTelemetryPolicy } from "@mcpjam/sdk";
import { buildPlatformClient } from "../src/lib/platform-client.js";
import { initTelemetry, setTelemetryEnabled } from "../src/lib/telemetry.js";
import {
  cleanTelemetryEnv,
  createRecordingClient,
  createStatePath,
} from "./support/telemetry-harness.js";

test("nested commands send the active preference only to MCPJam Cloud", async () => {
  const original = process.env;
  try {
    process.env = cleanTelemetryEnv();
    const { cases, saw } = await checkProperty(
      async (draw) => {
        const mode = draw.pick(["flag", "saved", "enabled", "outer"]);
        const origin = draw.pick([
          "https://app.mcpjam.com",
          "https://staging.mcpjam.com",
          "https://app.mcpjam.com.example.test",
        ]);
        const hosted = !origin.endsWith(".test");
        const statePath = await createStatePath();
        setTelemetryEnabled(mode !== "saved", { statePath });
        const program = new Command().name("mcpjam").option("--no-telemetry");
        const telemetry = initTelemetry(program, "test", {
          statePath,
          createClient: createRecordingClient().createClient,
        });
        const sent: Headers[] = [];
        const fetchFn: typeof fetch = async (input, init) => {
          assert.equal(new URL(String(input)).origin, origin);
          assert.equal(init?.method, "GET");
          assert.equal(init.redirect, "manual");
          sent.push(new Headers(init.headers));
          return Response.json({ items: [] });
        };
        program
          .command("cloud")
          .command("projects")
          .command("list")
          .action(async () => {
            const { client } = buildPlatformClient(
              {
                apiUrl: origin + "/api/v1",
                apiKey: "fixture",
                apiHeader: ["X-Edge: synthetic", "DNT: 0"],
              },
              { env: {}, fetchFn },
            );
            await client.listProjects({});
            setTelemetryEnabled(mode === "saved", { statePath });
            await client.listProjects({});
          });
        const flags = mode === "flag" ? ["--no-telemetry"] : [];
        await withCliTelemetryPolicy(
          () => mode !== "outer",
          () =>
            telemetry.run(() =>
              program.parseAsync([
                "node",
                "mcpjam",
                ...flags,
                "cloud",
                "projects",
                "list",
              ]),
            ),
        );
        const expected = hosted
          ? [mode === "enabled" ? "0" : "1", mode === "saved" ? "0" : "1"]
          : ["0", "0"];
        assert.deepEqual(
          sent.map((headers) => headers.get("dnt")),
          expected,
        );
        for (const headers of sent) {
          assert.equal(headers.get("authorization"), "Bearer fixture");
          assert.equal(headers.get("x-edge"), "synthetic");
          assert.equal(
            JSON.parse(headers.get("x-mcpjam-client") ?? "{}").kind,
            "cli",
          );
        }
        assert.equal(process.env.DO_NOT_TRACK, undefined);
        draw.saw(hosted ? mode : "custom");
      },
      { everyCase: true, maxCases: 12, maxMs: 2000 },
    );
    assert.equal(cases, 12);
    assert.deepEqual(
      { ...saw },
      { flag: 2, saved: 2, enabled: 2, outer: 2, custom: 4 },
    );
  } finally {
    process.env = original;
  }
});
