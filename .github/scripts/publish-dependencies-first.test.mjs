import { test } from "node:test";
import assert from "node:assert/strict";
import { DEPENDENCIES_FIRST, publishDependenciesFirst, publishFirst } from "./publish-dependencies-first.mjs";
const missing = {
  status: 1,
  stdout: JSON.stringify({ error: { code: "E404" } }),
};
const noSleep = () => {};
test("publishes dependency only after an explicit missing-version response", () => {
  const calls = [];
  assert.equal(
    publishFirst(
      "@mcpjam/evaluators",
      "0.1.0",
      (args) => {
        calls.push(args);
        if (calls.length === 1) return missing;
        if (args[0] === "publish") return { status: 0, stdout: "" };
        return { status: 0, stdout: '"0.1.0"' };
      },
      noSleep
    ),
    "published"
  );
  assert.deepEqual(calls[1], [
    "publish",
    "--workspace",
    "@mcpjam/evaluators",
    "--access",
    "public",
  ]);
});
test("waits for the registry to serve a just-published version", () => {
  const calls = [];
  const slept = [];
  assert.equal(
    publishFirst(
      "@mcpjam/evaluators",
      "0.1.0",
      (args) => {
        calls.push(args);
        if (args[0] === "publish") return { status: 0, stdout: "" };
        // The registry keeps 404ing for two reads after the publish returns.
        return calls.length < 5 ? missing : { status: 0, stdout: '"0.1.0"' };
      },
      (ms) => slept.push(ms),
      { attempts: 5, intervalMs: 7 }
    ),
    "published"
  );
  assert.equal(calls.length, 5);
  assert.deepEqual(slept, [7, 7]);
  assert.throws(
    () =>
      publishFirst("@mcpjam/evaluators",
        "0.1.0",
        (args) => (args[0] === "publish" ? { status: 0, stdout: "" } : missing),
        noSleep,
        { attempts: 3, intervalMs: 0 }
      ),
    /does not serve it yet/
  );
});
test("checks the last visibility interval without publishing twice", () => {
  let elapsed = 0;
  let publishes = 0;
  const run = ([command]) => {
    if (command === "publish") {
      publishes++;
      return { status: 0 };
    }
    return elapsed >= 900_000 ? { status: 0, stdout: '"12.5.0"' } : missing;
  };
  assert.equal(
    publishFirst("@mcpjam/sdk", "12.5.0", run, (ms) => { elapsed += ms; }),
    "published"
  );
  assert.equal(publishes, 1);
  assert.equal(elapsed, 900_000);
});

test("reruns skip a version already published", () => {
  let calls = 0;
  assert.equal(
    publishFirst("@mcpjam/evaluators", "0.1.0", () => {
      calls++;
      return { status: 0, stdout: '"0.1.0"' };
    }),
    "already-published"
  );
  assert.equal(calls, 1);
});
test("registry and publish errors stop the dependent release", () => {
  assert.throws(
    () =>
      publishFirst("@mcpjam/evaluators", "0.1.0", () => ({
        status: 1,
        stdout: JSON.stringify({ error: { code: "E503" } }),
      })),
    /registry state/
  );
  let calls = 0;
  assert.throws(
    () =>
      publishFirst("@mcpjam/evaluators",
        "0.1.0",
        () => (++calls === 1 ? missing : { status: 1, stdout: "" }),
        noSleep
      ),
    /publication failed/
  );
});

test("publishes the evaluators, then the SDK, before changeset publishes what needs them", () => {
  assert.deepEqual(
    DEPENDENCIES_FIRST.map(({ name }) => name),
    ["@mcpjam/evaluators", "@mcpjam/sdk"],
  );
  const order = [];
  const result = publishDependenciesFirst(
    (dir) => ({ evaluators: "0.4.0", sdk: "12.4.0" })[dir],
    (name, version) => {
      order.push(`${name}@${version}`);
      return name === "@mcpjam/sdk" ? "published" : "already-published";
    },
  );
  assert.deepEqual(order, ["@mcpjam/evaluators@0.4.0", "@mcpjam/sdk@12.4.0"]);
  assert.deepEqual(result, [
    ["@mcpjam/evaluators", "already-published"],
    ["@mcpjam/sdk", "published"],
  ]);
});

test("stops before the SDK when the evaluators fail to publish", () => {
  const order = [];
  assert.throws(
    () =>
      publishDependenciesFirst(
        () => "1.0.0",
        (name) => {
          order.push(name);
          throw new Error(`${name} publication failed; dependent publication must stop`);
        },
      ),
    /@mcpjam\/evaluators publication failed/,
  );
  assert.deepEqual(order, ["@mcpjam/evaluators"]);
});
