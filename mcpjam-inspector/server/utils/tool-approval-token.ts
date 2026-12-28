/**
 * Server-issued, verifiable tool approvals (MJ-008).
 *
 * WHY. An approval resumes in a NEW request, and everything that request says
 * about the paused turn — the tool call, its arguments, the approval request,
 * the user's answer — arrives in client-sent history. None of it is taken on
 * the client's word: an approved call runs only if the server can show it
 * asked about exactly that call, with exactly those arguments.
 *
 * THE FIX. The approval id IS the proof. When the engine pauses on a call it
 * mints the `approvalId` as an HMAC over what was actually asked:
 *
 *   (tool call id, tool name, canonical input digest, caller, project, chat)
 *
 * The id round-trips through the client unchanged — the AI SDK copies it onto
 * the UI part's `approval.id` and back onto both the `tool-approval-request`
 * and the `tool-approval-response` of the next request — so no client change
 * is needed. On resume the engine recomputes the MAC from the tool call the
 * history carries NOW. A forged request, an edited argument, a renamed tool,
 * or an id replayed into another caller's or another chat's history all fail
 * the same comparison, and a failed approval is a DENIAL, never a pass.
 *
 * WHAT IT DOES NOT PROVE. That a human clicked. Nothing a client sends can;
 * the client is the user's own software. It proves the SERVER decided this
 * exact call needed asking about, in this conversation, for this caller.
 *
 * ONCE, AND NOT FOR LONG. A verified approval runs its call one time: the
 * engine claims it ({@link claimToolApproval}) immediately before running the
 * call, and a claimed approval that comes back is answered, not run. Where
 * approvals are signed with the service-token key (every hosted deployment),
 * claims are recorded durably by the backend, so each approval runs its call
 * once across the whole deployment; a claim the backend cannot confirm runs
 * nothing. An approval also stops being honoured at the end of its lifetime,
 * {@link TOOL_APPROVAL_TOKEN_MAX_AGE_MS}. A call that pauses on a question or
 * a sign-in and is resumed in a later request is still that one run, so the
 * resume is not refused as a second use (see `approved-call-resume.ts`).
 *
 * THE KEY. Derived from `TOOL_APPROVAL_SIGNING_SECRET` (a verify-only
 * `TOOL_APPROVAL_SIGNING_SECRET_PREVIOUS` makes rotating it a non-event), and,
 * while that is unset, from `INSPECTOR_SERVICE_TOKEN` — kept as a verify-only
 * fallback for one release so approvals issued before the switch still
 * resolve. See `utils/signing-keys.ts`. Either is identical across replicas,
 * so a resume verifies on whichever replica it lands on, and the derivation
 * label keeps the uses apart. A non-hosted process (npx, desktop, a single
 * self-hosted container) with neither uses a random per-process key: approvals then do not survive a restart,
 * which only costs a pending pill. A HOSTED process without it has no key at
 * all, and `isToolApprovalSigningAvailable()` is how the rest of the server
 * finds out — workspace operations that would ask are then left out of the
 * toolset rather than run unverified (see `built-in-tools/mcpjam.ts`).
 */
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { decodeJwt } from "jose";
import { recordToolApprovalClaim } from "../services/tool-approval-claims.js";
import { getServiceCredential } from "../services/service-credential.js";
import {
  resolveSigningKeyRing,
  TOOL_APPROVAL_SIGNING_SECRET_ENV,
  type SigningKeyRing,
} from "./signing-keys.js";

/** Version tag; also the prefix that marks an id as signed. */
export const TOOL_APPROVAL_TOKEN_PREFIX = "mjap1";

/**
 * How long a signed approval request stays answerable: 15 minutes.
 *
 * An approval is a person reading one prompt — the tool, its arguments — and
 * deciding. That takes seconds to a few minutes, and a quarter of an hour
 * still covers stepping away from the tab before answering. It is also the
 * longest an approval can be honoured at all, so it is kept to what the
 * decision needs rather than what a tab left open overnight might.
 *
 * An answer that arrives later runs nothing: it is answered with
 * {@link EXPIRED_APPROVAL_RESULT}, which says so, and the model can make the
 * call again for a fresh approval.
 */
export const TOOL_APPROVAL_TOKEN_MAX_AGE_MS = 15 * 60 * 1000;

/**
 * Why an approved call did not run: the approval arrived in client-sent
 * history but the server could not verify it issued it. Model-visible, so the
 * model can ask again instead of assuming the call happened.
 */
export const UNVERIFIED_APPROVAL_RESULT =
  "Not run: this approval could not be verified as one the server issued for this exact call, so it was treated as denied.";

/**
 * The result given to a tool call that arrived in client-sent history with no
 * result and no verified approval. The server only executes calls its own
 * model step produced in THIS request, or ones a verified approval covers;
 * anything else in the history is a claim, not a request.
 *
 * Not for a call a mid-session sign-in suspended: it was never awaiting an
 * approval, and the engine answers it first with the sign-in cancel copy
 * (`settleSuspendedHistoryToolCall`) whenever its continuation can still
 * be found.
 */
export const UNAPPROVED_HISTORY_CALL_RESULT =
  "Not run: this tool call came from the conversation history the client sent, without an approval the server issued, so the server did not execute it.";

/**
 * Why an approved call did not run again: its approval had already been used
 * to run it once. Shown to the user and the model, so the model can ask for a
 * fresh approval instead of assuming the call happened twice.
 */
export const USED_APPROVAL_RESULT =
  "Not run again: this approval was already used to run this call once. Ask the user for a new approval to run it again.";

/**
 * Why an approved call did not run: the server could not confirm, just then,
 * that the approval had not been used, so it ran nothing rather than risk
 * running the call twice. Shown to the user and the model; the model can make
 * the call again for a fresh approval.
 */
export const UNCONFIRMED_APPROVAL_RESULT =
  "Not run: the server couldn't confirm this approval just now, so nothing was run. If the call is still needed, make it again so the user can approve it again.";

/**
 * Why an approved call did not run: the answer came back after the approval
 * expired. Shown to the user and the model, so neither mistakes it for a
 * denial and the model can make the call again for a fresh approval.
 */
export const EXPIRED_APPROVAL_RESULT = `Not run: this approval expired before it was used (an approval is valid for ${
  TOOL_APPROVAL_TOKEN_MAX_AGE_MS / 60_000
} minutes after it is requested), so nothing was run. If the call is still needed, make it again so the user can approve it.`;

/** Clock skew tolerated between replicas for a token minted "in the future". */
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;

const KEY_DERIVATION_LABEL = "mcpjam/tool-approval/v1";

/** Who and where an approval was asked. All three must match on resume. */
export interface ToolApprovalBinding {
  subject: string;
  projectId: string;
  chatSessionId: string;
}

/** What was asked about. */
export interface ToolApprovalCall {
  toolCallId: string;
  toolName: string;
  input: unknown;
}

export type ToolApprovalVerification =
  | { ok: true }
  | {
      ok: false;
      reason:
        | "no_key"
        | "unsigned"
        | "malformed"
        | "signature_mismatch"
        | "expired";
    };

/**
 * Marks a built tool whose approval must be VERIFIED server-side, with no
 * legacy fallback. A registered symbol, so it survives the `{...tool}` spreads
 * of every ToolSet wrapper yet never reaches a serialized tool definition.
 */
const SERVER_VERIFIED_APPROVAL = Symbol.for("mcpjam.serverVerifiedApproval");

export function markServerVerifiedApproval<T extends object>(tool: T): T {
  (tool as unknown as Record<symbol, unknown>)[SERVER_VERIFIED_APPROVAL] = true;
  return tool;
}

export function requiresServerVerifiedApproval(tool: unknown): boolean {
  return (
    !!tool &&
    typeof tool === "object" &&
    (tool as Record<symbol, unknown>)[SERVER_VERIFIED_APPROVAL] === true
  );
}

let ephemeralKey: Buffer | undefined;

/**
 * The deployment-wide key ring (dedicated secret, its predecessor, and the
 * legacy service-token key), or null when there is no shared secret at all.
 */
export function resolveToolApprovalKeyRing(
  env: NodeJS.ProcessEnv = process.env,
): SigningKeyRing | null {
  return resolveSigningKeyRing({
    secretEnv: TOOL_APPROVAL_SIGNING_SECRET_ENV,
    label: KEY_DERIVATION_LABEL,
    env,
  });
}

/**
 * The HMAC key new approvals are signed with, or null when this deployment
 * cannot issue verifiable approvals. Parameters exist for tests; production
 * reads the process env.
 */
export function resolveToolApprovalSigningKey(
  env: NodeJS.ProcessEnv = process.env,
  hosted: boolean = process.env.VITE_MCPJAM_HOSTED_MODE === "true",
): Buffer | null {
  const ring = resolveToolApprovalKeyRing(env);
  if (ring) return ring.signing;
  if (!hosted) {
    ephemeralKey ??= randomBytes(32);
    return ephemeralKey;
  }
  return null;
}

/**
 * Every key an approval may verify under: the ring's accept-list, or this
 * process's own key when there is no shared secret (local), or none (hosted
 * without a secret).
 */
export function resolveToolApprovalVerificationKeys(
  env: NodeJS.ProcessEnv = process.env,
  hosted: boolean = process.env.VITE_MCPJAM_HOSTED_MODE === "true",
): readonly Buffer[] {
  const ring = resolveToolApprovalKeyRing(env);
  if (ring) return ring.accepted;
  const own = resolveToolApprovalSigningKey(env, hosted);
  return own ? [own] : [];
}

export function isToolApprovalSigningAvailable(): boolean {
  return resolveToolApprovalSigningKey() !== null;
}

/**
 * Deterministic JSON: object keys sorted at every depth, `undefined` members
 * dropped (JSON never carries them, so a round-tripped copy cannot either).
 * The input a client echoes back went through `JSON.stringify`/`parse`; this
 * makes key order the one difference that can never matter.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const encoded = JSON.stringify(value);
    return encoded === undefined ? "null" : encoded;
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

/** sha256 of the canonical form, or null for a value JSON cannot encode. */
export function canonicalDigest(value: unknown): string | null {
  try {
    return createHash("sha256")
      .update(canonicalJson(value))
      .digest("base64url");
  } catch {
    return null;
  }
}

/**
 * The stable identity an approval binds to, read from the request's bearer.
 *
 * A JWT is bound by its `iss` + `sub` — stable across refreshes, so an
 * approval answered after the browser refreshed its token still verifies. The
 * claim is read WITHOUT verifying the signature, and that is sufficient here:
 * every tool the approval can unlock executes with that same bearer, which
 * Convex verifies, so claiming someone else's subject buys a verified
 * approval for a call that will then be refused. Anything that is not a JWT
 * (an API key) binds by its hash, never its value.
 */
export function toolApprovalSubjectFromAuthHeader(
  authHeader: string | null | undefined,
): string {
  const raw = authHeader?.trim() ?? "";
  const token = raw.replace(/^bearer(?:\s+|$)/i, "").trim();
  if (!token) return "anonymous";
  if (token.split(".").length === 3) {
    try {
      const claims = decodeJwt(token);
      if (typeof claims.sub === "string" && claims.sub.length > 0) {
        return `sub:${typeof claims.iss === "string" ? claims.iss : ""}:${
          claims.sub
        }`;
      }
    } catch {
      // Not a decodable JWT — bind by hash below.
    }
  }
  return `bearer:${createHash("sha256").update(token).digest("base64url")}`;
}

export function toolApprovalBindingFor(args: {
  authHeader?: string | null;
  projectId?: string | null;
  chatSessionId?: string | null;
}): ToolApprovalBinding {
  return {
    subject: toolApprovalSubjectFromAuthHeader(args.authHeader),
    projectId: args.projectId ?? "",
    chatSessionId: args.chatSessionId ?? "",
  };
}

function macFor(
  key: Buffer,
  issuedAt: string,
  nonce: string,
  call: ToolApprovalCall,
  inputDigest: string,
  binding: ToolApprovalBinding,
): Buffer {
  return createHmac("sha256", key)
    .update(
      JSON.stringify([
        TOOL_APPROVAL_TOKEN_PREFIX,
        issuedAt,
        nonce,
        call.toolCallId,
        call.toolName,
        inputDigest,
        binding.subject,
        binding.projectId,
        binding.chatSessionId,
      ]),
    )
    .digest();
}

/**
 * Mint the approval id for a call the server is about to ask about.
 *
 * Returns null when no key is available or the input cannot be canonicalized;
 * the caller decides what an unsignable approval means for its tool.
 */
export function mintToolApprovalId(args: {
  call: ToolApprovalCall;
  binding: ToolApprovalBinding;
  key?: Buffer | null;
  nowMs?: number;
}): string | null {
  const key =
    args.key === undefined ? resolveToolApprovalSigningKey() : args.key;
  if (!key) return null;
  const inputDigest = canonicalDigest(args.call.input ?? {});
  if (!inputDigest) return null;
  const issuedAt = Math.floor((args.nowMs ?? Date.now()) / 1000).toString(36);
  const nonce = randomBytes(12).toString("base64url");
  const mac = macFor(
    key,
    issuedAt,
    nonce,
    args.call,
    inputDigest,
    args.binding,
  ).toString("base64url");
  return `${TOOL_APPROVAL_TOKEN_PREFIX}.${issuedAt}.${nonce}.${mac}`;
}

/**
 * Epoch ms, to the second, a signed approval id was issued: when the server
 * asked the user to approve. Read without verifying, so use it only to
 * describe a call already approved; undefined for an id of another shape.
 */
export function approvalIssuedAt(approvalId: string): number | undefined {
  const [prefix, issuedAt, nonce, mac, ...rest] = approvalId.split(".");
  if (prefix !== TOOL_APPROVAL_TOKEN_PREFIX || !nonce || !mac || rest.length) {
    return undefined;
  }
  if (!issuedAt || !/^[0-9a-z]+$/.test(issuedAt)) return undefined;
  const ms = parseInt(issuedAt, 36) * 1000;
  return Number.isSafeInteger(ms) ? ms : undefined;
}

/** Whether an id has the SHAPE of a signed approval (says nothing about validity). */
export function isSignedToolApprovalId(approvalId: string): boolean {
  return approvalId.startsWith(`${TOOL_APPROVAL_TOKEN_PREFIX}.`);
}

/**
 * Verify that `approvalId` is an approval this server issued for exactly this
 * call, caller and conversation. Never throws.
 */
export function verifyToolApprovalId(args: {
  approvalId: string;
  call: ToolApprovalCall;
  binding: ToolApprovalBinding;
  key?: Buffer | null;
  nowMs?: number;
}): ToolApprovalVerification {
  // An explicit key (tests, callers that pin one) verifies under that key
  // alone; otherwise under every key the ring accepts.
  const keys =
    args.key === undefined
      ? resolveToolApprovalVerificationKeys()
      : args.key
        ? [args.key]
        : [];
  if (keys.length === 0) return { ok: false, reason: "no_key" };
  if (
    typeof args.approvalId !== "string" ||
    !isSignedToolApprovalId(args.approvalId)
  ) {
    return { ok: false, reason: "unsigned" };
  }
  const parts = args.approvalId.split(".");
  if (parts.length !== 4) return { ok: false, reason: "malformed" };
  const [, issuedAt, nonce, mac] = parts;
  if (!issuedAt || !nonce || !mac || !/^[0-9a-z]+$/.test(issuedAt)) {
    return { ok: false, reason: "malformed" };
  }
  const issuedAtMs = parseInt(issuedAt, 36) * 1000;
  const nowMs = args.nowMs ?? Date.now();
  if (!Number.isFinite(issuedAtMs) || issuedAtMs > nowMs + MAX_FUTURE_SKEW_MS) {
    return { ok: false, reason: "malformed" };
  }
  const inputDigest = canonicalDigest(args.call.input ?? {});
  if (!inputDigest) return { ok: false, reason: "malformed" };
  let given: Buffer;
  try {
    given = Buffer.from(mac, "base64url");
  } catch {
    return { ok: false, reason: "malformed" };
  }
  // Every accepted key is tried (no early exit), so timing does not say which
  // key — or whether any — matched.
  let matched = false;
  for (const key of keys) {
    const expected = macFor(
      key,
      issuedAt,
      nonce,
      args.call,
      inputDigest,
      args.binding,
    );
    const equal =
      given.length === expected.length && timingSafeEqual(given, expected);
    matched = equal || matched;
  }
  if (!matched) {
    return { ok: false, reason: "signature_mismatch" };
  }
  // Checked AFTER the MAC so an expired-but-forged id reports as forged.
  if (nowMs - issuedAtMs > TOOL_APPROVAL_TOKEN_MAX_AGE_MS) {
    return { ok: false, reason: "expired" };
  }
  return { ok: true };
}

/**
 * Approvals this process has claimed (MJ-008).
 *
 * A verified approval proves the server asked about exactly this call; it
 * should also run that call exactly once. Keyed by the approval id, which is
 * unique per issue (it carries a random nonce), and kept until the id could no
 * longer verify anyway. Insertion order is expiry order, so pruning only ever
 * looks at the front, and the map is bounded: past the cap the oldest entries
 * go first.
 *
 * This is the fast path, and the whole ledger in a process whose approvals are
 * signed with a key only it holds (npx, desktop). Where approvals are signed
 * with the service-token key, {@link claimToolApproval} also records each
 * claim with the backend, which is the authority for the deployment.
 */
const usedApprovalExpiry = new Map<string, number>();
const MAX_USED_APPROVALS = 50_000;

/**
 * Record, in this process, that `approvalId` is about to run its call.
 * Returns false when it already has, in which case the caller must not run it
 * again. Most callers want {@link claimToolApproval}, which also records the
 * claim durably where the deployment needs it.
 */
export function claimToolApprovalUse(
  approvalId: string,
  nowMs: number = Date.now(),
): boolean {
  for (const [id, expiresAt] of usedApprovalExpiry) {
    if (expiresAt > nowMs) break;
    usedApprovalExpiry.delete(id);
  }
  if (usedApprovalExpiry.has(approvalId)) return false;
  usedApprovalExpiry.set(approvalId, toolApprovalClaimExpiry(nowMs));
  while (usedApprovalExpiry.size > MAX_USED_APPROVALS) {
    const oldest = usedApprovalExpiry.keys().next().value;
    if (oldest === undefined) break;
    usedApprovalExpiry.delete(oldest);
  }
  return true;
}

/** How long a claim made now must be remembered: past every replica's clock. */
function toolApprovalClaimExpiry(nowMs: number): number {
  return nowMs + TOOL_APPROVAL_TOKEN_MAX_AGE_MS + MAX_FUTURE_SKEW_MS;
}

const CLAIM_HASH_LABEL = "mcpjam/tool-approval-claim/v1";

/**
 * What a durable claim is keyed on: sha256 (hex) of the approval's nonce,
 * under a fixed label so the digest means nothing anywhere else. The nonce is
 * random per issue, so it names one approval; the nonce itself never leaves
 * this process. Null for an id without the signed shape.
 */
export function toolApprovalClaimKey(approvalId: string): string | null {
  if (!isSignedToolApprovalId(approvalId)) return null;
  const parts = approvalId.split(".");
  const nonce = parts.length === 4 ? parts[2] : "";
  if (!nonce) return null;
  return createHash("sha256")
    .update(`${CLAIM_HASH_LABEL}\n${nonce}`)
    .digest("hex");
}

/**
 * - `claimed`: this caller may run the call, now, once.
 * - `already_claimed`: the approval has been used; answer it with
 *   {@link USED_APPROVAL_RESULT}.
 * - `unconfirmed`: the claim could not be recorded; answer it with
 *   {@link UNCONFIRMED_APPROVAL_RESULT}.
 *
 * Only `claimed` runs anything.
 */
export type ToolApprovalClaim = "claimed" | "already_claimed" | "unconfirmed";

/**
 * Claim `approvalId` immediately before running the call it approves. Call it
 * only for an approval that verified. Never throws.
 *
 * The claim is made in this process first, and a claim this process already
 * holds answers `already_claimed` without asking anyone. Where approvals are
 * signed with a shared key and this process holds the service credential, any
 * replica verifies the same approval, so the claim is then also recorded with the backend
 * (`POST /internal/v1/tool-approvals/claim`), whose answer decides. When that
 * cannot be confirmed — no backend configured, an error, a timeout — nothing
 * runs, and this process lets go of its own claim so that a retry asks the
 * backend again.
 *
 * A claim is spent before the call starts, so an approval whose call was
 * interrupted after the claim needs a fresh approval.
 */
export async function claimToolApproval(
  approvalId: string,
  options: {
    nowMs?: number;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  } = {},
): Promise<ToolApprovalClaim> {
  const nowMs = options.nowMs ?? Date.now();
  if (!claimToolApprovalUse(approvalId, nowMs)) return "already_claimed";

  const env = options.env ?? process.env;
  // Signed with this process's own key: no other process can verify it, so
  // this process's ledger is the whole ledger.
  if (!resolveToolApprovalKeyRing(env)) return "claimed";

  const serviceToken = getServiceCredential(env);
  // A self-hosted server signing with TOOL_APPROVAL_SIGNING_SECRET but holding
  // no service credential can never reach the backend ledger. It runs as one
  // process, so its own ledger is the whole ledger here too. (Replicas sharing
  // that secret without the credential each keep their own.) A hosted
  // deployment without the credential is misconfigured and stays fail-closed.
  if (!serviceToken && env.VITE_MCPJAM_HOSTED_MODE !== "true") {
    return "claimed";
  }

  const convexHttpUrl = env.CONVEX_HTTP_URL?.trim();
  const claimKey = toolApprovalClaimKey(approvalId);
  const recorded =
    convexHttpUrl && serviceToken && claimKey
      ? await recordToolApprovalClaim({
          convexHttpUrl,
          serviceToken,
          nonceHash: claimKey,
          expiresAt: toolApprovalClaimExpiry(nowMs),
          fetchImpl: options.fetchImpl,
          timeoutMs: options.timeoutMs,
        })
      : "unavailable";
  if (recorded === "unavailable") {
    usedApprovalExpiry.delete(approvalId);
    return "unconfirmed";
  }
  return recorded;
}
