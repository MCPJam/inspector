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
  { attempts = 91, intervalMs = 10_000, now = () => performance.now() } = {}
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
  // A just-published version is not readable the instant `npm publish`
  // returns. `changeset publish` runs its own `npm info` next, and a 404 there
  // makes it publish this same version again — which npm rejects (E403) and
  // fails the release after every other package has already shipped. Return
  // only once the registry serves the version we just wrote.
  //
  // Charge reads against the 15-minute wait, reserving one bounded final read.
  const lastPoll = now() + (attempts - 1) * intervalMs;
  const deadline = lastPoll + READ_TIMEOUT_MS;
  for (let i = 0; i < attempts; i++) {
    const remaining = Math.floor(deadline - now());
    if (remaining <= 0) break;
    if (visible(Math.min(READ_TIMEOUT_MS, remaining)) && now() <= deadline)
      return "published";
    const wait = Math.min(intervalMs, lastPoll - now());
    if (wait <= 0 || i === attempts - 1) break;
    sleep(wait);
  }
  throw new Error(
    `Published ${name}@${version} but the registry does not serve it yet; dependent publication must stop`
  );
}

/**
 * Each dependency, in order, before `changeset publish` publishes the
 * packages that need it: the SDK needs the evaluators, and the CLI and the
 * Inspector need the SDK. A failure stops before the next one.
 */
export const DEPENDENCIES_FIRST = Object.freeze([
  { name: "@mcpjam/evaluators", dir: "evaluators" },
  { name: "@mcpjam/sdk", dir: "sdk" },
]);

export function publishDependenciesFirst(readVersion, publish = publishFirst) {
  return DEPENDENCIES_FIRST.map(({ name, dir }) => [name, publish(name, readVersion(dir))]);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const readVersion = (dir) =>
    JSON.parse(readFileSync(new URL(`../../${dir}/package.json`, import.meta.url), "utf8")).version;
  for (const [name, outcome] of publishDependenciesFirst(readVersion)) {
    console.log(`${name}: ${outcome}`);
  }
}
