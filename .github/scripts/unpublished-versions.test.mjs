import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pypiFiles, unpublishedVersions, WHEEL_PLATFORMS } from "./unpublished-versions.mjs";

const published = (version) => ({ status: 0, stdout: JSON.stringify(version) });
const missing = {
  status: 1,
  stdout: JSON.stringify({ error: { code: "E404" } }),
};
/** PyPI's JSON for a release that has `filenames`. */
const release = (filenames) => ({
  status: 200,
  body: JSON.stringify({ urls: filenames.map((filename) => ({ filename })) }),
});
const tree = (packages) => (path) => {
  if (path === "package.json")
    return { workspaces: Object.keys(packages) };
  return packages[path.replace(/\/package\.json$/, "")];
};

test("lists public packages whose version the registry does not have", () => {
  const readJson = tree({
    sdk: { name: "@mcpjam/sdk", version: "8.16.1" },
    cli: { name: "@mcpjam/cli", version: "5.11.3" },
  });
  const run = ([, spec]) =>
    spec === "@mcpjam/sdk@8.16.1" ? missing : published("5.11.3");
  assert.deepEqual(unpublishedVersions(readJson, run), [
    { name: "@mcpjam/sdk", newVersion: "8.16.1" },
  ]);
});

test("never asks the registry about private workspaces", () => {
  const readJson = tree({
    soundcheck: { name: "@mcpjam/soundcheck", version: "0.0.0", private: true },
  });
  const run = () => assert.fail("private package reached the registry");
  assert.deepEqual(unpublishedVersions(readJson, run), []);
});

test("fails closed on any registry error other than E404", () => {
  const readJson = tree({ sdk: { name: "@mcpjam/sdk", version: "8.16.1" } });
  for (const result of [
    { status: 1, stdout: JSON.stringify({ error: { code: "E500" } }) },
    { status: 1, stdout: "npm error network" },
    published("8.16.0"),
  ]) {
    assert.throws(() => unpublishedVersions(readJson, () => result));
  }
});

test("refuses glob workspaces instead of skipping them", () => {
  const readJson = () => ({ workspaces: ["packages/*"] });
  assert.throws(() => unpublishedVersions(readJson, () => missing), /glob/);
});

const withPython = (version) =>
  tree({
    sdk: { name: "@mcpjam/sdk", version: "8.16.1" },
    python: { name: "@mcpjam/python", version, private: true },
  });

test("lists the Python SDK when PyPI lacks its PEP 440 version, only when asked", () => {
  const urls = [];
  const pypiFetch = (url) => (urls.push(url), { status: 404, body: "" });
  const readJson = withPython("1.0.0-beta.1");
  const run = () => published("8.16.1");
  assert.deepEqual(unpublishedVersions(readJson, run, { python: true, pypiFetch }), [
    { name: "@mcpjam/python", newVersion: "1.0.0-beta.1" },
  ]);
  assert.deepEqual(urls, ["https://pypi.org/pypi/mcpjam/1.0.0b1/json"]);
  // Start release asks without `python`, so a Python version never blocks it.
  assert.deepEqual(unpublishedVersions(readJson, run), []);
});

test("never publishes Python version 0.0.0 and skips one PyPI already has", () => {
  const run = () => published("8.16.1");
  const ask = () => assert.fail("0.0.0 must not reach PyPI");
  assert.deepEqual(unpublishedVersions(withPython("0.0.0"), run, { python: true, pypiFetch: ask }), []);
  const complete = release(pypiFiles("1.0.0"));
  assert.deepEqual(unpublishedVersions(withPython("1.0.0"), run, { python: true, pypiFetch: () => complete }), []);
});

test("fails closed on any PyPI answer other than 200 or 404", () => {
  const run = () => published("8.16.1");
  for (const code of [0, 403, 500, 503]) {
    assert.throws(
      () => unpublishedVersions(withPython("1.0.0-rc.2"), run, { python: true, pypiFetch: () => ({ status: code, body: "" }) }),
      /PyPI state for mcpjam 1.0.0rc2/,
    );
  }
});

test("lists a Python version whose upload stopped part way, so a rerun uploads the rest", () => {
  const run = () => published("8.16.1");
  const [, ...rest] = pypiFiles("1.0.0b2");
  const partial = release(rest);
  assert.deepEqual(unpublishedVersions(withPython("1.0.0-beta.2"), run, { python: true, pypiFetch: () => partial }), [
    { name: "@mcpjam/python", newVersion: "1.0.0-beta.2" },
  ]);
});

test("fails closed when PyPI's 200 isn't a release's JSON", () => {
  const run = () => published("8.16.1");
  for (const body of ["<html>", "{}"]) {
    assert.throws(
      () => unpublishedVersions(withPython("1.0.0"), run, { python: true, pypiFetch: () => ({ status: 200, body }) }),
      /PyPI's answer for mcpjam 1\.0\.0/,
    );
  }
});

test("expects a wheel for every platform build_wheels.py builds", () => {
  const script = readFileSync(new URL("../../python/scripts/build_wheels.py", import.meta.url), "utf8");
  const block = /PLATFORMS = \{([^}]*)\}/.exec(script)?.[1] ?? "";
  const tags = [...block.matchAll(/"([a-z0-9_]+)":/g)].map((match) => match[1]);
  assert.deepEqual([...tags].sort(), [...WHEEL_PLATFORMS].sort());
});
