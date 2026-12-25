import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const workflow = readFileSync(
  new URL("../workflows/docker-release.yml", import.meta.url),
  "utf8",
);
const step = workflow
  .split("      - name: Create the tags\n")[1]
  .split(/\n      - /)[0];
assert.ok(step.includes("STAGE: ${{ inputs.stage }}"));
const script = step.split("        run: |\n")[1].replace(/^          /gm, "");

function publish(t, responses, version = "3.34.0", stage = "publish") {
  const dir = mkdtempSync(join(tmpdir(), "docker-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "digests"));
  for (const [arch, hex] of [
    ["amd64", "a"],
    ["arm64", "b"],
  ]) {
    writeFileSync(join(dir, "digests", arch), "sha256:" + hex.repeat(64));
  }
  for (const [name, body] of Object.entries({
    docker: 'echo "$@" >> calls',
    sleep: "echo wait >> calls",
    npm: `echo lookup >> calls
read -r value < responses || exit 1
sed -i '1d' responses
[ "$value" != error ] || exit 1
echo "$value"`,
  })) {
    writeFileSync(join(dir, name), "#!/bin/bash\n" + body, { mode: 0o755 });
  }
  writeFileSync(join(dir, "responses"), responses.join("\n") + "\n");
  const result = spawnSync("bash", ["-e", "-c", script], {
    cwd: dir,
    timeout: 5000,
    encoding: "utf8",
    env: {
      PATH: dir + ":/usr/bin:/bin",
      RUNNER_TEMP: dir,
      GITHUB_STEP_SUMMARY: join(dir, "summary"),
      DOCKER_REPOSITORY: "image",
      VERSION: version,
      STAGE: stage,
    },
  });
  assert.ifError(result.error);
  const calls = readFileSync(join(dir, "calls"), "utf8");
  assert.match(calls, /--tag image:v\S+-amd64 /);
  assert.match(calls, /--tag image:v\S+-arm64 /);
  assert.ok(calls.includes("--tag image:v" + version + " "));
  return { calls, ...result };
}

test("npm propagation: promote the same multi-arch manifest after exact visibility", (t) => {
  const result = publish(t, ["3.33.0", "error", "3.34.0"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.calls, /lookup\nwait\nlookup\nwait\nlookup\n/);
  assert.match(
    result.calls,
    /--tag image:v3\.34\.0 --tag image:latest image@sha256:a{64} image@sha256:b{64}/,
  );
});

for (const [name, responses, version, stage] of [
  ["stale rerun", ["3.100.0", "3.34.0"]],
  ["superseded while waiting", ["3.9.0", "4.0.0", "3.34.0"]],
  ["prerelease even if npm matches", ["3.34.0-beta.1"], "3.34.0-beta.1"],
  ["manual dispatch", ["3.33.0", "3.34.0"], "3.34.0", ""],
]) {
  test(name + " publishes only version tags", (t) => {
    const result = publish(t, responses, version, stage);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.calls, /image:latest/);
    assert.match(result.stdout, /::notice::latest not moved/);
  });
}

test("an exact match needs no retry", (t) => {
  const result = publish(t, ["3.34.0"]);
  assert.equal(result.status, 0);
  assert.match(result.calls, /image:latest/);
  assert.doesNotMatch(result.calls, /wait/);
});

for (const response of ["3.33.0", "error", "invalid"]) {
  test("exhaustion is visible and never promotes: " + response, (t) => {
    const result = publish(t, Array(41).fill(response));
    assert.equal(result.status, 1);
    assert.equal(result.calls.match(/lookup/g)?.length, 41);
    assert.doesNotMatch(result.calls, /image:latest/);
    assert.match(result.stdout, /::error::latest not moved/);
  });
}
