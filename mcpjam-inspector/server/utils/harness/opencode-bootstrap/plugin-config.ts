import type { HarnessV1Bootstrap } from "@ai-sdk/harness";
import { replaceInRegion } from "../bridge-source-patch.js";
import pluginLock from "./config-dependencies/package-lock.json" with { type: "json" };
import pluginManifest from "./config-dependencies/package.json" with { type: "json" };

export const OPEN_CODE_PLUGIN_DEPENDENCY_DIR = "mcpjam-plugin-config";

// OpenCode uses npm Arborist inside the vendor process to install this plugin
// when its config is empty. The first approval can exhaust a 2 GiB guest.
// An existing configuration keeps its files and must have compatible dependencies.
export const OPEN_CODE_PLUGIN_CONFIG_SOURCE = `import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, cp, lstat, mkdir, mkdtemp, readFile, readlink, rename, rm, symlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const plugin = '@opencode-ai/plugin';
const version = '${pluginManifest.dependencies["@opencode-ai/plugin"]}';
const kit = '.mcpjam-api-plugin-' + version;
const entries = ['package.json', 'package-lock.json', 'node_modules'];
const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));
async function missing(path) {
  try { await lstat(path); return false; }
  catch (error) { if (error.code === 'ENOENT') return true; throw error; }
}
function conflict() {
  throw new Error('OpenCode approvals require @opencode-ai/plugin@' + version + ' in the existing OpenCode configuration. Install and lock that dependency before starting a new chat.');
}
async function verifyManaged(dir) {
  try {
    const manifest = await readJson(join(dir, entries[0]));
    const lock = await readJson(join(dir, entries[1]));
    const installed = await readJson(join(dir, 'node_modules', plugin, 'package.json'));
    const names = (pkg) => ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
      .flatMap((key) => Object.keys(pkg[key] || {}));
    const locked = new Set(names(lock.packages['']));
    if (installed.version === version && lock.packages['node_modules/' + plugin]?.version === version &&
      [plugin, ...names(manifest)].every((name) => locked.has(name))) return;
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError) && !(error instanceof TypeError)) throw error;
  }
  conflict();
}
async function seedDirectory(dir, cacheRoot, source, preserveExisting) {
  const prepared = join(cacheRoot, createHash('sha256').update(dir).digest('hex'));
  const linkRoot = relative(dir, prepared);
  const entryPaths = entries.map((name) => join(dir, name));
  for (const [index, path] of entryPaths.entries()) {
    if (await missing(path)) continue;
    const info = await lstat(path);
    if (!info.isSymbolicLink() || await readlink(path) !== join(linkRoot, entries[index])) {
      if (preserveExisting) return;
      return verifyManaged(dir);
    }
  }
  // The private copy lets a later member install update its own dependencies.
  // Each published symlink is exclusive. An interrupted first start can finish
  // the remaining links, and a concurrent custom manifest always wins.
  await mkdir(cacheRoot, { recursive: true, mode: 0o700 });
  if (!(await lstat(cacheRoot)).isDirectory()) conflict();
  if (await missing(prepared)) {
    const stage = await mkdtemp(join(cacheRoot, 'stage-'));
    try {
      await cp(source, stage, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
      try { await rename(stage, prepared); }
      catch (error) { if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error; }
    } finally { await rm(stage, { recursive: true, force: true }); }
  }
  if (!(await lstat(prepared)).isDirectory()) conflict();
  await verifyManaged(prepared);
  for (const [index, path] of entryPaths.entries()) {
    const link = join(linkRoot, entries[index]);
    try { await symlink(link, path); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (!(await lstat(path)).isSymbolicLink() || await readlink(path) !== link) {
        if (preserveExisting) return;
        conflict();
      }
    }
  }
  await verifyManaged(dir);
}
export async function seedConfig(configRoot = process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), workdir, localSource, { preserveExisting = false } = {}) {
  const globalDir = join(configRoot, 'opencode');
  if (localSource) {
    // Packs published before the local kit was introduced remain usable during rollout.
    if (await missing(localSource)) return;
    await verifyManaged(localSource);
    if (await missing(globalDir)) {
      await mkdir(configRoot, { recursive: true, mode: 0o700 });
      const stage = await mkdtemp(join(configRoot, 'stage-'));
      try {
        await cp(localSource, stage, { recursive: true, mode: constants.COPYFILE_FICLONE });
        await verifyManaged(stage);
        try { await rename(stage, globalDir); }
        catch (error) {
          if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST' && error.code !== 'EPERM') throw error;
          await verifyManaged(globalDir);
        }
      } finally { await rm(stage, { recursive: true, force: true }); }
    } else await verifyManaged(globalDir);
    return;
  }
  await mkdir(globalDir, { recursive: true });
  const source = fileURLToPath(new URL('./${OPEN_CODE_PLUGIN_DEPENDENCY_DIR}/', import.meta.url));
  const dirs = new Set([globalDir]);
  if (workdir && !['1', 'true'].includes(process.env.OPENCODE_DISABLE_PROJECT_CONFIG?.toLowerCase())) {
    for (let dir = workdir; ; dir = dirname(dir)) {
      const projectConfig = join(dir, '.opencode');
      if (!await missing(projectConfig)) dirs.add(projectConfig);
      if (dirname(dir) === dir || !await missing(join(dir, '.git'))) break;
    }
  }
  const homeConfig = join(homedir(), '.opencode');
  if (!await missing(homeConfig)) dirs.add(homeConfig);
  if (process.env.OPENCODE_CONFIG_DIR && !await missing(process.env.OPENCODE_CONFIG_DIR)) dirs.add(process.env.OPENCODE_CONFIG_DIR);
  for (const dir of dirs) {
    if ((await lstat(dir)).isSymbolicLink()) {
      if (!preserveExisting) await verifyManaged(dir);
      continue;
    }
    try { await access(dir, constants.W_OK); }
    catch (error) { if (error.code === 'EACCES' || error.code === 'EROFS') continue; throw error; }
    await seedDirectory(dir, join(configRoot, kit), source, preserveExisting);
  }
}
`;

export function withOpenCodePluginConfig(recipe: HarnessV1Bootstrap): HarnessV1Bootstrap {
  const dir = recipe.bootstrapDir;
  const bridgePath = `${dir}/bridge.mjs`;
  if (!recipe.files.some((file) => file.path === bridgePath))
    throw new Error("The pinned OpenCode bridge is missing. Requalify the runtime.");
  const bridgeAnchor = "const server = await createOpencodeServer({";
  const files = recipe.files.map((file) => {
    if (file.path !== bridgePath) return file;
    return {
      ...file,
      content: replaceInRegion(file.content, "src/bridge/index.ts", bridgeAnchor,
        'const { seedConfig } = await import("./mcpjam-seed-config.mjs");\n\t\t' +
        'if (env.MCPJAM_OPENCODE_API_APPROVAL === "1") await seedConfig(undefined, workdir);\n\t\t' +
        'else await seedConfig(undefined, workdir, undefined, { preserveExisting: true });\n\t\t' +
        bridgeAnchor),
    };
  });
  files.push(
    { path: `${dir}/mcpjam-seed-config.mjs`, content: OPEN_CODE_PLUGIN_CONFIG_SOURCE },
    { path: `${dir}/${OPEN_CODE_PLUGIN_DEPENDENCY_DIR}/package.json`, content: JSON.stringify(pluginManifest) },
    { path: `${dir}/${OPEN_CODE_PLUGIN_DEPENDENCY_DIR}/package-lock.json`, content: JSON.stringify(pluginLock) },
  );
  return {
    ...recipe, files,
    commands: [...recipe.commands, { command: `npm ci --prefix ${OPEN_CODE_PLUGIN_DEPENDENCY_DIR} --ignore-scripts --no-audit --no-fund` }],
  };
}
