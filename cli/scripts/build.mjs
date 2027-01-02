import { build } from "esbuild";
import { rm, writeFile, readFile, readdir } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const outdir = resolve(root, "cli/dist");
const inspector = resolve(root, "mcpjam-inspector");
const version = JSON.parse(
  await readFile(resolve(inspector, "package.json"), "utf8")
).version;

// Only the app's desktop, browser and native harness paths load these.
// Local suite files use emulated clients. The browser commands run in
// the separately launched Inspector process, which owns its own Playwright.
const native = ["electron", "playwright", "playwright-core", "sharp"];
await rm(outdir, { recursive: true, force: true });
const { metafile } = await build({
  absWorkingDir: root,
  // One build shares the SDK and providers. Node resolves #eval-engine
  // inside this package for both the CLI and tests that run from source.
  entryPoints: {
    index: "cli/src/index.ts",
    "eval-engine": "mcpjam-inspector/server/eval-engine.ts",
  },
  outdir,
  tsconfig: "cli/tsconfig.json",
  alias: { "@/shared": resolve(inspector, "shared") },
  define: { "process.env.MCPJAM_INSPECTOR_VERSION": JSON.stringify(version) },
  platform: "node",
  target: "node22",
  format: "esm",
  bundle: true,
  splitting: true,
  minify: true,
  keepNames: true,
  metafile: true,
  external: ["#eval-engine", ...native],
  // Bundled CommonJS packages use require for Node builtins.
  banner: {
    js: 'import { createRequire as createBundleRequire } from "node:module"; const require = createBundleRequire(import.meta.url);',
  },
});

for (const output of Object.values(metafile.outputs)) {
  for (const { external, path, kind } of output.imports) {
    if (!external || isBuiltin(path)) continue;
    if (
      kind === "dynamic-import" &&
      (path === "#eval-engine" || native.includes(path))
    )
      continue;
    // Optional ws accelerators. ws ships JavaScript fallbacks for both.
    if (
      kind === "require-call" &&
      ["bufferutil", "utf-8-validate"].includes(path)
    )
      continue;
    throw new Error(`Unexpected runtime dependency in @mcpjam/cli: ${path}`);
  }
}

// Include the license files of bundled packages alongside esbuild's inline notices.
const packages = new Set();
for (const input of Object.keys(metafile.inputs)) {
  const dir = input.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0];
  if (dir) packages.add(resolve(root, dir));
}
async function packageNotice(dir) {
  const { name, version, license, author } = JSON.parse(
    await readFile(resolve(dir, "package.json"), "utf8")
  );
  const files = (await readdir(dir)).filter((file) =>
    /^(licen[sc]e|copying|notice)(\.|$)/i.test(file)
  );
  const texts = await Promise.all(
    files.map((file) => readFile(resolve(dir, file), "utf8"))
  );
  return [`${name}@${version} (${license})`, author?.name ?? author, ...texts]
    .filter(Boolean)
    .join("\n");
}
const notices = await Promise.all([...packages].sort().map(packageNotice));
// The app also vendors the WebMCP polyfill outside node_modules.
notices.push(
  "WebMCP polyfill adapted from modelcontextprotocol/ext-apps\n" +
    (await readFile(
      resolve(inspector, "server/utils/webmcp-view/third-party/ext-apps-LICENSE"),
      "utf8"
    ))
);
await writeFile(
  resolve(outdir, "THIRD-PARTY-NOTICES.txt"),
  notices.join("\n\n")
);
