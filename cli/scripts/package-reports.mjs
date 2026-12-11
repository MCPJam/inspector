import { build } from "esbuild";
import { zipSync } from "fflate";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import "../../mcp/scripts/build-report-app.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const source = join(root, "mcp/reports-plugin");
const { outputFiles } = await build({ absWorkingDir: root, entryPoints: ["cli/src/reports-stdio.ts"],
  outfile: "reports.mjs", format: "esm", bundle: true, write: false, minify: true, platform: "node",
  target: "node22",
  banner: { js: 'import { createRequire as createBundleRequire } from "node:module"; const require = createBundleRequire(import.meta.url);' } });
const skillPaths = ["skills/report-setup/SKILL.md", "skills/evaluate-server/SKILL.md"];
const skills = Object.fromEntries(await Promise.all(skillPaths.map(async path => [path, await readFile(join(source, path))])));
const files = { ...skills, "plugin.json": await readFile(join(source, "plugin.json")), "mcp.json": await readFile(join(source, "mcp.local.json")),
  "reports.mjs": outputFiles[0].contents, "report-app.html": await readFile(join(root, "cli/dist/report-app.html")) };
const bytes = zipSync(files, { mtime: new Date(1980, 0, 2) });
if (bytes.length > 25 * 1024 ** 2 || Object.values(files).reduce((n, file) => n + file.length, 0) > 100 * 1024 ** 2 || Object.keys(files).length > 1000)
  throw new Error("Reports plugin exceeds the supported package limits.");
const destination = join(root, "cli/dist");
await mkdir(destination, { recursive: true });
await writeFile(join(destination, "mcpjam-reports-local.zip"), bytes);
const remote = zipSync({ ...skills, "plugin.json": files["plugin.json"], "mcp.json": await readFile(join(source, "mcp.remote.json")) }, { mtime: new Date(1980, 0, 2) });
await writeFile(join(destination, "mcpjam-reports-remote.zip"), remote);
process.stdout.write(`Built hosted and local Reports plugins (${bytes.length} bytes).\n`);
