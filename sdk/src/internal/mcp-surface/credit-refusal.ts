import {
  formatCreditRecovery,
  isCreditBlock,
  isPlatformApiError,
  parseCreditRecovery,
  runEvalSuiteOperation,
  type CreditRecovery,
  type EvalResumeInstruction,
  type EvalResumeWithheld,
} from "../../platform/index.js";

/**
 * What a credit refusal a person must act on gives an agent: the one step
 * and, when the operation attached one, the exact call that resumes the
 * refused launch once that step is done. Only the re-parsed recovery and the
 * SDK-built `resume` leave the server envelope.
 */
export interface CreditRefusal {
  creditRecovery: CreditRecovery;
  resume?: EvalResumeInstruction;
  /** Why a stopped run has no call to offer yet, or at all. */
  resumeWithheld?: EvalResumeWithheld;
  /** The refused call was the resume itself, so there is no call to offer. */
  stillBlocked?: true;
}

function isResumeInstruction(value: unknown): value is EvalResumeInstruction {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<EvalResumeInstruction>;
  return (
    candidate.tool === "run_eval_suite" &&
    typeof candidate.arguments === "object" &&
    candidate.arguments !== null
  );
}

/** JSON with object keys sorted, so two argument objects compare by content. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner).sort(([a], [b]) => a.localeCompare(b))
        )
      : inner
  );
}

/**
 * The credit refusal a thrown platform error carries, or `undefined`. Only
 * `run_eval_suite` attaches a `resume` (the SDK builds it), so on any other
 * operation one sent by the server is not relayed.
 */
export function creditRefusalOf(
  error: unknown,
  operationName: string,
  input: unknown
): CreditRefusal | undefined {
  if (!isPlatformApiError(error)) return undefined;
  const recovery = parseCreditRecovery(error.details?.recovery);
  if (!isCreditBlock(recovery)) return undefined;
  const resume =
    operationName === runEvalSuiteOperation.name
      ? error.details?.resume
      : undefined;
  if (!isResumeInstruction(resume)) return { creditRecovery: recovery };
  // A stopped run's resume keeps its `resumeFromRunId`, and it is the call
  // `get_eval_run` offered even when the backend refuses its key for the
  // first time, so a refusal of it is the resume refused again.
  if (resume.arguments.resumeFromRunId !== undefined) {
    return { creditRecovery: recovery, stillBlocked: true };
  }
  // The backend says whether this call replayed a key it had already
  // refused: then it was the offered resume, and offering it again would
  // send the agent round once more with nothing changed.
  const idempotentReplay = error.details?.idempotentReplay;
  if (typeof idempotentReplay === "boolean") {
    return idempotentReplay
      ? { creditRecovery: recovery, stillBlocked: true }
      : { creditRecovery: recovery, resume };
  }
  // Without that signal (an older backend), a refused launch's replay is the
  // offered call made as given, same `idempotencyKey` included, so it is
  // taken as the resume refused again.
  return canonicalJson(resume.arguments) !== canonicalJson(input)
    ? { creditRecovery: recovery, resume }
    : { creditRecovery: recovery, stillBlocked: true };
}

/**
 * The text for a credit refusal: the one step unless the error message
 * already says it, then the one call to make after it. A refused resume says
 * it is still blocked and names no call. Hosts vary in whether the model sees
 * `structuredContent`, so it is in the text too. It never suggests retrying
 * on a timer.
 */
export function creditRefusalHint(
  refusal: CreditRefusal,
  message: string
): string | undefined {
  const step = formatCreditRecovery(refusal.creditRecovery);
  const parts = [
    refusal.stillBlocked
      ? "This launch is still blocked. Tell the user it can run only once they have taken the step."
      : undefined,
    message.includes(step) ? undefined : step,
    refusal.resume
      ? `Once that is done, call ${refusal.resume.tool} once with ${JSON.stringify(refusal.resume.arguments)}.`
      : undefined,
    refusal.resumeWithheld
      ? `Do not resume this run as it is. ${refusal.resumeWithheld.message}`
      : undefined,
  ].filter((part): part is string => part !== undefined);
  return parts.length > 0 ? parts.join(" ") : undefined;
}
