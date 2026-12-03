import {
  SWARM_SANDBOX_CAPACITY_POLICY,
  withCapacityRetry,
} from "../../utils/run-supervisor/capacity-retry.js";
/**
 * Per-attempt ephemeral sandboxes for swarm (journey) sessions — B-isolation.
 *
 * Swarm sessions have had NO bash since #3595, which suppressed it fail-closed
 * because every session in a run reserved — and concurrently shared — the
 * launcher's single persistent project computer. This is the mechanism that
 * pays that back: each claimed attempt provisions its own disposable box from
 * the environment's pinned image, execs bash there, and releases it.
 *
 * Isolation here is STRUCTURAL, not policed: one attempt, one box, one
 * filesystem. Nothing at the tool layer has to remember to keep sessions apart.
 */
import { logger } from "../../utils/logger.js";
import {
  provisionJourneySandbox,
  releaseSandbox,
} from "../../utils/computers/control-plane-client.js";
import {
  acquireHarnessBox,
  canProvisionHarnessBoxes,
  type HarnessBoxBinding,
  type ProvisionedHarnessBox,
  type ProvisionHarnessBoxResult,
} from "../../utils/harness/harness-box.js";
import type { PinnedHostExecutionSpec } from "../swarm-agent.js";
import type { TrustedSandboxBinding } from "../../utils/built-in-tools/registry.js";
import { BASH_TOOL_NAME } from "../../utils/built-in-tools/bash.js";
import { parseBrowserToolPolicy } from "../evals/browser-tool-policy.js";
import { accountLimitCode } from "../../../shared/swarm-attempt-error.js";

/** The catalog id for the browser tool set (mirrors the backend catalog). */
const BROWSER_TOOL_ID = "browser";

/**
 * Refusals about the runtime KIND arrive as a sentence written for a human —
 * "this target uses a custom computer environment AND advertises the browser
 * tool…" — and are terminal for the attempt. Pass them through so the failure
 * names the fix, rather than a status nobody can act on. A desktop CAPACITY
 * refusal says which budget, so the wait does not read as a stall.
 */
const DESKTOP_REFUSAL_CODES = new Set([
  "desktop_pin_conflict",
  "desktop_not_advertised",
  "desktop_unavailable",
  "runtime_kind_mismatch",
]);

export function describeAttemptSandboxRefusal(refusal: {
  status: number;
  error: string;
  code?: string;
  resource?: string;
}): string {
  if (refusal.code && DESKTOP_REFUSAL_CODES.has(refusal.code)) {
    return refusal.error;
  }
  if (refusal.status === 503 && refusal.resource === "desktop") {
    // The backend's own sentence already names the budget and its ceiling, so
    // this adds only what IT cannot know: which resource ran out, and what
    // actually happens next. Deliberately no numbers of our own — the target
    // fan-out width and the per-org desktop ceiling are owned elsewhere (the
    // runner's `MAX_CONCURRENT_TARGETS`, and the control plane), and a copy of
    // either here would drift into a confident lie. Deliberately not "waits
    // for one to finish" either: provisioning retries for about two minutes
    // and then fails the attempt.
    return (
      "Ran out of desktop (browser) capacity for this organization: " +
      `${refusal.error} Browser sessions each hold a desktop box for their ` +
      "whole attempt, so concurrent browser runs compete for that budget; " +
      "this attempt retried and then gave up."
    );
  }
  return refusal.error;
}

/**
 * Does this target want a shell at all? Mirrors the backend's `wantsBash` gate
 * exactly — if the two disagree, we either provision a box nothing uses (paid,
 * silent) or ask for one the backend refused to pin (a spurious attempt
 * failure).
 */
export function targetWantsBash(target: PinnedHostExecutionSpec): boolean {
  return (
    target.computer !== undefined &&
    (target.builtInToolIds ?? []).includes(BASH_TOOL_NAME)
  );
}

/**
 * Does this target run a HARNESS, which needs a box of its own?
 *
 * The real Claude Code / Codex runtime executes ON a machine, so a harness
 * target needs a sandbox even when it advertises no `bash` tool. Mirrors the
 * backend's `wantsSandbox` gate exactly — the two must agree or we either
 * provision a box nothing uses (paid, silent) or ask for one the backend
 * refused to pin (a spurious attempt failure).
 */
export function targetWantsHarnessBox(
  target: PinnedHostExecutionSpec
): boolean {
  return target.computer !== undefined && (target.agentLoop ?? target.harness) !== undefined;
}

/**
 * Does this target drive a BROWSER, which needs a desktop box of its own?
 *
 * BOTH HALVES are required, mirroring the backend's reserve gate: the tool has
 * to be advertised AND a policy declared. Nothing in a swarm session can
 * approve a click, so a policy-less `browser` advertises no tools at all —
 * booting a desktop box for it would be paid and unused, and refused a moment
 * later as `desktop_not_advertised`.
 *
 * Unlike bash and the harness, this does NOT require `target.computer`: the
 * per-run desktop IS the computer, resolved server-side from the stock desktop
 * template rather than from anything this snapshot pins. (In practice a host
 * carrying `browser` always has a computer — the catalog's `requiresComputer`
 * — so this only states which fact is load-bearing.)
 */
export function targetWantsBrowser(
  target: PinnedHostExecutionSpec,
  /**
   * Can THIS replica advertise a hosted browser at all — the backend's
   * exposure verdict, exactly as `resolveHostTools` reads it? DEFAULTS TO
   * TRUE so a caller that does not know keeps the old behaviour.
   *
   * The two decisions happen in different places: the desktop box is
   * provisioned before the tool resolver runs, so a replica whose verdict
   * says the browser is not exposable would pay for a desktop for the life of
   * the attempt and then suppress every tool that box exists for. The backend
   * refuses its own half (`desktop_not_advertised`, `desktop_unavailable`) but
   * does not refuse a reservation on `exposable: false`.
   */
  hostedBrowserAvailable = true
): boolean {
  return (
    hostedBrowserAvailable &&
    (target.builtInToolIds ?? []).includes(BROWSER_TOOL_ID) &&
    parseBrowserToolPolicy(target.browserToolPolicy, {
      source: "swarm-sandbox",
      // Same as the eval predicate: the delivery parse does the reporting.
      quiet: true,
    }) !== undefined
  );
}

/** Any consumer of the per-attempt box. */
export function targetWantsSandbox(
  target: PinnedHostExecutionSpec,
  hostedBrowserAvailable = true
): boolean {
  return (
    targetWantsBash(target) ||
    targetWantsHarnessBox(target) ||
    targetWantsBrowser(target, hostedBrowserAvailable)
  );
}

/**
 * Whether an ephemeral sandbox should be attempted for this target, and if not,
 * why — so the caller can tell "nothing to do" apart from "we should have had
 * one and didn't".
 *
 * Wire contract: the pin/reason pair is an explicit tri-state, and BOTH ABSENT
 * means "boot the default template" for a harness target with a computer, and
 * otherwise a pre-B-isolation run snapshot, NOT "unavailable". Absence alone
 * cannot distinguish an old backend from a new backend with no image, and the
 * two need different behaviour — the first must keep today's suppression
 * silently, the second must say what's wrong.
 */
export type SandboxIntent =
  | { kind: "provision"; runtimeKind: "terminal" | "desktop-browser" }
  | { kind: "skip"; reason?: string };

export function sandboxIntentFor(
  target: PinnedHostExecutionSpec,
  /** See `targetWantsBrowser`. Defaults to true for callers that cannot say. */
  hostedBrowserAvailable = true,
  /**
   * The target's harness runs on the launching member's own machine, so it
   * needs no box of its own (a shell or browser it advertises still might).
   */
  harnessRunsLocally = false
): SandboxIntent {
  if (!targetWantsSandbox(target, hostedBrowserAvailable)) {
    return { kind: "skip" };
  }
  // A BROWSER target boots the stock DESKTOP image, so it needs no environment
  // pin and the two pin branches below do not apply to it. Deliberately BEFORE
  // them, and deliberately not conditioned on a pin either way: a target that
  // pins an environment AND wants a browser still asks for the desktop, and
  // the backend either pairs it with the pinned box (`pairBrowser`) or refuses
  // it with a sentence the attempt surfaces (`desktop_pin_conflict`). One place
  // decides that, so the answer an author gets is the same on the eval and
  // journey surfaces — and quietly downgrading here would hand the session a
  // browser that cannot start, with nothing saying why.
  if (targetWantsBrowser(target, hostedBrowserAvailable)) {
    return { kind: "provision", runtimeKind: "desktop-browser" };
  }
  if (target.computerEnvironment) {
    return { kind: "provision", runtimeKind: "terminal" };
  }
  // PRESENCE, not truthiness: an empty-string reason is still the backend
  // saying "known-unavailable", and treating it as absent would silently
  // downgrade it to the legacy "pre-B-isolation snapshot" branch and drop the
  // notice entirely.
  if (target.computerUnavailableReason !== undefined) {
    return {
      kind: "skip",
      reason:
        target.computerUnavailableReason.trim() ||
        "This environment has no computer image available, so this run has " +
          "no sandbox to execute in.",
    };
  }
  // A HARNESS target that pinned nothing, with nothing recorded as unavailable:
  // it boots the deployment-default template. A harness has to run on a
  // machine, so the control plane admits this one unpinned case (and only for
  // a harness target), freezing the default per run. A target whose pin could
  // not boot carries a reason and was refused just above — it asked for that
  // image, and must not quietly get the default instead.
  if (targetWantsHarnessBox(target) && !harnessRunsLocally) {
    return { kind: "provision", runtimeKind: "terminal" };
  }
  // Pre-B-isolation snapshot: the backend never resolved an image for this
  // target because it did not know how to. Silently skip — announcing "no
  // image" would be a guess, and a wrong one on a run that simply predates the
  // feature.
  return { kind: "skip" };
}

export interface ProvisionedAttemptSandbox {
  binding: TrustedSandboxBinding;
  /** The desktop Browser runs on when `binding` is a pinned terminal box. */
  browserBinding?: TrustedSandboxBinding;
  sandboxRowId: string;
  /** The same box as the harness attaches to it. */
  harnessBinding: HarnessBoxBinding;
  /**
   * Stop the turn heartbeat and release the box. Idempotent and never throws;
   * the attempt's `finally` calls it on every exit.
   */
  release(): Promise<void>;
}

type AttemptSandboxRefusal = Extract<ProvisionAttemptResult, { ok: false }>;

export type ProvisionAttemptResult =
  | { ok: true; sandbox: ProvisionedAttemptSandbox }
  /** Terminal for this attempt: retrying cannot help. */
  | { ok: false; retryable: false; code: string; message: string }
  /** Exhausted the bounded retry; the attempt should fail honestly. */
  | { ok: false; retryable: true; code: string; message: string };

/** Deadline for the teardown call. Shorter than provisioning: nothing is
 * waiting on the result, and the GC cron reaps whatever this misses. */
const RELEASE_REQUEST_TIMEOUT_MS = 15_000;

/**
 * Provision the attempt's sandbox, retrying only what retrying can fix.
 *
 * 503 (at capacity) is transient — back off until this call's capacity budget
 * expires (ten minutes by default). Everything else (409 no_pin /
 * attempt_not_running / image_unavailable, 403, 404) is terminal: the answer
 * will not change by asking again.
 */
export async function provisionAttemptSandbox(
  args: AttemptSandboxArgs,
): Promise<ProvisionAttemptResult> {
  // The shared box holder: from here until `release()`, the attempt's box is
  // heartbeated like every other harness box.
  const acquired = await acquireHarnessBox<AttemptSandboxRefusal>({
    surface: "swarm",
    provision: () => provisionAttemptBox(args),
    release: releaseAttemptSandbox,
    // The attempt's signal: a stopped run stops beating even if its session
    // never unwinds to the release.
    ...(args.signal ? { signal: args.signal } : {}),
  });
  if (!acquired.ok) return acquired.refusal;
  const { binding, browserBinding, release } = acquired.box;
  return {
    ok: true,
    sandbox: {
      sandboxRowId: binding.sandboxRowId,
      ...(browserBinding ? { browserBinding } : {}),
      binding: {
        sandboxId: binding.sandboxId,
        // The CONTROL-PLANE row, which a browser session is recorded against
        // and every teardown keys on. `bash` never needed it.
        sandboxRowId: binding.sandboxRowId,
        runtimeKind: binding.runtimeKind,
        ...(binding.workdir ? { workdir: binding.workdir } : {}),
      },
      harnessBinding: binding,
      release,
    },
  };
}

interface AttemptSandboxArgs {
  bearer: string;
  runId: string;
  targetId: string;
  sessionIdx: number;
  /** Absent ⇒ terminal, byte-identical to every request that predates it. */
  runtimeKind?: "terminal" | "desktop-browser";
  signal?: AbortSignal;
  /** The caller's run budget, when its signal provides the earlier deadline. */
  timeoutMs?: number;
}

async function provisionAttemptBox(
  args: AttemptSandboxArgs,
): Promise<ProvisionHarnessBoxResult<AttemptSandboxRefusal>> {
  let last: { code: string; message: string } = {
    code: "provision_failed",
    message: "Could not provision a sandbox for this session.",
  };
  const outcome = await withCapacityRetry<
    ({ ok: true; box: ProvisionedHarnessBox } | AttemptSandboxRefusal) & {
      status: number;
      retryAfterMs?: number;
    }
  >(
    async (_attempt, signal) => {
      const result = await provisionJourneySandbox({
        bearer: args.bearer,
        runId: args.runId,
        targetId: args.targetId,
        sessionIdx: args.sessionIdx,
        // `pairBrowser` lets a pinned image keep its own box beside the desktop.
        ...(args.runtimeKind === "desktop-browser"
          ? { runtimeKind: "desktop-browser" as const, pairBrowser: true }
          : {}),
        signal,
      });
      // `ok: true` is NOT enough to dereference. `postJson` swallows a body-parse
      // failure and returns `{ok: true, value: null}` on any 2xx — reachable when
      // the deadline above fires AFTER the response headers arrive but before the
      // body is read. Blindly reading `.sandboxId` there would throw a TypeError
      // straight past this bounded retry, turning the hang the deadline exists to
      // contain into a worse failure. Treat an unusable body as transient.
      if (result.ok && result.value?.sandboxId && result.value?.sandboxRowId) {
        // What ACTUALLY booted, read off the response rather than the request: a
        // reuse answers with the row's own kind, and a browser on a terminal
        // image would fail with nothing saying why.
        const bootedKind = result.value.runtimeKind ?? "terminal";
        // A terminal box WITH a paired desktop is the pinned image plus
        // Browser's own box, which is what a pinned browser target asked for.
        const pairedBrowser = result.value.browser;
        if (
          args.runtimeKind === "desktop-browser" &&
          bootedKind !== "desktop-browser" &&
          !pairedBrowser
        ) {
          // FAIL, do not downgrade. The registry suppresses `browser` for a
          // terminal binding, so accepting this box would run the whole session
          // with no browser tools and still report it a success — the attempt
          // would read as "the model never chose to browse". A control plane
          // that answers a desktop request with a terminal box is one that
          // predates per-run desktops, which retrying cannot change.
          await releaseAttemptSandbox(result.value.sandboxRowId);
          return {
            status: 409,
            upstreamCode: undefined,
            ok: false,
            retryable: false,
            code: "desktop_downgraded",
            message:
              "This target advertises the browser tool, which needs a desktop " +
              "computer, but the control plane provisioned a terminal one — it " +
              "does not support per-run desktop boxes yet. Remove the browser " +
              "tool from this target, or update the deployment.",
          };
        }
        return {
          status: 200,
          upstreamCode: undefined,
          ok: true,
          box: {
            sandboxRowId: result.value.sandboxRowId,
            sandboxId: result.value.sandboxId,
            runtimeKind: bootedKind,
            ...(result.value.workdir ? { workdir: result.value.workdir } : {}),
            ...(pairedBrowser
              ? {
                  browser: {
                    sandboxRowId: pairedBrowser.sandboxRowId,
                    sandboxId: pairedBrowser.sandboxId,
                  },
                }
              : {}),
          },
        };
      }
      if (result.ok) {
        logger.warn("[swarm.sandbox] provision returned an unusable body", {
          runId: args.runId,
          targetId: args.targetId,
          sessionIdx: args.sessionIdx,
        });
      }
      // 0 is a network error — also transient. A request that hit its own
      // deadline surfaces the same way, and is likewise worth retrying; only the
      // RUN-level signal means "stop", which the loop head checks separately.
      // An `ok`-but-unusable body reaches here too and is likewise transient.
      const status = result.ok ? 0 : result.status;
      const retryable = status === 503 || status === 0;
      const upstreamCode = result.ok ? undefined : result.code;
      const capacityRefusal = status === 503 && upstreamCode === "at_capacity";
      // The organization's own limit (the native harness trial) keeps its
      // code: the runner stops the whole run on it, not just this session.
      const accountLimit = result.ok
        ? undefined
        : accountLimitCode(undefined, upstreamCode);
      last = {
        code: accountLimit ??
          (capacityRefusal ? "sandbox_at_capacity" : "sandbox_error"),
        message: result.ok
          ? "The control plane returned an incomplete provisioning response."
          : describeAttemptSandboxRefusal(result),
      };
      return {
        status,
        upstreamCode,
        ok: false as const,
        retryable,
        ...last,
        ...(!result.ok && typeof result.retryAfterMs === "number"
          ? { retryAfterMs: result.retryAfterMs }
          : {}),
      };
    },
    {
      ...SWARM_SANDBOX_CAPACITY_POLICY,
      totalBudgetMs:
        args.timeoutMs ?? SWARM_SANDBOX_CAPACITY_POLICY.totalBudgetMs,
      signal: args.signal,
      retryAfterMsOf: (result) => result.retryAfterMs,
      onWait: ({ attempt, result }) =>
        logger.warn("[swarm.sandbox] provision retrying", {
          runId: args.runId,
          targetId: args.targetId,
          sessionIdx: args.sessionIdx,
          attempt,
          status: result.status,
        }),
    },
  );
  if (outcome.kind === "settled") {
    const settledResult = outcome.result;
    const {
      status: _status,
      retryAfterMs: _retryAfterMs,
      upstreamCode: _upstreamCode,
      ...result
    } = {
      ...settledResult,
      upstreamCode:
        "upstreamCode" in settledResult
          ? settledResult.upstreamCode
          : undefined,
    };
    return result.ok
      ? { ok: true, box: result.box }
      : { ok: false, refusal: result };
  }
  if (outcome.reason === "aborted" || args.signal?.aborted) {
    return {
      ok: false,
      refusal: {
        ok: false,
        retryable: false,
        code: "aborted",
        message: "Run was cancelled while provisioning a sandbox.",
      },
    };
  }
  return { ok: false, refusal: { ok: false, retryable: true, ...last } };
}

/**
 * Release an attempt's box. Best-effort and never throws — a release failure
 * must not turn a successful session into a failed one, and the backend's GC
 * cron reaps anything this misses.
 *
 * Deliberately independent of the RUN signal (cleanup must still run when the
 * run was cancelled) but NOT unbounded: it runs inside the attempt's `finally`,
 * so a control-plane that accepts the connection and never responds would stop
 * the target scheduling further sessions, leave the worker pool's `Promise.all`
 * unresolved, and keep the whole run alive with pending attempts and a live
 * heartbeat. "Don't use the run's signal" and "have no deadline" are different
 * requirements; this needs the first, not the second.
 */
export async function releaseAttemptSandbox(
  sandboxRowId: string
): Promise<void> {
  try {
    await releaseSandbox({
      sandboxRowId,
      signal: AbortSignal.timeout(RELEASE_REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    logger.warn("[swarm.sandbox] release failed; GC will reap it", {
      sandboxRowId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Can this process actually run the ephemeral path end to end?
 *
 * Provision and RELEASE share one credential set, so a server that can boot a
 * box but not tear one down would burn paid sandboxes until the cron notices.
 * Checking configuration once, up front, keeps that from ever happening —
 * the same check `evals-runner.ts` makes before its own sandbox path.
 */
export function canProvisionSwarmSandboxes(): boolean {
  return canProvisionHarnessBoxes();
}
