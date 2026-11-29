import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/**
 * The public workspace packages whose `package.json` version npm does not have
 * yet — which is what a release ships, and exactly what `changeset publish`
 * will publish.
 *
 * Release does not version anything itself. Start release
 * (prepare-release.yml) runs `changeset version` and pushes the result to
 * `main` before dispatching it, so by the time release.yml runs the versions
 * are already committed. Pending changesets say nothing about the release in flight; the
 * registry does.
 */
export function unpublishedVersions(
  readJson,
  run = (args) => spawnSync("npm", args, { encoding: "utf8" }),
  { python = false, pypiStatus = curlStatus } = {}
) {
  const releases = [];
  for (const dir of readJson("package.json").workspaces) {
    // Globs would need expanding, and silently skipping one would drop every
    // package under it from the release.
    if (/[*?[{]/.test(dir))
      throw new Error(`Workspace "${dir}" is a glob; list it explicitly`);
    const { name, version, private: isPrivate } = readJson(
      `${dir}/package.json`
    );
    if (isPrivate) continue;
    if (!registryHas(name, version, run))
      releases.push({ name, newVersion: version });
  }
  // The Python SDK publishes to PyPI as `mcpjam`, at the PEP 440 form of
  // `@mcpjam/python`'s version. `0.0.0` marks it not released yet. Start
  // release leaves it out (no `python`), so it never blocks a TS release.
  if (python) {
    const { version } = readJson("python/package.json");
    if (version !== "0.0.0" && !pypiHas(pep440(version), pypiStatus))
      releases.push({ name: PYTHON_PACKAGE, newVersion: version });
  }
  return releases;
}

export const PYTHON_PACKAGE = "@mcpjam/python";

/** `1.0.0-beta.1` becomes `1.0.0b1`, as `python/hatch_build.py` does. */
export function pep440(version) {
  const match = /^(\d+\.\d+\.\d+)(?:-(alpha|beta|rc)\.(\d+))?$/.exec(version);
  if (!match) throw new Error(`${PYTHON_PACKAGE} version ${version} has no PEP 440 form`);
  const [, base, pre, number] = match;
  return pre ? `${base}${{ alpha: "a", beta: "b", rc: "rc" }[pre]}${number}` : base;
}

/** Fails closed: only a 404 from PyPI means "not published". */
function pypiHas(version, status) {
  const code = status(`https://pypi.org/pypi/mcpjam/${version}/json`);
  if (code === 200) return true;
  if (code === 404) return false;
  throw new Error(`Could not read PyPI state for mcpjam ${version} (HTTP ${code})`);
}

function curlStatus(url) {
  const result = spawnSync(
    "curl",
    ["-sS", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", "30", url],
    { encoding: "utf8" }
  );
  return Number(result.stdout);
}

/** Fails closed: only an explicit E404 means "not published". */
function registryHas(name, version, run) {
  const result = run(["view", `${name}@${version}`, "version", "--json"]);
  if (result.status === 0) {
    if (JSON.parse(result.stdout) !== version)
      throw new Error(`Unexpected registry version for ${name}@${version}`);
    return true;
  }
  let code;
  try {
    code = JSON.parse(result.stdout).error?.code;
  } catch {
    /* Fail closed below. */
  }
  if (code !== "E404")
    throw new Error(`Could not read registry state for ${name}@${version}`);
  return false;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const root = new URL("../../", import.meta.url);
  const readJson = (path) =>
    JSON.parse(readFileSync(new URL(path, root), "utf8"));
  const python = process.argv.includes("--with-python");
  console.log(
    JSON.stringify(
      { releases: unpublishedVersions(readJson, undefined, { python }) },
      null,
      2
    )
  );
}
