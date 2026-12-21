import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const READ_TIMEOUT_MS = 30_000;

function runNpm(args, timeout = 5 * 60_000) {
  return spawnSync("npm", args, {
    encoding: "utf8",
    timeout,
    killSignal: "SIGKILL",
  });
}

/**
 * Changesets publishes concurrently, so a package can reach npm, and become
 * `latest`, before the workspace dependency it needs, and installing it fails
 * until that lands. Publish `name` on its own first and return only once the
 * registry serves it.
 */
export function publishFirst(
  name,
  version,
  run = runNpm,
  sleep = (ms) =>
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
  {
    attempts = 91,
    intervalMs = 10_000,
    now = () => performance.now(),
    canPublish = false,
  } = {}
) {
  const visible = (timeout) => {
    const result = run(
      ["view", `${name}@${version}`, "version", "--json", "--prefer-online"],
      timeout
    );
    if (!result.error && !result.signal && result.status !== null) {
      const response = JSON.parse(result.stdout);
      if (result.status === 0 && response === version) return true;
      if (result.status === 1 && response?.error?.code === "E404") return false;
    }
    throw new Error(
      `Could not verify ${name} registry state; refusing dependent publication`
    );
  };
  if (visible(READ_TIMEOUT_MS)) return "already-published";
  if (!canPublish)
    throw new Error(
      `Cannot rule out earlier publication of ${name}@${version}; refusing to republish. ` +
      "Check prior publish steps and exact registry visibility. If all writes were skipped, " +
      "use a fresh release preflight. Otherwise have a registry maintainer reconcile the write before recovery."
    );
  const result = run([
    "publish",
    "--workspace",
    name,
    "--access",
    "public",
    "--fetch-retries=0",
  ]);
  if (result.error || result.signal || result.status !== 0)
    throw new Error(
      `${name} publication failed; dependent publication must stop`
    );
  // Charge reads against the 15-minute wait, reserving one bounded final read.
  const lastPoll = now() + (attempts - 1) * intervalMs;
  const deadline = lastPoll + READ_TIMEOUT_MS;
  for (let i = 0; i < attempts; i++) {
    const started = now();
    const remaining = Math.floor(deadline - started);
    if (remaining <= 0) break;
    if (visible(Math.min(READ_TIMEOUT_MS, remaining)) && now() <= deadline)
      return "published";
    if (started >= lastPoll || i === attempts - 1) break;
    const wait = Math.min(intervalMs, lastPoll - now());
    if (wait > 0) sleep(wait);
  }
  throw new Error(
    `Published ${name}@${version} but the registry does not serve it yet; dependent publication must stop`
  );
}

/**
 * Each dependency, in order, before `changeset publish` publishes the
 * packages that need it: the SDK needs the evaluators, the CLI and the
 * Inspector need the SDK, and the CLI needs the eval engine. A failure stops
 * before the next one.
 */
export const DEPENDENCIES_FIRST = Object.freeze([
  { name: "@mcpjam/evaluators", dir: "evaluators" },
  { name: "@mcpjam/sdk", dir: "sdk" },
  { name: "@mcpjam/eval-engine", dir: "eval-engine" },
]);

export function publishDependenciesFirst(readVersion, publish = publishFirst) {
  return DEPENDENCIES_FIRST.map(({ name, dir }) => [name, publish(name, readVersion(dir))]);
}

export function permitsWrite(name, version, env) {
  const proof = JSON.parse(env.FIRST_PUBLICATIONS || "{}");
  return (
    Number.isSafeInteger(proof.run) &&
    proof.run > 0 &&
    Number.isSafeInteger(proof.attempt) &&
    proof.attempt > 0 &&
    String(proof.run) === env.GITHUB_RUN_ID &&
    String(proof.attempt) === env.GITHUB_RUN_ATTEMPT &&
    Array.isArray(proof.permitted) &&
    proof.permitted.includes(`${name}@${version}`)
  );
}

export function runPhase(phase, readVersion, env, run = runNpm) {
  if (phase !== "--verify-only" && phase !== "--publish-eligible")
    throw new Error("Expected dependency verification or publication phase");
  return publishDependenciesFirst(readVersion, (name, version) => {
    const permitted = permitsWrite(name, version, env);
    // A second read of a verified dependency could fail inside the writer,
    // making an untouched package look like an uncertain write on retry.
    if (phase === "--verify-only" && permitted) return "eligible";
    if (phase === "--publish-eligible" && !permitted) return "read-only";
    return publishFirst(name, version, run, undefined, { canPublish: permitted });
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const readVersion = (dir) =>
    JSON.parse(readFileSync(new URL(`../../${dir}/package.json`, import.meta.url), "utf8")).version;
  for (const [name, outcome] of runPhase(process.argv[2], readVersion, process.env)) {
    console.log(`${name}: ${outcome}`);
  }
}
