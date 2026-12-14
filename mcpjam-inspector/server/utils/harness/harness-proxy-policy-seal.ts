import type { SwarmMcpTrafficScope } from "../mcp-backpressure.js";
import { isRequestTimeoutMs } from "@/shared/eval-tool-call-timeout";
/**
 * Harness MCP proxy POLICY SEAL — the credential that carries its own policy.
 *
 * D4 enforces `toolPolicy` in-process, inside the AI SDK tool loop. A harness
 * run has no such loop: the real runtime calls MCP itself from a disposable
 * sandbox using the generated `.mcp.json`. Every entry there points at MCPJam's
 * own proxy (`/api/web/harness-mcp/:serverId`), so the proxy is the chokepoint —
 * but the policy has to REACH it without shared state (that route is stateless
 * and horizontally scaled) and without being droppable.
 *
 * THREAT MODEL: the adversary is a capable agent that is not attacking us — an
 * LLM with `bash` in its own sandbox that may "repair" a failing MCP connection
 * by editing `.mcp.json`. The rule that follows is **removing the policy must
 * remove access**, which rules out a second policy header, a signed policy in
 * the URL, and a signed-but-cleartext envelope (extract the inner token, send it
 * bare). So the policy is not attached to the credential: it ENCLOSES it. The
 * sandbox holds one opaque blob; stripping the policy strips the credential.
 *
 * Identity authority is untouched: the plaintext carries the Convex-minted
 * token verbatim and the route still verifies it through the unchanged
 * `verifyHarnessProxyToken`. This module only adds inspector-signed policy
 * around it (the policy comes from the suite file / run request the inspector
 * holds, so Convex signing it would add a mirrored claim contract and no
 * authority).
 *
 * AES-256-GCM with an HKDF-derived key over the SAME
 * `COMPUTERS_TERMINAL_TOKEN_SECRET` the token verifier already requires — no new
 * deployment secret, purpose-isolated by the HKDF `info` string exactly as the
 * token's `purpose` claim isolates it from terminal tokens.
 */
import { MAX_SEALED_PLAINTEXT_BYTES } from "./harness-proxy-limits.js";
import { caseToolScopeSchema, type CaseToolScope } from "./case-tool-decision.js";
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import {
  isToolPolicyDecisionReason,
  type ToolPolicySnapshot,
} from "@mcpjam/sdk/contract";
import {
  harnessConnectionProfileSchema,
  type HarnessConnectionProfile,
} from "./harness-connection-profile.js";
import {
  readHarnessEvidenceDecision,
  type HarnessEvidenceDecision,
} from "./harness-proxy-token-client.js";

/** Versioned prefix: an envelope shape change must be a new prefix, never a
 *  reinterpretation of these bytes. */
export const HARNESS_PROXY_POLICY_SEAL_PREFIX = "mcpjps1";
const HKDF_INFO = "harness-mcp-proxy-policy-seal.v1";
const HKDF_SALT = "mcpjam-harness-mcp-proxy-policy-seal";
const KEY_LENGTH = 32;
const IV_LENGTH = 12;
const MIN_SECRET_LENGTH = 16;
/** Bound the sealed plaintext. Over cap the RUN is refused at launch — never
 *  truncated: truncating a deny list silently permits the calls it dropped. */
export { MAX_SEALED_PLAINTEXT_BYTES } from "./harness-proxy-limits.js";
/** Bound the denied-name count for the same reason. */
export const MAX_SEALED_DENIED_TOOL_NAMES = 500;

/** The sealed plaintext. Short keys because it rides an HTTP header. */
export type HarnessProxyTurn = { laneId: string; leaseId: string };
/** Refuse every unattended call, or every call outside this server's tool-name digests. */
export type UnattendedToolRestriction = true | readonly string[];

interface SealedPolicyEnvelope {
  /** 4 is a session envelope: deterministic, no expiry, `t` is a session
   *  handle. 5 is one whose server is bridged with its profile: a separate
   *  version, so an instance that predates it refuses the envelope rather
   *  than forwarding the runtime's own bytes past the profile. 6 is a session
   *  envelope that names the runtime's correlation key (`ck`), bridged when
   *  `d` says so: an instance that predates it would neither strip that key
   *  nor bind the call to its approval, so it refuses the envelope. 7 carries
   *  an Eval evidence decision. 8 and 9 carry Swarm traffic scope on expiring
   *  and session envelopes, respectively. */
  v: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13;
  caseToolScope?: CaseToolScope;
  refuseUnattendedTools?: UnattendedToolRestriction;
  swarmMcpTraffic?: SwarmMcpTrafficScope;
  scopeTurn?: string;
  ck?: string;
  d?: "bridge";
  he?: HarnessEvidenceDecision;
  turn?: HarnessProxyTurn;
  profile?: HarnessConnectionProfile;
  tc?: number;
  /** `profile.versionNegotiation`, kept out of `profile`: an instance that
   *  predates it validates `profile` strictly and ignores keys here, so a
   *  mixed fleet keeps opening envelopes. */
  vn?: "legacy-first";
  /** Interactive Playground chat session id for owned-chat-query elicitation. */
  cs?: string;
  /** The Convex-minted proxy token, verbatim. */
  t: string;
  /** The serverId this envelope was sealed for. */
  s: string;
  /** Envelope expiry, unix SECONDS (independent of the inner token's own). */
  exp?: number;
  /** Resolved decision snapshot — a lookup table, not a policy to re-evaluate. */
  p: ToolPolicySnapshot;
}

export interface SealedHarnessProxyPolicy {
  caseToolScope?: CaseToolScope;
  refuseUnattendedTools?: UnattendedToolRestriction;
  swarmMcpTraffic?: SwarmMcpTrafficScope;
  scopeTurn?: string;
  turn?: HarnessProxyTurn;
  /** The inner token is a lane's session handle, not a per-turn token. */
  session?: true;
  /** MCPJam's client stands in for the runtime's, with `profile`. */
  delivery?: "bridge";
  /** Where the runtime stamps a call's id on a session envelope's requests. */
  correlationKey?: string;
  /** The backend-frozen Eval decision, carried so capture-on cannot be lost. */
  harnessEvidence?: HarnessEvidenceDecision;
  token: string;
  serverId: string;
  policy: ToolPolicySnapshot;
  profile?: HarnessConnectionProfile;
  toolCallTimeoutMs?: number;
  /** Interactive Playground chat session id when hosted form elicitation is allowed. */
  chatSessionId?: string;
}

export class HarnessProxyPolicySealTooLargeError extends Error {
  readonly code = "TOOL_POLICY_TOO_LARGE";
}

function deriveKey(secret: string): Buffer {
  return Buffer.from(
    hkdfSync("sha256", secret, HKDF_SALT, HKDF_INFO, KEY_LENGTH)
  );
}

/** A key of its own for the session envelope's synthetic IV. */
function deriveIvKey(secret: string): Buffer {
  return Buffer.from(
    hkdfSync("sha256", secret, HKDF_SALT, `${HKDF_INFO}.session-iv`, KEY_LENGTH)
  );
}

function readSecret(): string {
  const secret = process.env.COMPUTERS_TERMINAL_TOKEN_SECRET?.trim();
  if (!secret) {
    throw new Error(
      "harness-proxy-policy-seal: COMPUTERS_TERMINAL_TOKEN_SECRET is not set on this deployment"
    );
  }
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `harness-proxy-policy-seal: COMPUTERS_TERMINAL_TOKEN_SECRET must be at least ${MIN_SECRET_LENGTH} characters`
    );
  }
  return secret;
}

/**
 * Can this deployment seal at all? Callers use this to REFUSE a policied
 * harness run at launch rather than start one that would run unpoliced.
 */
export function isHarnessProxyPolicySealAvailable(): boolean {
  try {
    readSecret();
    return true;
  } catch {
    return false;
  }
}

/** Does this value look like a sealed envelope (as opposed to a bare token)? */
export function isSealedHarnessProxyToken(value: string | undefined): boolean {
  return (
    typeof value === "string" &&
    (value.startsWith(`${HARNESS_PROXY_POLICY_SEAL_PREFIX}.`) ||
      value.startsWith("mcpjps2.") || value.startsWith("mcpjps3.") ||
      value.startsWith("mcpjps4.") || value.startsWith("mcpjps5.") ||
      value.startsWith("mcpjps6.") || value.startsWith("mcpjps7.") ||
      value.startsWith("mcpjps8.") || value.startsWith("mcpjps9.") ||
      value.startsWith("mcpjps10.") || value.startsWith("mcpjps11.") ||
      value.startsWith("mcpjps12.") || value.startsWith("mcpjps13."))
  );
}

/**
 * Seal `{ token, serverId, policy }` into the opaque `X-MCPJam-Proxy-Token`
 * value. THROWS when the deployment cannot seal (missing/weak secret) or the
 * envelope exceeds its bounds — a policied run must fail closed, not degrade to
 * a bare token.
 */
export function sealHarnessProxyToken(args: {
  caseToolScope?: CaseToolScope;
  refuseUnattendedTools?: UnattendedToolRestriction;
  scopeTurn?: string;
  turn?: HarnessProxyTurn;
  token: string;
  serverId: string;
  policy: ToolPolicySnapshot;
  expiresAtMs: number;
  profile?: HarnessConnectionProfile;
  toolCallTimeoutMs?: number;
  swarmMcpTraffic?: SwarmMcpTrafficScope;
  chatSessionId?: string;
}): string {
  const secret = readSecret();
  const deniedCount = Object.keys(args.policy.denied).length;
  if (deniedCount > MAX_SEALED_DENIED_TOOL_NAMES) {
    throw new HarnessProxyPolicySealTooLargeError(
      `TOOL_POLICY_TOO_LARGE: tool policy resolves to ${deniedCount} denied tools for server ${args.serverId}, above the ${MAX_SEALED_DENIED_TOOL_NAMES} the harness proxy envelope carries`,
    );
  }
  const envelope: SealedPolicyEnvelope = {
    v: args.caseToolScope && !args.caseToolScope.rules
      ? 12
      : args.caseToolScope || args.refuseUnattendedTools
        ? 10
        : args.swarmMcpTraffic
          ? 8
          : args.turn
            ? 3
            : args.profile
              ? 2
              : 1,
    ...(args.caseToolScope ? { caseToolScope: args.caseToolScope } : {}),
    ...(args.refuseUnattendedTools ? { refuseUnattendedTools: args.refuseUnattendedTools } : {}),
    ...(args.swarmMcpTraffic ? { swarmMcpTraffic: args.swarmMcpTraffic } : {}),
    ...(args.turn ? { turn: args.turn } : {}),
    ...(args.scopeTurn ? { scopeTurn: args.scopeTurn } : {}),
    ...sealedProfile(args.profile),
    ...(args.toolCallTimeoutMs !== undefined ? { tc: args.toolCallTimeoutMs } : {}),
    ...(args.chatSessionId ? { cs: args.chatSessionId } : {}),
    t: args.token,
    s: args.serverId,
    exp: Math.floor(args.expiresAtMs / 1000),
    p: args.policy,
  };
  return encryptEnvelope(secret, envelope, randomBytes(IV_LENGTH));
}

function sealedProfile(
  input: HarnessConnectionProfile | undefined,
): Pick<SealedPolicyEnvelope, "profile" | "vn"> {
  if (!input) return {};
  const { versionNegotiation, ...profile } =
    harnessConnectionProfileSchema.parse(input);
  return { profile, ...(versionNegotiation ? { vn: versionNegotiation } : {}) };
}

function encryptEnvelope(
  secret: string,
  envelope: SealedPolicyEnvelope,
  ivFor: Buffer | ((plaintext: Buffer) => Buffer),
): string {
  const plaintext = Buffer.from(JSON.stringify(envelope), "utf8");
  if (plaintext.byteLength > MAX_SEALED_PLAINTEXT_BYTES) {
    throw new HarnessProxyPolicySealTooLargeError(
      `TOOL_POLICY_TOO_LARGE: sealed harness policy envelope for server ${envelope.s} is ${plaintext.byteLength} bytes, above the ${MAX_SEALED_PLAINTEXT_BYTES}-byte cap`,
    );
  }
  const iv = typeof ivFor === "function" ? ivFor(plaintext) : ivFor;
  const cipher = createCipheriv("aes-256-gcm", deriveKey(secret), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const sealed = Buffer.concat([ciphertext, cipher.getAuthTag()]);
  return [
    `mcpjps${envelope.v}`,
    iv.toString("base64url"),
    sealed.toString("base64url"),
  ].join(".");
}

/**
 * Seal a lane's session handle with the server's policy and profile.
 *
 * Deterministic: the IV is derived from the plaintext with a separate key, so
 * the same handle, policy and profile always give the same envelope. A runtime
 * that fingerprints its MCP configuration (Cursor's ACP adapter compares header
 * values on every resume) then sees one value for the whole session. Equal
 * envelopes reveal only that their plaintexts are equal. No expiry: the route
 * checks the lane's live turn on every request instead.
 */
export function sealHarnessSessionEnvelope(args: {
  caseToolScope?: CaseToolScope;
  refuseUnattendedTools?: UnattendedToolRestriction;
  handle: string;
  serverId: string;
  policy: ToolPolicySnapshot;
  profile?: HarnessConnectionProfile;
  toolCallTimeoutMs?: number;
  /** Bridged with `profile`; a bridge without one is never sealed. */
  delivery?: "bridge";
  /** The runtime's correlation key, for a runtime that stamps one. */
  correlationKey?: string;
  swarmMcpTraffic?: SwarmMcpTrafficScope;
  /** The backend-frozen Eval decision, carried so capture-on cannot be lost. */
  harnessEvidence?: HarnessEvidenceDecision;
  chatSessionId?: string;
}): string {
  const secret = readSecret();
  const deniedCount = Object.keys(args.policy.denied).length;
  if (deniedCount > MAX_SEALED_DENIED_TOOL_NAMES) {
    throw new HarnessProxyPolicySealTooLargeError(
      `TOOL_POLICY_TOO_LARGE: tool policy resolves to ${deniedCount} denied tools for server ${args.serverId}, above the ${MAX_SEALED_DENIED_TOOL_NAMES} the harness proxy envelope carries`,
    );
  }
  if (args.delivery === "bridge" && !args.profile)
    throw new Error("A bridged session envelope needs its connection profile.");
  const envelope: SealedPolicyEnvelope = {
    ...(args.harnessEvidence
      ? {
          v: 7 as const,
          he: args.harnessEvidence,
          ...(args.correlationKey ? { ck: args.correlationKey } : {}),
          ...(args.delivery === "bridge" ? { d: "bridge" as const } : {}),
        }
      : args.correlationKey
        ? {
            v: 6 as const,
            ck: args.correlationKey,
            ...(args.delivery === "bridge" ? { d: "bridge" as const } : {}),
          }
        : { v: args.delivery === "bridge" ? (5 as const) : (4 as const) }),
    ...sealedProfile(args.profile),
    ...(args.toolCallTimeoutMs !== undefined ? { tc: args.toolCallTimeoutMs } : {}),
    // Version 9 marks a bridge with `d`, as 6 and 7 do; 5 marked it by number.
    ...(args.swarmMcpTraffic
      ? {
          v: 9 as const,
          swarmMcpTraffic: args.swarmMcpTraffic,
          ...(args.delivery === "bridge" ? { d: "bridge" as const } : {}),
        }
      : {}),
    ...(args.caseToolScope || args.refuseUnattendedTools ? {
      v: args.caseToolScope && !args.caseToolScope.rules ? (13 as const) : (11 as const),
      caseToolScope: args.caseToolScope,
      refuseUnattendedTools: args.refuseUnattendedTools,
      ...(args.delivery === "bridge" ? { d: "bridge" as const } : {}),
    } : {}),
    t: args.handle,
    s: args.serverId,
    p: args.policy,
    ...(args.chatSessionId ? { cs: args.chatSessionId } : {}),
  };
  return encryptEnvelope(secret, envelope, (plaintext) =>
    createHmac("sha256", deriveIvKey(secret))
      .update(plaintext)
      .digest()
      .subarray(0, IV_LENGTH),
  );
}

/**
 * Open a sealed envelope. Returns `null` for ANY verification-side failure
 * (missing/weak secret, wrong prefix, malformed parts, tampered bytes, wrong
 * version, wrong serverId, expired) — never throws, mirroring
 * `verifyHarnessProxyToken`. The caller still has to verify the inner token.
 */
export function unsealHarnessProxyToken(
  value: string | undefined | null,
  serverId: string,
  opts: { nowMs?: number } = {}
): SealedHarnessProxyPolicy | null {
  if (!value || !isSealedHarnessProxyToken(value)) return null;
  let secret: string;
  try {
    secret = readSecret();
  } catch {
    return null;
  }
  const parts = value.split(".");
  if (parts.length !== 3) return null;
  const [, ivPart, sealedPart] = parts;
  if (!ivPart || !sealedPart) return null;

  let plaintext: Buffer;
  try {
    const iv = Buffer.from(ivPart, "base64url");
    const sealed = Buffer.from(sealedPart, "base64url");
    if (iv.byteLength !== IV_LENGTH || sealed.byteLength <= 16) return null;
    const ciphertext = sealed.subarray(0, sealed.byteLength - 16);
    const tag = sealed.subarray(sealed.byteLength - 16);
    const decipher = createDecipheriv("aes-256-gcm", deriveKey(secret), iv);
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    // A tampered byte fails the GCM tag here. Fail closed, silently.
    return null;
  }
  if (plaintext.byteLength > MAX_SEALED_PLAINTEXT_BYTES) return null;

  let envelope: SealedPolicyEnvelope;
  try {
    envelope = JSON.parse(plaintext.toString("utf8"));
  } catch {
    return null;
  }
  if (!envelope || ![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].includes(envelope.v) || parts[0] !== `mcpjps${envelope.v}`) return null;
  const isCompactCaseScope = envelope.v === 12 || envelope.v === 13;
  const requiresCaseScope = envelope.v === 10 || envelope.v === 11 || isCompactCaseScope;
  const refuseUnattendedTools = requiresCaseScope ? envelope.refuseUnattendedTools : undefined;
  // Older proxies reject a case-scope envelope with an array and no case rules.
  if (refuseUnattendedTools !== undefined && refuseUnattendedTools !== true &&
      (envelope.caseToolScope !== undefined ||
        !Array.isArray(refuseUnattendedTools) || refuseUnattendedTools.length > 100 ||
        refuseUnattendedTools.some((digest: unknown) =>
          typeof digest !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(digest)))) return null;
  const caseScope = requiresCaseScope && (!refuseUnattendedTools || envelope.caseToolScope !== undefined)
    ? caseToolScopeSchema.safeParse(envelope.caseToolScope) : undefined;
  if (caseScope && !caseScope.success) return null;
  if (caseScope?.success && (isCompactCaseScope ? caseScope.data.rules !== undefined : caseScope.data.rules === undefined)) return null;
  const hasSwarmScope = envelope.v === 8 || envelope.v === 9 ||
    (requiresCaseScope && envelope.swarmMcpTraffic !== undefined);
  const swarmMcpTraffic = hasSwarmScope ? envelope.swarmMcpTraffic : undefined;
  if (hasSwarmScope && (
    !swarmMcpTraffic || typeof swarmMcpTraffic.swarmRunId !== "string" ||
    !swarmMcpTraffic.swarmRunId ||
    (swarmMcpTraffic.swarmGeneration !== undefined &&
      (!Number.isSafeInteger(swarmMcpTraffic.swarmGeneration) || swarmMcpTraffic.swarmGeneration < 1)) ||
    (swarmMcpTraffic.connectionId !== undefined && typeof swarmMcpTraffic.connectionId !== "string") ||
    (swarmMcpTraffic.requestsPerMinute !== undefined &&
      (!Number.isSafeInteger(swarmMcpTraffic.requestsPerMinute) ||
        swarmMcpTraffic.requestsPerMinute < 1 || swarmMcpTraffic.requestsPerMinute > 600))
  )) return null;
  const session = envelope.v >= 4 && envelope.v !== 8 && envelope.v !== 10 && envelope.v !== 12;
  const hasSessionMetadata = envelope.v === 6 || envelope.v === 7 || envelope.v === 9 || envelope.v === 11 || envelope.v === 13;
  const bridged =
    envelope.v === 5 || (hasSessionMetadata && envelope.d === "bridge");
  const hasCorrelationKey = envelope.v === 6 || (hasSessionMetadata && envelope.ck !== undefined);
  if (hasCorrelationKey && (
    typeof envelope.ck !== "string" || !envelope.ck || envelope.ck.length > 512
  )) return null;
  if (hasSessionMetadata &&
    (envelope.d !== undefined && envelope.d !== "bridge")) return null;
  const acceptsEvidence = envelope.v === 7 || envelope.v === 9 || envelope.v === 11 || envelope.v === 13;
  const harnessEvidence = acceptsEvidence ? readHarnessEvidenceDecision(envelope.he) : undefined;
  const hasEvidence = envelope.he !== undefined;
  if ((envelope.v === 7 || hasEvidence) && !harnessEvidence) return null;
  const hasTurn = envelope.v === 3 || ((envelope.v === 8 || envelope.v === 10 || envelope.v === 12) && envelope.turn !== undefined);
  if (hasTurn && (
    typeof envelope.turn?.laneId !== "string" || !envelope.turn.laneId ||
    typeof envelope.turn?.leaseId !== "string" || !envelope.turn.leaseId
  )) return null;
  // A bridged session envelope without a valid profile fails here.
  const profile =
    envelope.v === 2 ||
    bridged ||
    ((envelope.v === 3 || envelope.v === 4 || envelope.v >= 6) &&
      envelope.profile !== undefined)
      ? harnessConnectionProfileSchema.safeParse(envelope.profile)
      : undefined;
  if (profile && !profile.success) return null;
  if (typeof envelope.t !== "string" || envelope.t.length === 0) return null;
  if (typeof envelope.s !== "string" || envelope.s !== serverId) return null;
  if (session) {
    // A session envelope never expires: the route checks the live turn.
    if (envelope.exp !== undefined) return null;
  } else {
    if (typeof envelope.exp !== "number") return null;
    // Same NumericDate semantics as the inner token: expired AT `exp`.
    if (Math.floor((opts.nowMs ?? Date.now()) / 1000) >= envelope.exp) {
      return null;
    }
  }
  const policy = envelope.p;
  if (!policy || typeof policy !== "object") return null;
  if (policy.mode !== "default" && policy.mode !== "readOnly") return null;
  if (policy.unknownTool !== "deny" && policy.unknownTool !== "allow") {
    return null;
  }
  if (!policy.denied || typeof policy.denied !== "object") return null;
  if (Object.keys(policy.denied).length > MAX_SEALED_DENIED_TOOL_NAMES) {
    return null;
  }
  // Validate the WHOLE snapshot, not the fields the happy path reads first: the
  // route hands this straight to `decideToolPolicyFromSnapshot`, which does a
  // `known.includes(...)` and reads each denied entry's reason. A snapshot that
  // parsed but is shaped wrong would throw there — inside the request the
  // policy is meant to guard — and a 500 on `tools/call` is a worse outcome
  // than refusing this credential.
  if (!Array.isArray(policy.known)) return null;
  if (policy.known.some((name) => typeof name !== "string")) return null;
  for (const entry of Object.values(policy.denied)) {
    if (!entry || typeof entry !== "object") return null;
    if (!isToolPolicyDecisionReason(entry.reason)) return null;
    if (typeof entry.classification !== "string") return null;
  }

  if (envelope.cs !== undefined && (typeof envelope.cs !== "string" || !envelope.cs || envelope.cs.length > 256)) {
    return null;
  }
  if (envelope.tc !== undefined && !isRequestTimeoutMs(envelope.tc)) return null;
  return {
    token: envelope.t,
    ...(envelope.tc !== undefined ? { toolCallTimeoutMs: envelope.tc } : {}),
    ...(caseScope?.success ? { caseToolScope: caseScope.data } : {}),
    ...(refuseUnattendedTools ? { refuseUnattendedTools } : {}),
    ...(!session && typeof envelope.scopeTurn === "string" ? { scopeTurn: envelope.scopeTurn } : {}),
    ...(hasTurn ? { turn: envelope.turn } : {}),
    ...(session ? { session: true as const } : {}),
    ...(swarmMcpTraffic ? { swarmMcpTraffic } : {}),
    ...(bridged ? { delivery: "bridge" as const } : {}),
    ...(hasCorrelationKey ? { correlationKey: envelope.ck } : {}),
    ...(harnessEvidence ? { harnessEvidence } : {}),
    ...(envelope.cs ? { chatSessionId: envelope.cs } : {}),
    serverId: envelope.s,
    policy,
    ...(profile?.success
      ? {
          profile:
            envelope.vn === "legacy-first"
              ? { ...profile.data, versionNegotiation: envelope.vn }
              : profile.data,
        }
      : {}),
  };
}
