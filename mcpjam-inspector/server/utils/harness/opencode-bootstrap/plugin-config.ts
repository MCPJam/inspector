import type { HarnessV1Bootstrap } from "@ai-sdk/harness";
import { replaceInRegion } from "../bridge-source-patch.js";
import pluginLock from "./config-dependencies/package-lock.json" with { type: "json" };
import pluginManifest from "./config-dependencies/package.json" with { type: "json" };

const dependencyDir = "mcpjam-plugin-config";

// OpenCode uses npm Arborist inside the vendor process to install this plugin
// when its config is empty. The first approval can exhaust a 2 GiB guest.
// Publish a complete install only into an absent or still-empty config folder.
const seedConfig = `import { constants } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function seedConfig(configRoot = process.env.XDG_CONFIG_HOME || join(homedir(), '.config')) {
  const target = join(configRoot, 'opencode');
  await mkdir(configRoot, { recursive: true });
  try {
    if (!(await lstat(target)).isDirectory() || (await readdir(target)).length > 0) return;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const stage = await mkdtemp(join(configRoot, '.opencode-seed-'));
  try {
    const source = fileURLToPath(new URL('./${dependencyDir}/', import.meta.url));
    await cp(source, stage, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
    try {
      await rename(stage, target);
    } catch (error) {
      // A concurrent setup or a member populated the target first.
      if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error;
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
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
        'if (env.MCPJAM_OPENCODE_API_APPROVAL === "1") await (await import("./mcpjam-seed-config.mjs")).seedConfig();\n\t\t' + bridgeAnchor),
    };
  });
  files.push(
    { path: `${dir}/mcpjam-seed-config.mjs`, content: seedConfig },
    { path: `${dir}/${dependencyDir}/package.json`, content: JSON.stringify(pluginManifest) },
    { path: `${dir}/${dependencyDir}/package-lock.json`, content: JSON.stringify(pluginLock) },
  );
  return {
    ...recipe, files,
    commands: [...recipe.commands, { command: `npm ci --prefix ${dependencyDir} --ignore-scripts --no-audit --no-fund` }],
  };
}
