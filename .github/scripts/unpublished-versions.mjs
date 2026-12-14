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
  { python = false, pypiFetch = curlFetch } = {}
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
    if (version !== "0.0.0" && !pypiHas(pep440(version), pypiFetch))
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

/**
 * The platform tags `python/scripts/build_wheels.py` builds a wheel for. A
 * test keeps this list in step with its `PLATFORMS`.
 */
export const WHEEL_PLATFORMS = [
  "manylinux_2_28_x86_64",
  "manylinux_2_28_aarch64",
  "macosx_13_0_x86_64",
  "macosx_13_0_arm64",
  "win_amd64",
  "win_arm64",
];

/** The files a complete `mcpjam` release has on PyPI: six wheels and the sdist. */
export function pypiFiles(version) {
  return [
    ...WHEEL_PLATFORMS.map((tag) => `mcpjam-${version}-py3-none-${tag}.whl`),
    `mcpjam-${version}.tar.gz`,
  ];
}

/**
 * Fails closed: only a 404, or a release missing some of its files, means
 * "not published". An upload that stopped part way leaves a release PyPI
 * answers 200 for; counting it unpublished lets the next run upload the rest
 * (publish-python uses `skip-existing`).
 */
function pypiHas(version, fetchRelease) {
  const { status, body } = fetchRelease(`https://pypi.org/pypi/mcpjam/${version}/json`);
  if (status === 404) return false;
  if (status !== 200)
    throw new Error(`Could not read PyPI state for mcpjam ${version} (HTTP ${status})`);
  let urls;
  try {
    urls = JSON.parse(body).urls;
  } catch (error) {
    throw new Error(`PyPI's answer for mcpjam ${version} isn't JSON: ${error.message}`);
  }
  if (!Array.isArray(urls))
    throw new Error(`PyPI's answer for mcpjam ${version} has no file list`);
  const present = new Set(urls.map((file) => file?.filename));
  return pypiFiles(version).every((name) => present.has(name));
}

/** The status and body of a GET, read with curl. A failed request reads as status 0. */
function curlFetch(url) {
  const result = spawnSync(
    "curl",
    ["-sS", "-w", "\n%{http_code}", "--max-time", "30", url],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }
  );
  const output = result.stdout ?? "";
  const cut = output.lastIndexOf("\n");
  return { status: Number(output.slice(cut + 1)) || 0, body: output.slice(0, cut) };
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
