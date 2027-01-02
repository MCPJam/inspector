/**
 * The per-session loopback gateway that stands between a locally-running agent
 * and MCPJam's model proxy.
 *
 * ── Why a gateway, rather than giving the child the lease ────────────────
 * The agent framework warns that our provider "does not support request
 * transformations … falling back to less secure credential forwarding": the
 * model credential reaches the CLI as `ANTHROPIC_API_KEY` in its environment,
 * and the bridge persists its start config to disk. Whatever the child is
 * handed, it is handed in the clear and it is written down.
 *
 * So the child is never handed the lease. It gets a per-session CAPABILITY —
 * a random string that means nothing anywhere but this listener, for the length
 * of this session. The lease, and the instance key that signs for it, stay in
 * this process. Revoking the session revokes the capability instantly; the
 * lease is revoked separately, server-side.
 *
 * ── What this listener will and will not do ──────────────────────────────
 * It is not a proxy. It is a narrow adapter for one upstream, and everything
 * about it is an allowlist:
 *
 *   - binds 127.0.0.1 on a random port, never a routable address;
 *   - `Host` must be loopback, so a DNS-rebound page cannot reach it;
 *   - ANY `Origin` header is rejected — nothing in a browser should ever be
 *     talking to this, so the presence of the header is itself the signal;
 *   - only `POST /v1/messages*` and `count_tokens` are forwarded, and the
 *     resolved upstream URL is re-checked to still sit under the proxy's own
 *     path — a prefix test plus URL normalization would otherwise let
 *     `/v1/messages/../../…` walk out of it;
 *   - the upstream must be https, or loopback, because the lease travels on
 *     every forwarded request as a bearer token;
 *   - redirects are refused rather than followed, because the fetch spec
 *     strips `Authorization` across origins and not our two lease headers;
 *   - `HEAD /api/hello` answers 200 WITHOUT a capability, because the CLI
 *     probes it before its first request and a 401 there is noise that its
 *     "API reachable" heuristics may read;
 *   - the capability is compared in constant time;
 *   - bodies are size-capped and NEVER logged, in either direction;
 *   - the connecting socket's owning pid is checked against the supervised
 *     tree on every request, so another process on the machine that learned
 *     the capability still cannot use it. The pid itself is looked up once
 *     per connection (on macOS each lookup is an `lsof` process), because the
 *     process at the other end of an open socket does not change; whether
 *     that pid still belongs to the session is asked every time, since it
 *     stops belonging once the session's roots have exited.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { readdir, readFile, readlink } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { Socket } from "node:net";
import { logger } from "../../logger.js";
import { LOOPBACK_HOST_V4 } from "./bridge-endpoint.js";
import { leaseJti, signProxiedRequest } from "./instance-key.js";
import { countRequestTools, observeResponseUsage } from "./model-request-receipt.js";
import type { DispatchWire } from "../claude-dispatch.js";
import type { HarnessModelRequestReceipt } from "@/shared/harness-model-request";

/** Upstream request body ceiling. A model request is prompt-sized, not
 *  file-sized; anything past this is not a request we forward. */
const MAX_REQUEST_BYTES = 24 * 1024 * 1024;
/** How long an upstream request may take before the gateway gives up. Long,
 *  because a generation legitimately is. */
const UPSTREAM_TIMEOUT_MS = 10 * 60 * 1000;

/** Paths the gateway will forward, as exact matches or prefixes. */
const ALLOWED_PATHS: ReadonlyArray<{ method: string; prefix: string }> = [
  { method: "POST", prefix: "/v1/messages" },
  { method: "POST", prefix: "/v1/messages/count_tokens" },
  { method: "POST", prefix: "/chat/completions" },
  { method: "POST", prefix: "/responses" },
];

/**
 * The CLI's reachability probe. Answered without a capability on purpose: it is
 * sent before the first authenticated request, and a 401 is both noise in the
 * log and something the CLI's own "is the API reachable" heuristics may read.
 */
const HELLO_PROBE = { method: "HEAD", path: "/api/hello" };

type DispatchObserver = (body: Buffer, wire: DispatchWire) => void;

export interface LocalModelGatewayOptions {
  /** The signed lease. Held here and NOWHERE else in this process's data flow. */
  lease: string;
  /** Absolute upstream base, from the broker's `proxyBaseUrl`. */
  upstreamBaseUrl: string;
  /**
   * Instead of `lease` and `upstreamBaseUrl`: the caller sends each request
   * on a lease it holds itself (a headless run's project lease, `headless.ts`).
   * Given the provider path (`/v1/messages`, `/v1/responses`); this gateway
   * signs nothing and the lease never enters it.
   */
  upstreamFetch?: (path: string, init: RequestInit) => Promise<Response>;
  /**
   * Pids the gateway will serve. A connection whose owning process is not in
   * this set is refused even with a valid capability — the capability reaches
   * the child in its environment and is written to the bridge's start config,
   * so "knows the capability" is a weaker claim than we would like it to be.
   *
   * Returns `null` when the platform cannot answer, which is NOT a refusal:
   * the capability check still stands.
   */
  isSupervisedPid?: (pid: number) => boolean | Promise<boolean>;
  platform?: NodeJS.Platform;
  /** Test seam for the peer-pid lookup. */
  resolvePeerPid?: (
    socket: Socket,
    platform: NodeJS.Platform,
  ) => Promise<number | null>;
  fetchImpl?: typeof fetch;
}

export interface LocalModelGateway {
  /** `http://127.0.0.1:<port>` — the child's `ANTHROPIC_BASE_URL`. */
  baseUrl: string;
  port: number;
  /** The child's `ANTHROPIC_API_KEY`. Means nothing off this listener. */
  sessionCapability: string;
  /** Refuse every further request, without closing in-flight ones abruptly. */
  revoke: () => void;
  /**
   * Stop forwarding model traffic WITHOUT closing the listener.
   *
   * For a session parked on a human approval (`approval-park.ts`): the
   * vendor CLI baked this gateway's URL into its config when it started, so
   * the port has to outlive the pause — but nothing may be generated while
   * nobody is deciding anything, and the lease behind it is revoked for the
   * wait. Requests are answered 503 until `rebind` hands it a fresh lease.
   */
  hold: () => void;
  /**
   * Bind a FRESH lease (minted after re-checking authorization) and resume
   * forwarding. The session capability and the port are unchanged, because
   * the child already holds both; only the credential behind them rotates.
   * Throws for a lease no proof of possession can be bound to, and leaves
   * the gateway held in that case.
   */
  rebind: (lease: string) => void;
  /** Revoke and close the listener. */
  close: () => Promise<void>;
  firstGeneration?: () => HarnessModelRequestReceipt | undefined;
  /** Reports each model request body with the API it was written for. */
  observeClaude?: (observe: DispatchObserver) => void;
  resetFirstGeneration?: () => void;
  stats: () => {
    requests: number;
    rejected: number;
    forwarded: number;
    upstreamErrors: number;
  };
}

/**
 * The path a proof of possession is signed over: the one the broker verifies.
 *
 * The broker routes `/web/harness/model-proxy/<protocol>/<rest>` and checks the
 * signature against `<rest>` alone (the backend's `parseProxyPath` `subPath`),
 * so `/web/harness/model-proxy/anthropic/v1/messages` must be signed as
 * `/v1/messages`, and the OpenAI base's `/openai/v1/responses` as
 * `/v1/responses`. Signing the full upstream path failed every real request
 * with "Invalid proof of possession". A path without the broker prefix (the
 * conformance upstreams) is signed as it is.
 */
export function proofOfPossessionPath(upstreamPathname: string): string {
  const match = upstreamPathname.match(
    /\/web\/harness\/model-proxy\/[^/]+(\/.*)?$/,
  );
  return match === null ? upstreamPathname : match[1] || "/";
}

export async function startLocalModelGateway(
  options: LocalModelGatewayOptions,
): Promise<LocalModelGateway> {
  const sessionCapability = randomBytes(32).toString("base64url");
  const capabilityBytes = Buffer.from(sessionCapability, "utf8");
  const callerUpstream = options.upstreamFetch;
  const parsedJti = callerUpstream ? "caller" : leaseJti(options.lease);
  if (parsedJti === null) {
    throw new Error(
      "the harness model lease is not a token this gateway can bind a proof " +
        "of possession to",
    );
  }
  let jti: string = parsedJti;
  let lease: string = options.lease;
  let held = false;
  let firstGeneration: HarnessModelRequestReceipt | undefined;
  const upstream = new URL(callerUpstream ? "https://caller.invalid" : options.upstreamBaseUrl);
  // The lease is a bearer token on every forwarded request. Plaintext is only
  // ever acceptable when the bytes do not leave the machine, which is what the
  // conformance harness's mock upstream is.
  if (upstream.protocol !== "https:" && !isLoopbackHost(upstream.host)) {
    throw new Error(
      "the harness model proxy must be reached over https unless it is on " +
        "loopback; refusing to put the lease on the wire in the clear",
    );
  }
  /** The proxy's own path. Nothing this gateway forwards may resolve above it. */
  const upstreamBasePath = upstream.pathname.replace(/\/+$/, "");
  const platform = options.platform ?? process.platform;
  const doFetch = options.fetchImpl ?? fetch;
  const resolvePeer = options.resolvePeerPid ?? resolvePeerPid;
  // The peer's pid, looked up once per connection and shared by every request
  // it carries. A lookup the platform could not answer is not kept: the
  // connection's next request asks again.
  const peerPids = new WeakMap<Socket, Promise<number | null>>();
  const peerPid = (socket: Socket): Promise<number | null> => {
    const known = peerPids.get(socket);
    if (known !== undefined) return known;
    const lookup = resolvePeer(socket, platform);
    peerPids.set(socket, lookup);
    void lookup.then(
      (pid) => {
        if (pid === null) peerPids.delete(socket);
      },
      () => peerPids.delete(socket),
    );
    return lookup;
  };

  let revoked = false;
  let observeClaude: DispatchObserver | undefined;
  const stats = {
    requests: 0,
    rejected: 0,
    forwarded: 0,
    upstreamErrors: 0,
  };

  const refuse = (
    res: ServerResponse,
    status: number,
    // A short machine-readable reason. NEVER echoes anything from the request.
    reason: string,
  ): void => {
    stats.rejected += 1;
    res.writeHead(status, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        type: "error",
        error: { type: "authentication_error", message: reason },
      }),
    );
  };

  const server = createServer((req, res) => {
    void handleRequest(req, res).catch((error) => {
      // Never let a handler throw take the listener down mid-session: the
      // supervised tree would keep running with no gateway to talk to.
      logger.warn("[local-harness] gateway request failed", {
        message: error instanceof Error ? error.message : String(error),
      });
      if (!res.headersSent) refuse(res, 500, "gateway error");
      else res.end();
    });
  });

  async function handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    stats.requests += 1;
    const observer = observeClaude;

    // A DNS-rebound page resolves an attacker-controlled name to 127.0.0.1 and
    // then talks to whatever is listening. Requiring the Host header to BE
    // loopback is what stops that, because the rebound request carries the
    // attacker's hostname.
    if (!isLoopbackHost(req.headers.host)) {
      refuse(res, 403, "host not allowed");
      return;
    }
    // Nothing in a browser has any business here, so the presence of an Origin
    // header is itself the signal — there is no allowlist, because there is no
    // origin that should be allowed.
    if (req.headers.origin !== undefined) {
      refuse(res, 403, "origin not allowed");
      return;
    }

    const method = (req.method ?? "GET").toUpperCase();
    const path = req.url ?? "/";

    if (method === HELLO_PROBE.method && stripQuery(path) === HELLO_PROBE.path) {
      res.writeHead(200);
      res.end();
      return;
    }

    if (revoked) {
      refuse(res, 401, "session ended");
      return;
    }
    if (held) {
      // Parked on a human approval: the session is alive, its credential is
      // not. 503 rather than 401 — nothing is wrong with the caller's
      // capability, and nothing will be forwarded until a decision arrives.
      refuse(res, 503, "session paused awaiting approval");
      return;
    }
    if (!isAllowedPath(method, path)) {
      refuse(res, 404, "endpoint not allowed");
      return;
    }
    if (!capabilityMatches(req, capabilityBytes)) {
      refuse(res, 401, "capability rejected");
      return;
    }

    // The capability reaches the child as an environment variable and is
    // persisted in the bridge's start config, so "knows the capability" is a
    // weaker claim than we would like. Tying the connection to a process in the
    // supervised tree is what narrows it back down. A platform that cannot
    // answer leaves this check silent rather than refusing everything.
    if (options.isSupervisedPid !== undefined) {
      const pid = await peerPid(req.socket);
      if (pid !== null && !(await options.isSupervisedPid(pid))) {
        refuse(res, 403, "caller not part of this session");
        return;
      }
    }

    const body = await readBoundedBody(req);
    if (body === null) {
      refuse(res, 413, "request too large");
      return;
    }

    const target = new URL(`${upstreamBasePath}${path}`, upstream.origin);
    // `isAllowedPath` compares strings; `new URL` normalizes. Between the two,
    // a path that passed the allowlist can still resolve somewhere else on the
    // upstream origin — `/v1/messages/../../…` lands in the backend's own
    // route namespace, with the real lease attached and a proof of possession
    // signed over wherever it walked to. So the RESOLVED url is checked, and
    // that check is the guarantee; the segment rule in `isAllowedPath` is just
    // the readable half of it.
    if (
      target.origin !== upstream.origin ||
      !isUnderBasePath(target.pathname, upstreamBasePath)
    ) {
      refuse(res, 404, "endpoint not allowed");
      return;
    }
    const pop = callerUpstream ? "" : await signProxiedRequest({
      method,
      path: proofOfPossessionPath(stripQuery(target.pathname)),
      jti,
      nonce: randomBytes(16).toString("base64url"),
    });
    const endpoint = stripQuery(path);
    const anthropic = endpoint === "/v1/messages";
    const generation = anthropic || endpoint === "/responses" || endpoint === "/chat/completions";
    const receipt = !firstGeneration && generation
      ? (firstGeneration = countRequestTools(body))
      : undefined;

    const requestBody = body as unknown as BodyInit;
    let upstreamResponse: Response;
    try {
      const pending = callerUpstream ? callerUpstream(
        // An OpenAI child posts `/responses` under its `/v1` base.
        path.startsWith("/v1/") ? path : `/v1${path}`,
        {
          method,
          headers: {
            "content-type": "application/json",
            accept: String(req.headers.accept ?? "application/json"),
            ...(typeof req.headers["anthropic-version"] === "string"
              ? { "anthropic-version": req.headers["anthropic-version"] }
              : {}),
            ...(typeof req.headers["anthropic-beta"] === "string"
              ? { "anthropic-beta": req.headers["anthropic-beta"] }
              : {}),
          },
          body: requestBody,
          redirect: "error",
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        },
      ) : doFetch(target.toString(), {
        method,
        headers: {
          // Rebuilt, not forwarded: the child's headers are not ours to relay,
          // and the two that matter here are ours to set.
          "content-type": "application/json",
          accept: String(req.headers.accept ?? "application/json"),
          authorization: `Bearer ${lease}`,
          "x-mcpjam-harness-lease": lease,
          "x-mcpjam-pop": pop,
          ...(typeof req.headers["anthropic-version"] === "string"
            ? { "anthropic-version": req.headers["anthropic-version"] }
            : {}),
          ...(typeof req.headers["anthropic-beta"] === "string"
            ? { "anthropic-beta": req.headers["anthropic-beta"] }
            : {}),
        },
        body: requestBody,
        // A cross-origin redirect strips `Authorization` per the fetch spec and
        // strips neither `x-mcpjam-harness-lease` nor the proof of possession,
        // so following one would hand the lease to whoever the upstream named.
        // Our upstream has no reason to redirect; if it does, that is a 502.
        redirect: "error",
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      if (observer && observer === observeClaude && generation && method === "POST") {
        observer(body, anthropic ? "anthropic" : "openai");
      }
      upstreamResponse = await pending;
    } catch (error) {
      stats.upstreamErrors += 1;
      // The message, never the body or the headers.
      logger.warn("[local-harness] gateway upstream error", {
        message: error instanceof Error ? error.message : String(error),
      });
      refuse(res, 502, "upstream unavailable");
      return;
    }

    stats.forwarded += 1;
    const responseHeaders: Record<string, string> = {};
    upstreamResponse.headers.forEach((value, name) => {
      // Hop-by-hop and framing headers are ours to set, not the upstream's to
      // dictate — Node writes its own for the response we are streaming.
      if (
        name === "content-encoding" ||
        name === "content-length" ||
        name === "transfer-encoding" ||
        name === "connection"
      ) {
        return;
      }
      responseHeaders[name] = value;
    });
    res.writeHead(upstreamResponse.status, responseHeaders);
    if (upstreamResponse.body === null) {
      res.end();
      return;
    }
    // Streamed, so a generation reaches the CLI token by token rather than
    // being buffered here — and so nothing accumulates a transcript in memory.
    const reader = upstreamResponse.body.getReader();
    const usage = receipt && upstreamResponse.ok
      ? observeResponseUsage(receipt, anthropic, upstreamResponse.headers.get("content-type")?.includes("text/event-stream") === true)
      : undefined;
    // `close` on a ServerResponse fires when the socket goes, whether or not we
    // finished writing — `writableFinished` is what tells the two apart.
    let clientGone = false;
    const noteClose = (): void => {
      if (!res.writableFinished) clientGone = true;
    };
    res.on("close", noteClose);
    let completed = false;
    try {
      while (!clientGone) {
        const { done, value } = await reader.read();
        if (done) {
          usage?.finish();
          completed = true;
          break;
        }
        if (value === undefined || clientGone) continue;
        usage?.chunk(value);
        // A `false` from `write` means the socket's buffer is full. Waiting for
        // it to drain is what stops a fast generation from being pulled out of
        // the upstream at memory speed and held HERE while a slow CLI works
        // through the first chunk. Without it a long turn is buffered whole.
        if (!res.write(Buffer.from(value))) await drained(res);
      }
    } finally {
      res.off("close", noteClose);
      // An abandoned turn must stop costing tokens: with nothing to cancel the
      // reader, the upstream keeps generating — and keeps metering — against a
      // response nobody will ever read.
      if (!completed) await reader.cancel().catch(() => undefined);
      reader.releaseLock();
      res.end();
    }
  }

  const port = await new Promise<number>((resolvePromise, reject) => {
    server.once("error", reject);
    // Loopback, explicitly, and port 0 so the OS picks one nobody predicted.
    server.listen(0, LOOPBACK_HOST_V4, () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("the local model gateway did not bind a port"));
        return;
      }
      resolvePromise(address.port);
    });
  });

  return {
    baseUrl: `http://${LOOPBACK_HOST_V4}:${port}`,
    port,
    sessionCapability,
    revoke: () => {
      observeClaude = undefined;
      revoked = true;
    },
    hold: () => {
      observeClaude = undefined;
      held = true;
    },
    rebind: (nextLease: string) => {
      const nextJti = leaseJti(nextLease);
      if (nextJti === null) {
        throw new Error(
          "the renewed harness model lease is not a token this gateway can " +
            "bind a proof of possession to",
        );
      }
      observeClaude = undefined;
      lease = nextLease;
      jti = nextJti;
      held = false;
    },
    close: async () => {
      observeClaude = undefined;
      revoked = true;
      await closeServer(server);
    },
    stats: () => ({ ...stats }),
    firstGeneration: () => firstGeneration && { ...firstGeneration },
    observeClaude: (observe) => {
      // A resumed runtime may register the same callback on a new lease.
      observeClaude = (body, wire) => {
        try {
          observe(body, wire);
        } catch {
          logger.warn("[local-harness] inventory observer unavailable");
        }
      };
    },
    resetFirstGeneration: () => {
      firstGeneration = undefined;
    },
  };
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolvePromise) => {
    server.close(() => resolvePromise());
    // Sockets the CLI left open would otherwise keep the listener alive past
    // the session it belongs to.
    server.closeAllConnections?.();
  });
}

/**
 * Resolves once the response can take more, or once there is nobody to take it.
 *
 * The `close` arm matters as much as the `drain` one: a client that vanished
 * mid-generation will never drain, and awaiting only `drain` would strand the
 * handler — holding the upstream connection open — until the fetch timeout.
 */
function drained(res: ServerResponse): Promise<void> {
  return new Promise((resolvePromise) => {
    const finish = (): void => {
      res.off("drain", finish);
      res.off("close", finish);
      resolvePromise();
    };
    res.once("drain", finish);
    res.once("close", finish);
  });
}

/** Whether a resolved pathname is the proxy's own path, or sits beneath it. */
export function isUnderBasePath(pathname: string, basePath: string): boolean {
  if (basePath === "") return pathname.startsWith("/");
  return pathname === basePath || pathname.startsWith(`${basePath}/`);
}

function stripQuery(path: string): string {
  const index = path.indexOf("?");
  return index === -1 ? path : path.slice(0, index);
}

export function isLoopbackHost(host: string | undefined): boolean {
  if (host === undefined) return false;
  const withoutPort = host.startsWith("[")
    ? host.slice(1, host.indexOf("]"))
    : (host.split(":")[0] ?? "");
  return (
    withoutPort === "127.0.0.1" ||
    withoutPort === "localhost" ||
    withoutPort === "::1" ||
    /^127\./.test(withoutPort)
  );
}

/**
 * Whether a request path is free of anything that changes meaning when it is
 * resolved. A dot segment does, and so does an encoded separator that becomes
 * one; a backslash is a separator to some servers and not others; a control
 * character has no business in a path at all.
 */
function hasPlainSegments(bare: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(bare);
  } catch {
    // Malformed percent-encoding: not a path we can reason about, so not one
    // we forward.
    return false;
  }
  if (/[\\\u0000-\u001f]/.test(decoded)) return false;
  return decoded
    .split("/")
    .every((segment) => segment !== "." && segment !== "..");
}

export function isAllowedPath(method: string, path: string): boolean {
  const bare = stripQuery(path);
  if (!hasPlainSegments(bare)) return false;
  return ALLOWED_PATHS.some(
    (entry) =>
      entry.method === method &&
      (bare === entry.prefix || bare.startsWith(`${entry.prefix}/`)),
  );
}

function capabilityMatches(
  req: IncomingMessage,
  expected: Buffer,
): boolean {
  const header = req.headers["x-api-key"] ?? req.headers.authorization;
  const presented =
    typeof header === "string"
      ? header.replace(/^Bearer\s+/i, "")
      : Array.isArray(header)
        ? ""
        : "";
  const presentedBytes = Buffer.from(presented, "utf8");
  // Length is compared first because `timingSafeEqual` throws on a mismatch;
  // the length of a random 32-byte capability is not the secret.
  if (presentedBytes.length !== expected.length) return false;
  return timingSafeEqual(presentedBytes, expected);
}

async function readBoundedBody(
  req: IncomingMessage,
): Promise<Buffer | null> {
  const declared = Number(req.headers["content-length"] ?? "0");
  if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) return null;
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    total += buffer.byteLength;
    if (total > MAX_REQUEST_BYTES) return null;
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

/**
 * Which process owns the other end of a loopback connection.
 *
 * `null` means the platform could not be asked, and the caller treats that as
 * "no opinion" rather than a refusal — this is a narrowing check on top of the
 * capability, not a replacement for it.
 */
export async function resolvePeerPid(
  socket: Socket,
  platform: NodeJS.Platform = process.platform,
): Promise<number | null> {
  const remotePort = socket.remotePort;
  if (remotePort === undefined) return null;
  if (platform === "darwin") return resolveDarwinPeerPid(remotePort);
  if (platform === "linux") return resolveLinuxPeerPid(remotePort);
  return null;
}

function resolveDarwinPeerPid(remotePort: number): Promise<number | null> {
  return new Promise((resolvePromise) => {
    execFile(
      "/usr/sbin/lsof",
      ["-nP", "-t", `-iTCP:${remotePort}`, "-sTCP:ESTABLISHED"],
      { timeout: 1_500, maxBuffer: 32 * 1024, encoding: "utf8", env: {} },
      (error, stdout) => {
        if (error && (error as { code?: number }).code !== 1) {
          resolvePromise(null);
          return;
        }
        // Both ends of a loopback connection are on this machine, so `lsof`
        // reports two pids: ours and the peer's. Ours is dropped by identity,
        // and an ambiguous answer resolves `null` rather than guessing.
        const pids = String(stdout)
          .split("\n")
          .map((line) => Number(line.trim()))
          .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
        resolvePromise(pids.length === 1 ? pids[0]! : null);
      },
    );
  });
}

async function resolveLinuxPeerPid(remotePort: number): Promise<number | null> {
  const inode = await findLocalSocketInode(remotePort);
  if (inode === null) return null;
  let entries: string[];
  try {
    entries = await readdir("/proc");
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    if (pid === process.pid) continue;
    let fds: string[];
    try {
      fds = await readdir(`/proc/${entry}/fd`);
    } catch {
      continue;
    }
    for (const fd of fds) {
      try {
        const link = await readlink(`/proc/${entry}/fd/${fd}`);
        if (link === `socket:[${inode}]`) return pid;
      } catch {
        continue;
      }
    }
  }
  return null;
}

/** The inode of the socket whose LOCAL port is `port`, from `/proc/net/tcp*`. */
async function findLocalSocketInode(port: number): Promise<string | null> {
  const hexPort = port.toString(16).toUpperCase().padStart(4, "0");
  for (const table of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    let raw: string;
    try {
      raw = await readFile(table, "utf8");
    } catch {
      continue;
    }
    for (const line of raw.split("\n").slice(1)) {
      const fields = line.trim().split(/\s+/);
      if (fields.length < 10) continue;
      const local = fields[1] ?? "";
      if (!local.endsWith(`:${hexPort}`)) continue;
      return fields[9] ?? null;
    }
  }
  return null;
}
