# linear-results

Audit of `https://mcp.linear.app/mcp` run 2026-08-25 with `@mcpjam/cli` 4.0.0 built from source.

| File | What it is |
|---|---|
| `AUDIT.md` | The report. Start here. |
| `commands.log` | Every command run, verbatim, with exit code and output sizes |
| `ENVIRONMENT.txt` | Repo commit, node/npm/CLI versions, fix-presence check |
| `run.sh` | The runner used to produce `raw/` and `logs/` |
| `extract_json.py` | Workaround for SDK warnings polluting `--format json` stdout |
| `raw/` | Full unmodified stdout of every command |
| `logs/` | Full unmodified stderr of every command |

## Reproducing

```bash
cd /Users/prathmesh/inspector/cli
npx tsx src/index.ts oauth login --url https://mcp.linear.app/mcp \
  --auth-mode interactive --verify-tools \
  --credentials-out ~/bench-creds/linear.json
source /Users/prathmesh/inspector/linear-results/run.sh
```

Then any `run <name> npx tsx src/index.ts <command>` from `commands.log`.

## Run index

| # | Command | Exit | Meaning |
|---|---|---|---|
| 01 | `server info` (unauth) | 1 | 401 as expected |
| 02 | `oauth login --auth-mode headless` | 1 | discovery OK, stops at consent screen |
| 03 | `conformance run` (unauth) | 1 | score 3 — see AUDIT §8 |
| 04 | `readiness check claude` (unauth) | 3 | incomplete (correct) |
| 05 | `readiness check openai` (unauth) | 3 | incomplete (correct) |
| 06 | `compat` (unauth) | 1 | hard error, no output |
| 07 | `oauth login --auth-mode interactive --verify-tools` | 0 | 53 tools verified |
| 08 | `server info` (auth) | 0 | protocol 2026-07-28, streamable-http |
| 09 | `tools list` (auth) | 0 | 53 tools, all titled + annotated |
| 10 | `conformance run` (auth) | 1 | **score 74** |
| 11 | `readiness check claude` (auth) | 3 | 0 violations |
| 12 | `readiness check openai --submission-mode mcp-only` (auth) | 3 | 0 violations |
| 13 | `compat` (auth) | 0 | **16/16 works** |
| 14 | `tasks capabilities` | 0 | `wire: none` |
| 15 | `apps conformance` | 1 | no UI resources |
| 16 | `protocol conformance --protocol-version 2026-07-28` | 3 | incomplete, 5 could not run |
| 17 | `protocol conformance --protocol-version 2025-06-18` | 0 | passed |
| 18 | `conformance run --reporter junit-xml` | 1 | emitted JSON, not XML (bug) |
| 19 | `conformance run --reporter json-summary` | 1 | same output as 18 |
| 20 | `curl /.well-known/oauth-authorization-server` | 0 | advertised-capability evidence |
| 21 | `oauth login --registration dcr --auth-mode headless` | 1 | `POST /register → 201`, stops at consent |
| 22 | `oauth login --registration dcr --auth-mode interactive --verify-tools` | 0 | **DCR proven end to end**, 53 tools |
