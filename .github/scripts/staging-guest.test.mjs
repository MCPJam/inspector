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
import { parse } from "yaml";

test("only a direct staging push job can sign the browser setup", () => {
  const read = (name) =>
    readFileSync(
      new URL("../workflows/" + name + ".yml", import.meta.url),
      "utf8",
    );
  const staging = read("deploy-staging");
  const shared = read("post-deploy-smoke");
  const { jobs, permissions } = parse(staging);
  const browser = jobs["staging-browser"];
  assert.deepEqual(permissions, { contents: "read" });
  assert.equal(browser.name, "smoke / e2e");
  assert.equal(browser.needs, "smoke");
  assert.equal(browser.environment, "staging-smoke");
  assert.equal(
    browser.if,
    "github.repository == 'MCPJam/inspector' && github.ref == 'refs/heads/main' && github.event_name == 'push'",
  );
  assert.equal(jobs.smoke.with.run_e2e, "${{ github.event_name != 'push' }}");
  assert.equal(staging.match(/STAGING_GUEST_SIGNING_KEY/g)?.length, 1);
  const signer = browser.steps.find((step) => step.env?.SIGNER);
  assert.equal(signer.env.SIGNER, "${{ secrets.STAGING_GUEST_SIGNING_KEY }}");
  const smoke = browser.steps.find((step) => step.env?.PLAYWRIGHT_BASE_URL);
  assert.equal(smoke.env.PLAYWRIGHT_BASE_URL, "https://staging.mcpjam.com");
  assert.match(smoke.run, /test -n "\$STAGING_GUEST_PROOF"/);
  assert.doesNotMatch(shared, /staging-smoke|STAGING_GUEST_SIGNING_KEY/);
  assert.ok(parse(shared).jobs["other-e2e"].if.includes("inputs.run_e2e"));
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
      run("deploy-staging", "Sign one staging guest", {
        GITHUB_ENV,
        SIGNER: "",
      }),
    /Missing staging signing input/,
  );
  assert.throws(() => readFileSync(GITHUB_ENV), { code: "ENOENT" });
  run("deploy-staging", "Sign one staging guest", {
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
