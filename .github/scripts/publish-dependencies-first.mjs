import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/**
 * Changesets publishes concurrently, so a package can reach npm, and become
 * `latest`, before the workspace dependency it needs, and installing it fails
 * until that lands. Publish `name` on its own first and return only once the
 * registry serves it.
 */
export function publishFirst(
  name,
  version,
  run = (args) => spawnSync("npm", args, { encoding: "utf8" }),
  sleep = (ms) =>
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
  { attempts = 48, intervalMs = 10_000 } = {}
) {
  const lookup = () => run(["view", `${name}@${version}`, "version", "--json"]);
  const first = lookup();
  if (first.status === 0) {
    if (JSON.parse(first.stdout) !== version)
      throw new Error(`Unexpected ${name} registry version`);
    return "already-published";
  }
  let code;
  try {
    code = JSON.parse(first.stdout).error?.code;
  } catch {
    /* Fail closed below. */
  }
  if (code !== "E404")
    throw new Error(
      `Could not verify ${name} registry state; refusing dependent publication`
    );
  const result = run(["publish", "--workspace", name, "--access", "public"]);
  if (result.status !== 0)
    throw new Error(
      `${name} publication failed; dependent publication must stop`
    );
  // A just-published version is not readable the instant `npm publish`
  // returns. `changeset publish` runs its own `npm info` next, and a 404 there
  // makes it publish this same version again — which npm rejects (E403) and
  // fails the release after every other package has already shipped. Return
  // only once the registry serves the version we just wrote.
  //
  // The budget must outlast npm's CDN: once the package exists, its packument
  // is served with `cache-control: max-age=300`, so a stale copy without the
  // new version can persist for five minutes. A 60s wait failed release
  // 35189727013 (evaluators 0.3.0); 48 × 10s covers the TTL with margin.
  for (let i = 0; i < attempts; i++) {
    const check = lookup();
    if (check.status === 0 && JSON.parse(check.stdout) === version)
      return "published";
    sleep(intervalMs);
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
