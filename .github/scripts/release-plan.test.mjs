// release.yml's preflight plan: what one run ships, including the desktop-only
// completion of an Inspector release whose desktop build failed after npm.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  githubReleaseExists,
  latestPythonFinal,
  needsInspectorArtifacts,
  planRelease,
  pythonDeferredHold,
} from "./release-plan.mjs";
import { pypiFiles, unpublishedVersions } from "./unpublished-versions.mjs";

const inspector = (newVersion = "3.15.0") => ({ name: "@mcpjam/inspector", newVersion });

test("an Inspector release publishes and builds the desktop apps", () => {
  const plan = planRelease({
    unpublished: [inspector(), { name: "@mcpjam/sdk", newVersion: "9.0.0" }],
    inspectorVersion: "3.15.0",
    inspectorReleaseExists: false,
  });
  assert.equal(plan.scope, "full");
  assert.equal(plan.publish_any, "true");
  assert.equal(plan.publish_inspector, "true");
  assert.equal(plan.build_inspector_artifacts, "true");
  assert.equal(plan.desktop_only, "false");
  assert.equal(plan.release_tag, "v3.15.0");
});

test("a packages-only release builds no desktop apps and makes no GitHub release", () => {
  const plan = planRelease({
    unpublished: [{ name: "@mcpjam/cli", newVersion: "4.0.1" }],
    inspectorVersion: "3.14.0",
    inspectorReleaseExists: true,
  });
  assert.equal(plan.scope, "packages-only");
  assert.equal(plan.build_inspector_artifacts, "false");
  assert.equal(plan.release_tag, "");
});

test("the eval engine's first release, after the Inspector's version is out, is packages-only", () => {
  const plan = planRelease({
    unpublished: [{ name: "@mcpjam/eval-engine", newVersion: "3.33.0" }],
    inspectorVersion: "3.33.0",
    inspectorReleaseExists: true,
  });
  assert.equal(plan.scope, "packages-only");
  assert.equal(plan.publish_any, "true");
  assert.equal(plan.publish_eval_engine, "true");
  assert.equal(plan.publish_inspector, "false");
  assert.equal(plan.build_inspector_artifacts, "false");
});

test("completes an Inspector release whose desktop build failed after npm: desktop-only", () => {
  const plan = planRelease({ unpublished: [], inspectorVersion: "3.15.0", inspectorReleaseExists: false });
  assert.equal(plan.scope, "desktop-only");
  assert.equal(plan.desktop_only, "true");
  assert.equal(plan.publish_any, "false");
  assert.equal(plan.publish_inspector, "false");
  assert.equal(plan.build_inspector_artifacts, "true");
  assert.equal(plan.inspector_version, "3.15.0");
  assert.equal(plan.release_tag, "v3.15.0");
  // A retry that ticked deploy_webapp does not fail; the deploy itself
  // needs a publish, which a desktop-only run never makes.
  assert.doesNotThrow(() =>
    planRelease({ unpublished: [], inspectorVersion: "3.15.0", inspectorReleaseExists: false, deployWebapp: true }),
  );
});

test("refuses when everything is already released", () => {
  assert.throws(
    () => planRelease({ unpublished: [], inspectorVersion: "3.14.0", inspectorReleaseExists: true }),
    /Nothing to release/,
  );
});

test("refuses a webapp deploy with no Inspector release", () => {
  assert.throws(
    () =>
      planRelease({
        unpublished: [{ name: "@mcpjam/sdk", newVersion: "9.0.0" }],
        inspectorVersion: "3.14.0",
        inspectorReleaseExists: true,
        deployWebapp: true,
      }),
    /requires an inspector release/,
  );
});

test("tells the evidence run whether conformance is needed, and answers no when nothing would ship", () => {
  const base = { inspectorVersion: "3.15.0", inspectorReleaseExists: true };
  assert.equal(needsInspectorArtifacts({ ...base, unpublished: [inspector()] }), true);
  assert.equal(needsInspectorArtifacts({ ...base, unpublished: [{ name: "@mcpjam/sdk", newVersion: "9.0.0" }] }), false);
  assert.equal(needsInspectorArtifacts({ ...base, unpublished: [], inspectorReleaseExists: false }), true);
  // Where planRelease refuses, this is an ordinary push to main.
  assert.throws(() => planRelease({ ...base, unpublished: [] }), /Nothing to release/);
  assert.equal(needsInspectorArtifacts({ ...base, unpublished: [] }), false);
});

test("tells a missing GitHub release from an error it cannot read", () => {
  const ok = () => ({ status: 0, stdout: "v3.14.0\n", stderr: "" });
  const missing = () => ({ status: 1, stdout: "", stderr: "release not found\n" });
  const broken = () => ({ status: 1, stdout: "", stderr: "HTTP 502\n" });
  assert.equal(githubReleaseExists("v3.14.0", ok), true);
  assert.equal(githubReleaseExists("v3.15.0", missing), false);
  // Fails closed: an unreadable answer never reads as "missing", which would
  // start a desktop-only release for a version that already has one.
  assert.throws(() => githubReleaseExists("v3.15.0", broken), /Could not tell/);
});

test("a Python-only release publishes to PyPI and runs no npm job", () => {
  const plan = planRelease({
    unpublished: [{ name: "@mcpjam/python", newVersion: "1.0.0-beta.1" }],
    inspectorVersion: "3.14.0",
    inspectorReleaseExists: true,
  });
  assert.equal(plan.scope, "python-only");
  assert.equal(plan.publish_python, "true");
  assert.equal(plan.publish_any, "false");
  assert.equal(plan.build_inspector_artifacts, "false");
});

test("a retry after a PyPI failure publishes only the Python files that didn't land", () => {
  // npm got 3.15.0 and the GitHub release exists; PyPI took the sdist and one wheel.
  const readJson = (path) =>
    ({
      "package.json": { workspaces: ["mcpjam-inspector"] },
      "mcpjam-inspector/package.json": { name: "@mcpjam/inspector", version: "3.15.0" },
      "python/package.json": { name: "@mcpjam/python", version: "1.0.0-beta.1", private: true },
    })[path];
  const npm = () => ({ status: 0, stdout: JSON.stringify("3.15.0") });
  const landed = pypiFiles("1.0.0b1").filter((name) => name.endsWith(".tar.gz") || name.includes("win_amd64"));
  const pypiFetch = () => ({ status: 200, body: JSON.stringify({ urls: landed.map((filename) => ({ filename })) }) });
  const plan = planRelease({
    unpublished: unpublishedVersions(readJson, npm, { python: true, pypiFetch }),
    inspectorVersion: "3.15.0",
    inspectorReleaseExists: true,
  });
  assert.equal(plan.scope, "python-only");
  assert.equal(plan.publish_python, "true");
  assert.equal(plan.publish_any, "false");
});

test("a Python version rides along with an npm release", () => {
  const plan = planRelease({
    unpublished: [inspector(), { name: "@mcpjam/python", newVersion: "1.0.0-beta.2" }],
    inspectorVersion: "3.15.0",
    inspectorReleaseExists: false,
  });
  assert.equal(plan.publish_python, "true");
  assert.equal(plan.publish_inspector, "true");
  assert.equal(plan.scope, "inspector-only");
});

test("holds a Python minor, major or GA while parity items are deferred", () => {
  const deferred = ["Host (deferred PS-1)"];
  for (const [version, latestFinal] of [["1.0.0", null], ["1.1.0", "1.0.3"], ["2.0.0", "1.4.0"]]) {
    const result = pythonDeferredHold({ version, latestFinal, deferred, ignoreDeferred: false });
    assert.equal(result.hold, true, version);
    assert.match(result.summary, /`Host \(deferred PS-1\)`/);
  }
});

test("never holds a pre-release, a patch, or a release with nothing deferred; an override is recorded", () => {
  const deferred = ["Host (deferred PS-1)"];
  assert.equal(pythonDeferredHold({ version: "1.0.0-beta.2", latestFinal: null, deferred, ignoreDeferred: false }).hold, false);
  assert.equal(pythonDeferredHold({ version: "1.0.4", latestFinal: "1.0.3", deferred, ignoreDeferred: false }).hold, false);
  assert.equal(pythonDeferredHold({ version: "1.1.0", latestFinal: "1.0.3", deferred: [], ignoreDeferred: false }).hold, false);
  const override = pythonDeferredHold({ version: "1.1.0", latestFinal: "1.0.3", deferred, ignoreDeferred: true });
  assert.equal(override.hold, false);
  assert.match(override.summary, /python_ignore_deferred/);
});

test("reads PyPI's newest final release and fails closed on errors", async () => {
  const answer = (status, body) => async () => ({ status, ok: status === 200, json: async () => body });
  const releases = { "1.0.0b1": [], "1.0.0": [], "1.2.0": [], "1.10.1": [], "2.0.0rc1": [] };
  assert.equal(await latestPythonFinal(answer(200, { releases })), "1.10.1");
  assert.equal(await latestPythonFinal(answer(404, {})), null);
  await assert.rejects(latestPythonFinal(answer(503, {})), /HTTP 503/);
});
