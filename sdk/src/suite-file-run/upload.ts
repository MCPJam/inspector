import { EvalReportingError } from "../errors.js";
import { reportEvalResults } from "../report-eval-results.js";
import type {
  EvalResultInput,
  EvalRunVerdictPolicyRequest,
  ReportEvalResultsInput,
  ReportEvalResultsOutput,
} from "../eval-reporting-types.js";
import type { LocalEvalRunReport } from "./report.js";

export type LocalEvalRunUploadOutcome =
  | {
      status: "uploaded";
      runId: string;
      suiteId: string;
      projectId: string;
      url?: string;
      traceCommand: string;
    }
  | {
      status: "keptLocal";
      reason:
        | "missingSuiteId"
        | "suiteNotFound"
        | "caseNotFound"
        | "missingCredentials"
        | "noResults"
        | "uploadFailed";
      message: string;
      fixCommand?: string;
    };

export type LocalEvalRunUploadContext = {
  suiteId?: string;
  suiteName: string;
  filePath?: string;
  projectId?: string;
  baseUrl?: string;
  getAuth?: () => Promise<string>;
  headers?: Record<string, string>;
  externalRunId?: string;
  serverNames: string[];
  expectedIterations: number;
  terminalStatus?: "cancelled" | "timed_out";
  verdictPolicy?: EvalRunVerdictPolicyRequest;
  results: EvalResultInput[];
};

export type LocalEvalRunReporter = (
  input: ReportEvalResultsInput
) => Promise<ReportEvalResultsOutput>;

function quoteShellArg(value: string): string {
  return /\s|"/.test(value) ? JSON.stringify(value) : value;
}

export function buildRegisterSuiteCommand(
  filePath?: string,
  projectId?: string
): string {
  const target = filePath?.trim()
    ? quoteShellArg(filePath.trim())
    : "<suite-file>";
  const projectFlag =
    projectId && projectId !== "default"
      ? ` --project ${quoteShellArg(projectId)}`
      : "";
  return `mcpjam cloud eval run --file ${target}${projectFlag} --register-only`;
}

export function buildEvalTraceCommand(
  runId: string,
  projectId?: string
): string {
  const projectFlag =
    projectId && projectId !== "default" ? ` --project ${projectId}` : "";
  return `mcpjam cloud eval trace --run ${runId} --iteration <iteration-id>${projectFlag}`;
}

export function buildEvalIterationsCommand(
  runId: string,
  projectId?: string
): string {
  const projectFlag =
    projectId && projectId !== "default" ? ` --project ${projectId}` : "";
  return `mcpjam cloud eval iterations --run ${runId}${projectFlag}`;
}

function isDeclaredSuiteNotFound(error: unknown): boolean {
  if (error instanceof EvalReportingError) {
    return error.message.includes("DECLARED_SUITE_NOT_FOUND");
  }
  return (
    error instanceof Error && error.message.includes("DECLARED_SUITE_NOT_FOUND")
  );
}

function isDeclaredSuiteCaseNotFound(error: unknown): boolean {
  if (error instanceof EvalReportingError) {
    return error.message.includes("DECLARED_SUITE_CASE_NOT_FOUND");
  }
  return (
    error instanceof Error &&
    error.message.includes("DECLARED_SUITE_CASE_NOT_FOUND")
  );
}

/**
 * Upload a completed local `runSuiteFile` run to MCPJam, bound strictly to the
 * suite file's `suite.id` (`declaredSuiteId`) in the destination project.
 * Never matches by suite name and never creates a suite.
 */
export async function uploadLocalEvalRun(
  context: LocalEvalRunUploadContext,
  reporter: LocalEvalRunReporter = reportEvalResults
): Promise<LocalEvalRunUploadOutcome> {
  const declaredSuiteId = context.suiteId?.trim();
  const projectId = context.projectId?.trim() || "default";
  const fixCommand = buildRegisterSuiteCommand(context.filePath, projectId);

  if (!declaredSuiteId) {
    return {
      status: "keptLocal",
      reason: "missingSuiteId",
      message: `Run kept local: suite file has no suite.id. Add suite.id and register it with \`${fixCommand}\`.`,
      fixCommand,
    };
  }

  if (!context.getAuth) {
    return {
      status: "keptLocal",
      reason: "missingCredentials",
      message:
        "Run kept local: not signed in to MCPJam. Run `mcpjam cloud login` or set MCPJAM_API_KEY, then retry with `--upload`.",
    };
  }

  if (context.results.length === 0 && !context.terminalStatus) {
    return {
      status: "keptLocal",
      reason: "noResults",
      message: "Run kept local: no iterations were recorded to upload.",
    };
  }

  try {
    const uploaded = await reporter({
      declaredSuiteId,
      baseUrl: context.baseUrl,
      project: projectId,
      getAuth: context.getAuth,
      headers: context.headers,
      suppressRunUrlLog: true,
      externalRunId: context.externalRunId,
      serverNames: context.serverNames,
      expectedIterations: context.expectedIterations,
      ...(context.terminalStatus
        ? { terminalStatus: context.terminalStatus }
        : {}),
      ...(context.verdictPolicy
        ? { verdictPolicy: context.verdictPolicy }
        : {}),
      framework: "mcpjam-cli",
      results: context.results,
    });

    const resolvedProjectId = uploaded.projectId ?? projectId;
    return {
      status: "uploaded",
      runId: uploaded.runId,
      suiteId: uploaded.suiteId,
      projectId: resolvedProjectId,
      ...(uploaded.url ? { url: uploaded.url } : {}),
      traceCommand: buildEvalTraceCommand(uploaded.runId, resolvedProjectId),
    };
  } catch (error) {
    if (isDeclaredSuiteNotFound(error)) {
      return {
        status: "keptLocal",
        reason: "suiteNotFound",
        message: `Run kept local: suite "${declaredSuiteId}" was not found in project "${projectId}". Register it first with \`${fixCommand}\`.`,
        fixCommand,
      };
    }
    if (isDeclaredSuiteCaseNotFound(error)) {
      return {
        status: "keptLocal",
        reason: "caseNotFound",
        message: `Run kept local: one or more cases in the local file are not registered in suite "${declaredSuiteId}" in project "${projectId}". Re-register it first with \`${fixCommand}\`.`,
        fixCommand,
      };
    }
    const detail = error instanceof Error ? error.message : String(error);
    return {
      status: "keptLocal",
      reason: "uploadFailed",
      message: `Run kept local: upload failed (${detail}).`,
    };
  }
}

export function applyUploadOutcomeToReport(
  report: LocalEvalRunReport,
  outcome: LocalEvalRunUploadOutcome
): LocalEvalRunReport {
  const declaredReportingMode = report.metadata.upload.declaredReportingMode;
  const upload =
    outcome.status === "uploaded"
      ? {
          requested: true as const,
          status: "uploaded" as const,
          declaredReportingMode,
          note: `Uploaded to project ${outcome.projectId} (run ${outcome.runId}).`,
          runId: outcome.runId,
          suiteId: outcome.suiteId,
          projectId: outcome.projectId,
          ...(outcome.url ? { url: outcome.url } : {}),
          iterationsCommand: buildEvalIterationsCommand(
            outcome.runId,
            outcome.projectId
          ),
          traceCommand: outcome.traceCommand,
        }
      : {
          requested: true as const,
          status: "keptLocal" as const,
          declaredReportingMode,
          note: outcome.message,
          reason: outcome.reason,
          ...(outcome.fixCommand ? { fixCommand: outcome.fixCommand } : {}),
        };
  return { ...report, metadata: { ...report.metadata, upload } };
}
