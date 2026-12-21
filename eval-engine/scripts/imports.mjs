/**
 * What the engine bundle loads from `node_modules`, against what this
 * package declares: the build fails on any difference, so the package
 * installs exactly what the engine needs and nothing of the Inspector app.
 */
import { builtinModules } from "node:module";
import { init, parse } from "es-module-lexer";

/** Loaded only where something else provides it, never installed by this package. */
export const PROVIDED = Object.freeze({
  // Only inside the desktop app, whose Electron runtime resolves it.
  electron: "the desktop app",
  // The headless browser's fallback, installed with `playwright`.
  "playwright-core": "playwright",
});

/** Declared, though the bundle doesn't import it: the harness patch does. */
export const PATCHED = Object.freeze(["@ai-sdk/harness-acp"]);

const BUILTIN = new Set(builtinModules);

/** The packages `source` imports, statically or with a literal `import()`. */
export async function packageImports(source) {
  await init;
  const [imports] = parse(source);
  const names = new Set();
  for (const { n: specifier } of imports) {
    if (!specifier || /^(\.|\/|node:|data:|file:)/.test(specifier)) continue;
    const parts = specifier.split("/");
    const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
    if (!BUILTIN.has(name)) names.add(name);
  }
  return [...names].sort();
}

/**
 * The peers the declared packages require (not optional ones): npm installs
 * them only when it is told to, and a strict installer doesn't, so this
 * package declares them. `readManifest(name)` is that package's manifest.
 */
export function requiredPeers(manifest, readManifest) {
  const declared = { ...manifest.dependencies, ...manifest.optionalDependencies };
  const peers = new Map();
  for (const name of Object.keys(declared)) {
    const { peerDependencies = {}, peerDependenciesMeta = {} } = readManifest(name);
    for (const peer of Object.keys(peerDependencies)) {
      if (peerDependenciesMeta[peer]?.optional) continue;
      peers.set(peer, [...(peers.get(peer) ?? []), name]);
    }
  }
  return peers;
}

/**
 * The difference between what the engine needs (the bundle's imports and
 * their packages' required peers) and the manifest, as problems a person can
 * fix. `inspector` is the Inspector's manifest: a version here is the one the
 * app itself declares, where it declares one.
 */
export function manifestProblems(imported, manifest, inspector, peers = new Map()) {
  const declared = { ...manifest.dependencies, ...manifest.optionalDependencies };
  const app = { ...inspector.dependencies, ...inspector.optionalDependencies };
  const problems = [];
  const add = (name) => `add "${name}": "${app[name] ?? "<the version the Inspector installs>"}"`;
  for (const name of imported) {
    if (name in PROVIDED || name in declared) continue;
    problems.push(`The engine imports ${name}, which eval-engine/package.json doesn't declare: ${add(name)}.`);
  }
  for (const [peer, of] of peers) {
    if (peer in declared || imported.includes(peer)) continue;
    problems.push(`${of.join(", ")} need${of.length === 1 ? "s" : ""} ${peer} as a peer, which eval-engine/package.json doesn't declare: ${add(peer)}.`);
  }
  for (const [name, range] of Object.entries(declared)) {
    if (!imported.includes(name) && !peers.has(name) && !PATCHED.includes(name))
      problems.push(`eval-engine/package.json declares ${name}, which the engine no longer needs: remove it.`);
    else if (name in app ? app[name] !== range : imported.includes(name))
      problems.push(
        `eval-engine/package.json declares ${name} ${range}, and the Inspector installs ${app[name] ?? "none"}: use the Inspector's.`
      );
  }
  return problems;
}
