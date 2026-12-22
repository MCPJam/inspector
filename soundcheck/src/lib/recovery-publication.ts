import { publisherFiles, reviewedPublishers } from "./reviewed-publishers";
import {
  matchesRun,
  workflows,
  type ReadGitHub,
  type Run
} from "./bot-actions";

const repo = workflows.release[0];

// Reruns execute the original checkout. A fix on main cannot protect them.
async function publisherVerified(read: ReadGitHub, sha: string) {
  if (!reviewedPublishers.length) return false;
  const blobs = await Promise.all(
    publisherFiles.map(async (file) => {
      const result = (await read(
        repo + "/contents/.github/" + file + "?ref=" + sha
      )) as { sha: string };
      return result.sha;
    })
  );
  return reviewedPublishers.some((pins) =>
    blobs.every((blob, i) => blob === pins[i])
  );
}

type NumberedRun = Run & { run_number: number };

// Only accept a new bulk package version immediately following a successful
// release. Missing runs, gaps or another attempt at this version need review.
async function previousRelease(read: ReadGitHub, run: Run) {
  const data = (await read(
    repo + "/actions/workflows/release.yml/runs?per_page=2"
  )) as {
    workflow_runs: NumberedRun[];
  };
  const [current, previous] = data.workflow_runs;
  if (
    !current ||
    current.id !== run.id ||
    current.head_sha !== run.head_sha ||
    current.run_attempt !== run.run_attempt ||
    !Number.isSafeInteger(current.run_number) ||
    !previous ||
    !matchesRun("release", previous) ||
    previous.run_number !== current.run_number - 1 ||
    previous.status !== "completed" ||
    previous.conclusion !== "success"
  )
    return null;
  const comparison = (await read(
    repo + "/compare/" + previous.head_sha + "..." + run.head_sha
  )) as { status: string };
  return comparison.status === "ahead" ? previous.head_sha : null;
}

async function packageAt(read: ReadGitHub, sha: string, dir: string) {
  const file = (await read(
    repo + "/contents/" + dir + "/package.json?ref=" + sha
  )) as { content: string };
  return JSON.parse(Buffer.from(file.content, "base64").toString()) as {
    name: string;
    version: string;
  };
}

const versionPattern = /^\d+\.\d+\.\d+$/;
async function registry(path: string) {
  return fetch("https://registry.npmjs.org/" + path, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(8000)
  });
}

export async function publicationClear(
  read: ReadGitHub,
  run: Run,
  kind: "backend" | "npm"
) {
  const sha = run.head_sha;
  if (!(await publisherVerified(read, sha))) return false;
  const previous = await previousRelease(read, run);
  if (!previous) return false;
  const states = await Promise.all(
    ["evaluators", "sdk", "cli", "inspector"].map(async (pkg) => {
      const dir = pkg === "inspector" ? "mcpjam-inspector" : pkg;
      const { name, version } = await packageAt(read, sha, dir);
      if (
        name !== "@mcpjam/" + pkg ||
        typeof version !== "string" ||
        !versionPattern.test(version)
      )
        return false;
      // npm view and changesets read the packument. A version endpoint alone
      // can be ahead of it, and a 404 alone may be a registry outage.
      const key = name.replaceAll("/", "%2f");
      const [exact, metadata] = await Promise.all([
        registry(key + "/" + version),
        registry(key)
      ]);
      if (!metadata.ok) return false;
      const pack = await metadata.json();
      if (
        pack?.name !== name ||
        !pack.versions ||
        Array.isArray(pack.versions) ||
        typeof pack.versions !== "object"
      )
        return false;
      const latestVersion = pack["dist-tags"]?.latest;
      if (
        typeof latestVersion !== "string" ||
        !versionPattern.test(latestVersion) ||
        pack.versions[latestVersion]?.version !== latestVersion
      )
        return false;
      const entry = pack.versions[version];
      if (exact.status === 404 && !entry) {
        if (pkg === "sdk" || pkg === "evaluators") return false;
        const baseline = await packageAt(read, previous, dir);
        if (baseline.name !== name || baseline.version !== latestVersion)
          return false;
        const parts = version.split(".").map(Number);
        const diff = latestVersion
          .split(".")
          .map((n, i) => parts[i] - Number(n))
          .find((n) => n !== 0);
        if (!diff || diff < 0) return false;
        if (pkg !== "inspector") return true;
        const refs = await read(repo + "/git/matching-refs/tags/v" + version);
        return Array.isArray(refs) && refs.length === 0;
      }
      if (
        pkg === "inspector" ||
        pkg === "cli" ||
        !exact.ok ||
        latestVersion !== version ||
        entry?.name !== name ||
        entry.version !== version
      )
        return false;
      const manifest = await exact.json();
      if (
        manifest?.name !== name ||
        manifest.version !== version ||
        !entry.dist?.integrity ||
        manifest.dist?.integrity !== entry.dist.integrity
      )
        return false;
      return (
        kind !== "npm" ||
        pkg !== "sdk" ||
        (entry.gitHead === sha && manifest.gitHead === sha)
      );
    })
  );
  return states.every(Boolean);
}
