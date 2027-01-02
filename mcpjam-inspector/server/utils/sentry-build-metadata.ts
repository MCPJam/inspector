import { readFileSync, readdirSync } from "node:fs";
import { posix, resolve, win32 } from "node:path";
import { pathToFileURL } from "node:url";
import { sentryInjectedDebugId } from "../../shared/strict-sentry.js";

/**
 * Exact spellings of fixed files under a verified root: the native path of
 * CommonJS frames, the module URL of ESM frames, and the forward-slash path
 * Sentry's Node parser derives from that URL. On Windows all three differ.
 */
export function sentryFrameAliases(
  root: string,
  files: readonly string[],
  windows = process.platform === "win32",
) {
  const path = windows ? win32 : posix;
  return Object.fromEntries(
    files.flatMap((file) => {
      const native = path.resolve(root, file);
      const aliases = [
        native,
        native.split(path.sep).join("/"),
        pathToFileURL(native, { windows }).href,
      ];
      return aliases.map((alias) => [alias, file]);
    }),
  );
}

/** `chunkFileNames: "[name]-[hash].cjs"` in `vite.main.config.ts`. */
const HASHED_CHUNK = /^[\w.-]+-[\w-]{8}\.cjs$/;

/**
 * The hashed chunks a code-split build put beside its entry. Their names change
 * with every build, so the source catalog cannot list them. `directory` must be
 * the app's own build output: every match becomes a name frames may carry.
 */
export function sentryBuildChunks(root: string, directory: string): string[] {
  try {
    return readdirSync(resolve(root, directory))
      .filter((name) => HASHED_CHUNK.test(name))
      .sort()
      .map((name) => `${directory}/${name}`);
  } catch {
    // No build output (a source checkout): only the fixed entry is known.
    return [];
  }
}

/**
 * The injected ID sits in the first statement or on the last line. Decoding
 * only the edges matters for the desktop server chunk, which is about 30 MB.
 */
function bundleEdges(path: string): string {
  const code = readFileSync(path);
  return [code.subarray(0, 4096), code.subarray(-1024)]
    .map((edge) => edge.toString("latin1"))
    .join("\n");
}

/** Files are package-owned bundle names supplied by each runtime. */
export function sentryBuildMetadata(
  root: string,
  files: readonly string[],
  windows?: boolean,
) {
  const frameDebugIds: Record<string, string> = {};
  const frameOutputNames: Record<string, string> = {};
  const frameAliases: Record<string, string> = sentryFrameAliases(
    root,
    files,
    windows,
  );
  for (const file of files) {
    const canonical = `app:///${file}`;
    frameOutputNames[file] = canonical;
    frameAliases[canonical] = file;
    try {
      const id = sentryInjectedDebugId(bundleEdges(resolve(root, file)));
      if (id) frameDebugIds[canonical] = id;
    } catch {
      // Source checkouts and builds without injected maps retain file/line diagnostics.
    }
  }
  return { frameAliases, frameOutputNames, frameDebugIds };
}
