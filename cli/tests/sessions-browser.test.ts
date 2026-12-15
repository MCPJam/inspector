import assert from "node:assert/strict";
import test from "node:test";
import { browserInput } from "../src/commands/sessions-browser.js";
import { runCli } from "./support/cli-run.js";
test("browser flags opt in per turn and preserve explicit grant/profile", () => {
  assert.equal(browserInput({}), undefined);
  assert.deepEqual(browserInput({ browser: true }), {});
  assert.deepEqual(
    browserInput({
      browserMode: "allowlist",
      browserOrigins: ["https://example.com"],
      browserProfile: "profile",
    }),
    {
      policy: { mode: "allowlist", originAllowlist: ["https://example.com"] },
      profileId: "profile",
    }
  );
  assert.throws(() =>
    browserInput({ browserOrigins: ["https://example.com"] })
  );
  assert.throws(() => browserInput({ browserMode: "invalid" }));
});
test("cloud session browser exposes its commands", async () => {
  // The hosted browser is a beta, so help lists these only where the
  // organization has it; each one still runs and answers --help.
  for (const verb of ["open", "navigate", "observe", "artifact", "close"]) {
    const result = await runCli(["cloud", "sessions", "browser", verb, "--help"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`browser ${verb}`));
  }
});

test("new browser sessions require a caller-owned retry key", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Validation must not make a network request");
  });
  const result = await runCli([
    "cloud",
    "sessions",
    "browser",
    "open",
    "--project",
    "p",
    "--browser-mode",
    "read_only",
    "--api-key",
    "sk_test_fixture",
    "--api-url",
    "http://127.0.0.1:1/api/v1",
  ]);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr + result.stdout, /--idempotency-key is required/);
  assert.equal(fetch.mock.callCount(), 0);
});

test("new browser sessions require an explicit policy before any request", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Unexpected request");
  });
  const result = await runCli([
    "cloud",
    "sessions",
    "browser",
    "open",
    "--project",
    "p",
    "--idempotency-key",
    "key",
    "--api-key",
    "sk_test_fixture",
    "--api-url",
    "http://127.0.0.1:1/api/v1",
  ]);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr + result.stdout, /--browser-mode is required/);
  assert.equal(fetch.mock.callCount(), 0);
});
