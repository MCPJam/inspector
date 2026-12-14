import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * The `mcpjam` project's total size on PyPI, for the release summary. It sums
 * the per-file `size` fields of the Index API's JSON (PEP 691); the JSON API's
 * `releases` key is deprecated. Every beta's files count until they're
 * deleted, and a PyPI project has a size limit.
 */
export function projectBytes(index) {
  if (!Array.isArray(index?.files)) throw new Error("PyPI's index answer has no file list");
  return index.files.reduce((total, file) => {
    if (!Number.isInteger(file?.size) || file.size < 0)
      throw new Error(`PyPI lists ${file?.filename ?? "a file"} without a size`);
    return total + file.size;
  }, 0);
}

export function storageLine(project, bytes, files) {
  const size = bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GiB` : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `PyPI storage for ${project}: ${size} in ${files} files.`;
}

async function main(project = "mcpjam") {
  const response = await fetch(`https://pypi.org/simple/${project}/`, {
    headers: { Accept: "application/vnd.pypi.simple.v1+json" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`PyPI's index answered HTTP ${response.status} for ${project}`);
  const index = await response.json();
  const line = storageLine(project, projectBytes(index), index.files.length);
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv[2]);
}
