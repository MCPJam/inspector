import { test } from "node:test";
import assert from "node:assert/strict";
import { engineUpdate, nodeSecurityBump } from "./python-release-bots.mjs";

test("a changed engine gets a Python patch changeset, unless one is pending", () => {
  assert.equal(engineUpdate({ sdkNow: "11.0.0", sdkAtPythonVersion: "11.0.0", pendingPythonChangeset: false }), null);
  assert.equal(engineUpdate({ sdkNow: "11.1.0", sdkAtPythonVersion: "11.0.0", pendingPythonChangeset: true }), null);
  const change = engineUpdate({ sdkNow: "11.1.0", sdkAtPythonVersion: "11.0.0", pendingPythonChangeset: false });
  assert.equal(change.file, ".changeset/python-engine-11.1.0.md");
  assert.match(change.text, /^---\n"@mcpjam\/python": patch\n---\n/);
  assert.match(change.text, /@mcpjam\/sdk 11\.1\.0 engine \(was 11\.0\.0\)/);
});

const index = [
  { version: "v25.1.0", security: true },
  { version: "v24.23.1", security: false },
  { version: "v24.23.0", security: true },
  { version: "v24.22.3", security: false },
  { version: "v24.22.2", security: true },
];

test("bumps to the newest release on the pinned line when a newer one is a security release", () => {
  const bump = nodeSecurityBump(index, "24.22.3");
  assert.equal(bump.version, "24.23.1");
  assert.match(bump.changeset.text, /Bundles Node 24\.23\.1, a security release on the Node 24 line \(was 24\.22\.3\)/);
});

test("ignores non-security releases, older ones and other lines", () => {
  assert.equal(nodeSecurityBump(index, "24.23.0"), null);
  assert.equal(nodeSecurityBump(index.filter((r) => r.version !== "v24.23.0"), "24.22.3"), null);
  assert.equal(nodeSecurityBump(index, "25.1.0"), null);
});
