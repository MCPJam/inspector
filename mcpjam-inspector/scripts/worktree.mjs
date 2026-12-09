#!/usr/bin/env node

/**
 * One-command worktree workflow: create (or reuse) a git worktree, install
 * deps if needed, and start dev on isolated ports.
 *
 * Usage:
 *   node scripts/worktree.mjs <branch> [instance]
 *   npm run worktree -- <branch> [instance]
 *
 * Examples:
 *   npm run worktree -- feature-auth 1     # create/reuse worktree, dev on :5174/:6275
 *   npm run worktree -- fix-bug 2          # dev on :5175/:6276
 *
 * The worktree is created at ../wt-<instance> relative to the repo root.
 * If the worktree already exists, it reuses it (and switches to <branch>).
 */

import { execSync, spawn } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

// ── Args ───────────────────────────────────────────────────────────────
const branch = process.argv[2];
const instance = Number(process.argv[3]);

if (!branch || !Number.isInteger(instance) || instance < 1) {
  console.error("Usage:  npm run worktree -- <branch> <instance>");
  console.error("");
  console.error("  branch    branch name to create or check out");
  console.error(
    "  instance  positive integer (1, 2, 3, …) — sets port offsets",
  );
  console.error("");
  console.error("Examples:");
  console.error("  npm run worktree -- feature-auth 1   # :5174 / :6275");
  console.error("  npm run worktree -- fix-bug 2        # :5175 / :6276");
  process.exit(1);
}

// ── Paths ──────────────────────────────────────────────────────────────
// Repo root is one level above mcpjam-inspector/
const repoRoot = resolve(__dirname, "../..");
const wtDir = resolve(repoRoot, `wt-${instance}`);
const inspectorDir = resolve(wtDir, "mcpjam-inspector");

const clientPort = 5173 + instance;
const serverPort = 6274 + instance;

function run(cmd, opts = {}) {
  console.log(`  $ ${cmd}`);
  return execSync(cmd, { stdio: "inherit", ...opts });
}

/**
 * Put this Node's bin dir first on PATH so `npm` resolves next to the running
 * Node (works when PATH omits Homebrew/nvm in GUIs). Avoid spawning an absolute
 * path to `npm`: some environments resolve `process.execPath` to a Cellar path
 * where the sibling `npm` symlink cannot be exec'd (spawn ENOENT) even though
 * `which npm` works.
 */
function envWithNpmBinFirst(base) {
  const binDir = dirname(process.execPath);
  const sep = process.platform === "win32" ? ";" : ":";
  const pathKey = process.platform === "win32" ? "Path" : "PATH";
  const prev = base[pathKey] ?? process.env[pathKey] ?? "";
  return { ...base, [pathKey]: `${binDir}${sep}${prev}` };
}

function npmBinName() {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

// ── Create or reuse worktree ───────────────────────────────────────────
if (!existsSync(wtDir)) {
  console.log(`\n🌲 Creating worktree wt-${instance} on branch "${branch}"…\n`);

  // Check if branch exists (local or remote)
  let branchExists = false;
  try {
    execSync(`git -C "${repoRoot}" rev-parse --verify "${branch}"`, {
      stdio: "ignore",
    });
    branchExists = true;
  } catch {
    // branch doesn't exist locally, check remote
    try {
      execSync(`git -C "${repoRoot}" rev-parse --verify "origin/${branch}"`, {
        stdio: "ignore",
      });
      branchExists = true;
    } catch {
      // truly new branch
    }
  }

  if (branchExists) {
    run(`git -C "${repoRoot}" worktree add "${wtDir}" "${branch}"`);
  } else {
    run(`git -C "${repoRoot}" worktree add "${wtDir}" -b "${branch}"`);
  }

  // Copy .env.development if it exists in the main checkout
  const mainInspectorDir = resolve(__dirname, "..");
  const envDev = resolve(mainInspectorDir, ".env.development");
  if (existsSync(envDev)) {
    console.log("\n📋 Copying .env.development…\n");
    copyFileSync(envDev, resolve(inspectorDir, ".env.development"));
  }

  // Install deps and build SDK in the new worktree
  console.log("\n📦 Installing dependencies…\n");
  run("npm install --legacy-peer-deps", { cwd: resolve(wtDir, "sdk") });
  run("npm install --legacy-peer-deps", { cwd: inspectorDir });

  console.log("\n🔨 Building SDK…\n");
  run("npm run build", { cwd: resolve(wtDir, "sdk") });

  console.log("\n🔨 Bundling runtime files…\n");
  run("npm run bundle:chatgpt", { cwd: inspectorDir });
  run("npm run bundle:mcp-apps", { cwd: inspectorDir });
  run("npm run bundle:sandbox-proxies", { cwd: inspectorDir });
} else {
  console.log(`\n🌲 Reusing existing worktree wt-${instance} at ${wtDir}\n`);
}

// ── Start dev ──────────────────────────────────────────────────────────
console.log(
  `\n🚀 Starting dev  →  client :${clientPort}  server :${serverPort}\n`,
);

const devEnv = envWithNpmBinFirst({
  ...process.env,
  CLIENT_PORT: String(clientPort),
  SERVER_PORT: String(serverPort),
  VITE_API_BASE_URL: `http://localhost:${serverPort}`,
  WEB_ALLOWED_ORIGINS: `http://localhost:${clientPort},http://127.0.0.1:${clientPort}`,
});

const child = spawn(npmBinName(), ["run", "dev"], {
  stdio: "inherit",
  cwd: inspectorDir,
  env: devEnv,
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => child.kill(sig));
}

child.on("error", (err) => {
  console.error(
    "\nFailed to start dev (npm spawn). Ensure Node/npm are installed and on PATH, or run from a full shell.\n",
    err,
  );
  process.exit(1);
});

child.on("exit", (code) => process.exit(code ?? 1));
