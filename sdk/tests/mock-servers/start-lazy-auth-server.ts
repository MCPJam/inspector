/**
 * Run the lazy-auth fixture as its own process, so the CLI can reach it:
 *
 *   npx tsx sdk/tests/mock-servers/start-lazy-auth-server.ts --port 4100 --auto-approve
 *
 * Prints the MCP URL, then serves until it is stopped (Ctrl+C).
 *
 * Flags:
 *   --mode <mode>                      a `LazyAuthMode` (default `http401`)
 *   --port <port>                      default 0 (an ephemeral port)
 *   --auto-approve                     `/authorize` redirects back with a code at once
 *   --insufficient-scope-status <401|403>  status for a token without the needed scope
 *   --no-refresh-tokens                issue access tokens only
 *   --no-refresh-rotation              a refresh returns the same refresh token
 *   --revoke-access-tokens-on-refresh  a refresh revokes the client's earlier access tokens
 *   --scope-on-every-request <scope>   refuse a token without it at connect too
 *   --audience-bound-tokens <enforced|unchecked>  JWT tokens; check (or ignore) their audience
 *   --tls-key <path> --tls-cert <path> serve HTTPS (PEM files). The OAuth suite
 *                                      needs https from 2025-06-18 on; trust a
 *                                      self-signed cert with NODE_EXTRA_CA_CERTS.
 */

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  LAZY_AUTH_MODES,
  startLazyAuthServer,
  type LazyAuthMode,
} from "./lazy-auth-server.js";

const { values } = parseArgs({
  options: {
    mode: { type: "string", default: "http401" },
    port: { type: "string", default: "0" },
    "auto-approve": { type: "boolean", default: false },
    "insufficient-scope-status": { type: "string", default: "403" },
    "no-refresh-tokens": { type: "boolean", default: false },
    "no-refresh-rotation": { type: "boolean", default: false },
    "revoke-access-tokens-on-refresh": { type: "boolean", default: false },
    "scope-on-every-request": { type: "string" },
    "audience-bound-tokens": { type: "string" },
    "tls-key": { type: "string" },
    "tls-cert": { type: "string" },
  },
});

const tlsKey = values["tls-key"];
const tlsCert = values["tls-cert"];
if (Boolean(tlsKey) !== Boolean(tlsCert)) {
  throw new Error("--tls-key and --tls-cert go together");
}

const mode = values.mode as LazyAuthMode;
if (!LAZY_AUTH_MODES.includes(mode)) {
  throw new Error(
    `Unknown --mode ${values.mode}. Use one of: ${LAZY_AUTH_MODES.join(", ")}`
  );
}
const status = Number(values["insufficient-scope-status"]);
if (status !== 401 && status !== 403) {
  throw new Error("--insufficient-scope-status must be 401 or 403");
}
const audienceBoundTokens = values["audience-bound-tokens"];
if (
  audienceBoundTokens !== undefined &&
  audienceBoundTokens !== "enforced" &&
  audienceBoundTokens !== "unchecked"
) {
  throw new Error("--audience-bound-tokens must be enforced or unchecked");
}

const server = await startLazyAuthServer({
  mode,
  port: Number(values.port),
  autoApprove: values["auto-approve"],
  insufficientScopeStatus: status,
  issueRefreshTokens: !values["no-refresh-tokens"],
  rotateRefreshTokens: !values["no-refresh-rotation"],
  revokeAccessTokensOnRefresh: values["revoke-access-tokens-on-refresh"],
  ...(values["scope-on-every-request"]
    ? { scopeOnEveryRequest: values["scope-on-every-request"] }
    : {}),
  ...(audienceBoundTokens === undefined ? {} : { audienceBoundTokens }),
  ...(tlsKey && tlsCert
    ? { tls: { key: readFileSync(tlsKey), cert: readFileSync(tlsCert) } }
    : {}),
});

console.log(server.url);

const stop = () => {
  void server.close().then(() => process.exit(0));
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
