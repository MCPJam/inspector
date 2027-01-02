# Inspector shared code (`mcpjam-inspector/shared/`)

Code that both the client bundle (browser) and the server (Node) load: wire
types, zod schemas, and pure helpers for chat, evals, the browser pane,
harnesses and log scrubbing. Code only one side uses belongs in `../client/` or
`../server/`. Code other packages need belongs in `sdk/`.

## Imports

Allowed: other `shared/` modules (relative or `@/shared/*`), `@mcpjam/sdk` or
its subpaths by package name, and packages that run in both browser and Node.

- No relative import of `server/`, `client/` or `sdk/src/`. Enforced by
  `layers/no-cross-layer-imports` in `eslint.config.js`:
  `npm run lint -w @mcpjam/inspector`.
  Tests are exempt, and so is `vitest.config.ts`, which only Node loads.
- No Node built-ins, as `node:fs` or bare `fs`. Same lint rule. The bare names come
  from the running Node's `builtinModules`, so an npm package that shares one
  (`events`, `buffer`, `url`) fails too.
- No raw `@modelcontextprotocol/sdk`; use `@mcpjam/sdk`. Enforced by
  `layers/no-raw-mcp-sdk-imports`.
  Take MCP zod schemas from `@modelcontextprotocol/core`, not
  `@mcpjam/sdk/browser`: that entry pulls the model providers into the browser
  harness bundle, and `upload-route-ratchet.test.ts` fails on their upload URLs.

## Rules

- Only `server/services/service-credential.ts` reads `INSPECTOR_SERVICE_TOKEN`;
  this scan covers `shared/`. Enforced by `npm run check:service-credential-reads`.
- No new `as any`, `@ts-*` suppressions, `eslint-disable` or empty catches.
  Enforced by `npm run slop:check`.

## Verify

`shared/` compiles in both programs. `npm run typecheck:client -w @mcpjam/inspector`
fails on any error in it. `npm run typecheck:server -w @mcpjam/inspector` is a
ratchet over `server/` files: it fails only when a file's error count rises
above its baseline, so a change that swaps one server error for another
passes. From the repo root,
`node --max-old-space-size=8192 node_modules/typescript/bin/tsc --noEmit -p mcpjam-inspector/server/tsconfig.json`
shows the diagnostics (the default heap runs out, as the ratchet script notes).
Then `npm run lint -w @mcpjam/inspector`, `npm run slop:check`, and
`npm run test -w @mcpjam/inspector -- shared/<path>`.
