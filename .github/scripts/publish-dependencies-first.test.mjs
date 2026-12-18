import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEPENDENCIES_FIRST,
  publishDependenciesFirst,
  publishFirst as publishDependency,
} from "./publish-dependencies-first.mjs";
import { firstPublication } from "./dependency-publish-evidence.mjs";

function publishFirst(name, version, run, sleep, options) {
  return publishDependency(name, version, run, sleep, {
    canPublish: true,
    ...options,
  });
}
const missing = {
  status: 1,
  stdout: JSON.stringify({ error: { code: "E404" } }),
};
const noSleep = () => {};

test("lost publish response followed by a fresh runner's stale 404 never writes twice", () => {
  let writes = 0;
  const npm = ([command]) => {
    if (command === "view") return missing;
    writes++;
    return { status: null, error: new Error("lost response") };
  };
  const release = (id, sha) => ({
    id,
    run_number: id,
    run_attempt: 1,
    head_sha: sha,
    status: "completed",
    head_branch: "main",
  });
  const history = {
    runId: 2,
    number: 2,
    attempt: 1,
    runs: [release(2, "bump"), release(1, "before")],
    versionAt: (sha) => (sha === "before" ? "12.4.0" : "12.5.0"),
    jobsFor: () => [
      { name: "publish-packages", run_attempt: 1, conclusion: "failure" },
    ],
  };
  const execute = (evidence) =>
    publishDependency("@mcpjam/sdk", "12.5.0", npm, noSleep, {
      canPublish: firstPublication(evidence, "sdk", "12.5.0"),
    });
  assert.throws(() => execute(history), /publication failed/);
  const retry = {
    ...history,
    runId: 3,
    number: 3,
    runs: [release(3, "later"), ...history.runs],
  };
  assert.throws(() => execute(retry), /refusing to republish/);
  assert.throws(
    () => execute({ ...history, attempt: 2 }),
    /refusing to republish/
  );
  assert.throws(
    () => execute({ ...retry, jobsFor: () => [] }),
    /refusing to republish/
  );
  assert.throws(
    () => execute({ ...retry, runs: [retry.runs[0], history.runs[1]] }),
    /refusing to republish/
  );
  assert.equal(writes, 1);
  assert.equal(
    firstPublication(
      {
        ...retry,
        jobsFor: () => [
          { name: "publish-packages", run_attempt: 1, conclusion: "skipped" },
        ],
      },
      "sdk",
      "12.5.0"
    ),
    true
  );
});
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
    "--fetch-retries=0",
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
test("49911534473: SDK becomes visible during the last wait; rerun skips publication", () => {
  let elapsed = 0;
  let publishes = 0;
  const run = ([command, spec, field], timeout) => {
    if (command === "publish") {
      publishes++;
      return { status: 0 };
    }
    assert.deepEqual(
      [command, spec, field],
      ["view", "@mcpjam/sdk@12.5.0", "version"]
    );
    assert.equal(timeout, 30_000);
    return elapsed >= 478_000 ? { status: 0, stdout: '"12.5.0"' } : missing;
  };
  const release = () =>
    publishFirst(
      "@mcpjam/sdk",
      "12.5.0",
      run,
      (ms) => {
        elapsed += ms;
      },
      { attempts: 49, now: () => elapsed }
    );
  assert.equal(release(), "published");
  assert.equal(release(), "already-published");
  assert.equal(publishes, 1);
  assert.equal(elapsed, 480_000);
});

test("the default budget includes an exact read after the final wait", () => {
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
    publishFirst(
      "@mcpjam/sdk",
      "12.5.0",
      run,
      (ms) => {
        elapsed += ms;
      },
      {
        now: () => elapsed,
      }
    ),
    "published"
  );
  assert.equal(publishes, 1);
  assert.equal(elapsed, 900_000);
});

test("slow reads consume the poll budget and the final read has a deadline", () => {
  let elapsed = 0;
  let publishes = 0;
  const reads = [];
  const run = ([command], timeout) => {
    if (command === "publish") {
      publishes++;
      return { status: 0 };
    }
    if (!publishes) return missing;
    reads.push(elapsed);
    assert.ok(timeout > 0 && timeout <= 30_000);
    elapsed += timeout;
    return missing;
  };
  assert.throws(
    () =>
      publishFirst(
        "@mcpjam/sdk",
        "12.5.0",
        run,
        (ms) => {
          elapsed += ms;
        },
        { now: () => elapsed }
      ),
    /does not serve/
  );
  assert.deepEqual(reads.slice(-2), [880_000, 910_000]);
  assert.equal(elapsed, 930_000);
  assert.equal(publishes, 1);
});

test("a stale read crossing the cutoff cannot consume the reserved lookup", () => {
  let elapsed = 0;
  let writes = 0;
  const reads = [];
  const run = ([command], timeout) => {
    if (command === "publish") {
      writes++;
      return { status: 0 };
    }
    if (!writes) return missing;
    reads.push([elapsed, timeout]);
    if (elapsed >= 900_000) return { status: 0, stdout: '"12.5.0"' };
    if (elapsed === 890_000) elapsed = 900_020;
    return missing;
  };
  const sleep = (ms) => {
    elapsed += ms;
  };
  assert.equal(
    publishFirst("@mcpjam/sdk", "12.5.0", run, sleep, { now: () => elapsed }),
    "published"
  );
  assert.deepEqual(reads.slice(-2), [
    [890_000, 30_000],
    [900_020, 29_980],
  ]);
  assert.equal(writes, 1);
});

test("ambiguous reads before or after publication stop immediately", () => {
  for (const response of [
    { status: 0, stdout: '"12.5.1"' },
    { status: 0, stdout: "invalid" },
    { status: 1, stdout: '{"error":{"code":"E503"}}' },
    { ...missing, status: null, signal: "SIGKILL" },
    { ...missing, error: new Error("timeout") },
  ]) {
    for (const afterPublish of [false, true]) {
      const commands = [];
      const run = ([command]) => {
        commands.push(command);
        if (command === "publish") return { status: 0 };
        return afterPublish && commands.length === 1 ? missing : response;
      };
      assert.throws(() => publishFirst("@mcpjam/sdk", "12.5.0", run, noSleep));
      assert.deepEqual(
        commands,
        afterPublish ? ["view", "publish", "view"] : ["view"]
      );
    }
  }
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
