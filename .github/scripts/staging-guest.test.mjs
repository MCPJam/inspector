import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

test("staging maps the environment signer by name only for protected smoke", () => {
  const read = (name) =>
    readFileSync(
      new URL("../workflows/" + name + ".yml", import.meta.url),
      "utf8",
    );
  const caller = read("deploy-staging").split("  smoke:\n")[1];
  assert.ok(caller.includes("uses: ./.github/workflows/post-deploy-smoke.yml"));
  assert.ok(
    caller.includes(
      "STAGING_GUEST_SIGNING_KEY: ${{ secrets.STAGING_GUEST_SIGNING_KEY }}",
    ),
  );
  assert.doesNotMatch(caller, /secrets: inherit/);
  assert.doesNotMatch(read("deploy-webapp"), /STAGING_GUEST_SIGNING_KEY/);
  const shared = read("post-deploy-smoke");
  assert.match(
    shared.split("  workflow_dispatch:")[0],
    /STAGING_GUEST_SIGNING_KEY:\s+required: false/,
  );
  const [browser, unsigned] = shared.split("  e2e:\n")[1].split("  other-e2e:");
  assert.ok(browser.includes("environment: staging-smoke"));
  assert.ok(
    browser.includes(
      "github.workflow_ref == 'MCPJam/inspector/.github/workflows/deploy-staging.yml@refs/heads/main' && github.event_name == 'push' && inputs.run_e2e",
    ),
  );
  assert.ok(
    browser.includes("SIGNER: ${{ secrets.STAGING_GUEST_SIGNING_KEY }}"),
  );
  assert.doesNotMatch(unsigned, /environment:/);
});

test("the staging upload verifies the main push setup proof for its own build", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "guest-build-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = "mcpjam-inspector/server/utils/staging-guest.ts";
  mkdirSync(join(cwd, "mcpjam-inspector/server/utils"), { recursive: true });
  copyFileSync(new URL("../../" + file, import.meta.url), join(cwd, file));
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const GITHUB_SHA = "a".repeat(40);
  const GITHUB_ENV = join(cwd, "env");
  function run(name, step, env) {
    const workflow = readFileSync(
      new URL("../workflows/" + name + ".yml", import.meta.url),
      "utf8",
    );
    const script = workflow
      .split(step)[1]
      .split("<<'NODE'\n")[1]
      .split("\n          NODE")[0];
    execFileSync(process.execPath, ["--input-type=module"], {
      cwd,
      env: { GITHUB_SHA, ...env },
      input: script,
      stdio: ["pipe", "ignore", "pipe"],
    });
  }
  run("deploy-staging", "Bind smoke verification", {
    VERIFIER: publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64"),
  });
  assert.throws(
    () =>
      run("post-deploy-smoke", "Sign one staging guest", {
        GITHUB_ENV,
        SIGNER: "",
      }),
    /Missing staging signing input/,
  );
  assert.throws(() => readFileSync(GITHUB_ENV), { code: "ENOENT" });
  run("post-deploy-smoke", "Sign one staging guest", {
    GITHUB_ENV,
    GITHUB_RUN_ID: "11",
    GITHUB_RUN_ATTEMPT: "2",
    SIGNER: privateKey
      .export({ type: "pkcs8", format: "der" })
      .toString("base64"),
  });
  const proof = readFileSync(GITHUB_ENV, "utf8").trim().split("=")[1];
  const { verifiedStagingAttempt } = await import(
    pathToFileURL(join(cwd, file))
  );
  process.env.VITE_ENVIRONMENT = "staging";
  process.env.MCPJAM_INSPECTOR_PUBLIC_URL = "https://staging.mcpjam.com";
  assert.equal(verifiedStagingAttempt(proof), "11:2");
  assert.equal(verifiedStagingAttempt(proof.replace("11:", "12:")), undefined);
});
