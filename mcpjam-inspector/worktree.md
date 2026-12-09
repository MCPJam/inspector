# Working with Multiple Branches Simultaneously

When you're working on multiple features or bug fixes at the same time, you normally have to stash or commit, switch branches, and context-switch constantly. Git worktrees solve this — each worktree is a separate working directory with its own branch, so you can have multiple branches checked out and running at once.

This repo includes tooling to make this seamless: one command creates the worktree, installs dependencies, and starts a dev server on isolated ports.

## Getting started

Make sure you have the main checkout running first:

```bash
cd mcpjam-inspector
npm run dev                              # client :5173, server :6274
```

Then open a new terminal and spin up a worktree:

```bash
npm run worktree -- feature-auth 1       # client :5174, server :6275
```

That's it. You now have two independent inspector instances running on different branches.

## What `npm run worktree` does

When you run `npm run worktree -- <branch> <instance>`:

1. **Creates a git worktree** at `../wt-<instance>` relative to the repo root (or reuses it if it already exists)
2. **Installs dependencies** in both `sdk/` and `mcpjam-inspector/` — you only pay this cost once per worktree
3. **Starts `npm run dev`** with isolated ports so nothing collides with your main checkout or other worktrees

The instance number determines the port offset:

| Instance | Client (Vite) | Server (Hono) | Directory |
| -------- | ------------- | ------------- | --------- |
| default  | 5173          | 6274          | (main)    |
| 1        | 5174          | 6275          | `../wt-1` |
| 2        | 5175          | 6276          | `../wt-2` |
| 3        | 5176          | 6277          | `../wt-3` |

## Opening worktrees in Cursor

Each worktree is a full working directory, so you can open a separate Cursor (or VS Code) window for each one. This is where worktrees really shine — you get completely independent editor instances with their own git state, terminal, and running dev server.

```bash
# Terminal 1 — open the main checkout
cd ~/inspector/mcpjam-inspector
cursor .
npm run dev

# Terminal 2 — spin up a worktree and open it
npm run worktree -- feature-auth 1
# (in a separate terminal, while that's running)
cd ~/inspector/wt-1/mcpjam-inspector
cursor .

# Terminal 3 — another worktree
npm run worktree -- fix-billing 2
cd ~/inspector/wt-2/mcpjam-inspector
cursor .
```

Now you have three Cursor windows, each on a different branch, each with a running dev server you can hit in the browser:

- `localhost:5173` — main checkout
- `localhost:5174` — feature-auth
- `localhost:5175` — fix-billing

You can review a PR in one window while actively developing in another, without ever stashing or switching branches.

## Available scripts

| Command                            | When to use                                                      |
| ---------------------------------- | ---------------------------------------------------------------- |
| `npm run worktree -- <branch> <N>` | First time setup or returning to a worktree — handles everything |
| `npm run dev:worktree -- <N>`      | You're already `cd`'d into a worktree and just need to start dev |
| `npm run dev`                      | Main checkout, default ports, no changes from before             |

## Hosted mode

If you need to test hosted mode in a worktree, pass the port env vars:

```bash
CLIENT_PORT=5174 SERVER_PORT=6275 npm run dev:hosted
```

## Cleaning up

```bash
# See all active worktrees
git worktree list

# Remove a worktree you're done with
git worktree remove ../wt-1

# Prune stale worktree references (e.g. if you deleted the directory manually)
git worktree prune
```

## Environment files

The worktree script automatically copies `.env.development` from your main checkout into the new worktree on first creation. If you update `.env.development` later, you'll need to manually copy it to existing worktrees:

```bash
cp mcpjam-inspector/.env.development ../wt-1/mcpjam-inspector/.env.development
```

## Troubleshooting

**Port already in use** — You probably have a leftover dev server. Kill it with `lsof -ti :5174 | xargs kill` (replace with the conflicting port), or pick a different instance number.

**Branch already checked out** — Git doesn't allow the same branch in two worktrees. Either use a different branch name or remove the existing worktree first.

**Dependencies out of date** — If you pull new changes into a worktree, re-run `npm install --legacy-peer-deps` inside both `sdk/` and `mcpjam-inspector/`. The `worktree` script only installs on first creation.
