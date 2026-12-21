/**
 * The package's build, after the Inspector builds the engine
 * (`npm run build:eval-engine -w @mcpjam/inspector`): check the bundle's
 * imports against this manifest, then copy the engine and the harness patch
 * into `dist`, and apply the patch to the harness packages this package
 * resolves, as its postinstall does for an install from npm.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { manifestProblems, packageImports, requiredPeers } from "./imports.mjs";

const here = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const inspector = (path) => here(`../mcpjam-inspector/${path}`);
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

const engine = inspector("dist/server/eval-engine.js");
if (!existsSync(engine))
  throw new Error("The Inspector hasn't built the engine: run `npm run build:eval-engine -w @mcpjam/inspector` first.");

const manifest = readJson(here("package.json"));
// Each dependency's manifest where Node looks for this package's imports:
// `node_modules` here, then in each folder up.
const readManifest = (name) => {
  for (let at = here("."); ; at = dirname(at)) {
    const candidate = join(at, "node_modules", name, "package.json");
    if (existsSync(candidate)) return readJson(candidate);
    if (dirname(at) === at) throw new Error(`${name} isn't installed for @mcpjam/eval-engine: run npm install.`);
  }
};
const problems = manifestProblems(
  await packageImports(readFileSync(engine, "utf8")),
  manifest,
  readJson(inspector("package.json")),
  requiredPeers(manifest, readManifest)
);
if (problems.length) {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}

rmSync(here("dist"), { recursive: true, force: true });
mkdirSync(here("dist"), { recursive: true });
cpSync(engine, here("dist/eval-engine.js"));
if (existsSync(`${engine}.map`)) cpSync(`${engine}.map`, here("dist/eval-engine.js.map"));
cpSync(inspector("scripts/patch-harness-approvals.mjs"), here("dist/patch-harness-approvals.mjs"));
if (existsSync(inspector("dist/licenses")))
  cpSync(inspector("dist/licenses"), here("dist/licenses"), { recursive: true });

const { installApprovalPatch } = await import(new URL("../dist/patch-harness-approvals.mjs", import.meta.url).href);
installApprovalPatch();
console.log("Built @mcpjam/eval-engine from the Inspector's engine.");
