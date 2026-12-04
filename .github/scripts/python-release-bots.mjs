import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { PYTHON, pythonReleasesActive } from "./python-release-checks.mjs";

/**
 * What the scheduled Python release workflows change (plan v0.4, step 19).
 * Each writes files for `local-harness-bot-pr.sh` to open as one bot PR, and
 * does nothing while `@mcpjam/python` is in changesets' `ignore` list.
 *
 * - engine-update: a patch changeset when `@mcpjam/sdk` moved since the
 *   commit that set the current Python version, so Python ships the engine.
 * - node-security: a new `python/.node-version` and a patch changeset when
 *   nodejs.org marks a newer release on the pinned line `security: true`.
 */

/** A patch changeset is due when the engine moved and none is pending. */
export function engineUpdate({ sdkNow, sdkAtPythonVersion, pendingPythonChangeset }) {
  if (sdkNow === sdkAtPythonVersion || pendingPythonChangeset) return null;
  return {
    file: `.changeset/python-engine-${sdkNow}.md`,
    text: `---\n"${PYTHON}": patch\n---\n\nShips the @mcpjam/sdk ${sdkNow} engine (was ${sdkAtPythonVersion}).\n`,
  };
}

const parse = (version) => version.replace(/^v/, "").split(".").map(Number);
const newer = (a, b) => {
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

/**
 * The newest release on the pinned line, when one newer than the pin is a
 * security release. `index` is nodejs.org's dist/index.json.
 */
export function nodeSecurityBump(index, pinned) {
  const line = parse(pinned)[0];
  const later = index.filter((release) => parse(release.version)[0] === line && newer(release.version, pinned));
  if (!later.some((release) => release.security)) return null;
  const latest = later.reduce((top, release) => (newer(release.version, top.version) ? release : top));
  const version = latest.version.replace(/^v/, "");
  return {
    version,
    changeset: {
      file: `.changeset/python-node-${version}.md`,
      text: `---\n"${PYTHON}": patch\n---\n\nBundles Node ${version}, a security release on the Node ${line} line (was ${pinned}).\n`,
    },
  };
}

function pendingPythonChangeset() {
  return readdirSync(".changeset")
    .filter((file) => file.endsWith(".md"))
    .some((file) => new RegExp(`["']${PYTHON}["']\\s*:`).test(readFileSync(`.changeset/${file}`, "utf8")));
}

/** `sdk/package.json`'s version at the commit that last changed Python's version. */
function sdkAtPythonVersion(git) {
  const current = JSON.parse(readFileSync("python/package.json", "utf8")).version;
  for (const sha of git("log", "--format=%H", "--", "python/package.json").split("\n").filter(Boolean)) {
    // The commit that created python/package.json has no parent version.
    const parentHasFile = spawnSync("git", ["cat-file", "-e", `${sha}^:python/package.json`]).status === 0;
    const parentVersion = parentHasFile ? JSON.parse(git("show", `${sha}^:python/package.json`)).version : null;
    if (parentVersion !== current) return JSON.parse(git("show", `${sha}:sdk/package.json`)).version;
  }
  throw new Error("No commit sets python/package.json's version.");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const command = process.argv[2];
  if (!pythonReleasesActive(JSON.parse(readFileSync(".changeset/config.json", "utf8")))) {
    console.log(`${PYTHON} is in changesets' ignore list; nothing to do until GA.`);
    process.exit(0);
  }
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
  if (command === "engine-update") {
    const change = engineUpdate({
      sdkNow: JSON.parse(readFileSync("sdk/package.json", "utf8")).version,
      sdkAtPythonVersion: sdkAtPythonVersion(git),
      pendingPythonChangeset: pendingPythonChangeset(),
    });
    if (change) writeFileSync(change.file, change.text);
    console.log(change ? `Wrote ${change.file}.` : "The current Python version already ships this engine.");
  } else if (command === "node-security") {
    const pinned = readFileSync("python/.node-version", "utf8").trim();
    const response = await fetch("https://nodejs.org/dist/index.json");
    if (!response.ok) throw new Error(`nodejs.org answered ${response.status}`);
    const bump = nodeSecurityBump(await response.json(), pinned);
    if (bump) {
      writeFileSync("python/.node-version", `${bump.version}\n`);
      writeFileSync(bump.changeset.file, bump.changeset.text);
    }
    console.log(bump ? `Bumped Node to ${bump.version}.` : `No security release after Node ${pinned}.`);
  } else {
    throw new Error("Usage: python-release-bots.mjs engine-update | node-security");
  }
}
