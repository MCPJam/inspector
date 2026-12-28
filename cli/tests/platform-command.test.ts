import assert from "node:assert/strict";
import { PlatformApiError } from "@mcpjam/sdk/platform";
import { Command } from "commander";
import test from "node:test";
import {
  platformOptionsOf,
  runPlatformOperation,
  type PlatformOptions,
} from "../src/lib/platform-command.js";

test("an SDK deadline preserves the command's retry guidance before the CLI timer fires", async () => {
  const advice = "Read the climb and reuse --request-key.";
  for (const [code, status, timeoutAdvice, expected] of [
    ["TIMEOUT", 0, advice, true],
    ["TIMEOUT", 0, undefined, false],
    ["TIMEOUT", 504, advice, false],
    ["NETWORK_ERROR", 0, advice, false],
  ] as const) {
    const error = new PlatformApiError("Request interrupted", code, { status });
    await assert.rejects(
      runPlatformOperation(
        { apiKey: "sk_test" },
        30_000,
        async () => { throw error; },
        { announce: false, timeoutAdvice },
      ),
      (caught: Error) => {
        assert.match(caught.message, /Request interrupted/);
        assert.equal(caught.message.includes(advice), expected);
        return true;
      },
    );
  }
});

test("platformOptionsOf prefers the nearest declaration over an ancestor", async () => {
  const parent = new Command("cloud").exitOverride();
  parent.option("--api-key <key>");
  parent.option("--api-url <url>");
  const child = parent.command("whoami").exitOverride();
  child.option("--api-key <key>");
  child.option("--api-url <url>");

  let captured: PlatformOptions | undefined;
  child.action((_options, invoked: Command) => {
    captured = platformOptionsOf<PlatformOptions>(invoked);
  });

  await parent.parseAsync(
    [
      "node",
      "cloud",
      "--api-key",
      "from-parent",
      "--api-url",
      "https://parent.example/api/v1",
      "whoami",
      "--api-key",
      "from-leaf",
    ],
    { from: "node" }
  );

  assert.equal(captured?.apiKey, "from-leaf");
  assert.equal(captured?.apiUrl, "https://parent.example/api/v1");
});

test("platformOptionsOf recovers a flag consumed by an ancestor group", async () => {
  const parent = new Command("projects").exitOverride();
  parent.option("--project <id-or-name>");
  const child = parent.command("list").exitOverride();
  child.option("--project <id-or-name>");

  let captured: { project?: string } | undefined;
  child.action((_options, invoked: Command) => {
    captured = platformOptionsOf<{ project?: string }>(invoked);
  });

  await parent.parseAsync(["node", "projects", "--project", "alpha", "list"], {
    from: "node",
  });

  assert.equal(captured?.project, "alpha");
});
