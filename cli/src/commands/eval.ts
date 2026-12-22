import { planPlatformSuiteGradingUpdate } from "@mcpjam/sdk";
import type { EvalGradingPolicyEdit } from "@mcpjam/sdk/contract";
import type { ModelSelection } from "@mcpjam/sdk";
import { fetchArtifactBytes } from "../lib/download-screenshot.js";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Option, type Command } from "commander";
import {
  createEvalCaseOperation,
  createEvalSuiteOperation,
  deleteEvalCaseOperation,
  deleteEvalSuiteOperation,
  generateEvalCasesOperation,
  importEvalCasesOperation,
  getEvalCaseOperation,
  cancelEvalRunOperation,
  getEvalIterationTraceOperation,
  getEvalRunOperation,
  getEvalRunStageAnalyticsOperation,
  getEvalRunRouteFactsOperation,
  getEvalRunServerFactsOperation,
  getEvalDescriptionExperimentOperation,
  proposeEvalDescriptionRewriteOperation,
  startEvalDescriptionExperimentOperation,
  listEvalSuiteStageAnalyticsOperation,
  backtestEvalRunOperation,
  backtestEvalRunJudgeOperation,
  requestEvalRunJudgeOperation,
  listEvalGithubReposOperation,
  connectEvalGithubRepoOperation,
  getEvalRunStepsOperation,
  getEvalSuiteOperation,
  listEvalCasesOperation,
  listEvalRunIterationsOperation,
  listEvalSuiteRunsOperation,
  listEvalSuiteRevisionsOperation,
  listEvalSuitesOperation,
  projectResolutionError,
  resolveEnvironmentOperation,
  resolveProject,
  runEvalCaseOperation,
  runEvalSuiteOperation,
  setEvalSuiteEnvironmentsOperation,
  setEvalSuiteScheduleOperation,
  updateEvalCaseOperation,
  updateEvalSuiteOperation,
  buildAppPermalink,
  type CreateEvalSuiteInput,
  type PlatformEvalRunDisclosure,
  type PlatformOperation,
  type PlatformPermalink,
} from "@mcpjam/sdk/platform";
import {
  validateImportToolReferences,
  type ImportToolFinding,
} from "../lib/eval-import-live-validation.js";
import type { ImportTargetFinding } from "../lib/eval-import-targets.js";
import {
  runAccountServerNames,
  writeRunAccounts,
} from "../lib/eval-run-accounts.js";
import { JsonInputContext } from "../lib/json-input.js";
import {
  type RenderedScreenshot,
  extractRenderedScreenshots,
  extractIterationVideoUrl,
  extractIterationVideoMeta,
  describeIterationVideo,
  iterationVideoExtension,
  type IterationVideoMeta,
  screenshotFilename,
} from "../lib/eval-screenshots.js";
import {
  CliError,
  cliError,
  operationalError,
  setProcessExitCode,
  toStructuredError,
  usageError,
  writeResult,
} from "../lib/output.js";
import {
  applyGateWaiver,
  buildCorpus,
  buildEvalRunReport,
  buildRunCompareReport,
  detectFlakyCases,
  evaluateCompareGates,
  formatGateReport,
  formatGateWaiverLine,
  formatSuiteFileFindings,
  GATE_WAIVER_MAX_REASON_LENGTH,
  GATE_WAIVER_REASON_NOTICE,
  gateOutcomeVerdict,
  HostedOnlyCaseError,
  loadEvalSuiteFile,
  MAX_SUITE_FILE_BYTES,
  serializeEvalSuiteFile,
  verifyCorpusLock,
  type FlakyCase,
  type GateReport,
  type LoadedCorpus,
  type PublicMatchOptions,
  type ResolvedEvalSuiteFile,
  type StructuredCaseResult,
  type StructuredEvalRunInput,
  type StructuredRunReport,
  type SuiteFileFailureStage,
} from "@mcpjam/sdk";
import {
  EVAL_RUN_MODES,
  EVAL_SUITE_SCHEMA_VERSION,
  EVAL_SUITE_SCHEMA_VERSIONS,
  composeSuiteGateWithBaseReport,
  isEvalRunTerminalStatus,
  type EvalRunMode,
  type EvalSuiteSchemaVersion,
} from "@mcpjam/sdk/contract";
import type {
  SuiteGateComposedOutcome,
  SuiteGateReportV1,
} from "@mcpjam/sdk/contract";
import { isPlatformApiError, PlatformApiError } from "@mcpjam/sdk/platform";
import { HOST_TEMPLATE_IDS } from "@mcpjam/sdk/host-config/templates";
import type {
  PlatformApiClient,
  PlatformEnvironmentResolved,
  PlatformEvalCase,
  PlatformEvalIteration,
  PlatformEvalRun,
  PlatformRunCompare,
  RunEvalSuiteResult,
} from "@mcpjam/sdk/platform";
import { writeFileAtomic } from "../lib/atomic-write.js";
import { registerEvalInsightsCommands } from "./eval-insights.js";
import {
  buildSuiteFileFromPlatform,
  defaultSuiteFilePath,
  suiteFileTooLarge,
  type SuiteExportFinding,
} from "../lib/eval-suite-export.js";
import {
  executeEvalRunFromFile,
  looksLikeVersionedSuiteFile,
  MAX_APPROVAL_REASON_LENGTH,
} from "../lib/eval-run-file.js";
import {
  caseFromWire,
  negotiateEvalVocabulary,
} from "../lib/eval-vocabulary.js";
import {
  CORPUS_DRIFT_EXIT_CODE,
  CORPUS_INCOMPLETE_EXIT_CODE,
  CORPUS_USAGE_EXIT_CODE,
  corpusFetchFailure,
  DEFAULT_CORPUS_LOCK_PATH,
  readCorpusLock,
  renderCorpusDrift,
  resolveCorpusLockPath,
  writeCorpusLockAtomic,
} from "../lib/corpus-lock.js";
import {
  EVAL_GATE_INCOMPLETE_EXIT_CODE,
  EVAL_GATE_USAGE_EXIT_CODE,
  evalGateExitCode,
  isNonVerdictRunResult,
  isNonVerdictRunStatus,
} from "../lib/eval-gate-exit-code.js";
import {
  activeWaiverForRun,
  resolveBaselineSelector,
  compareBaseSelector,
  baselineNotFoundReason,
  comparePolicyFromGateOptions,
  evaluateBaselineComparison,
  mergeGateReports,
  policyFromOptions,
  parseWaiverExpiry,
  policyNeedsIterations,
  importEvidenceBlocksGate,
  importIneligibleReport,
  iterationsToCountLeftRecording,
  reportForRun,
  suiteGateLeftRecording,
  type EvalGateOptions,
} from "../lib/eval-gate.js";
import {
  classifyLaunchErrorExitCode,
  classifyWaitErrorExitCode,
  evalRunWaitExitCode,
  worstOf,
  EVAL_RUN_BLOCKED_EXIT_CODE,
  type EvalRunWaitRunOutcome,
} from "../lib/eval-run-exit-code.js";
import { creditRecoveryOfCliError } from "../lib/eval-resume.js";
import {
  creditBlocksJsonFields,
  detailsWithoutRepeatResume,
  hasCasesToResume,
  writeTooLargeToResume,
  launchCreditExitCode,
  readRunCreditStops,
  refusedLaunchCreditBlock,
  refusedTargetCreditBlocks,
  receiptWithoutRepeatResumes,
  statusResumeOptions,
  stoppedRunCreditBlock,
  SUITE_FILE_PLACEHOLDER,
  SUITE_FILE_RESUME_PLACEHOLDERS,
  writeCreditBlocks,
} from "../lib/eval-credit-blocks.js";
import { fetchAllIterations, p95Of } from "../lib/eval-iterations.js";
import {
  decisionSummaryFromIterations,
  readEvalRunDecisionSummary,
} from "../lib/eval-decision-summary.js";
import { isCreditBlock, type EvalRunDecisionSummary } from "@mcpjam/sdk";
import {
  comparePolicyFromOptions,
  compareGateInputFrom,
  flakyInputFrom,
  type EvalCompareOptions,
} from "../lib/eval-compare.js";
import {
  parseReporterFormat,
  writeCreditRecovery,
  writeEvalDecisionSummary,
  writeReporterArtifact,
  writeReporterResult,
} from "../lib/reporting.js";
import { preflightCloudCredentials } from "../lib/cloud-context.js";
import {
  addProjectOption,
  platformOptionsOf,
  runPlatformOperation as runPlatformCommand,
  runCloudOp,
  type PlatformOptions,
} from "../lib/platform-command.js";
import {
  resolveCloudProjectArgs,
  appendProjectLinkHint,
} from "../lib/cloud-scope.js";
import {
  getGlobalOptions,
  parsePositiveInteger,
} from "../lib/server-config.js";
import {
  detectInlineImageProtocol,
  encodeInlineImage,
} from "../lib/terminal-image.js";
import {
  EFFORT_FLAG_DESCRIPTION,
  effortShorthand,
  parseModelSelectionFlag,
} from "../lib/model-selection-flags.js";
import { declareMcpjamUse } from "../lib/deployment-preflight.js";

type CreateOptions = PlatformOptions & {
  project?: string;
  file?: string;
  json?: string;
  name?: string;
  model?: string;
  provider?: string;
  server?: string[];
  client?: string[];
  host?: string[];
};

/**
 * The client selector, from `--client` or the deprecated `--host`.
 *
 * Both-at-once is a usage ERROR, not a precedence rule — the same call
 * `clients.ts` makes for its own pair and the one `--iterations` /
 * `--repetitions` makes here. A precedence rule is invisible: a script that
 * passes both because someone half-finished a migration keeps running,
 * launching against whichever of two possibly-different clients this happened
 * to prefer, and PAYING for the run.
 */
function clientSelectorOf<T>(options: { client?: T; host?: T }): T | undefined {
  if (options.client !== undefined && options.host !== undefined) {
    throw usageError(
      "Use either --client or its deprecated --host alias, not both."
    );
  }
  return options.client ?? options.host;
}

/**
 * `--host` means TWO unrelated things in this CLI, and only one of them lives
 * under `cloud eval`.
 *
 * `mcpjam tools|resources|prompts|probe --host claude` names a HOST-COMPAT
 * CATALOG id — which AI host to emulate — and the compatibility docs enumerate
 * them. `mcpjam cloud eval run --host` names a SAVED PROJECT ROW. A reader who
 * arrives from those docs and types `--host claude` here gets a bare not-found
 * on a project row and no hint that the two flags are unrelated.
 *
 * The catalog sense KEEPS `--host`; it genuinely means "which host am I
 * emulating". This sense is `--client`, and the dead end now says so.
 */
function annotateCatalogHostConfusion(
  error: unknown,
  selectors: readonly string[] | undefined
): unknown {
  const isNotFound =
    (isPlatformApiError(error) || error instanceof CliError) &&
    error.code === "NOT_FOUND";
  if (!isNotFound) return error;
  const catalogIds = (selectors ?? []).filter(
    (selector) =>
      (HOST_TEMPLATE_IDS as readonly string[]).includes(selector.trim()) &&
      // The CLIENT lookup is the only one this advice is about. A run resolves
      // the project, the suite and the cases first, and any of those can miss
      // with its own NOT_FOUND — telling someone their mistyped SUITE name is
      // a host-compat catalog id would be a confident non-sequitur. The SDK's
      // resolver names what it was looking for, so match on that plus the
      // selector rather than on the code alone.
      error.message.includes(`Suite host "${selector.trim()}"`)
  );
  if (catalogIds.length === 0) return error;
  const named = catalogIds.map((id) => `"${id}"`).join(", ");
  const message = `${error.message} ${named} names a host-compat catalog id — what \`mcpjam tools --host\` takes to emulate an AI host — not a client saved in this project. Under \`cloud eval\`, \`--client\` (and its deprecated \`--host\` alias) selects a saved client; list them with \`mcpjam cloud clients list\`.`;
  if (error instanceof CliError) {
    return new CliError(error.code, message, error.exitCode, error.details);
  }
  return new PlatformApiError(message, error.code, {
    status: error.status,
    ...(error.details !== undefined ? { details: error.details } : {}),
    ...(error.endpoint !== undefined ? { endpoint: error.endpoint } : {}),
  });
}

/** Run `body`, adding the catalog-id hint to a not-found on a client selector. */
async function withCatalogHostHint<T>(
  selectors: readonly string[] | undefined,
  body: () => Promise<T>
): Promise<T> {
  try {
    return await body();
  } catch (error) {
    throw annotateCatalogHostConfusion(error, selectors);
  }
}

/**
 * A variadic selector maps to the SINGULAR op field for one value and the
 * PLURAL for several. The op rejects both together, and the singular field
 * carries the semantics (and description) callers already rely on.
 */
function selectorField(
  singular: string,
  plural: string,
  values: string[] | undefined
): Record<string, string | string[]> {
  if (!values?.length) return {};
  return values.length === 1
    ? { [singular]: values[0]! }
    : { [plural]: values };
}

/** `--mode`, shared by every command that starts a run. */
function runModeOption(): Option {
  return new Option(
    "--mode <mode>",
    "live (default) asks the model; frozen replays each prompt's recorded tool calls with no model"
  ).choices(EVAL_RUN_MODES);
}

/**
 * The `--compose-*` flags as the op's `compose` object, or nothing at all.
 *
 * `--compose-host` is what MAKES it a composed run — the other axes only
 * refine a stack that already has a host — so a `--compose-computer` with no
 * host is a usage error rather than a silently ignored flag. Combining any of
 * them with `--environment`/`--host`/`--all-targets` is rejected by the op,
 * which owns that rule for every surface.
 */
function composeField(options: {
  composeClient?: string;
  composeHost?: string;
  composeComputer?: string;
  composeModel?: string | string[];
  composeModelSelection?: string | string[];
  composeServer?: string[];
  composeServerGroup?: string;
  composeHostServers?: boolean;
  composeSkill?: string[];
  composeSecret?: string[];
  withClientDefault?: boolean;
  saveTargets?: boolean;
}): {
  compose?: {
    host: string;
    serverGroup?: string;
    server?: string;
    servers?: string[];
    models?: string[];
    modelSelections?: ModelSelection[];
    includeClientDefault?: boolean;
    saveTargets?: boolean;
    computer?: string;
    skills?: { mode: "explicit"; skillIds: string[] };
    secrets?: { mode: "explicit"; secretIds: string[] };
  };
} {
  // The composed stack runs AS a client; `--compose-host` is the same flag
  // under its pre-rename name. Both at once is a refusal, like every other
  // pair here.
  if (
    options.composeClient !== undefined &&
    options.composeHost !== undefined
  ) {
    throw usageError(
      "Use either --compose-client or its deprecated --compose-host alias, not both."
    );
  }
  const composeClient = options.composeClient ?? options.composeHost;
  // Name the flag the caller actually typed in every refusal below.
  const clientFlag =
    options.composeHost !== undefined ? "--compose-host" : "--compose-client";
  const models = Array.isArray(options.composeModel)
    ? options.composeModel
    : options.composeModel
    ? [options.composeModel]
    : undefined;
  const modelSelections = (
    Array.isArray(options.composeModelSelection)
      ? options.composeModelSelection
      : options.composeModelSelection !== undefined
      ? [options.composeModelSelection]
      : []
  ).map(
    (raw) =>
      // The server validates the selection; the flag parser only guarantees JSON.
      parseModelSelectionFlag(raw, "--compose-model-selection") as ModelSelection
  );
  const refinements =
    options.composeComputer !== undefined ||
    models !== undefined ||
    modelSelections.length > 0 ||
    (options.composeServer?.length ?? 0) > 0 ||
    options.composeServerGroup !== undefined ||
    options.composeHostServers === true ||
    (options.composeSkill?.length ?? 0) > 0 ||
    (options.composeSecret?.length ?? 0) > 0 ||
    options.withClientDefault === true ||
    options.saveTargets === true;
  if (!composeClient) {
    if (refinements) {
      throw usageError(
        "--compose-* flags need --compose-client: the client is what the composed stack runs as, and the others only refine it."
      );
    }
    return {};
  }
  // Both fill the same slot: --compose-server RESOLVES to a group. Rejected
  // here as well as in the op so the CLI names the two flags the user typed.
  if (
    options.composeServerGroup !== undefined &&
    options.composeServer?.length
  ) {
    throw usageError(
      "--compose-server and --compose-server-group both pin the run's servers. Use --compose-server with server names, or --compose-server-group with an existing group ID."
    );
  }
  // `--compose-host-servers` used to run against the client's current server
  // list. Eval runs take their servers from a server group alone now, so the
  // flag could only compose an environment with no servers, which the backend
  // refuses to launch. Refused here with the flags that replace it.
  if (options.composeHostServers === true) {
    throw usageError(
      "--compose-host-servers is no longer supported: an eval run takes its servers from a server group alone, so following the client's list would run with no servers. Use --compose-server <name> or --compose-server-group <id> instead."
    );
  }
  const pinsServers =
    options.composeServerGroup !== undefined ||
    (options.composeServer?.length ?? 0) > 0;
  // The server is what the suite is testing, so a composed run has to name it
  // as a server group.
  if (!pinsServers) {
    throw usageError(
      `${clientFlag} needs to know which servers to test: add --compose-server <name> (or --compose-server-group <id>).`
    );
  }
  return {
    compose: {
      host: composeClient,
      ...(options.composeServerGroup !== undefined
        ? { serverGroup: options.composeServerGroup }
        : {}),
      ...selectorField("server", "servers", options.composeServer),
      ...(models !== undefined ? { models } : {}),
      ...(modelSelections.length > 0 ? { modelSelections } : {}),
      ...(options.withClientDefault === true
        ? { includeClientDefault: true }
        : {}),
      ...(options.saveTargets === true ? { saveTargets: true } : {}),
      ...(options.composeComputer !== undefined
        ? { computer: options.composeComputer }
        : {}),
      ...(options.composeSkill?.length
        ? {
            skills: {
              mode: "explicit" as const,
              skillIds: options.composeSkill,
            },
          }
        : {}),
      // The credential axis. Absent means the composed cells grant NOTHING —
      // the environment is the grant boundary, so a run that needs a token
      // used to have no choice but a named environment.
      ...(options.composeSecret?.length
        ? {
            secrets: {
              mode: "explicit" as const,
              secretIds: options.composeSecret,
            },
          }
        : {}),
    },
  };
}

function composeModelTail(modelId: string | undefined): string {
  if (!modelId) return "default";
  const slash = modelId.lastIndexOf("/");
  return slash >= 0 ? modelId.slice(slash + 1) : modelId;
}

/**
 * `--iterations 3` → 3, and anything else → a usage error rather than NaN.
 *
 * The emptiness guard is not decoration: `Number("")` and `Number(" ")` are
 * both `0`, and `0` passes `isInteger` and `isFinite` alike. Without it
 * `--min-pass-rate ""` would become a threshold of 0 — inside the documented
 * range, so nothing downstream objects, and every run passes.
 */
function parseIntOption(raw: string, flag: string): number {
  if (raw.trim() === "") {
    throw usageError(`${flag} requires a value.`);
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed)) {
    throw usageError(`${flag} must be a whole number (got "${raw}").`);
  }
  return parsed;
}

function parseNumberOption(raw: string, flag: string): number {
  if (raw.trim() === "") {
    throw usageError(`${flag} requires a value.`);
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw usageError(`${flag} must be a number (got "${raw}").`);
  }
  return parsed;
}

/**
 * `--match-options '{"toolCallOrder":"exact"}'`. Malformed JSON is a usage
 * error naming the flag: the op's own schema would reject the parsed value
 * with a field-level message, which is unhelpful when the real problem is a
 * missing quote in the shell.
 */
function parseMatchOptionsOption(raw: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw usageError(
      `--match-options must be valid JSON: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw usageError("--match-options must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

/**
 * Human-format summary of a launch: one `View:` link per started run, a group
 * line when several were launched, and a named line per failure.
 *
 * Silent on `--format json`, where the receipt IS the output — see the
 * one-document rule at the call site.
 */
function writeRunGroupSummary(
  format: string,
  webOrigin: string,
  result: {
    project: { id: string };
    suite: { id: string };
    outcome: string;
    startedCount: number;
    failedCount: number;
    runGroupId?: string;
    composed?: {
      environments?: Array<{ id: string; modelId?: string }>;
      environment?: { id: string; modelId?: string };
    };
    targets: Array<
      | {
          status: "started";
          runId: string;
          deduped?: boolean;
          host?: { id: string; name: string };
          environment?: { id: string; name?: string | null } | null;
        }
      | {
          status: "failed";
          host?: { id: string; name: string };
          environment?: { id: string; name?: string | null } | null;
          error: { code: string; message: string };
        }
    >;
  }
): void {
  if (format !== "human") return;
  for (const target of result.targets) {
    if (target.status !== "started") continue;
    if (target.deduped === true) {
      process.stderr.write(
        `Reused existing eval run ${target.runId} (idempotency key replay).\n`
      );
    }
    writeRunLink(format, webOrigin, {
      projectId: result.project.id,
      suiteId: result.suite.id,
      runId: target.runId,
    });
  }
  const total = result.startedCount + result.failedCount;
  if (total > 1) {
    process.stdout.write(
      `Started ${result.startedCount}/${total} runs` +
        (result.runGroupId ? ` (group ${result.runGroupId})` : "") +
        "\n"
    );
  }
  for (const target of result.targets) {
    if (target.status !== "failed") continue;
    const cell = (
      result.composed?.environments ??
      (result.composed?.environment ? [result.composed.environment] : [])
    ).find((entry) => entry.id === target.environment?.id);
    const base =
      target.host?.name ??
      target.host?.id ??
      target.environment?.name ??
      target.environment?.id ??
      "target";
    const label =
      cell || result.composed
        ? `${base} · ${composeModelTail(cell?.modelId)}`
        : base;
    process.stderr.write(
      `Failed: ${label} — ${target.error.code}: ${target.error.message}\n`
    );
  }
}

/**
 * Human-format block for the pre-run disclosure `run_eval_suite` fetched for
 * this launch — the twin of `writeRunGroupSummary`, and printed BEFORE it: a
 * `--format json` document already carries `disclosure` inside the single
 * receipt, so appending prose to it would break the one-document rule the
 * same way a second summary line would. This is the human-only rendering of
 * exactly that field.
 *
 * `execution` vs `executionAbsence` render DIFFERENT copy on purpose — never
 * collapse them. `'ingested-run'` means MCPJam did not execute this;
 * `'plan-unresolved'` means a run that WILL execute and WILL call models this
 * CLI simply cannot name yet. Printing the ingest wording for the second
 * would tell someone about to launch that nothing leaves, which is the exact
 * bug g4a fixed on the backend — reintroducing it here at the presentation
 * layer would be the same bug in a different process.
 */
function writeRunDisclosure(
  format: string,
  disclosure: PlatformEvalRunDisclosure | undefined,
  stream: NodeJS.WritableStream = process.stdout
): void {
  if (format !== "human" || !disclosure) return;
  const lines: string[] = ["Pre-run disclosure:"];
  if (disclosure.execution) {
    const execution = disclosure.execution;
    const locus =
      execution.locus.known === true
        ? execution.locus.hosted
          ? "MCPJam-hosted"
          : "your own machine"
        : "unknown";
    lines.push(`  Execution: ${execution.engine} · ${locus}`);
    if (execution.models.length > 0) {
      for (const model of execution.models) {
        const destination = model.byok?.baseUrlHost
          ? model.byok.baseUrlHost
          : model.rail.managed
          ? `${model.rail.possibleDestinations.join(" or ")} (currently: ${
              model.rail.outcomeIfRunNow.destination
            })`
          : model.tenantEgress;
        lines.push(`  Model: ${model.modelId} — ${destination}`);
      }
    } else if (execution.modelsUnresolved) {
      lines.push(
        `  Models: not derivable — ${execution.modelsUnresolved.reason}`
      );
    }
    if (execution.sandbox.engaged) {
      lines.push(`  Sandbox: engaged (${execution.sandbox.vendor ?? "?"})`);
    }
  } else if (disclosure.executionAbsence) {
    const { kind, reason } = disclosure.executionAbsence;
    lines.push(
      kind === "ingested-run"
        ? `  Execution: none — this run was ingested, MCPJam did not execute it (${reason})`
        : `  Execution: not yet resolved — this run WILL execute and WILL call models, they are just not derivable yet (${reason})`
    );
  }
  // `capture` is ALWAYS present, regardless of `execution`/`executionAbsence`
  // — it is what happens to content once it exists, not a fact about whether
  // this run executed. This is the human's only pre-launch view (the
  // standalone disclosure command is deliberately excluded), so a
  // consequential setting like a non-DLP redaction module or a captureLevel
  // of "full" must not be silently absent from the printed block.
  lines.push(
    `  Capture: ${disclosure.capture.captureLevel} · reporting ${disclosure.capture.reportingMode}`
  );
  lines.push(
    `  Redaction: ${disclosure.capture.redaction.kind}` +
      (disclosure.capture.redaction.isDlp
        ? ""
        : ` — NOT a DLP system (${disclosure.capture.redaction.limitation})`)
  );
  // A separate question from at-rest redaction. Older backends omit it, and
  // then nothing is printed rather than a guess.
  const providerRetention = disclosure.capture.redaction.providerRetention;
  if (providerRetention) {
    // Read off the flags themselves, never inferred from the field existing:
    // a backend that relaxed either one must not still print "required".
    const noTraining =
      providerRetention.openrouter.data_collection === "deny" &&
      providerRetention.gateway.disallowPromptTraining;
    const policy = providerRetention.zeroDataRetention
      ? noTraining
        ? "zero data retention and no training required"
        : "zero data retention required, training NOT restricted"
      : noTraining
      ? "no training required, zero data retention NOT required"
      : "zero data retention and training NOT restricted";
    lines.push(
      `  Analysis providers: ${policy} on platform-key analysis calls` +
        (providerRetention.notAppliedTo.length > 0
          ? ` — NOT applied to: ${providerRetention.notAppliedTo.join("; ")}`
          : "")
    );
  }
  lines.push(
    `  Export defaults: ${
      disclosure.capture.exportDefaults.includeContent
        ? "includes content"
        : "excludes content"
    } (${disclosure.capture.exportDefaults.note})`
  );
  const firingAnalysis = disclosure.analysis.filter(
    (touchpoint) => typeof touchpoint.fires === "string"
  );
  if (firingAnalysis.length > 0) {
    // One line PER touchpoint — different touchpoints can have different
    // destinations, and pooling them under the first one's would misattribute
    // where the others' evidence actually goes.
    for (const touchpoint of firingAnalysis) {
      // "fires automatically" vs "fires only if asked" are different consent
      // stories — one sends evidence the moment the run completes, with no
      // further action from anyone; the other only on request. A surface
      // whose whole job is telling people what happens before they agree to
      // it must not flatten that distinction just because both cases "fire".
      const firesLabel =
        touchpoint.fires === "auto-on-completion"
          ? "fires automatically on completion"
          : "fires only if explicitly requested";
      lines.push(
        `  Analysis: ${
          touchpoint.label
        } ${firesLabel}, may send evidence to ${touchpoint.destinations.join(
          ", "
        )}`
      );
    }
  } else {
    lines.push(
      "  Analysis: no analyzer/judge touchpoint can fire for this run"
    );
  }
  lines.push(
    disclosure.retention.effectiveToday === "kept-indefinitely"
      ? "  Retention: kept indefinitely"
      : `  Retention: swept after ${
          disclosure.retention.policyDays ?? "?"
        } day(s)`
  );
  lines.push(
    disclosure.region.stated
      ? `  Region: ${disclosure.region.value}`
      : "  Region: not stated"
  );
  const engaged = disclosure.subprocessors.filter((entry) => entry.engaged);
  if (engaged.length > 0) {
    lines.push(
      `  Subprocessors: ${engaged.map((entry) => entry.vendor).join(", ")}`
    );
  }
  stream.write(`${lines.join("\n")}\n`);
}

/**
 * Print a deep link to a run, after the command's own machine-readable
 * output.
 *
 * HUMAN FORMAT ONLY, and written separately rather than folded into
 * `writeResult`: that helper is format-generic and its `--format json` bytes
 * are a contract scripts parse. A trailing prose line would break every one
 * of them, so the gate lives here at the call site.
 *
 * Uses the current `/evaluate` run URL from the shared permalink builder.
 */
function writeRunLink(
  format: string,
  webOrigin: string,
  run: { projectId?: string; suiteId?: string; runId?: string }
): void {
  if (format !== "human") return;
  const suiteId = run.suiteId?.trim();
  const runId = run.runId?.trim();
  const projectId = run.projectId?.trim();
  if (!suiteId || !runId || !projectId) return;
  let permalink: PlatformPermalink;
  try {
    permalink = buildAppPermalink(
      {
        type: "eval_run",
        id: runId,
        parent: { type: "eval_suite", id: suiteId },
        projectId,
      },
      { appOrigin: webOrigin }
    );
  } catch {
    // A convenience line may never fail a command that already succeeded.
    return;
  }
  process.stdout.write(`View: ${permalink.url}\n`);
}

/** Judge keys the CLI knows how to label, in the order it prints them. */
const JUDGE_LABELS: ReadonlyArray<[string, string]> = [
  ["goalCompletion", "goal completion"],
  ["groundedness", "groundedness"],
];

/**
 * One line per judge that has actually been asked to grade this run.
 *
 * Human format only — `--format json` output stays byte-identical, and the
 * full `judges` envelope is in the JSON either way. A judge nobody requested
 * prints NOTHING rather than a "not requested" line each: the absence is the
 * answer, and enumerating every judge the platform could run would turn a
 * status read into a catalog.
 */
function writeJudgeSummary(format: string, judges: unknown): void {
  if (format !== "human" || !judges || typeof judges !== "object") return;
  for (const [key, label] of JUDGE_LABELS) {
    const judge = (judges as Record<string, any>)[key];
    const status = judge?.status;
    // null/absent = never requested.
    if (!status) continue;
    if (status !== "completed") {
      const code =
        typeof judge.errorCode === "string" ? ` (${judge.errorCode})` : "";
      process.stdout.write(`Judge ${label}: ${status}${code}\n`);
      continue;
    }
    const cases: any[] = Array.isArray(judge.cases) ? judge.cases : [];
    if (cases.length === 0) {
      // A completed judge with no cases graded nothing — its summary says why,
      // and "0/0 passed" would bury that behind a number.
      const why =
        typeof judge.summary === "string" ? judge.summary : "nothing graded";
      process.stdout.write(`Judge ${label}: ${why}\n`);
      continue;
    }
    const passed = cases.filter((c) => c?.passed === true).length;
    const at =
      typeof judge.threshold === "number"
        ? ` at threshold ${judge.threshold}`
        : "";
    const model =
      typeof judge.modelUsed === "string" ? ` — ${judge.modelUsed}` : "";
    process.stdout.write(
      `Judge ${label}: ${passed}/${cases.length} passed${at}${model}\n`
    );
  }
}

/**
 * Read a suite definition file by literal path (or `-` for stdin). Unlike the
 * `@file` convention in json-input.ts, `--file` points at a real path — the
 * common affordance for a JSON document on disk.
 */
function readFileOrStdin(value: string, label: string): string {
  try {
    return value === "-"
      ? readFileSync(0, "utf8")
      : readFileSync(value, "utf8");
  } catch (error) {
    throw usageError(`Failed to read ${label} "${value}".`, {
      source: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Build the create_eval_suite input from a JSON suite definition (via --file
 * or --json) plus scalar flag overrides, then validate it against the
 * operation's own schema so errors surface as usage errors before any network
 * call.
 */
function loadSuiteDefinition(options: CreateOptions): CreateEvalSuiteInput {
  if (options.file !== undefined && options.json !== undefined) {
    throw usageError("Provide either --file or --json, not both.");
  }

  let base: unknown = {};
  if (options.file !== undefined) {
    const text = readFileOrStdin(options.file, "--file");
    if (text.trim() === "") {
      throw usageError("--file input is empty.");
    }
    if (looksLikeVersionedSuiteFile(text)) {
      throw usageError(
        "That looks like a versioned suite file. Use `eval run --file` to upload and run it."
      );
    }
    try {
      base = JSON.parse(text);
    } catch (error) {
      throw usageError("--file must contain valid JSON.", {
        source: error instanceof Error ? error.message : String(error),
      });
    }
  } else if (options.json !== undefined) {
    base = new JsonInputContext().parseJsonInputRecord(options.json, "--json");
  }

  if (base === undefined || base === null) {
    base = {};
  }
  if (typeof base !== "object" || Array.isArray(base)) {
    throw usageError("Suite definition must be a JSON object.");
  }
  if ("schemaVersion" in (base as Record<string, unknown>)) {
    throw usageError(
      "That looks like a versioned suite file. Use `eval run --file` to upload and run it."
    );
  }

  const clientAttachments = clientSelectorOf<string[]>(options);
  const merged = {
    ...(base as Record<string, unknown>),
    ...(options.project !== undefined ? { project: options.project } : {}),
    ...(options.name !== undefined ? { name: options.name } : {}),
    ...(options.model !== undefined ? { model: options.model } : {}),
    ...(options.provider !== undefined ? { provider: options.provider } : {}),
    ...(options.server !== undefined ? { servers: options.server } : {}),
    // `create_eval_suite` still names the field `hosts`; the FLAG is the
    // product noun either way.
    ...(clientAttachments !== undefined ? { hosts: clientAttachments } : {}),
  };

  const parsed = createEvalSuiteOperation.inputSchema.safeParse(merged);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw usageError(`Invalid suite definition: ${detail}`);
  }
  return parsed.data;
}

/** Read a partial JSON body object from --file / --json (or {} when absent). */
function loadBodyObject(options: {
  file?: string;
  json?: string;
}): Record<string, unknown> {
  if (options.file !== undefined && options.json !== undefined) {
    throw usageError("Provide either --file or --json, not both.");
  }
  let base: unknown = {};
  if (options.file !== undefined) {
    const text = readFileOrStdin(options.file, "--file");
    if (text.trim() === "") throw usageError("--file input is empty.");
    try {
      base = JSON.parse(text);
    } catch (error) {
      throw usageError("--file must contain valid JSON.", {
        source: error instanceof Error ? error.message : String(error),
      });
    }
  } else if (options.json !== undefined) {
    base = new JsonInputContext().parseJsonInputRecord(options.json, "--json");
  }
  if (base === undefined || base === null) base = {};
  if (typeof base !== "object" || Array.isArray(base)) {
    throw usageError("Body must be a JSON object.");
  }
  return base as Record<string, unknown>;
}

/**
 * Operation schemas still require `project`. Cloud CLI fills that later
 * from `--project` / env / link / automatic, so callers that validate
 * before `executeOp` must drop the requirement.
 */
function schemaWithOptionalProject<TInput>(
  schema: PlatformOperation<TInput, unknown>["inputSchema"]
): PlatformOperation<TInput, unknown>["inputSchema"] {
  const objectSchema = schema as {
    shape?: Record<string, unknown>;
    partial?: (mask: {
      project: true;
    }) => PlatformOperation<TInput, unknown>["inputSchema"];
  };
  if (
    objectSchema.shape !== undefined &&
    "project" in objectSchema.shape &&
    typeof objectSchema.partial === "function"
  ) {
    return objectSchema.partial({ project: true });
  }
  return schema;
}

/** Validate a merged input object against an operation's schema (usage error on failure). */
function validateOpInput<TInput>(
  op: PlatformOperation<TInput, unknown>,
  raw: unknown,
  extras: { projectOptional?: boolean } = {}
): TInput {
  const schema = extras.projectOptional
    ? schemaWithOptionalProject(op.inputSchema)
    : op.inputSchema;
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw usageError(`Invalid input: ${detail}`);
  }
  return parsed.data as TInput;
}

/**
 * Default deadline for a hosted eval operation.
 *
 * One timer covers the WHOLE operation, not each request inside it: the
 * abort controller wraps the entire callback, which for a file sync is
 * several round trips. (The message it raises says "Request timed out",
 * which is its own small lie and is why this comment exists.)
 *
 * The program's `--timeout` defaults to 30s, which is right for what it was
 * written for: one MCP probe against a local server. A hosted eval call is not
 * that. Syncing a suite file resolves the project, negotiates the vocabulary,
 * validates every authored tool reference against the live server, writes the
 * cases and then launches — several round trips, the slowest of which is bound
 * by someone else's server. It finishes well inside 30s from a warm laptop and
 * exceeded it on a cold CI runner, which failed `eval run --file` with a bare
 * TIMEOUT on the workflow our own CI docs teach.
 *
 * An explicit `--timeout` still wins; `getGlobalOptions` keys off the option's
 * SOURCE, so this only applies when the caller said nothing.
 */
const EVAL_REQUEST_TIMEOUT_MS = 120_000;

/**
 * `getGlobalOptions` for every hosted eval command.
 *
 * Exists so a new subcommand cannot inherit the 30s probe default by writing
 * the obvious thing. A test forbids a bare `evalGlobalOptions(command)` in this
 * file for exactly that reason.
 */
function evalGlobalOptions(command: Command) {
  return getGlobalOptions(command, EVAL_REQUEST_TIMEOUT_MS);
}

/** Run an operation with a pre-validated input and print the result. */
async function executeOp<TInput, TOutput>(
  op: PlatformOperation<TInput, TOutput>,
  input: TInput,
  options: PlatformOptions & { project?: string },
  command: Command
): Promise<void> {
  const globalOptions = evalGlobalOptions(command);
  const inputProject =
    options.project === undefined &&
    typeof (input as { project?: unknown }).project === "string"
      ? (input as { project: string }).project
      : undefined;
  const resolved = resolveCloudProjectArgs(options, { inputProject });
  const filled = { ...(input as TInput & { project?: string }) };
  delete filled.project;
  if (resolved.project !== undefined) {
    filled.project = resolved.project;
  }
  const result = await runPlatformCommand(
    platformOptionsOf(command),
    globalOptions.timeout,
    ({ client, signal }) => op.execute(filled as TInput, { client, signal }),
    {
      projectScope: resolved.projectScope,
      quiet: globalOptions.quiet,
    }
  );
  if (result !== undefined) writeResult(result, globalOptions.format);
}

/**
 * Parse grading flags before any request. The canonical planner maps these
 * edits to the current scope's fields and units after reading the suite.
 * --min-accuracy retains its raw suite-wide percentage compatibility field.
 */
function applyGradingFlags(
  options: Record<string, any>,
  settings: Record<string, any>
): EvalGradingPolicyEdit {
  const edit: EvalGradingPolicyEdit = {};
  if (
    options.minAccuracy !== undefined &&
    options.passThreshold !== undefined
  ) {
    throw usageError(
      "Use either --min-accuracy or --pass-threshold, not both: --min-accuracy is one suite-wide percentage over the whole run and --pass-threshold is the fraction each case must pass on its own. They are different criteria, not two units of one number."
    );
  }
  if (options.minIterations !== undefined && options.iterations !== undefined) {
    throw usageError(
      "Use either --min-iterations or --iterations, not both: --min-iterations is a floor that raises a case's own count and --iterations is the default that replaces it."
    );
  }
  if (options.minAccuracy !== undefined) {
    const percent = Number(options.minAccuracy);
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
      throw usageError("--min-accuracy must be a percentage from 0 to 100.");
    }
    settings.minimumAccuracy = percent;
  }
  if (options.passThreshold !== undefined) {
    const fraction = Number(options.passThreshold);
    // A FRACTION. `--pass-threshold 90` would reach the wire as a 9000%
    // per-case bar, which the route refuses — but only after the request, and
    // the error would name a field the caller did spell correctly.
    if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) {
      throw usageError(
        "--pass-threshold must be a fraction from 0 to 1 (0.9, not 90)."
      );
    }
    edit.passThreshold = fraction;
  }
  if (options.minIterations !== undefined) {
    if (options.minIterations === "off") {
      // NULL, not undefined. `undefined` is "leave this alone" all the way
      // down the stack, so writing it here would make `--min-iterations off`
      // a no-op that reports success.
      edit.minimumIterations = null;
    } else {
      const floor = Number(options.minIterations);
      if (!Number.isInteger(floor) || floor < 1 || floor > 10) {
        throw usageError(
          '--min-iterations must be a whole number from 1 to 10, or "off".'
        );
      }
      edit.minimumIterations = floor;
    }
  }
  if (options.iterations !== undefined) {
    const count = Number(options.iterations);
    if (!Number.isInteger(count) || count < 1 || count > 100) {
      throw usageError("--iterations must be a whole number from 1 to 100.");
    }
    edit.iterations = count;
  }
  return edit;
}

/** Merge `eval update` flags onto an optional --file/--json suite-update body. */
function buildSuiteUpdateInput(options: Record<string, any>): {
  input: Record<string, unknown>;
  edit: EvalGradingPolicyEdit;
} {
  const input: Record<string, any> = { ...loadBodyObject(options) };
  input.suite = options.suite;
  if (options.project !== undefined) input.project = options.project;
  if (options.name !== undefined) input.name = options.name;
  if (options.description !== undefined)
    input.description = options.description;
  if (options.server !== undefined)
    input.environment = {
      ...(input.environment ?? {}),
      servers: options.server,
    };
  if (options.computerImage !== undefined) {
    input.environment = {
      ...(input.environment ?? {}),
      // NULL, not undefined — `off` has to reach the wire as an explicit
      // clear, and omitting the servers alongside it preserves them.
      computerEnvironment:
        options.computerImage === "off" ? null : options.computerImage,
    };
  }
  const clientAttachments = clientSelectorOf<string[]>(options);
  if (clientAttachments !== undefined) {
    // The flag REPLACES the body's list, as it always did when both spelled it
    // `hosts`. Now that the flag writes `clients`, a body carrying `hosts` has
    // to be dropped: leaving both would send two replace-all attachment lists
    // and the operation refuses that — so a --file body that used to be
    // overridden would start failing instead.
    delete input.hosts;
    input.clients = clientAttachments.map((client: string) => ({ client }));
  }

  const exec = { ...(input.executionConfig ?? {}) };
  if (options.model !== undefined) exec.model = options.model;
  if (options.systemPrompt !== undefined)
    exec.systemPrompt = options.systemPrompt;
  if (options.temperature !== undefined)
    exec.temperature = Number(options.temperature);
  if (options.modelSelection !== undefined)
    exec.modelSelection = parseModelSelectionFlag(options.modelSelection);
  const reasoningEffort = effortShorthand(options);
  if (reasoningEffort !== undefined) exec.reasoningEffort = reasoningEffort;
  if (Object.keys(exec).length > 0) input.executionConfig = exec;

  const settings = { ...(input.settings ?? {}) };
  // Compatibility percentage stays on the raw body; other edits use the planner.
  const edit = applyGradingFlags(options, settings);
  // Flags override the corresponding body values even when the planned edit
  // is unchanged and therefore produces no settings patch.
  if (edit.passThreshold !== undefined) {
    delete settings.passThreshold;
    delete settings.minimumAccuracy;
  }
  if (edit.iterations !== undefined) delete settings.repetitions;
  if (edit.minimumIterations !== undefined) delete settings.minimumIterations;
  const mo = { ...(settings.matchOptions ?? {}) };
  if (options.toolCallOrder !== undefined)
    mo.toolCallOrder = options.toolCallOrder;
  if (options.arguments !== undefined) mo.arguments = options.arguments;
  if (options.extraToolCalls !== undefined)
    mo.extraToolCalls =
      options.extraToolCalls === "unlimited"
        ? "unlimited"
        : Number(options.extraToolCalls);
  if (Object.keys(mo).length > 0) settings.matchOptions = mo;
  const judge = { ...(settings.judge ?? {}) };
  if (options.judge !== undefined) {
    if (options.judge !== "on" && options.judge !== "off") {
      throw usageError('--judge must be "on" or "off".');
    }
    // ONE switch, matching the app's LLM-as-Judge toggle, which binds to
    // `enabled && autoRun`. Writing `enabled` alone changes nothing a user
    // can observe: it already defaults on, and the grader gates on `autoRun`.
    // "Turn the judge on" means "grade my runs", so both flip together.
    judge.enabled = options.judge === "on";
    judge.autoRun = options.judge === "on";
  }
  if (options.judgeModel !== undefined) judge.model = options.judgeModel;
  if (options.judgeThreshold !== undefined) {
    judge.threshold = parseJudgeThreshold(options.judgeThreshold);
  }
  if (Object.keys(judge).length > 0) settings.judge = judge;
  if (Object.keys(settings).length > 0) input.settings = settings;
  else delete input.settings;

  return { input, edit };
}

/**
 * `--judge-threshold`, coerced and bounded. Shared by `eval update` and
 * `eval judge`: two copies of a range check are two places to update when the
 * range moves, and the second copy is the one that gets forgotten.
 */
function parseJudgeThreshold(raw: string): number {
  // Reject blank BEFORE coercing: `Number("")` and `Number("   ")` are both
  // `0`, which is a perfectly valid threshold — so an empty flag would sail
  // through the range check below and silently set "every case passes"
  // (`passed = score >= 0`). A refusal is the only honest answer to a flag
  // whose value the caller never supplied.
  const normalized = raw.trim();
  const threshold = normalized === "" ? Number.NaN : Number(normalized);
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw usageError("--judge-threshold must be a number between 0 and 1.");
  }
  return threshold;
}

/**
 * Hyphens on the flag, underscores on the wire: the flag reads like every other
 * CLI value, and the API keeps the platform's own spelling. Both spellings are
 * accepted so a caller echoing back an API value is not punished for it.
 */
const OUTAGE_POLICY_BY_FLAG = new Map([
  ["fail-open", "fail_open"],
  ["fail-closed", "fail_closed"],
  ["fail_open", "fail_open"],
  ["fail_closed", "fail_closed"],
]);

/** Merge a --file/--json case body with the selectors (+ optional --title). */
const FAIL_ON_TOOL_ERROR_OPT =
  "Whether a tool call that returns an error fails the case (true or false; default true)";

function buildCaseInput(
  options: Record<string, any>,
  opts: { requireCase: boolean }
): Record<string, unknown> {
  const input: Record<string, any> = { ...loadBodyObject(options) };
  if (options.project !== undefined) input.project = options.project;
  input.suite = options.suite;
  if (opts.requireCase) input.case = options.case;
  if (options.title !== undefined) input.title = options.title;
  if (options.inputAnswers !== undefined) {
    input.inputAnswers = parseInputAnswersOption(options.inputAnswers);
  }
  if (options.failOnToolError !== undefined) {
    if (
      options.failOnToolError !== "true" &&
      options.failOnToolError !== "false"
    ) {
      throw usageError("--fail-on-tool-error takes true or false.");
    }
    input.failOnToolError = options.failOnToolError === "true";
  }
  return input;
}

/**
 * `--input-answers '[{"action":"accept","content":{"name":"Ada"}}]'`. A JSON
 * array of replies, or `null` to clear them on an update. Malformed JSON is a
 * usage error naming the flag, as for `--match-options`; the op's own schema
 * then checks each reply.
 */
function parseInputAnswersOption(raw: string): unknown[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw usageError(
      `--input-answers must be valid JSON: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
  if (parsed !== null && !Array.isArray(parsed)) {
    throw usageError(
      "--input-answers must be a JSON array of replies, or null to clear them."
    );
  }
  return parsed;
}

/** A screenshot entry as emitted in JSON output (and after an optional save). */
type ScreenshotItem = RenderedScreenshot & { savedTo?: string };

/**
 * Fetch raw artifact bytes (screenshot PNG or replay `.webm`) for a resolved
 * URL, bounded by the request timeout. `kind` only shapes the error wording.
 */
/** Fetch raw image bytes for a screenshot URL, bounded by the request timeout. */
function fetchScreenshotBytes(
  url: string,
  timeoutMs: number
): Promise<Uint8Array> {
  return fetchArtifactBytes(url, timeoutMs, "screenshot");
}

/**
 * Resolve where a screenshot should be written for `--out`. A path that is (or
 * looks like) a directory gets a generated per-render filename; otherwise the
 * literal path is used — but only when saving a single image, so multiple
 * renders never overwrite one file.
 */
function resolveScreenshotPath(
  out: string,
  shot: RenderedScreenshot,
  index: number,
  total: number
): string {
  const looksLikeDir =
    out.endsWith("/") || (existsSync(out) && statSync(out).isDirectory());
  if (looksLikeDir) {
    return join(out, screenshotFilename(shot, index));
  }
  if (total > 1) {
    throw usageError(
      "--out must be a directory when the iteration rendered multiple screenshots."
    );
  }
  return out;
}

/**
 * Where `--video` writes the iteration's recording, next to its screenshots.
 *
 * A DIRECTORY is required, and that is not an arbitrary restriction: `--out`
 * may name a single file when the iteration rendered exactly one screenshot,
 * and there is nowhere to put a second artifact beside it. Refused with the
 * remedy rather than silently overwriting the screenshot with a video.
 *
 * Named for the ITERATION — one recording per iteration — with the extension
 * the recorder that made it implies. A file named for the wrong container is
 * one a player refuses before it has read a byte.
 */
function resolveIterationVideoPath(
  out: string,
  iterationId: string,
  meta: IterationVideoMeta | undefined
): string {
  const safeId = iterationId.replace(/[^a-zA-Z0-9_-]+/g, "-") || "iteration";
  return join(out, `${safeId}.${iterationVideoExtension(meta)}`);
}

/**
 * `--video` needs somewhere to put a SECOND file, so `--out` names a directory.
 *
 * Checked BEFORE anything is downloaded. The screenshot loop tolerates an
 * `--out` that names a single file, so without this the command would fetch
 * every PNG, write them, and only then refuse — leaving the caller with half
 * the evidence and an error. And a path that does not exist yet is the
 * ORDINARY way to ask for an output directory (`--out ./evidence`): only an
 * existing non-directory is a real conflict.
 */
function requireVideoOutDirectory(out: string): void {
  if (existsSync(out) && !statSync(out).isDirectory()) {
    throw usageError(
      `--out must be a directory when --video is set (${out} is a file), so the recording can be saved beside the screenshots.`
    );
  }
  mkdirSync(out, { recursive: true });
}

/** A recording saved beside an iteration's screenshots. */
type SavedIterationVideo = {
  videoUrl: string;
  savedTo: string;
  videoMeta?: IterationVideoMeta;
};

/** Commander collector for a repeatable `--flag value` option. */
function collectRepeatable(value: string, previous: string[]): string[] {
  return [...previous, value];
}

// 30-minute eval run default plus grading extension headroom.
const DEFAULT_RUN_WAIT_TIMEOUT_MS = 35 * 60_000;
const RUN_POLL_INTERVAL_MS = 3000;

/**
 * How much longer a run held for its gating judge earns.
 *
 * The backend's hold has a 30-minute deadline and a sweep that ends it; one
 * minute of slack covers the sweep landing after the deadline. Separate from
 * the wait budget because the two bound different things: the budget bounds how
 * long the TRIALS may take, and no author picked it with a judge in mind.
 */
const GRADING_WAIT_EXTENSION_MS = 31 * 60_000;

/**
 * A positively identified missing gate route — never a 404 envelope, which
 * would mean the run is not visible and is not proof the suite has no policy.
 */
function isSuiteGateRouteUnsupported(error: unknown): boolean {
  if (!isPlatformApiError(error)) return false;
  return (
    error.code === "FEATURE_NOT_SUPPORTED" ||
    error.code === "NOT_IMPLEMENTED" ||
    error.status === 501 ||
    error.status === 405 ||
    (error.status === 404 && error.codeSource === "status")
  );
}

/**
 * An enveloped `NOT_FOUND` from the gate route, on a run this command ALREADY
 * fetched.
 *
 * The route answers `not_configured` with a 200, so a 404 here is never "the
 * suite has no policy". It is either a router that does not know the path (an
 * older deployment whose catch-all still speaks the v1 envelope) or a run that
 * vanished between two calls — and the base report was already measured from
 * the run we did fetch. Neither is a verdict, so both skip the section rather
 * than turning a measured pass into an infrastructure answer.
 */
function isSuiteGateReportAbsent(error: unknown): boolean {
  if (!isPlatformApiError(error)) return false;
  return error.status === 404;
}

/**
 * Poll a run to a terminal status.
 *
 * The extension is granted ONCE, on first observing `grading`. A run held for
 * its judge has finished every trial — the wait budget the caller chose bounded
 * the trials, and letting it expire during the hold would report a run whose
 * verdict is minutes away as a timeout, which is an infrastructure answer to a
 * question the platform is about to answer properly.
 *
 * An EXPLICIT `--wait-timeout` is honoured strictly (`gradingExtensionMs: 0`):
 * a caller who named a budget meant it, and silently spending 31 more minutes
 * of a CI job's wall clock is not a favour.
 */
async function waitForEvalRun(
  client: Pick<PlatformApiClient, "getEvalRun">,
  signal: AbortSignal,
  projectId: string,
  runId: string,
  deadline: number,
  gradingExtensionMs = 0
) {
  let extended = false;
  let run = await client.getEvalRun({ projectId, runId }, { signal });
  while (!isEvalRunTerminalStatus(run.status)) {
    if (run.status === "grading" && !extended && gradingExtensionMs > 0) {
      extended = true;
      deadline = Math.max(deadline, Date.now() + gradingExtensionMs);
    }
    if (Date.now() >= deadline) {
      throw operationalError(
        `Eval run "${runId}" is still ${run.status} after waiting for completion.`
      );
    }
    await new Promise((resolve) => setTimeout(resolve, RUN_POLL_INTERVAL_MS));
    run = await client.getEvalRun({ projectId, runId }, { signal });
  }
  return run;
}

function launchFailureCases(
  result: RunEvalSuiteResult
): StructuredCaseResult[] {
  return result.targets.flatMap((target, index) => {
    if (target.status !== "failed") return [];
    const targetName =
      target.environment?.name ?? target.host?.name ?? `target ${index + 1}`;
    return [
      {
        id: `launch:${index + 1}`,
        title: `${targetName}: launch`,
        category: "launch",
        passed: false,
        error: target.error.message,
        // `errorCode`, not `code`: the telemetry redactor treats any key
        // normalizing to "code" as a possible OAuth authorization code and
        // keeps only SCREAMING_SNAKE values. The v1 API's launch failures are
        // lowercase snake_case (`billing_limit_reached`, `rate_limited`), so
        // under the shorter name every one of them reached the CI artifact as
        // "[REDACTED]" — the out-of-credits case included.
        details: { errorCode: target.error.code },
      },
    ];
  });
}

function gateReportCase(
  report: GateReport,
  baselineProvenance?: Record<string, unknown>
): StructuredCaseResult {
  const waived = report.outcome === "waived";
  // A WAIVED gate did not block the build, so it must not inflate the
  // artifact's failure count — a JUnit file whose failure count contradicts
  // the exit code sends a CI job red on the strength of the very thing that
  // was waived. It is still not reported as a plain pass: `waiver` below makes
  // the JUnit renderer emit `<skipped>` instead of a bare passing testcase,
  // the HTML renderer give it its own section, and the title say so outright.
  const passed = report.outcome === "passed" || waived;
  return {
    id: "gate",
    title: waived ? "Eval gate (WAIVED)" : "Eval gate",
    category: "gate",
    passed,
    // Only a real FAILED gate is a confirmed regression. `incomplete` and
    // `usage_error` still fail this row (nothing was established either
    // way), but reporting them as `breaking` — the same class a genuine
    // failure gets — would claim a defect the run never observed. Mirrors
    // `gateCase` in sdk/src/run-compare.ts.
    classification:
      report.outcome === "failed"
        ? "breaking"
        : // A waived gate is `informational`, NOT `non_breaking`. It really did
        // fail; `non_breaking` would claim the run observed no breaking change,
        // which is the opposite of what happened.
        waived
        ? "informational"
        : passed
        ? "non_breaking"
        : "informational",
    // The failing verdicts are carried on a WAIVED case too. The waiver
    // explains why the build was not blocked; it is not a reason to stop
    // saying what failed.
    ...(passed && !waived
      ? {}
      : {
          error: report.verdicts
            .filter(
              (verdict) =>
                verdict.status !== "passed" && verdict.status !== "waived"
            )
            .map((verdict) => verdict.message)
            .join("; "),
        }),
    ...(report.waiver
      ? {
          waiver: {
            id: report.waiver.id,
            reason: report.waiver.reason,
            expiresAt: report.waiver.expiresAt,
            createdAt: report.waiver.createdAt,
            createdBy: report.waiver.createdBy,
            createdByEmail: report.waiver.createdByEmail,
            policySnapshot: report.waiver.policySnapshot,
          },
        }
      : {}),
    // The baseline provenance rides along on the case row too, not only in
    // the report's top-level metadata: `--reporter junit-xml` has no other
    // place to carry it, and a regression visible in the exit code but
    // absent from the artifact is a reporting bug.
    details: baselineProvenance
      ? { ...report, baseline: baselineProvenance }
      : report,
  };
}

// 30-minute eval run default plus grading extension headroom.
const DEFAULT_GATE_WAIT_TIMEOUT_MS = 35 * 60_000;

async function runEvalGate(
  options: PlatformOptions &
    EvalGateOptions & {
      project?: string;
      /**
       * Optional at the TYPE level only. `gate` cannot mark it required in
       * commander without breaking `gate waive`/`gate unwaive` dispatch, so
       * absence is refused below — with the same exit 2 commander would have
       * produced.
       */
      run?: string;
      wait?: boolean;
      waitTimeout?: string;
      reporter?: string;
      out?: string;
      /**
       * Commander models `--no-gating-score-errors` as the NEGATION of an
       * implicit `--gating-score-errors`, so the field is `gatingScoreErrors`
       * and it is `false` exactly when the user passed the flag. Reading it any
       * other way silently enables the gate on every invocation.
       */
      gatingScoreErrors?: boolean;
      /**
       * Commander models `--no-suite-policy` as the NEGATION of an implicit
       * `--suite-policy`, so the field is `suitePolicy` and it is `false`
       * exactly when the user passed the flag.
       */
      suitePolicy?: boolean;
    },
  command: Command
): Promise<void> {
  const globalOptions = evalGlobalOptions(command);
  // Enforced here rather than by commander — see the option's declaration. A
  // usage error, so the exit code is 2 exactly as it was when commander did
  // the checking, and it is raised before any flag parsing spends a request.
  const runId = options.run?.trim();
  if (!runId) {
    throw usageError("--run <id> is required. Pass the eval run to gate.");
  }
  const reporter = parseReporterFormat(options.reporter);
  const needsReport = reporter !== undefined || options.out !== undefined;
  const policy = policyFromOptions({
    ...options,
    noGatingScoreErrors: options.gatingScoreErrors === false,
  });
  // Parsed and validated BEFORE any network call, like `eval compare`'s own
  // policy: a malformed baseline flag exits 2 without spending a request.
  // The NORMALIZED value is what travels downstream — the raw one is never
  // read again, so a whitespace-padded but otherwise valid `--baseline`
  // cannot slip past validation and then fail to resolve on the wire.
  const baseline = resolveBaselineSelector({
    baseline: options.baseline,
    baselineSha: options.baselineSha,
    runId,
  });
  const comparePolicy = comparePolicyFromGateOptions(options);
  const waitTimeoutMs =
    options.waitTimeout !== undefined
      ? parsePositiveInteger(options.waitTimeout, "--wait-timeout")
      : DEFAULT_GATE_WAIT_TIMEOUT_MS;
  // Zero when the caller named their own budget: they meant it.
  const gradingExtensionMs =
    options.waitTimeout !== undefined ? 0 : GRADING_WAIT_EXTENSION_MS;
  const resolved = resolveCloudProjectArgs(options);

  let decisionSummary: EvalRunDecisionSummary | undefined;
  let resolvedProjectId: string | undefined;
  let outcome: {
    report: GateReport;
    run?: PlatformEvalRun;
    iterations?: PlatformEvalIteration[];
    iterationsComplete?: boolean;
    iterationError?: string;
    baselineProvenance?: Record<string, unknown>;
  };
  try {
    outcome = await runPlatformCommand(
      platformOptionsOf(command),
      // The extension rides in the OUTER budget too: that budget aborts the
      // whole command, so an inner deadline pushed past it would never be
      // reached.
      Math.max(
        globalOptions.timeout,
        options.wait ? waitTimeoutMs + gradingExtensionMs : 0
      ),
      async ({ client, signal }) => {
        const projects = await client.listProjects({}, { signal });
        const resolution = resolveProject(projects.items, resolved.project);
        if (!resolution.ok) {
          throw usageError(
            appendProjectLinkHint(resolution.message, resolved.projectScope)
          );
        }
        const project = resolution.project;
        resolvedProjectId = project.id;
        let deadline = Date.now() + waitTimeoutMs;
        let gradingExtended = false;
        let run = await client.getEvalRun(
          { projectId: project.id, runId },
          { signal }
        );

        while (!isEvalRunTerminalStatus(run.status)) {
          // Granted once, on first seeing the hold. See `waitForEvalRun`.
          if (
            run.status === "grading" &&
            !gradingExtended &&
            gradingExtensionMs > 0
          ) {
            gradingExtended = true;
            deadline = Math.max(deadline, Date.now() + gradingExtensionMs);
          }
          if (!options.wait) {
            // Without --wait, a still-running run would otherwise be gated on
            // its PARTIAL summary — a confident verdict about an unfinished
            // run. Undecidable, not failed.
            decisionSummary = await readEvalRunDecisionSummary(
              client,
              signal,
              project.id,
              run
            );
            return {
              report: {
                outcome: "incomplete" as const,
                scoreIntegrity: "unknown" as const,
                verdicts: [
                  {
                    gate: "run",
                    status: "non_gateable" as const,
                    message: `run is ${run.status}; pass --wait, or gate it once it finishes`,
                  },
                ],
              },
              run,
            };
          }
          if (Date.now() >= deadline) {
            // A wait timeout is INFRASTRUCTURE, not a verdict: the run may yet
            // pass. Reported as incomplete so it can never read as a
            // regression.
            decisionSummary = await readEvalRunDecisionSummary(
              client,
              signal,
              project.id,
              run
            );
            return {
              report: {
                outcome: "incomplete" as const,
                scoreIntegrity: "unknown" as const,
                verdicts: [
                  {
                    gate: "wait",
                    status: "non_gateable" as const,
                    message: `run still ${run.status} after ${waitTimeoutMs}ms`,
                  },
                ],
              },
              run,
            };
          }
          await new Promise((resolve) => setTimeout(resolve, 3000));
          run = await client.getEvalRun(
            { projectId: project.id, runId },
            { signal }
          );
        }

        let iterations:
          | Awaited<ReturnType<typeof fetchAllIterations>>
          | undefined;
        let iterationError: string | undefined;
        if (needsReport || policyNeedsIterations(policy)) {
          try {
            iterations = await fetchAllIterations(
              client,
              signal,
              project.id,
              runId
            );
          } catch (error) {
            iterationError =
              error instanceof Error ? error.message : String(error);
          }
        }

        if (
          isNonVerdictRunStatus(run.status) ||
          isNonVerdictRunResult(run.result)
        ) {
          decisionSummary =
            iterations && iterationError === undefined
              ? decisionSummaryFromIterations({
                  projectId: project.id,
                  run,
                  iterations,
                })
              : await readEvalRunDecisionSummary(
                  client,
                  signal,
                  project.id,
                  run
                );
          // Cancelled / timed out: the run has not told us the server
          // regressed, it has told us nothing. Same for a policy-2
          // `inconclusive` result, where the platform itself declined to
          // decide and its summary counts are the evidence it rejected.
          return {
            report: {
              outcome: "incomplete" as const,
              scoreIntegrity: "unknown" as const,
              verdicts: [
                {
                  gate: "run",
                  status: "non_gateable" as const,
                  message: isNonVerdictRunResult(run.result)
                    ? "run is inconclusive; no verdict was established"
                    : `run is ${run.status}; no verdict was established`,
                },
              ],
            },
            run,
            iterations: iterations?.items ?? [],
            iterationsComplete: iterations?.complete ?? false,
            ...(iterationError ? { iterationError } : {}),
          };
        }

        // Import evidence, BEFORE any verdict is computed and before
        // `--baseline` gets a chance to merge one in.
        //
        // Early-returned rather than folded into the threshold report because
        // the merge ranks `failed` above `incomplete`: a baseline regression
        // alongside ineligible evidence would surface as exit 1, reporting a
        // measured verdict this run is explicitly not allowed to produce.
        // A waiver cannot reach it either — `applyGateWaiver` refuses to touch
        // `incomplete`, which is the property that keeps import completeness
        // un-overridable.
        if (importEvidenceBlocksGate(run)) {
          decisionSummary =
            iterations && iterationError === undefined
              ? decisionSummaryFromIterations({
                  projectId: project.id,
                  run,
                  iterations,
                })
              : await readEvalRunDecisionSummary(
                  client,
                  signal,
                  project.id,
                  run
                );
          return {
            report: importIneligibleReport(run),
            run,
            iterations: iterations?.items ?? [],
            iterationsComplete: iterations?.complete ?? false,
            ...(iterationError ? { iterationError } : {}),
          };
        }

        // The report counts the iterations that left the recording from any
        // walk it is given, whatever the policy. A legacy run has no verdict
        // summary to count them, so it gets a walk here, and the decision
        // summary below is assembled from that same walk.
        if (!iterations && iterationError === undefined) {
          iterations = await iterationsToCountLeftRecording(
            client,
            signal,
            project.id,
            run
          );
        }
        // Assembled from the walk this gate already paid for, through the
        // canonical assembler. The gate's own verdict is untouched: this
        // EXPLAINS the run, it does not re-decide it, and the summary's verdict
        // comes from the run's own decision rather than from these rows.
        if (iterations) {
          decisionSummary = decisionSummaryFromIterations({
            projectId: project.id,
            run,
            iterations,
          });
        } else {
          // The most common gate — `--min-pass-rate-percent` — is decided off
          // the run's own summary and needs no iteration walk. Read the
          // canonical object for every output mode so JSON and reporter
          // artifacts cannot silently omit it.
          decisionSummary = await readEvalRunDecisionSummary(
            client,
            signal,
            project.id,
            run
          );
        }
        // A failed LOCAL iteration fetch makes the run's own threshold report
        // incomplete, but it says nothing about `/compare`: that endpoint
        // returns its own summary independently, and (absent a latency gate)
        // `evaluateBaselineComparison` never touches these iterations at all.
        // So this is an incomplete THRESHOLD report, not an early return —
        // `--baseline` still gets its chance below, and a real regression
        // there must still merge to `failed` (exit 1) rather than being
        // silently downgraded to `incomplete` (exit 3) by an unrelated fetch
        // hiccup on the other half of the report.
        const thresholdReport = iterationError
          ? {
              outcome: "incomplete" as const,
              scoreIntegrity: "unknown" as const,
              verdicts: [
                {
                  gate: "fetch",
                  status: "non_gateable" as const,
                  message: `could not read the run: ${iterationError}`,
                },
              ],
            }
          : reportForRun(run, iterations, policy);

        // A failed fetch is never "complete", whether or not a report was
        // requested — `!needsReport` is a default for the "nobody asked"
        // case, not for "asked and it broke".
        const iterationsComplete = iterationError
          ? false
          : iterations?.complete ?? !needsReport;

        // Baseline regression gating only makes sense once the run being
        // gated has a verdict of its own; every early return above already
        // skipped this. `--baseline` is optional, so a threshold-only
        // invocation never pays for a `/compare` fetch it did not ask for.
        if (!baseline) {
          return {
            report: thresholdReport,
            run,
            iterations: iterations?.items ?? [],
            iterationsComplete,
            ...(iterationError ? { iterationError } : {}),
          };
        }

        const baselineResult = await evaluateBaselineComparison({
          client,
          signal,
          projectId: project.id,
          runId,
          baseline,
          policy: comparePolicy,
          compareIterations: iterations,
        });

        return {
          report: mergeGateReports(thresholdReport, baselineResult.report),
          run,
          iterations: iterations?.items ?? [],
          iterationsComplete,
          ...(iterationError ? { iterationError } : {}),
          ...(baselineResult.provenance
            ? { baselineProvenance: baselineResult.provenance }
            : {}),
        };
      }
    );
  } catch (error) {
    // A USAGE error (bad project selector, malformed flag) is the author's
    // mistake and keeps its own exit code — mapping it to 3 would tell a CI
    // operator to go looking for an outage that never happened.
    if (
      error instanceof Error &&
      (error as { exitCode?: number }).exitCode === EVAL_GATE_USAGE_EXIT_CODE
    ) {
      throw error;
    }
    // Everything else — network, auth, timeout — is infrastructure. NEVER exit
    // 1: a CI job that fails a release on a flaked request, and calls it a
    // regression, teaches people to ignore the gate.
    const detail = error instanceof Error ? error.message : String(error);
    const report: GateReport = {
      outcome: "incomplete",
      scoreIntegrity: "unknown",
      verdicts: [
        {
          gate: "fetch",
          status: "non_gateable",
          message: `could not read the run: ${detail}`,
        },
      ],
    };
    // `--reporter`/`--out` still need to be honored on an infrastructure
    // failure: a CI step expecting the reporter-selected artifact must not
    // find raw JSON on stdout, or find `--out` never written at all.
    const structured = needsReport
      ? buildEvalRunReport([], {
          cases: [gateReportCase(report)],
          verdict: gateOutcomeVerdict(report.outcome),
        })
      : undefined;
    if (options.out && structured) {
      await writeReporterArtifact(
        options.out,
        reporter ?? "json-summary",
        structured
      );
    }
    if (reporter && structured) {
      writeReporterResult(reporter, structured);
    } else {
      writeResult(
        { gate: report, exitCode: EVAL_GATE_INCOMPLETE_EXIT_CODE },
        globalOptions.format
      );
    }
    setProcessExitCode(EVAL_GATE_INCOMPLETE_EXIT_CODE);
    return;
  }

  // THE WAIVER, folded in after every verdict is settled and before anything
  // is reported.
  //
  // HERE rather than inside the fetch closure, because this must also cover
  // the early returns above (a still-running run, a wait timeout, a cancelled
  // run) — and it must cover them by NOT waiving them: `applyGateWaiver`
  // upgrades only a real `failed` outcome, so an infrastructure condition
  // keeps its exit 3 no matter what waiver is on the run. A waiver granted
  // because the evals regressed is not consent to ship on a network error.
  //
  // The waiver is attached even when it changed nothing, so the artifact names
  // it either way. `outcome` is the only thing that says whether it decided
  // anything.
  const report = applyGateWaiver(
    outcome.report,
    activeWaiverForRun(outcome.run)
  );
  // THE SUITE POLICY, folded in AFTER the base waiver and never waived by
  // it. `--no-suite-policy` skips only this call. A missing route is a
  // documented compatibility skip; any other failure is incomplete — never
  // proof the suite has no policy, and never a green.
  let suiteGate: SuiteGateReportV1 | undefined;
  let suiteGateSkip: string | undefined;
  // Widened on purpose: the composed vocabulary carries `unavailable`, which
  // the flag/base report never produces but the type union does.
  let composedOutcome: SuiteGateComposedOutcome = report.outcome;
  if (options.suitePolicy !== false && resolvedProjectId) {
    const fetched = await runPlatformCommand(
      platformOptionsOf(command),
      globalOptions.timeout,
      async ({ client, signal }) => {
        try {
          return {
            kind: "report" as const,
            report: await client.getEvalRunGate(
              { projectId: resolvedProjectId!, runId },
              { signal }
            ),
          };
        } catch (error) {
          if (isSuiteGateRouteUnsupported(error)) {
            return {
              kind: "skip" as const,
              message:
                "This MCPJam deployment does not serve stored suite quality-gate evaluation.",
            };
          }
          if (isSuiteGateReportAbsent(error)) {
            return {
              kind: "skip" as const,
              message:
                "No stored suite quality-gate report for this run. The gate section was not evaluated.",
            };
          }
          return {
            kind: "error" as const,
            message: error instanceof Error ? error.message : String(error),
          };
        }
      }
    );
    if (fetched.kind === "report") {
      suiteGate = fetched.report;
      composedOutcome = composeSuiteGateWithBaseReport({
        base: { outcome: report.outcome },
        suite: fetched.report,
      }).outcome;
    } else if (fetched.kind === "skip") {
      suiteGateSkip = fetched.message;
    } else {
      suiteGateSkip = fetched.message;
      // A failure to READ the suite gate is an infrastructure condition, and
      // it must not overwrite what the base report already measured: a
      // regression stays exit 1 and a usage error stays exit 2. Only an
      // otherwise-green run becomes incomplete, because a configured gate
      // that could not be evaluated is never a pass.
      if (report.outcome === "passed" || report.outcome === "waived") {
        composedOutcome = "incomplete";
      }
    }
  }
  const composedReport: GateReport = {
    ...report,
    outcome: composedOutcome === "unavailable" ? "incomplete" : composedOutcome,
    // The suite gate's own conditions ride into the report's verdict list, so
    // every renderer — human, JUnit, HTML — names the condition that turned
    // CI red. Without them a suite-gate failure prints "Gate: FAILED" over
    // nothing but PASS rows, and the JUnit failure message is empty.
    verdicts: suiteGate
      ? [
          ...report.verdicts,
          ...suiteGate.conditions
            .filter((condition) => condition.status !== "passed")
            .map((condition) => ({
              gate: `suiteGate:${condition.condition}`,
              status:
                condition.status === "failed"
                  ? ("failed" as const)
                  : ("non_gateable" as const),
              message: condition.message,
              ...(typeof condition.observed === "number"
                ? { observed: condition.observed }
                : {}),
              ...(typeof condition.threshold === "number"
                ? { threshold: condition.threshold }
                : {}),
            })),
        ]
      : report.verdicts,
  };
  if (composedReport.leftRecording === undefined) {
    const leftRecording = suiteGateLeftRecording(suiteGate);
    if (leftRecording > 0) composedReport.leftRecording = leftRecording;
  }
  const exitCode = evalGateExitCode(composedReport);
  const structured = needsReport
    ? buildEvalRunReport(
        outcome.run
          ? [
              {
                run: outcome.run,
                iterations: outcome.iterations ?? [],
                iterationsComplete: outcome.iterationsComplete ?? false,
                ...(outcome.iterationError
                  ? { iterationError: outcome.iterationError }
                  : {}),
              },
            ]
          : [],
        {
          cases: [gateReportCase(composedReport, outcome.baselineProvenance)],
          verdict: gateOutcomeVerdict(composedReport.outcome),
          ...(decisionSummary ? { decisionSummary } : {}),
          ...(outcome.baselineProvenance
            ? { metadata: { baselineComparison: outcome.baselineProvenance } }
            : {}),
        }
      )
    : undefined;
  if (options.out && structured) {
    await writeReporterArtifact(
      options.out,
      reporter ?? "json-summary",
      structured
    );
  }
  if (reporter && structured) {
    writeReporterResult(reporter, structured);
  } else {
    writeResult(
      globalOptions.format === "json"
        ? {
            gate: composedReport,
            exitCode,
            ...(suiteGate ? { suiteGate } : {}),
            ...(suiteGateSkip ? { suiteGateSkip } : {}),
            ...(decisionSummary ? { decisionSummary } : {}),
          }
        : { gate: composedReport, exitCode },
      globalOptions.format
    );
  }
  if (globalOptions.format === "human" && !reporter) {
    process.stderr.write(`${formatGateReport(composedReport)}\n`);
    if (suiteGateSkip) {
      process.stderr.write(`${suiteGateSkip}\n`);
    }
    writeEvalDecisionSummary(
      globalOptions.format,
      decisionSummary,
      process.stderr
    );
  }
  if (exitCode !== 0) {
    setProcessExitCode(exitCode);
  }
}

/**
 * Read `--run` and `--project` off the parent `gate` command.
 *
 * They are declared on `gate`, and commander hands a parent's options to the
 * parent's own `opts()` even when a subcommand is the one running — so the
 * subcommand must ask upward rather than redeclare them. Redeclaring is worse
 * than verbose: the parent consumes `--run` first, and the subcommand's own
 * mandatory check then fails on a flag the user demonstrably passed.
 *
 * `--run` is enforced HERE, with a usage error, because `gate` can no longer
 * mark it required (see the registration). Exit 2 either way.
 */
function gateSubcommandScope(command: Command): {
  run: string;
  project?: string;
} {
  const parentOptions = (command.parent?.opts() ?? {}) as {
    run?: string;
    project?: string;
  };
  const run = parentOptions.run?.trim();
  if (!run) {
    throw usageError("--run <id> is required. Pass the eval run to act on.");
  }
  return {
    run,
    ...(parentOptions.project !== undefined
      ? { project: parentOptions.project }
      : {}),
  };
}

/**
 * `mcpjam cloud eval gate waive` — override a failing run's gate, on the
 * record.
 *
 * The notice goes to STDERR before the request, not after and not on stdout.
 * Before, because it is a warning about what the caller is ABOUT to store
 * permanently and unredacted; stderr, so `--format json` output stays one
 * parseable document.
 *
 * NO LOCAL VALIDATION of the reason or the expiry beyond parsing the duration
 * format. Each of the platform's five refusals carries copy it wrote for the
 * caller — including the one for a suite with no organization, which names a
 * remedy nobody would guess — and a local check firing first would replace
 * that copy with a message invented here.
 */
async function runEvalGateWaive(
  options: { reason: string; expiresIn: string },
  command: Command
): Promise<void> {
  const globalOptions = evalGlobalOptions(command);
  const scope = gateSubcommandScope(command);
  // Parsed BEFORE any network call, like every other flag in this file: a
  // malformed duration exits 2 without spending a request.
  const expiresAt = parseWaiverExpiry(options.expiresIn);
  const resolved = resolveCloudProjectArgs(scope);

  if (globalOptions.format === "human") {
    process.stderr.write(`Gate waiver reason: ${GATE_WAIVER_REASON_NOTICE}\n`);
  }

  const result = await runPlatformCommand(
    platformOptionsOf(command),
    globalOptions.timeout,
    async ({ client, signal }) => {
      const projects = await client.listProjects({}, { signal });
      const resolution = resolveProject(projects.items, resolved.project);
      if (!resolution.ok) {
        throw usageError(
          appendProjectLinkHint(resolution.message, resolved.projectScope)
        );
      }
      return await client.createGateWaiver(
        {
          projectId: resolution.project.id,
          runId: scope.run,
          reason: options.reason,
          expiresAt,
        },
        { signal }
      );
    }
  );

  writeResult(result, globalOptions.format);
  if (globalOptions.format === "human") {
    // `conflict` is a normal result, not an error, and it must not read as
    // "granted" — the waiver now in force is somebody else's, with somebody
    // else's reason on the check.
    process.stderr.write(
      `${
        result.status === "conflict"
          ? "A waiver was already in force over this run; it was NOT replaced."
          : "Gate waived."
      } ${formatGateWaiverLine(result.waiver)}\n`
    );
    // A published Check Run is a persisted verdict, not a live read. Zero
    // republished checks on a repository with checks connected means the
    // status that actually gates the merge did not move — worth saying, since
    // that is usually the reason someone waived at all.
    process.stderr.write(
      `Republished ${result.republishedChecks} GitHub check run(s).\n`
    );
  }
}

/**
 * `mcpjam cloud eval gate unwaive` — end a waiver early.
 *
 * `--waiver` is optional: omitted, the waiver currently in force over `--run`
 * is resolved first. That read is what makes the common case safe as well as
 * convenient — revoking "the waiver on this run" cannot name the wrong row.
 *
 * `already_revoked` is a SUCCESS. The platform reports the original
 * revocation rather than restamping it, so a retry cannot overwrite the record
 * of who actually ended the waiver; treating it as an error here would push
 * callers into exactly the retry loop that record has to survive.
 */
async function runEvalGateUnwaive(
  options: { waiver?: string },
  command: Command
): Promise<void> {
  const globalOptions = evalGlobalOptions(command);
  const scope = gateSubcommandScope(command);
  const resolved = resolveCloudProjectArgs(scope);

  const result = await runPlatformCommand(
    platformOptionsOf(command),
    globalOptions.timeout,
    async ({ client, signal }) => {
      const projects = await client.listProjects({}, { signal });
      const resolution = resolveProject(projects.items, resolved.project);
      if (!resolution.ok) {
        throw usageError(
          appendProjectLinkHint(resolution.message, resolved.projectScope)
        );
      }
      const projectId = resolution.project.id;

      let waiverId = options.waiver?.trim();
      if (!waiverId) {
        const { waiver } = await client.getGateWaiver(
          { projectId, runId: scope.run },
          { signal }
        );
        if (!waiver) {
          // A usage error, not a silent success. "Nothing to revoke" and "I
          // revoked it" are different facts, and an operator putting a gate
          // back needs to know which one happened. Naming `--waiver` says how
          // to reach an already-expired or already-revoked row, which this
          // read deliberately does not return.
          throw usageError(
            `No waiver is in force over run "${scope.run}". Pass --waiver <id> to revoke a specific one.`
          );
        }
        waiverId = waiver.id;
      }

      return await client.revokeGateWaiver(
        { projectId, runId: scope.run, waiverId },
        { signal }
      );
    }
  );

  writeResult(result, globalOptions.format);
  if (globalOptions.format === "human") {
    process.stderr.write(
      `${
        result.status === "already_revoked"
          ? "This waiver was already revoked; the existing revocation stands."
          : "Gate waiver revoked."
      } Republished ${result.republishedChecks} GitHub check run(s).\n`
    );
  }
}

/**
 * `mcpjam cloud eval compare` — this run against a baseline.
 *
 * Deliberately has NO `--wait`. A comparison against a run that has not
 * finished compares against a partial population, and the honest answer is
 * incomplete (exit 3), not "wait around and hope". `eval gate --wait` exists
 * for the waiting.
 */
async function runEvalCompare(
  options: PlatformOptions &
    EvalCompareOptions & {
      project?: string;
      run: string;
      baseRun?: string;
      baseSha?: string;
      reporter?: string;
      out?: string;
    },
  command: Command
): Promise<void> {
  const globalOptions = evalGlobalOptions(command);
  // Parsed BEFORE any network call, so a malformed flag exits 2 without
  // spending a request — and cannot be mistaken for an infrastructure failure.
  const policy = comparePolicyFromOptions(options);
  // Same pre-network parse, and the same mutual exclusion the route and the
  // Convex action enforce. `eval compare` has NO required baseline — omitting
  // both selectors is the documented "nearest earlier completed run" default —
  // so this only refuses the pair, and normalizes whichever one was given.
  const baseSelector = compareBaseSelector({
    baseRun: options.baseRun,
    baseSha: options.baseSha,
  });
  const reporter = parseReporterFormat(options.reporter);
  const resolved = resolveCloudProjectArgs(options);

  type CompareOutcome = {
    report: GateReport;
    compare?: PlatformRunCompare;
    flakyCases?: FlakyCase[];
    decisionSummary?: EvalRunDecisionSummary;
  };

  let outcome: CompareOutcome;
  try {
    outcome = await runPlatformCommand(
      platformOptionsOf(command),
      globalOptions.timeout,
      async ({ client, signal }) => {
        const projects = await client.listProjects({}, { signal });
        const resolution = resolveProject(projects.items, resolved.project);
        if (!resolution.ok) {
          throw usageError(
            appendProjectLinkHint(resolution.message, resolved.projectScope)
          );
        }
        const project = resolution.project;

        const compare = await client.compareEvalRun(
          {
            projectId: project.id,
            runId: options.run,
            ...baseSelector,
          },
          { signal }
        );

        // Latency and flakiness both need per-iteration rows. An INCOMPLETE
        // walk contributes neither: a p95 over page one is not this run's p95,
        // and a flaky-case list from a sample is misleading rather than
        // partial.
        const needsIterations =
          policy.maximumP95LatencyIncreaseMs !== undefined;
        const [baseIterations, compareIterations] = needsIterations
          ? await Promise.all([
              fetchAllIterations(
                client,
                signal,
                project.id,
                compare.baseRun.id
              ),
              fetchAllIterations(
                client,
                signal,
                project.id,
                compare.compareRun.id
              ),
            ])
          : [
              undefined,
              await fetchAllIterations(
                client,
                signal,
                project.id,
                compare.compareRun.id
              ),
            ];

        // Defence in depth. The backend action already refuses a
        // non-completed run, so this is normally unreachable — but the
        // command's contract says an unfinished comparison is INCOMPLETE, and
        // that must not depend on a guard in another repo staying put.
        if (
          compare.baseRun.completedAt === null ||
          compare.compareRun.completedAt === null
        ) {
          return {
            report: {
              outcome: "incomplete" as const,
              scoreIntegrity: "unknown" as const,
              verdicts: [
                {
                  gate: "run",
                  status: "non_gateable" as const,
                  message:
                    "both runs must be completed before they can be compared",
                },
              ],
            },
            compare,
            flakyCases: [],
          };
        }

        const input = compareGateInputFrom(compare, {
          baseP95Ms: p95Of(baseIterations),
          compareP95Ms: p95Of(compareIterations),
        });

        // The compare wire's run sides are a COMPARISON projection: they carry
        // `result` and `summary` but no `status` and no `verdictSummary`, so
        // assembling a decision from one would report a per-case-graded run as
        // one decided by the suite accuracy threshold — a claim about which
        // criterion decided it that would simply be false, and one that moves
        // the population its counts are in from cases to iterations. One small
        // read gets the real thing;
        // the diagnostics still come from the walk already performed, which is
        // more complete than a single endpoint page.
        const compareRunDetail = await client
          .getEvalRun(
            { projectId: project.id, runId: compare.compareRun.id },
            { signal }
          )
          .catch(() => undefined);

        return {
          report: evaluateCompareGates(input, policy),
          compare,
          // About the COMPARE side only. A baseline's own failures are a
          // different run's diagnostics and would read here as this run's.
          decisionSummary:
            compareIterations && compareRunDetail
              ? decisionSummaryFromIterations({
                  projectId: project.id,
                  run: compareRunDetail,
                  iterations: compareIterations,
                })
              : undefined,
          // Reported, NEVER gated. See `detectFlakyCases`.
          flakyCases: compareIterations?.complete
            ? detectFlakyCases(flakyInputFrom(compareIterations.items))
            : [],
        };
      }
    );
  } catch (error) {
    if (
      error instanceof Error &&
      (error as { exitCode?: number }).exitCode === EVAL_GATE_USAGE_EXIT_CODE
    ) {
      throw error;
    }
    // A missing baseline is INCOMPLETE, not a failure: the run may be a
    // suite's first, and reporting exit 1 would claim a regression nobody
    // observed. Keyed on `details.reason` rather than the message, which is
    // prose and may be localized or reworded.
    const reason = baselineNotFoundReason(error);
    const detail = error instanceof Error ? error.message : String(error);
    const report: GateReport = {
      outcome: "incomplete",
      scoreIntegrity: "unknown",
      verdicts: [
        {
          gate: reason ? "baseline" : "fetch",
          status: "non_gateable",
          message: reason
            ? `no baseline to compare against: ${detail}`
            : `could not compare the runs: ${detail}`,
        },
      ],
    };
    // A reporter was requested, so CI is parsing the output — handing it the
    // default JSON instead of JUnit on the error path is how a pipeline
    // silently stops seeing results.
    await writeCompareResult(
      { report, reporter, out: options.out, format: globalOptions.format },
      // Built whenever EITHER output channel was requested. `--reporter` needs
      // it to emit JUnit rather than JSON; `--out` needs it so a CI step
      // reading the artifact finds the verdict instead of a missing file.
      reporter || options.out ? emptyCompareReport(report) : undefined
    );
    setProcessExitCode(EVAL_GATE_INCOMPLETE_EXIT_CODE);
    return;
  }

  const exitCode = evalGateExitCode(outcome.report);
  await writeCompareResult(
    {
      report: outcome.report,
      reporter,
      out: options.out,
      format: globalOptions.format,
      ...(outcome.decisionSummary
        ? { decisionSummary: outcome.decisionSummary }
        : {}),
    },
    outcome.compare
      ? buildRunCompareReport(outcome.compare, outcome.report, {
          flakyCases: outcome.flakyCases,
          decisionSummary: outcome.decisionSummary,
        })
      : undefined
  );
  if (globalOptions.format === "human" && !reporter) {
    process.stderr.write(`${formatGateReport(outcome.report)}\n`);
    // The COMPARE side's own decision, the same object the report carries.
    // Stderr, like the gate report above, so `--format human` still leaves one
    // parseable document on stdout. The baseline's failures are a different
    // run's diagnostics and are deliberately not shown here.
    writeEvalDecisionSummary(
      globalOptions.format,
      outcome.decisionSummary,
      process.stderr
    );
  }
  if (exitCode !== 0) {
    setProcessExitCode(exitCode);
  }
}

/**
 * `mcpjam cloud eval pull` — materialize a hosted suite into a local corpus lock.
 *
 * Two modes, one code path. The default fetches and WRITES the lock; `--frozen`
 * fetches and only COMPARES, never writing. Sharing the fetch and
 * materialization matters: a `--frozen` check that built its corpus differently
 * from the pull that wrote the lock would report drift that does not exist.
 *
 * Exit codes follow the contract in `corpus-lock.ts`: 0 clean, 1 drift (the one
 * real verdict this command can reach), 2 a flag or a case this CLI cannot run,
 * 3 anything that means no comparison happened.
 */
async function runEvalPull(
  options: PlatformOptions & {
    suite: string;
    project?: string;
    lock?: string;
    frozen?: boolean;
    skipUnsupported?: boolean;
  },
  command: Command
): Promise<void> {
  const globalOptions = evalGlobalOptions(command);
  const lockPath = resolveCorpusLockPath(options.lock);
  const resolved = resolveCloudProjectArgs(options);

  // Read the existing lock BEFORE fetching. A `--frozen` run with no lock is
  // exit 3 whatever the server would have said, and discovering that after a
  // round trip only delays the answer.
  const locked = options.frozen ? await readCorpusLock(lockPath) : undefined;

  let fetched: {
    suite: { id: string; name?: string };
    cases: PlatformEvalCase[];
    suiteChecks: unknown[];
    suiteMatchOptions?: PublicMatchOptions;
  };
  try {
    fetched = await runPlatformCommand(
      platformOptionsOf(command),
      globalOptions.timeout,
      async ({ client, signal }) => {
        const selector = {
          ...(resolved.project !== undefined
            ? { project: resolved.project }
            : {}),
          suite: options.suite,
        };
        const [detail, page] = await Promise.all([
          getEvalSuiteOperation.execute(selector, { client, signal }),
          listEvalCasesOperation.execute(selector, { client, signal }),
        ]);

        // The cases endpoint returns the whole suite today and the client has
        // no cursor parameter to follow one with. If that ever changes, a
        // silently truncated corpus would be locked as if complete — so this
        // refuses rather than guessing. Fail-closed: a partial lock is worse
        // than no lock.
        if (page.nextCursor) {
          throw cliError(
            "CORPUS_TRUNCATED",
            `Suite "${options.suite}" returned more cases than one page and ` +
              `this CLI cannot follow the cursor. Upgrade @mcpjam/cli.`,
            CORPUS_INCOMPLETE_EXIT_CODE
          );
        }

        return {
          suite: {
            id: detail.id,
            ...(detail.name ? { name: detail.name } : {}),
          },
          cases: page.items,
          suiteChecks: detail.settings.checks ?? [],
          ...(detail.settings.matchOptions
            ? { suiteMatchOptions: detail.settings.matchOptions }
            : {}),
        };
      },
      { projectScope: resolved.projectScope }
    );
  } catch (error) {
    throw corpusFetchFailure(error);
  }

  let corpus: LoadedCorpus;
  try {
    corpus = buildCorpus({
      ...(resolved.project !== undefined ? { project: resolved.project } : {}),
      suite: fetched.suite,
      cases: fetched.cases,
      suiteChecks: fetched.suiteChecks,
      ...(fetched.suiteMatchOptions
        ? { suiteMatchOptions: fetched.suiteMatchOptions }
        : {}),
      unsupported: options.skipUnsupported ? "skip" : "error",
      fetchedAt: new Date().toISOString(),
    });
  } catch (error) {
    // A case this CLI cannot execute is the user's to resolve — by fixing the
    // case, or by opting into `--skip-unsupported`. It is emphatically NOT
    // exit 1: nothing regressed. Nor exit 3: the fetch succeeded and the
    // answer is definite.
    if (error instanceof HostedOnlyCaseError) {
      throw cliError(
        "CORPUS_HOSTED_ONLY_CASE",
        `${error.message} Pass --skip-unsupported to omit cases like this ` +
          `from the corpus and the lock.`,
        CORPUS_USAGE_EXIT_CODE,
        { caseId: error.caseId, caseTitle: error.caseTitle }
      );
    }
    throw cliError(
      "CORPUS_INVALID_CASE",
      error instanceof Error ? error.message : String(error),
      CORPUS_USAGE_EXIT_CODE
    );
  }

  const summary = {
    suite: corpus.suite,
    cases: corpus.cases.length,
    skipped: corpus.skipped,
    evaluationConfigHash: corpus.lock.evaluationConfigHash,
  };

  if (locked) {
    const drift = verifyCorpusLock(locked, corpus.lock);
    writeResult(
      { ...summary, lockPath, frozen: true, drift },
      globalOptions.format
    );
    if (globalOptions.format === "human") {
      process.stderr.write(`${renderCorpusDrift(drift)}\n`);
    }
    if (drift.length > 0) {
      setProcessExitCode(CORPUS_DRIFT_EXIT_CODE);
    }
    return;
  }

  const written = await writeCorpusLockAtomic(lockPath, corpus.lock);
  writeResult(
    { ...summary, lockPath: written, written: true },
    globalOptions.format
  );
}

/**
 * A structured report for a comparison that never happened.
 *
 * The gate case alone, so `--reporter junit-xml` still emits well-formed XML
 * whose single failure explains why — rather than an empty suite, which every
 * CI UI renders as "nothing ran".
 */
function emptyCompareReport(report: GateReport): StructuredRunReport {
  return buildRunCompareReport(
    {
      suite: { id: "", name: "" },
      baseline: { policy: "previous_completed", baseRunId: "" },
      baseRun: {
        id: "",
        runNumber: 0,
        result: "",
        createdAt: 0,
        completedAt: null,
        summary: null,
      },
      compareRun: {
        id: "",
        runNumber: 0,
        result: "",
        createdAt: 0,
        completedAt: null,
        summary: null,
      },
      passSummary: {
        passRatePercent: EMPTY_DIFF,
        total: EMPTY_DIFF,
        passed: EMPTY_DIFF,
        failed: EMPTY_DIFF,
      },
      metrics: {
        wallDurationMs: EMPTY_DIFF,
        totalTokens: EMPTY_DIFF,
        estimatedCostUsd: EMPTY_DIFF,
      },
      scoreContract: {
        base: {
          evaluationConfigHash: null,
          scoreIntegrity: null,
          scoredIterations: 0,
          quarantinedIterations: 0,
        },
        compare: {
          evaluationConfigHash: null,
          scoreIntegrity: null,
          scoredIterations: 0,
          quarantinedIterations: 0,
        },
        evaluationConfigChanged: false,
        scorers: [],
      },
      cases: [],
    },
    report
  );
}

const EMPTY_DIFF = {
  base: null,
  compare: null,
  delta: null,
  percentDelta: null,
};

async function writeCompareResult(
  args: {
    report: GateReport;
    reporter: ReturnType<typeof parseReporterFormat>;
    out?: string;
    format: ReturnType<typeof getGlobalOptions>["format"];
    /**
     * The COMPARE side's own decision, for the JSON document.
     *
     * Already built by the caller for the report and the human block; carried
     * here so `--format json` stops being the one terminal that gets the gate
     * verdict without the run's verdict. Absent whenever it could not be
     * assembled — an incomplete comparison, a failed walk.
     */
    decisionSummary?: EvalRunDecisionSummary;
  },
  structured: StructuredRunReport | undefined
): Promise<void> {
  if (args.out && structured) {
    // `--out` and `--reporter` are two terminals for the same artifact: the
    // file gets whichever format `--reporter` selected (json-summary by
    // default), same as `eval run`/`eval gate`, not always raw JSON.
    await writeReporterArtifact(
      args.out,
      args.reporter ?? "json-summary",
      structured
    );
  }
  if (args.reporter && structured) {
    writeReporterResult(args.reporter, structured);
    return;
  }
  writeResult(
    {
      compare: args.report,
      exitCode: evalGateExitCode(args.report),
      // JSON ONLY. `writeResult` pretty-prints this same object in human
      // format, so including it there would put the raw wire enums on the
      // terminal immediately above the label-aware block that exists to
      // replace them — the narrative twice, once unreadably. `eval status`
      // strips it for exactly this reason.
      ...(args.format === "json" && args.decisionSummary
        ? { decisionSummary: args.decisionSummary }
        : {}),
    },
    args.format
  );
}

// ── suite files ──────────────────────────────────────────────────────────────

/**
 * Exit codes for `eval validate`, spelled out because the difference between
 * them is the whole point of the command.
 *
 * 1 means the file was READ AND JUDGED and it is invalid. 2 means nothing was
 * judged — the path was wrong, the input was over the cap, the YAML was
 * malformed. A script that retries on 2 and opens a ticket on 1 is doing the
 * right thing with both.
 */
const SUITE_FILE_INVALID_EXIT_CODE = 1;
/**
 * Nothing was judged. The same code `usageError` carries (`lib/output.ts`),
 * named here so the two suite-file commands do not borrow the eval GATE's
 * constant for a thing that has nothing to do with a gate.
 */
const SUITE_FILE_USAGE_EXIT_CODE = 2;

/**
 * Read `--file`, keeping the file's REAL byte count.
 *
 * The bytes are what the 1 MiB cap is about, and a string re-encoded from a
 * file that was not valid UTF-8 does not have the same length as the file. So
 * the buffer's length travels with the text rather than being re-derived from
 * it.
 */
function readSuiteFileInput(value: string): {
  text: string;
  bytes: number;
  buffer: Buffer;
} {
  try {
    const buffer = value === "-" ? readFileSync(0) : readFileSync(value);
    return {
      text: buffer.toString("utf8"),
      bytes: buffer.byteLength,
      buffer,
    };
  } catch (error) {
    throw usageError(
      value === "-"
        ? "Failed to read the suite file from stdin."
        : `Failed to read the suite file "${value}".`,
      { source: error instanceof Error ? error.message : String(error) }
    );
  }
}

/** The `--format json` envelope. Pinned: `docs/cli/reference.mdx` repeats it. */
type ValidateResult = {
  valid: boolean;
  file: string;
  /** Absent when valid. `contract` is exit 1; `input`/`parse` are exit 2. */
  stage?: SuiteFileFailureStage;
  suite?: {
    id: string;
    name: string;
    cases: number;
    enabledCases: number;
  };
  findings: unknown[];
  /**
   * Present ONLY when `--project` was passed.
   *
   * A separate block rather than more entries in `findings`, because the two
   * answer different questions: `findings` is "is this a valid suite file?",
   * which is a property of the bytes and reproducible on any machine, and this
   * is "does it resolve against THIS project right now?", which is a property
   * of a live inventory that changes under you. Merging them would make a
   * caller unable to tell a file it must edit from a project it must fix.
   */
  projectValidation?: {
    project: { id: string; name: string };
    /** Every target the file resolved to, so a finding's scope is readable. */
    targets: string[];
    valid: boolean;
    /** Target findings (`SERVER_*`, no `caseId`) first, then tool findings. */
    findings: Array<ImportTargetFinding | ImportToolFinding>;
  };
};

/**
 * Validate a suite file offline.
 *
 * NO auth, NO network, NO project: this command builds no platform client,
 * reads no API key and resolves no project, which is why it takes no
 * `--project`. It answers "is this file well-formed and contract-valid?" and
 * nothing else.
 *
 * What it deliberately does NOT answer: whether the tool names, server
 * references and fixtures a case mentions exist in some project. That
 * re-resolution against live discovery is project-aware validation, it needs a
 * network round trip, and it is a later step's work. "Valid" here therefore
 * means "a valid suite file", never "this will run".
 */
/**
 * Parse `--allow-approximated` / `--approval-reason` into the file-run knob.
 *
 * Every rule here is enforced BEFORE the launch, and each one exists because
 * the alternative silently spends money or silently weakens the policy:
 *
 *   - **`--suite` rejects them.** A hosted suite's cases are not the ones this
 *     invocation authored, so an authored-id selector has nothing to resolve
 *     against. Accepting the flags and ignoring them would let somebody believe
 *     an approximation had been approved when the run refused it.
 *   - **Selectors require a reason, and a reason requires selectors.** An
 *     override with no stated reason is indistinguishable from an accident,
 *     and a reason with nothing to apply it to is a typo the caller wants to
 *     hear about before the run starts, not after.
 *   - **Duplicates refuse.** Naming a case twice is either a mistake or a
 *     misunderstanding of what approving twice would mean; neither should be
 *     resolved by quietly deduplicating.
 *
 * Returns `undefined` when neither flag was passed, which is the ordinary case
 * and must stay indistinguishable from the pre-flag behaviour.
 */
export function parseApprovalFlags(options: {
  suite?: string;
  allowApproximated?: string[];
  approvalReason?: string;
}): { cases: string[]; reason: string } | undefined {
  const selectors = options.allowApproximated ?? [];
  const rawReason = options.approvalReason;
  if (selectors.length === 0 && rawReason === undefined) return undefined;

  if (options.suite) {
    throw usageError(
      "--allow-approximated and --approval-reason apply to a file run (--file). A hosted suite's cases are not the ones this command authored, so there is no authored case id to approve."
    );
  }
  if (selectors.length === 0) {
    throw usageError(
      "--approval-reason needs at least one --allow-approximated <case> to apply to."
    );
  }
  if (rawReason === undefined) {
    throw usageError(
      "--allow-approximated requires --approval-reason <text>: an approval with no stated reason is indistinguishable from an accident."
    );
  }
  const reason = rawReason.trim();
  if (reason.length === 0 || reason.length > MAX_APPROVAL_REASON_LENGTH) {
    throw usageError(
      `--approval-reason must be 1-${MAX_APPROVAL_REASON_LENGTH} characters after trimming (received ${reason.length}).`
    );
  }
  const seen = new Set<string>();
  for (const selector of selectors) {
    const trimmed = selector.trim();
    if (trimmed.length === 0) {
      throw usageError("--allow-approximated does not accept a blank case.");
    }
    if (seen.has(trimmed)) {
      throw usageError(
        `--allow-approximated names "${trimmed}" more than once. Approving a case twice is not twice the approval; name it once.`
      );
    }
    seen.add(trimmed);
  }
  return { cases: [...seen], reason };
}

/**
 * Findings from a live check, rendered the way `formatSuiteFileFindings`
 * renders structural ones — same pointer-first shape, so a reader scanning both
 * halves of a `--project` validation is reading one format, not two.
 */
export function formatImportToolFindings(
  findings: ReadonlyArray<ImportTargetFinding | ImportToolFinding>
): string {
  return findings
    .map((entry) =>
      "caseId" in entry
        ? `  ${entry.pointer}: ${entry.message} ` +
          `(case ${entry.caseId}${entry.disabled ? ", disabled" : ""}` +
          `${entry.imported ? ", imported" : ""})`
        : `  ${entry.pointer ?? entry.targetLabel}: ${entry.message}`
    )
    .join("\n");
}

/**
 * The live half of `eval validate --project`.
 *
 * Authenticates and resolves the named project with the same helpers every
 * other cloud command uses, then runs the ONE shared reference check. A failure
 * to authenticate, reach the project, or list a server's tools propagates as a
 * command error: the file has not been judged, and saying it has would be a
 * lie in the one direction that matters.
 */
async function runProjectValidation(
  options: PlatformOptions & { project?: string },
  command: Command,
  resolved: ResolvedEvalSuiteFile
): Promise<NonNullable<ValidateResult["projectValidation"]>> {
  const globalOptions = evalGlobalOptions(command);
  const scope = resolveCloudProjectArgs(options);
  return runPlatformCommand(
    platformOptionsOf(command),
    globalOptions.timeout,
    async ({ client, signal }) => {
      const page = await client.listProjects({}, { signal });
      const resolution = resolveProject(page.items, scope.project);
      if (!resolution.ok) throw projectResolutionError(resolution.message);
      const project = resolution.project;
      const outcome = await validateImportToolReferences(client, {
        project,
        resolved,
        signal,
      });
      return {
        project: { id: project.id, name: project.name },
        targets: outcome.targets.map((target) => target.label),
        valid:
          outcome.targetFindings.length === 0 && outcome.findings.length === 0,
        findings: [...outcome.targetFindings, ...outcome.findings],
      };
    }
  );
}

async function runEvalValidate(
  options: PlatformOptions & { file: string; project?: string },
  command: Command
): Promise<void> {
  const globalOptions = evalGlobalOptions(command);
  const source = readSuiteFileInput(options.file);
  const label = options.file === "-" ? "<stdin>" : options.file;
  const loaded = loadEvalSuiteFile(source.text, { byteLength: source.bytes });

  if (loaded.ok) {
    // Keyed off the FLAG, never off the resolved project scope. A linked
    // directory or an `MCPJAM_PROJECT` in the environment must not silently
    // turn the one offline command in this CLI into a networked one —
    // somebody validating a file on a plane would get an auth error for a
    // question that needs no auth.
    const projectValidation =
      options.project === undefined
        ? undefined
        : await runProjectValidation(options, command, loaded.resolved);
    const result: ValidateResult = {
      valid: projectValidation ? projectValidation.valid : true,
      file: label,
      suite: {
        id: loaded.authored.suite.id,
        name: loaded.authored.suite.name,
        cases: loaded.resolved.cases.length,
        enabledCases: loaded.resolved.enabledCases.length,
      },
      findings: [],
      ...(projectValidation ? { projectValidation } : {}),
    };
    if (globalOptions.format === "human") {
      const total = result.suite?.cases ?? 0;
      process.stdout.write(
        `${label}: ${result.valid ? "valid" : "invalid"} — suite ${
          result.suite?.id
        } ` +
          `(${total} ${total === 1 ? "case" : "cases"}, ` +
          `${result.suite?.enabledCases} enabled)\n`
      );
      if (projectValidation && !projectValidation.valid) {
        process.stdout.write(
          `${projectValidation.findings.length} finding(s) ` +
            `against project ${projectValidation.project.name}:\n` +
            formatImportToolFindings(projectValidation.findings) +
            "\n"
        );
      }
    } else {
      writeResult(result, globalOptions.format);
    }
    // A completed live check that found unresolved references is a VERDICT on
    // the file, so it takes the command's ordinary "file judged invalid" exit.
    // An auth or network failure never reaches here — it threw, and threw as a
    // command error.
    if (projectValidation && !projectValidation.valid) {
      setProcessExitCode(SUITE_FILE_INVALID_EXIT_CODE);
    }
    return;
  }

  // Annotated, like the success envelope above: the shape is pinned in
  // `docs/cli/reference.mdx`, and an unannotated literal can drift from it
  // without the compiler noticing.
  const result: ValidateResult = {
    valid: false,
    file: label,
    stage: loaded.stage,
    findings: [...loaded.findings],
  };
  if (globalOptions.format === "human") {
    process.stdout.write(
      `${label}: invalid (${loaded.findings.length} ${
        loaded.findings.length === 1 ? "finding" : "findings"
      })\n${formatSuiteFileFindings(loaded.findings)}\n`
    );
  } else {
    writeResult(result, globalOptions.format);
  }

  // Exit 1 only when the file PARSED and lost on the contract. Everything else
  // means no verdict was reached, and reporting that as "your file is invalid"
  // sends someone to edit a file whose problem is its size or its syntax.
  setProcessExitCode(
    loaded.stage === "contract"
      ? SUITE_FILE_INVALID_EXIT_CODE
      : SUITE_FILE_USAGE_EXIT_CODE
  );
}

/**
 * Fetch a hosted suite and write it as a suite file — or write nothing.
 *
 * The fetch is the SAME operation pair `eval pull` uses, including its
 * fail-closed pagination guard: a suite whose cases do not fit one page refuses
 * rather than exporting a file that silently holds fewer tests than the suite.
 */
function isEvalSuiteSchemaVersion(
  value: string
): value is EvalSuiteSchemaVersion {
  return (EVAL_SUITE_SCHEMA_VERSIONS as readonly string[]).includes(value);
}

async function runEvalExport(
  options: PlatformOptions & {
    suite: string;
    project?: string;
    out?: string;
    force?: boolean;
    schemaVersion?: string;
  },
  command: Command
): Promise<void> {
  const globalOptions = evalGlobalOptions(command);
  const resolved = resolveCloudProjectArgs(options);

  // The dialect is the author's choice, never inferred: an offline file has no
  // capability handshake with whatever will read it, so the conservative
  // default stays dialect 1 and dialect 2 is written only when asked for.
  const schemaVersion = options.schemaVersion ?? EVAL_SUITE_SCHEMA_VERSION;
  if (!isEvalSuiteSchemaVersion(schemaVersion)) {
    throw usageError(
      `--schema-version must be ${EVAL_SUITE_SCHEMA_VERSIONS.map(
        (v) => `"${v}"`
      ).join(" or ")} (received ${JSON.stringify(schemaVersion)}).`
    );
  }

  // Checked BEFORE the fetch when the caller named the path: refusing to
  // overwrite is not worth a round trip. With no `--out` the path is derived
  // from the suite's id, so that check has to wait until it is known.
  if (options.out !== undefined) {
    refuseToOverwrite(options.out, options.force === true);
  }

  const fetched = await runPlatformCommand(
    platformOptionsOf(command),
    globalOptions.timeout,
    async ({ client, signal }) => {
      const selector = {
        ...(resolved.project !== undefined
          ? { project: resolved.project }
          : {}),
        suite: options.suite,
      };
      // The suite first, on the caller's client: it resolves the project the
      // selector names, and the project id is what the vocabulary handshake
      // needs. The cases then come back in whatever vocabulary the deployment
      // advertised and are settled onto the CLI's model at the boundary, so
      // `buildSuiteFileFromPlatform` reads one shape whichever it was.
      const detail = await getEvalSuiteOperation.execute(selector, {
        client,
        signal,
      });
      const negotiated = detail.projectId
        ? await negotiateEvalVocabulary(client, {
            projectId: detail.projectId,
            signal,
          })
        : { vocabulary: 1 as const, client };
      const wirePage = await listEvalCasesOperation.execute(selector, {
        client: negotiated.client,
        signal,
      });
      const page = {
        ...wirePage,
        items: wirePage.items.map((row) =>
          caseFromWire(negotiated.vocabulary, row)
        ),
      };

      // Same guard as `eval pull`, same reason: the cases endpoint returns the
      // whole suite today and the client has no cursor to follow. A truncated
      // export is a file that describes a smaller suite than the one it names.
      if (page.nextCursor) {
        throw cliError(
          "SUITE_FILE_TRUNCATED",
          `Suite "${options.suite}" returned more cases than one page and this ` +
            `CLI cannot follow the cursor. Upgrade @mcpjam/cli.`,
          SUITE_FILE_USAGE_EXIT_CODE
        );
      }

      let environment: PlatformEnvironmentResolved | undefined;
      const environmentIds = detail.environmentIds ?? [];
      const legacyServers = detail.environment?.servers ?? [];
      if (environmentIds.length === 1 && legacyServers.length === 0) {
        environment = await resolveEnvironmentOperation.execute(
          {
            project: detail.projectId ?? resolved.project,
            environment: environmentIds[0]!,
          },
          { client, signal }
        );
      }

      return {
        detail,
        cases: page.items,
        ...(environment ? { environment } : {}),
      };
    },
    { projectScope: resolved.projectScope }
  );

  const built = buildSuiteFileFromPlatform(fetched, { schemaVersion });
  if (!built.ok) {
    writeExportRefusal(built.findings, globalOptions.format);
    return;
  }

  const text = serializeEvalSuiteFile(built.file);

  // Over the cap is a REFUSAL, not a bug. Nothing in the contract bounds a
  // suite's total size — 500 cases and an unbounded `expectedOutput` are all
  // legal — so a suite that serializes past the limit is a representability
  // answer like any other, and reporting it through the round-trip assertion
  // below would tell the author to file a CLI bug about their own suite.
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > MAX_SUITE_FILE_BYTES) {
    writeExportRefusal(
      [suiteFileTooLarge(bytes, MAX_SUITE_FILE_BYTES)],
      globalOptions.format
    );
    return;
  }

  // The round trip is asserted HERE, not only in tests. A serializer that
  // loses a field is a file that runs a different suite than the dashboard
  // does, and the bytes about to be written are the only thing that can prove
  // it did not happen for THIS suite.
  const reloaded = loadEvalSuiteFile(text, { byteLength: bytes });
  if (!reloaded.ok || !isDeepStrictEqual(reloaded.authored, built.file)) {
    throw operationalError(
      `The suite file written for "${built.file.suite.id}" does not read back ` +
        `identically, so nothing was written. This is a bug in @mcpjam/cli — ` +
        `please report it.`,
      reloaded.ok ? undefined : { findings: reloaded.findings }
    );
  }

  const outPath = options.out ?? defaultSuiteFilePath(built.file.suite.id);
  if (options.out === undefined) {
    refuseToOverwrite(outPath, options.force === true);
  }
  const written = await writeFileAtomic(outPath, text, { createParents: true });

  writeResult(
    {
      exported: true,
      path: written,
      suite: { id: built.file.suite.id, name: built.file.suite.name },
      cases: built.file.cases.length,
      bytes,
    },
    globalOptions.format
  );
}

/** Refuse to replace a file the caller did not ask to replace. */
function refuseToOverwrite(outPath: string, force: boolean): void {
  if (force || !existsSync(outPath)) return;
  throw usageError(
    `"${outPath}" already exists. Pass --force to replace it, or --out to ` +
      `write somewhere else.`
  );
}

/**
 * Report a suite that cannot be represented, and write NOTHING.
 *
 * A verdict, not a crash — the command did its job and the answer is "this
 * suite does not fit the format". Same shape as `eval pull --frozen`'s drift
 * report: the finding list goes to stdout so a script can read it, and the
 * exit code says the export did not happen.
 */
function writeExportRefusal(
  findings: SuiteExportFinding[],
  format: ReturnType<typeof getGlobalOptions>["format"]
): void {
  if (format === "human") {
    process.stdout.write(
      `Nothing was written: this suite cannot be represented as a suite file ` +
        `(${findings.length} ${
          findings.length === 1 ? "reason" : "reasons"
        }).\n` +
        findings
          .map((entry) =>
            entry.pointer === ""
              ? `  ${entry.code} ${entry.message}`
              : `  ${entry.code} ${entry.pointer}: ${entry.message}`
          )
          .join("\n") +
        "\n"
    );
  } else {
    writeResult({ exported: false, path: null, findings }, format);
  }
  setProcessExitCode(SUITE_FILE_INVALID_EXIT_CODE);
}

export function registerEvalCommands(program: Command): void {
  const evals = program
    .command("eval")
    .alias("evals")
    .description("Author and run eval suites in your hosted MCPJam projects")
    .addHelpText(
      "after",
      "\nAgents: install the mcpjam-cloud skill for the run, poll, triage and credit rules:\n  npx skills add mcpjam/inspector --skill mcpjam-cloud\n"
    );

  evals
    .command("create")
    .description(
      "Create a runnable eval suite from authored test cases (does not run it)"
    )
    .option(
      "--project <id-or-name>",
      "Project name or ID (defaults to the most recently updated project)"
    )
    .option(
      "--file <path>",
      "Path to a create-API JSON body (or - for stdin). A versioned suite file belongs on `eval run --file`"
    )
    .option(
      "--json <json>",
      "Inline suite definition JSON (or @file, or - for stdin)"
    )
    .option("--name <name>", "Suite name (overrides the file)")
    .option("--model <model>", "Suite-level default model (overrides the file)")
    .option(
      "--provider <provider>",
      "Suite-level default provider (overrides the file; needed for bare/custom model ids)"
    )
    .option(
      "--server <id-or-name...>",
      "Project HTTP server names or IDs (overrides the file)"
    )
    .option(
      "--client <id-or-name...>",
      "Clients to attach the suite to, by name or ID (overrides the file). Without one the suite lists no client and `eval run --client` has nothing to select"
    )
    .option("--host <id-or-name...>", "Deprecated alias for --client")
    .action(async (options: CreateOptions, command) => {
      const globalOptions = evalGlobalOptions(command);
      const input = loadSuiteDefinition(options);
      const resolved = resolveCloudProjectArgs(options, {
        inputProject:
          options.project === undefined && typeof input.project === "string"
            ? input.project
            : undefined,
      });
      const result = await runPlatformCommand(
        platformOptionsOf(command),
        globalOptions.timeout,
        ({ client, signal }) =>
          createEvalSuiteOperation.execute(
            { ...input, project: resolved.project },
            { client, signal }
          ),
        { projectScope: resolved.projectScope }
      );
      writeResult(result, globalOptions.format);
    });

  evals
    .command("list")
    .description("List the eval suites saved in a project")
    .option(
      "--project <id-or-name>",
      "Project name or ID (defaults to the most recently updated project)"
    )
    .action(
      async (options: PlatformOptions & { project?: string }, command) => {
        const globalOptions = evalGlobalOptions(command);
        const result = await runCloudOp(
          command,
          options,
          ({ client, signal }, project) =>
            listEvalSuitesOperation.execute(project, { client, signal }),
          // `runCloudOp` resolves the options a second time, so without this
          // it hands back the 30s probe default no matter what this command
          // computed for itself.
          { defaultTimeoutMs: EVAL_REQUEST_TIMEOUT_MS }
        );
        writeResult(result, globalOptions.format);
      }
    );

  evals
    .command("runs")
    .description("List a suite's run history, newest first")
    .requiredOption("--suite <id-or-name>", "Eval suite name or ID")
    .option(
      "--project <id-or-name>",
      "Project name or ID (defaults to the most recently updated project)"
    )
    .option(
      "--limit <n>",
      "Maximum number of runs to return (1-100)",
      (value) => Number.parseInt(value, 10)
    )
    .action(
      async (
        options: PlatformOptions & {
          suite: string;
          project?: string;
          limit?: number;
        },
        command
      ) => {
        const input = validateOpInput(listEvalSuiteRunsOperation, {
          suite: options.suite,
          ...(options.project === undefined
            ? {}
            : { project: options.project }),
          ...(options.limit === undefined ? {} : { limit: options.limit }),
        });
        await executeOp(listEvalSuiteRunsOperation, input, options, command);
      }
    );

  evals
    .command("revisions")
    .description("List a suite's settings history, newest first")
    .requiredOption("--suite <id-or-name>", "Eval suite name or ID")
    .option(
      "--project <id-or-name>",
      "Project name or ID (defaults to the most recently updated project)"
    )
    .option(
      "--limit <n>",
      "Maximum number of revisions to return (1-100)",
      (value) => Number.parseInt(value, 10)
    )
    .option("--cursor <cursor>", "Pagination cursor from a previous page")
    .action(
      async (
        options: PlatformOptions & {
          suite: string;
          project?: string;
          limit?: number;
          cursor?: string;
        },
        command
      ) => {
        const input = validateOpInput(listEvalSuiteRevisionsOperation, {
          suite: options.suite,
          ...(options.project === undefined
            ? {}
            : { project: options.project }),
          ...(options.limit === undefined ? {} : { limit: options.limit }),
          ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
        });
        await executeOp(
          listEvalSuiteRevisionsOperation,
          input,
          options,
          command
        );
      }
    );

  evals
    .command("run")
    .description(
      "Start an eval run of an existing suite, or upload a versioned suite file and run it. " +
        "The upload-and-launch has a 120s deadline overall, not per request (raise it with the global --timeout <ms>); --wait-timeout bounds the RUN instead."
    )
    .option(
      "--account <server-id=account-id...>",
      "Choose a project account per MCP server for this run only"
    )
    .option("--suite <id-or-name>", "Eval suite name or ID")
    .option(
      "--file <path>",
      "Versioned suite file to upload and run (.yaml or .json, or - for stdin)"
    )
    .option(
      "--project <id-or-name>",
      "Project name or ID (defaults to the most recently updated project)"
    )
    .option(
      "--server <id-or-name...>",
      "Override the suite's saved server selection (HTTP servers only)"
    )
    .option(
      "--environment <id-or-name...>",
      "Attached project environment(s) to run. Several values start one PAID RUN each."
    )
    .option(
      "--client <id-or-name...>",
      "Attached client(s) to run, so the run is stamped with that client's config. Several values start one PAID RUN each."
    )
    .option(
      "--host <id-or-name...>",
      "Deprecated alias for --client. NOT the host-compat catalog id `mcpjam tools --host` takes."
    )
    .option(
      "--all-targets",
      "Run EVERY attached environment (or, if none, every attached host) — one PAID RUN per target"
    )
    .option(
      "--require-no-attachments",
      "Run the suite's saved server selection, and refuse if any environment or client is attached. Resume commands set it for a launch that ran with nothing attached."
    )
    .option(
      "--iterations <n>",
      "Run each case this many times under verdict policy 2 (1-10)",
      (v) => parseIntOption(v, "--iterations")
    )
    .option("--repetitions <n>", "Legacy spelling of --iterations", (v) =>
      parseIntOption(v, "--repetitions")
    )
    .option(
      "--case <id-or-title...>",
      "Run only these cases instead of the whole suite"
    )
    .option(
      "--exclude-skills",
      "Run the 'without skills' arm: no skills are pinned, and the run is labelled as excluded"
    )
    .option(
      "--refresh-snapshot",
      "PERSISTS a new host-config snapshot on the suite, changing every future run of it. Single-target runs only."
    )
    .option("--notes <text>", "Free-text note stored on the run")
    .option("--min-pass-rate <n>", "Pass threshold for this run (0-100)", (v) =>
      parseNumberOption(v, "--min-pass-rate")
    )
    .option(
      "--match-options <json>",
      'Tool-call match options for this run, e.g. \'{"toolCallOrder":"exact"}\''
    )
    .option(
      "--idempotency-key <key>",
      "Retry key for a lost launch response; for --file, one is minted and printed when omitted"
    )
    .option(
      "--resume",
      "Run this as the resume of a credit-blocked launch. If it is refused again, print `Still blocked` and exit 6 — never retried automatically."
    )
    .option(
      "--resume-from <runId>",
      "Resume a run MCPJam credits stopped partway: run only that run's unfinished cases. Implies --resume."
    )
    .addOption(runModeOption())
    .option("--wait", "Wait for every started run to reach a terminal status")
    .option(
      "--wait-timeout <ms>",
      `Maximum time to wait for completion (default ${DEFAULT_RUN_WAIT_TIMEOUT_MS}; a run held for its judge gets up to 31 more minutes unless this flag is set)`
    )
    .option(
      "--reporter <json-summary|junit-xml|html>",
      "Render the completed run report to stdout"
    )
    .option(
      "--out <path>",
      "Atomically write the completed report selected by --reporter (default: json-summary)"
    )
    .option(
      "--compose-client <id-or-name>",
      "Compose a stack to run instead of naming a saved environment: the client it runs as. Default is EPHEMERAL (does not attach to the suite)."
    )
    .option(
      "--compose-host <id-or-name>",
      "Deprecated alias for --compose-client"
    )
    .option(
      "--compose-computer <id-or-name>",
      "Sandbox image to pin on the composed stack"
    )
    .option(
      "--compose-model <id...>",
      "Model(s) to run on the composed stack. Replaces the client default unless --with-client-default is set."
    )
    .option(
      "--compose-model-selection <json...>",
      "A whole saved model selection (source, connection, settings.reasoningEffort) as JSON (or @file, or -): one cell for its model, at its effort. Alongside --compose-model. Repeat it to add several selections for one model (e.g. at low and at high) — each distinct selection is its own cell."
    )
    .option(
      "--with-client-default",
      "Also launch an inherit cell that uses each client's pinned model, alongside --compose-model"
    )
    .option(
      "--save-targets",
      "Attach the composed environments to the suite (append, capped at 10). Default is ephemeral."
    )
    .option(
      "--compose-server <id-or-name...>",
      "Server(s) to pin on the composed stack. Snapshots them into a server group, so the run keeps testing these servers even if the host's own server list changes later. Mutually exclusive with --compose-server-group."
    )
    .option(
      "--compose-server-group <id>",
      "Standalone server group to pin on the composed stack"
    )
    .option(
      "--compose-host-servers",
      "No longer supported: eval runs take their servers from a server group. Use --compose-server or --compose-server-group."
    )
    .option(
      "--compose-skill <id...>",
      "Project-shared skill IDs to pin on the composed stack"
    )
    .option(
      "--compose-secret <id...>",
      "Project SECRET IDs the composed stack grants to its runs. Without one a composed stack carries no credential — list them with `mcpjam secrets list`."
    )
    .option(
      "--allow-approximated <case...>",
      "Approve an `approximated` imported case for THIS RUN ONLY (authored case id). Repeatable. --file only, and requires --approval-reason."
    )
    .option(
      "--approval-reason <text>",
      "Why the approximations named by --allow-approximated are acceptable for this run (1-500 characters). Recorded on the run by the server."
    )
    .action(
      async (
        options: PlatformOptions & {
          allowApproximated?: string[];
          approvalReason?: string;
          composeClient?: string;
          composeHost?: string;
          composeComputer?: string;
          composeModel?: string[];
          composeModelSelection?: string[];
          withClientDefault?: boolean;
          saveTargets?: boolean;
          composeServer?: string[];
          composeServerGroup?: string;
          composeHostServers?: boolean;
          composeSkill?: string[];
          composeSecret?: string[];
          project?: string;
          suite?: string;
          file?: string;
          server?: string[];
          account?: string[];
          environment?: string[];
          client?: string[];
          host?: string[];
          allTargets?: boolean;
          requireNoAttachments?: boolean;
          repetitions?: number;
          iterations?: number;
          case?: string[];
          excludeSkills?: boolean;
          refreshSnapshot?: boolean;
          notes?: string;
          minPassRate?: number;
          matchOptions?: string;
          idempotencyKey?: string;
          resume?: boolean;
          resumeFrom?: string;
          mode?: EvalRunMode;
          wait?: boolean;
          waitTimeout?: string;
          reporter?: string;
          out?: string;
        },
        command
      ) => {
        if (options.file && options.suite) {
          throw usageError("Provide either --file or --suite, not both.");
        }
        if (!options.file && !options.suite) {
          throw usageError("Provide --suite <id-or-name> or --file <path>.");
        }
        if (
          options.iterations !== undefined &&
          options.repetitions !== undefined
        ) {
          throw usageError(
            "Use --iterations or --repetitions, not both — they are two spellings of one flag."
          );
        }
        const accounts = options.account?.map((selection) => {
          const parts = selection.split("=");
          const [serverId, accountId] = parts.map((part) => part.trim());
          if (parts.length !== 2 || !serverId || !accountId) {
            throw usageError("Use --account <server-id=account-id>.");
          }
          return { serverId, accountId };
        });
        // One selector from here down: `--client` is canonical under
        // `cloud eval`, `--host` is its deprecated alias, and both at once is
        // a refusal rather than a precedence rule.
        const clientSelectors = clientSelectorOf<string[]>(options);
        if (
          (options.reporter !== undefined || options.out !== undefined) &&
          !options.wait
        ) {
          throw usageError("--reporter and --out require --wait.");
        }
        if (options.waitTimeout !== undefined && !options.wait) {
          throw usageError("--wait-timeout requires --wait.");
        }
        const approvals = parseApprovalFlags(options);
        const globalOptions = evalGlobalOptions(command);
        // --resume-from implies --resume: both mean "this launch is itself a
        // retry after a credit block". A second refusal under it is reported as
        // `Still blocked` and never retried, so the CLI cannot spin.
        const resumed =
          options.resume === true || options.resumeFrom !== undefined;
        // A resume runs the source run's own unfinished cases, so it cannot also
        // fan out across targets. Caught here with a clear message rather than as
        // an opaque schema rejection from the group launch endpoint.
        const targetSelectors =
          (options.environment?.length ?? 0) +
          (options.client?.length ?? 0) +
          (options.host?.length ?? 0);
        if (
          options.resumeFrom !== undefined &&
          (options.allTargets || targetSelectors > 1)
        ) {
          throw usageError(
            "--resume-from cannot be combined with --all-targets or several --environment/--client targets; a resume reruns the stopped run's own unfinished cases on one target."
          );
        }
        // Refused before a `--file` launch writes the suite: the server picks
        // a resume's cases and refuses a case list beside it.
        if (options.resumeFrom !== undefined && options.case?.length) {
          throw usageError(
            "--resume-from cannot be combined with --case; a resume reruns the stopped run's own unfinished cases."
          );
        }
        const reporter = parseReporterFormat(options.reporter);
        const waitTimeoutMs =
          options.waitTimeout !== undefined
            ? parsePositiveInteger(options.waitTimeout, "--wait-timeout")
            : DEFAULT_RUN_WAIT_TIMEOUT_MS;
        // Zero when the caller named their own budget: they meant it.
        const gradingExtensionMs =
          options.waitTimeout !== undefined ? 0 : GRADING_WAIT_EXTENSION_MS;
        // Set by the operation's first step, before any use.
        let webOrigin = "";
        const resolved = resolveCloudProjectArgs(options);
        // Auth -> 3 is scoped to THIS action, and only under --wait: the shared
        // `runPlatformOperation` preflight (below) stays the chokepoint every
        // other Cloud command relies on, including `eval gate`'s exit 3 =
        // "incomplete". Calling the same check here first makes a missing
        // credential unambiguous before the launch even starts; the internal
        // preflight then passes identically.
        if (options.wait) {
          try {
            preflightCloudCredentials(platformOptionsOf(command));
          } catch (error) {
            if (error instanceof CliError && error.exitCode === 2) throw error;
            if (error instanceof CliError) {
              throw new CliError(error.code, error.message, 3, error.details);
            }
            throw error;
          }
        }
        // A refused `--file` launch resumes on its suite by id, and a suite
        // launch with no `--case` runs every stored case, including the rows
        // the file disabled. Its resume names the cases this launch ran.
        let fileRunCases: string[] | undefined;
        // An approved launch replays from the file itself (approvals name its
        // authored cases), so it keeps the file's own case choice.
        const replayOptions = () =>
          fileRunCases && !approvals
            ? { ...options, case: fileRunCases }
            : options;
        let result: RunEvalSuiteResult;
        try {
          result = await runPlatformCommand(
            platformOptionsOf(command),
            globalOptions.timeout,
            (context) => {
              webOrigin = context.webOrigin;
              // Fired the moment the operation resolves the disclosure for the
              // FROZEN launch plan — before it creates the run. Printing here,
              // synchronously from the callback, is what makes this actually
              // pre-run for a human watching the terminal: reading it off the
              // finished receipt afterward would print it only after the run had
              // already been created and had possibly already sent content.
              //
              // REDIRECTED TO STDERR when a reporter is configured: `--reporter`
              // writes a single structured document (junit-xml/json-summary) to
              // stdout later, and prepending human prose there would make that
              // document unparseable. But fully suppressing the block would
              // leave a CI user — the population most likely to want a record of
              // what a run discloses — with no route to it at all, despite the
              // fetch happening either way. Printing to stderr keeps stdout a
              // single parseable document while still surfacing the disclosure
              // somewhere a human or a log aggregator can see it. `--format
              // json` without a reporter is unaffected — `writeRunDisclosure`
              // already no-ops there regardless of stream.
              const onDisclosure = (disclosure: PlatformEvalRunDisclosure) => {
                writeRunDisclosure(
                  globalOptions.format,
                  disclosure,
                  reporter === undefined ? process.stdout : process.stderr
                );
              };
              // The failure counterpart: without this, a fetch that failed and a
              // build with no disclosure feature at all look IDENTICAL to a
              // human running this command — no output either way. Same
              // reporter-stream rule as onDisclosure: stderr under a reporter,
              // stdout otherwise, never gates or delays the launch.
              const onDisclosureUnavailable = (reason: string) => {
                if (globalOptions.format !== "human") return;
                const stream =
                  reporter === undefined ? process.stdout : process.stderr;
                stream.write(`Pre-run disclosure unavailable: ${reason}\n`);
              };
              if (options.file) {
                const source = readSuiteFileInput(options.file);
                return executeEvalRunFromFile(
                  {
                    client: context.client,
                    signal: context.signal,
                    onDisclosure,
                    onDisclosureUnavailable,
                    onIdempotencyKey: (key) => {
                      process.stderr.write(`Eval idempotency key: ${key}\n`);
                    },
                    onRunCases: (caseIds) => {
                      fileRunCases = caseIds;
                    },
                  },
                  {
                    source,
                    label: options.file === "-" ? "<stdin>" : options.file,
                    projectSelector: resolved.project ?? options.project,
                    knobs: {
                      ...(accounts ? { accounts } : {}),
                      ...(options.server ? { server: options.server } : {}),
                      ...(options.environment
                        ? { environment: options.environment }
                        : {}),
                      ...(clientSelectors ? { host: clientSelectors } : {}),
                      ...(options.allTargets ? { allTargets: true } : {}),
                      ...(options.requireNoAttachments
                        ? { requireNoAttachments: true }
                        : {}),
                      ...(options.iterations !== undefined ||
                      options.repetitions !== undefined
                        ? {
                            iterations:
                              options.iterations ?? options.repetitions,
                          }
                        : {}),
                      ...(options.case?.length ? { case: options.case } : {}),
                      ...(options.excludeSkills ? { excludeSkills: true } : {}),
                      ...(options.refreshSnapshot
                        ? { refreshSnapshot: true }
                        : {}),
                      ...(options.notes !== undefined
                        ? { notes: options.notes }
                        : {}),
                      ...(options.minPassRate !== undefined
                        ? { minPassRate: options.minPassRate }
                        : {}),
                      ...(options.matchOptions
                        ? {
                            matchOptions: parseMatchOptionsOption(
                              options.matchOptions
                            ),
                          }
                        : {}),
                      ...(options.idempotencyKey
                        ? { idempotencyKey: options.idempotencyKey }
                        : {}),
                      ...(options.resumeFrom
                        ? { resumeFromRunId: options.resumeFrom }
                        : {}),
                      ...(options.mode ? { mode: options.mode } : {}),
                      ...(approvals ? { approvals } : {}),
                      ...composeField(options),
                    },
                  }
                );
              }
              return withCatalogHostHint(clientSelectors, () =>
                runEvalSuiteOperation.execute(
                  {
                    project: resolved.project ?? options.project,
                    suite: options.suite!,
                    ...(accounts ? { accounts } : {}),
                    ...(options.server ? { servers: options.server } : {}),
                    // ONE value maps to the singular field, several to the plural:
                    // the op rejects sending both, and the singular carries the
                    // long-standing description a caller may already rely on.
                    ...selectorField(
                      "environment",
                      "environments",
                      options.environment
                    ),
                    ...selectorField("client", "clients", clientSelectors),
                    ...(options.allTargets ? { allAttached: true } : {}),
                    ...(options.requireNoAttachments
                      ? { requireNoAttachments: true }
                      : {}),
                    // One canonical key on the wire whichever flag was typed;
                    // the op accepts `iterations` and folds it to the run's
                    // `iterationOverride`.
                    ...(options.iterations !== undefined ||
                    options.repetitions !== undefined
                      ? {
                          iterations: options.iterations ?? options.repetitions,
                        }
                      : {}),
                    ...(options.case?.length ? { cases: options.case } : {}),
                    ...(options.excludeSkills ? { excludeSkills: true } : {}),
                    ...(options.refreshSnapshot
                      ? { refreshSnapshot: true }
                      : {}),
                    ...(options.notes !== undefined
                      ? { notes: options.notes }
                      : {}),
                    ...(options.minPassRate !== undefined
                      ? { minPassRate: options.minPassRate }
                      : {}),
                    ...(options.matchOptions
                      ? {
                          matchOptions: parseMatchOptionsOption(
                            options.matchOptions
                          ),
                        }
                      : {}),
                    ...(options.idempotencyKey
                      ? { idempotencyKey: options.idempotencyKey }
                      : {}),
                    ...(options.resumeFrom
                      ? { resumeFromRunId: options.resumeFrom }
                      : {}),
                    ...(options.mode ? { mode: options.mode } : {}),
                    ...composeField(options),
                  },
                  {
                    client: context.client,
                    signal: context.signal,
                    onDisclosure,
                    onDisclosureUnavailable,
                  }
                )
              );
            },
            { projectScope: resolved.projectScope }
          );
        } catch (error) {
          // A credit refusal that names a person-must-act step (anything but
          // `wait`) is a block, not a fault: no run was created, and the only
          // honest output is the one step plus the command to resume once the
          // user tops up. Handled here regardless of --wait, so `eval run`
          // exits 6 the same way with or without it.
          const launchRecovery =
            error instanceof CliError
              ? creditRecoveryOfCliError(error)
              : undefined;
          if (error instanceof CliError && isCreditBlock(launchRecovery)) {
            const block = refusedLaunchCreditBlock(
              error.details,
              launchRecovery,
              replayOptions()
            );
            if (globalOptions.format === "human") {
              process.stderr.write(`${error.message}\n`);
              writeCreditBlocks("human", [block], resumed, process.stderr);
            } else {
              writeResult(
                {
                  ...toStructuredError(
                    resumed
                      ? new CliError(
                          error.code,
                          error.message,
                          error.exitCode,
                          detailsWithoutRepeatResume(error.details)
                        )
                      : error
                  ),
                  creditRecovery: launchRecovery,
                  ...creditBlocksJsonFields([block], resumed, true),
                },
                globalOptions.format
              );
            }
            setProcessExitCode(EVAL_RUN_BLOCKED_EXIT_CODE);
            return;
          }
          // Launch-phase remap, --wait only: a thrown CliError whose exitCode
          // is not already 2 (usage error / invalid suite file — untouched)
          // gets reclassified by wire code. `toCliError` drops the HTTP
          // status, so classification reads the code string, not the status.
          // `details` rides along too: a billing failure the v1 API collapsed
          // onto the wire code FORBIDDEN is only distinguishable from a real
          // credential rejection by `details.code`.
          if (
            options.wait &&
            error instanceof CliError &&
            error.exitCode !== 2
          ) {
            throw new CliError(
              error.code,
              error.message,
              classifyLaunchErrorExitCode(error.code, error.details),
              error.details
            );
          }
          throw error;
        }
        // Fan-out targets credits refused: each gets its own resume command.
        const refusedBlocks = refusedTargetCreditBlocks(
          result,
          replayOptions()
        );
        const receipt = receiptWithoutRepeatResumes(result, resumed);
        // EXACTLY ONE JSON document on `--format json`: the receipt already
        // carries every run, so appending human lines to it would make the
        // stream unparseable for the CI callers that read it. The human-mode
        // block already printed from `onDisclosure`, ahead of the launch
        // itself — nothing to print again here.
        if (!options.wait) {
          writeResult(
            globalOptions.format === "json"
              ? {
                  ...receipt,
                  ...creditBlocksJsonFields(refusedBlocks, resumed, false),
                }
              : receipt,
            globalOptions.format
          );
          writeRunGroupSummary(globalOptions.format, webOrigin, result);
          writeCreditBlocks(globalOptions.format, refusedBlocks, resumed);
          // A partial or wholly failed fan-out is not a success. Exiting 0 would
          // let a pipeline treat "1 of 3 runs never started" as a clean launch;
          // a target refused for credits a person must add exits 6 instead.
          const launchCode = launchCreditExitCode(result, refusedBlocks);
          if (launchCode !== 0) setProcessExitCode(launchCode);
          return;
        }

        const needsReport = reporter !== undefined || options.out !== undefined;
        // Re-checked explicitly, same as the launch-phase preflight above and
        // for the same reason: `runPlatformOperation`'s own internal recheck
        // is the ONE thing that can fail from this call's outer preamble
        // (nothing inside the callback below escapes its own per-target
        // catches), and a credential that died between the launch and here
        // must read as 3 (auth), not whatever `toCliError` defaults to. The
        // launch receipt is written first — it is the only record of run ids
        // already paid for, and nothing else has reached stdout yet.
        try {
          preflightCloudCredentials(platformOptionsOf(command));
        } catch (error) {
          writeResult({ launch: result, runs: [] }, globalOptions.format);
          writeRunGroupSummary(globalOptions.format, webOrigin, result);
          if (error instanceof CliError && error.exitCode === 2) throw error;
          if (error instanceof CliError) {
            throw new CliError(error.code, error.message, 3, error.details);
          }
          throw error;
        }
        let accountServerNames: ReadonlyMap<string, string> = new Map();
        const completion = await runPlatformCommand(
          platformOptionsOf(command),
          // The extension has to be in the OUTER budget too. That budget aborts
          // the whole command, so an inner deadline pushed past it would be
          // killed before it could be reached — the extension would exist and
          // never apply.
          Math.max(globalOptions.timeout, waitTimeoutMs + gradingExtensionMs),
          async ({ client, signal }) => {
            const deadline = Date.now() + waitTimeoutMs;
            const waited = await Promise.all(
              result.targets
                .filter((target) => target.status === "started")
                .map(async (target) => {
                  try {
                    return {
                      ok: true as const,
                      run: await waitForEvalRun(
                        client,
                        signal,
                        result.project.id,
                        target.runId,
                        deadline,
                        gradingExtensionMs
                      ),
                    };
                  } catch (error) {
                    // Capture the WIRE code before stringifying: `errorCode`,
                    // never `code` — the telemetry redactor treats any key
                    // normalizing to "code" as a possible OAuth authorization
                    // code and keeps only SCREAMING_SNAKE values (see
                    // launchFailureCases above). Only set for a real
                    // PlatformApiError; a deadline timeout (a CliError from
                    // waitForEvalRun) carries none, which is fine — the
                    // classifier's "else" bucket already means "no valid
                    // verdict observed".
                    return {
                      ok: false as const,
                      runId: target.runId,
                      error:
                        error instanceof Error ? error.message : String(error),
                      ...(isPlatformApiError(error)
                        ? { errorCode: error.code }
                        : {}),
                    };
                  }
                })
            );
            const runs = waited.flatMap((entry) =>
              entry.ok ? [entry.run] : []
            );
            accountServerNames = await runAccountServerNames(
              client,
              signal,
              result.project.id,
              runs,
              globalOptions.format
            );
            const waitErrors = waited.flatMap((entry) =>
              !entry.ok
                ? [
                    {
                      runId: entry.runId,
                      error: entry.error,
                      ...(entry.errorCode
                        ? { errorCode: entry.errorCode }
                        : {}),
                    },
                  ]
                : []
            );

            if (!needsReport) {
              // No report was asked for, so no iteration walk was paid for — but
              // the whole value of `--wait` is being told what happened, and
              // without this a failing wait prints a receipt and an exit code and
              // nothing about why. One bounded read buys that back.
              //
              // NOT human-only any more. `--format json` used to drop this on the
              // floor — the guard read `format === "human"` — so the machine
              // consumer, the one that cannot ask a follow-up question, was the
              // one surface that never got the decision. The cost is exactly one
              // extra read on `--wait --format json` single-run paths (and, on a
              // deployment without the endpoint, a bounded fallback walk).
              //
              // SINGLE-RUN ONLY, here and below. `StructuredRunReport` carries
              // one summary and a fan-out has several runs; attaching one of them
              // would label a report about N runs with the decision of one.
              const soloSummary =
                result.targets.length === 1 &&
                runs.length === 1 &&
                isEvalRunTerminalStatus(runs[0]!.status)
                  ? await readEvalRunDecisionSummary(
                      client,
                      signal,
                      result.project.id,
                      runs[0]!
                    )
                  : undefined;
              const creditStops = await readRunCreditStops(
                client,
                signal,
                result.project.id,
                runs
              );
              // Deliberately does NOT throw on `waitErrors` here. Throwing from
              // inside the platform command skips the receipt below, and the
              // receipt is the only place the launched run ids are printed: a
              // `--wait --format json > out.json` that timed out would leave
              // `out.json` EMPTY, with the ids surviving only as prose inside a
              // stderr message. The caller cannot find, resume, or cancel the
              // runs it just paid for. The shared exit path below raises the
              // same failure after the receipt is on stdout.
              return {
                runs,
                waitErrors,
                reportInputs: [] as StructuredEvalRunInput[],
                iterationErrorCodes: new Map<string, string>(),
                ...(soloSummary ? { decisionSummary: soloSummary } : {}),
                creditStops,
              };
            }

            // A run's own id, not `StructuredEvalRunInput` (a shared SDK type
            // report-building also consumes), is what carries a fetch
            // failure's wire code out of this loop — smuggling a new field
            // onto that type would leak an eval.ts-only concern into it.
            const iterationErrorCodes = new Map<string, string>();
            const reportInputs = await Promise.all(
              runs.map(async (run): Promise<StructuredEvalRunInput> => {
                try {
                  const iterations = await fetchAllIterations(
                    client,
                    signal,
                    result.project.id,
                    run.id
                  );
                  return {
                    run,
                    iterations: iterations.items,
                    iterationsComplete: iterations.complete,
                  };
                } catch (error) {
                  if (isPlatformApiError(error)) {
                    iterationErrorCodes.set(run.id, error.code);
                  }
                  return {
                    run,
                    iterations: [],
                    iterationsComplete: false,
                    iterationError:
                      error instanceof Error ? error.message : String(error),
                  };
                }
              })
            );
            // Free: assembled from the walk `reportInputs` already performed,
            // through the same assembler the API endpoint calls. Skipped when the
            // walk failed — a summary built from an empty iteration list would
            // report zero failures for a run nobody managed to read.
            const solo =
              result.targets.length === 1 &&
              runs.length === 1 &&
              reportInputs.length === 1
                ? reportInputs[0]!
                : undefined;
            const decisionSummary =
              solo && solo.iterationError === undefined
                ? decisionSummaryFromIterations({
                    projectId: result.project.id,
                    run: solo.run,
                    iterations: {
                      items: [...solo.iterations],
                      complete: solo.iterationsComplete,
                    },
                  })
                : undefined;
            // Read off the walk above where it succeeded, with no extra read.
            const creditStops = await readRunCreditStops(
              client,
              signal,
              result.project.id,
              runs,
              new Map(
                reportInputs
                  .filter((input) => input.iterationError === undefined)
                  .map((input) => [
                    input.run.id,
                    { iterations: input.iterations },
                  ])
              )
            );
            return {
              runs,
              waitErrors,
              reportInputs,
              iterationErrorCodes,
              ...(decisionSummary ? { decisionSummary } : {}),
              creditStops,
            };
          },
          {
            projectScope: resolved.projectScope,
            quiet: true,
          }
        );

        const report = needsReport
          ? buildEvalRunReport(completion.reportInputs, {
              cases: [
                ...launchFailureCases(result),
                ...completion.waitErrors.map((entry) => ({
                  id: `${entry.runId}:wait`,
                  title: `${entry.runId}: completion`,
                  category: "reporting",
                  passed: false,
                  error: entry.error,
                })),
              ],
              metadata: {
                project: result.project,
                suite: result.suite,
                ...(result.runGroupId ? { runGroupId: result.runGroupId } : {}),
              },
              ...(completion.decisionSummary
                ? { decisionSummary: completion.decisionSummary }
                : {}),
            })
          : undefined;

        // Computed BEFORE the `--out` write: a local write failure must MERGE
        // into this verdict-derived code (worst-of), never overwrite it — a
        // run that actually failed (1) or hit a mid-wait auth failure (3)
        // outranks a plain local I/O problem (4), per the documented severity
        // order. Assigning the write failure a flat 4 here would silently
        // mask an already-known verdict failure the moment `--out` also
        // happened to be unwritable.
        const reportingErrors = completion.reportInputs.filter(
          (input) => !input.iterationsComplete || input.iterationError
        );
        const reportingFailedRunIds = new Set(
          reportingErrors.map((input) => input.run.id)
        );
        const runOutcomes: EvalRunWaitRunOutcome[] = completion.runs.map(
          (run) => ({
            status: run.status,
            result: run.result,
            reportingFailed: reportingFailedRunIds.has(run.id),
            reportingFailedErrorCode: completion.iterationErrorCodes.get(
              run.id
            ),
          })
        );
        // A credit stop or refusal whose step a person must take (anything but
        // `wait`) is a block: the run finalized `failed` (base code 5), or the
        // target never launched (4), but the actionable outcome is "a person
        // must add credits, then resume", so it merges to 6, per target. A
        // `wait` recovery keeps the base code.
        const soloRecovery =
          result.targets.length === 1
            ? completion.creditStops[0]?.recovery
            : undefined;
        // A replayed fan-out returns the targets that had started as their
        // earlier runs (`deduped`). Their stops belong to the first launch,
        // which already reported them, so they are not this resume's blocks.
        const earlierRunIds = new Set(
          resumed && result.targets.length > 1
            ? result.targets.flatMap((target) =>
                target.status === "started" && target.deduped
                  ? [target.runId]
                  : []
              )
            : []
        );
        const creditBlocks = [
          ...refusedBlocks,
          ...completion.creditStops
            .filter(
              (stop) =>
                isCreditBlock(stop.recovery) &&
                !earlierRunIds.has(stop.run.id) &&
                hasCasesToResume(stop.run)
            )
            .map((stop) =>
              stoppedRunCreditBlock(stop, {
                ...options,
                project: result.project.id,
              })
            ),
        ];
        const code = worstOf([
          evalRunWaitExitCode({
            launchOutcome: result.outcome,
            runs: runOutcomes,
            waitErrors: completion.waitErrors,
          }),
          ...(creditBlocks.length > 0 ? [EVAL_RUN_BLOCKED_EXIT_CODE] : []),
        ]);

        // Captured, NOT thrown here: the receipt below (or the reporter
        // stdout) carries the only copy of the launched run ids, and a local
        // disk error must not cost the caller those ids the way an early
        // throw would — same discipline the wait-error path above already
        // follows, for the same reason.
        let outWriteError: string | undefined;
        if (options.out && report) {
          try {
            await writeReporterArtifact(
              options.out,
              reporter ?? "json-summary",
              report
            );
          } catch (error) {
            outWriteError =
              error instanceof Error ? error.message : String(error);
          }
        }
        if (reporter && report) {
          writeReporterResult(reporter, report);
          // The report format has no field for a resume, so the step and its
          // command go to stderr and stdout stays one parseable document.
          writeCreditBlocks("human", creditBlocks, resumed, process.stderr);
        } else {
          writeResult(
            {
              launch: receipt,
              runs: completion.runs,
              // ONE DOCUMENT, and the decision belongs in it. `--format json` is
              // the stable contract and the human block below is not, so a
              // pipeline that reads stdout used to get run ids and a status and
              // had to make a second call to learn what the run decided.
              //
              // JSON ONLY, though: `writeResult` pretty-prints this same object
              // in human format, so leaving it ungated would print the raw wire
              // enums directly above the label-aware block written to replace
              // them. `eval status` strips it for the same reason.
              ...(globalOptions.format === "json" && completion.decisionSummary
                ? { decisionSummary: completion.decisionSummary }
                : {}),
              ...(globalOptions.format === "json" && soloRecovery
                ? { creditRecovery: soloRecovery }
                : {}),
              ...(globalOptions.format === "json"
                ? creditBlocksJsonFields(
                    creditBlocks,
                    resumed,
                    result.targets.length === 1
                  )
                : {}),
            },
            globalOptions.format
          );
          writeRunAccounts(
            globalOptions.format,
            completion.runs,
            accountServerNames
          );
          writeRunGroupSummary(globalOptions.format, webOrigin, result);
          // Human only, and after the receipt: the receipt carries the run ids
          // and must reach stdout first whatever else happens.
          writeEvalDecisionSummary(
            globalOptions.format,
            completion.decisionSummary,
            process.stdout
          );
          // A person-must-act block prints the one step and a command per
          // blocked target to resume once the user tops up; `Still blocked`
          // instead for a launch a resume saw refused again. Any other
          // recovery (a `wait`) keeps the plain `Recovery:` line.
          if (creditBlocks.length > 0) {
            writeCreditBlocks(globalOptions.format, creditBlocks, resumed);
          } else {
            writeCreditRecovery(globalOptions.format, soloRecovery);
          }
          writeTooLargeToResume(
            globalOptions.format,
            completion.creditStops
              .filter((stop) => isCreditBlock(stop.recovery))
              .map((stop) => stop.run)
          );
        }

        // Everything above has already been written — report file, reporter
        // stdout, or the launch receipt. Only now may this fail.
        if (outWriteError !== undefined) {
          // A local `--out` write failure is infrastructure the CLI itself
          // observed, never a verdict — merged toward 4, not the
          // INTERNAL_ERROR default of 1 a bare fs error would otherwise get
          // from `normalizeCliError`, and never allowed to outrank an
          // already-computed verdict failure (1) or auth failure (3).
          throw cliError("OUT_WRITE_FAILED", outWriteError, worstOf([code, 4]));
        }
        if (reportingErrors.length > 0 || completion.waitErrors.length > 0) {
          const affectedRunIds = [
            ...reportingErrors.map((input) => input.run.id),
            ...completion.waitErrors.map((entry) => entry.runId),
          ];
          throw cliError(
            "OPERATIONAL_ERROR",
            needsReport
              ? `Completed eval run report is incomplete for: ${affectedRunIds.join(
                  ", "
                )}.`
              : `Did not observe completion for: ${affectedRunIds.join(", ")}.`,
            code,
            {
              // Machine-readable, because the message is not: a pipeline that
              // needs to resume or cancel these runs should not have to parse
              // English out of stderr.
              runIds: affectedRunIds,
              ...(completion.waitErrors.length > 0
                ? { waitErrors: completion.waitErrors }
                : {}),
            }
          );
        }

        setProcessExitCode(code);
      }
    );

  addProjectOption(
    evals
      .command("status")
      .description("Get the status and summary of an eval run")
      .requiredOption("--run <id>", "Eval run ID (from `eval run`)")
  )
    .option(
      "--diagnostics-limit <n>",
      "Failure diagnostics per page (1–200; default 20)"
    )
    .option(
      "--diagnostics-cursor <cursor>",
      "Cursor from a previous response's decisionSummary.diagnostics.nextCursor"
    )
    .option(
      "--stages",
      "Print all six user-value chain rows for each failing trial (human output)"
    )
    .action(
      async (
        options: PlatformOptions & {
          project?: string;
          run: string;
          diagnosticsLimit?: string;
          diagnosticsCursor?: string;
          stages?: boolean;
        },
        command
      ) => {
        const globalOptions = evalGlobalOptions(command);
        // Set by the operation's first step, before any use.
        let webOrigin = "";
        let accountServerNames: ReadonlyMap<string, string> = new Map();
        let decisionSummary: EvalRunDecisionSummary | undefined;
        const resolved = resolveCloudProjectArgs(options);
        // VALIDATED, not cast. The cast this replaced asserted a shape rather
        // than checking one, so `--diagnostics-limit 500` would have travelled
        // to the wire instead of failing here against the schema's own 1..200
        // bound. `projectOptional` is load-bearing: the schema requires
        // `project` and the cloud CLI fills it from --project/env/link AFTER
        // this point, so without the flag omitting the flag becomes a usage
        // error on a command that has always worked without it.
        const input = validateOpInput(
          getEvalRunOperation,
          {
            runId: options.run,
            ...(resolved.project === undefined
              ? {}
              : { project: resolved.project }),
            ...(options.diagnosticsLimit !== undefined
              ? {
                  diagnosticsLimit: parsePositiveInteger(
                    options.diagnosticsLimit,
                    "--diagnostics-limit"
                  ),
                }
              : {}),
            ...(options.diagnosticsCursor !== undefined
              ? { diagnosticsCursor: options.diagnosticsCursor }
              : {}),
          },
          { projectOptional: true }
        );
        const result = await runPlatformCommand(
          platformOptionsOf(command),
          globalOptions.timeout,
          async (context) => {
            webOrigin = context.webOrigin;
            const result = await getEvalRunOperation.execute(input, {
              client: context.client,
              signal: context.signal,
            });
            accountServerNames = await runAccountServerNames(
              context.client,
              context.signal,
              result.project.id,
              [result.run],
              globalOptions.format
            );
            // Any terminal run that did NOT pass — not just a failed one.
            // `inconclusive` and a run that stopped without a verdict are the
            // outcomes a reader is least able to explain on their own, and the
            // summary is the only place that says which check withheld it. A
            // clean pass is skipped: there is nothing to diagnose, and the extra
            // read would buy a block of "0 non-passing" noise.
            //
            // `getEvalRunOperation` already uses the endpoint-first, shared
            // fallback reader. Reuse that exact object instead of doing a second
            // network read (and, on old deployments, a second iteration walk).
            if (
              globalOptions.format === "human" &&
              isEvalRunTerminalStatus(result.run.status) &&
              result.run.result !== "passed"
            ) {
              decisionSummary = result.decisionSummary;
            }
            return result;
          },
          {
            projectScope: resolved.projectScope,
            quiet: globalOptions.quiet,
          }
        );
        // A run MCPJam credits stopped and whose step a person must take is a
        // block: the reader must resume it once the user tops up. The resume
        // command reconstructs from the run record (suite + project + this run
        // as the source); `status` carries no launch knobs, so it is the exact
        // minimum that runs the unfinished cases. There is none when the backend
        // would refuse every resume: nothing is left to run, or the run is too
        // large. A run whose resume reruns an approved approximation resumes
        // from its suite file instead, the only route that sends approvals; the
        // SDK withholds its `resume` call, so that call is not the test here.
        const statusResume = statusResumeOptions(
          result.run,
          result.project.id
        );
        const statusBlock =
          isCreditBlock(result.creditRecovery) && hasCasesToResume(result.run)
            ? stoppedRunCreditBlock(
                {
                  run: result.run,
                  recovery: result.creditRecovery,
                  ...(result.incompleteCases
                    ? { incompleteCases: result.incompleteCases }
                    : {}),
                },
                statusResume
              )
            : undefined;
        // The wire-shaped result is useful in JSON, but human output must not
        // leak raw decision enums (for example `argumentMismatch`) before the
        // label-aware summary below. The operation still returns the canonical
        // object verbatim for MCP/JSON consumers; this only removes the duplicate
        // machine payload from the human terminal.
        const resultForOutput =
          globalOptions.format === "human"
            ? (() => {
                const {
                  decisionSummary: _decisionSummary,
                  creditRecovery: _creditRecovery,
                  resume: _resume,
                  resumeWithheld: _resumeWithheld,
                  incompleteCases: _incompleteCases,
                  ...humanResult
                } = result;
                return humanResult;
              })()
            : statusBlock
              ? {
                  ...result,
                  resumeCommand: statusBlock.resumeCommand,
                  resumeArgv: statusBlock.resumeArgv,
                  ...(statusResume.file
                    ? { resumeNeedsInput: SUITE_FILE_RESUME_PLACEHOLDERS }
                    : {}),
                }
              : result;
        writeResult(resultForOutput, globalOptions.format);
        writeRunAccounts(globalOptions.format, [result.run], accountServerNames);
        writeJudgeSummary(globalOptions.format, result.run.judges);
        // Payload, then WHY, then WHERE. The `View:` line stays last on purpose:
        // it is the one thing a reader acts on after reading the rest, and a
        // block printed under it would push it out of sight on a long run.
        writeEvalDecisionSummary(
          globalOptions.format,
          decisionSummary,
          process.stdout,
          { stages: options.stages === true }
        );
        if (statusBlock) {
          writeCreditBlocks(globalOptions.format, [statusBlock], false);
          if (globalOptions.format === "human" && statusResume.file) {
            process.stdout.write(
              `The resume reruns approximated cases this run approved, and a --suite resume can't send approvals. Replace ${SUITE_FILE_PLACEHOLDER} with the suite file the run was launched from, pass --allow-approximated once per approved case, and give your own --approval-reason.\n`
            );
          }
        } else {
          writeCreditRecovery(globalOptions.format, result.creditRecovery);
          if (isCreditBlock(result.creditRecovery)) {
            writeTooLargeToResume(globalOptions.format, [result.run]);
          }
        }
        writeRunLink(globalOptions.format, webOrigin, {
          projectId: result.project.id,
          suiteId: result.run.suiteId,
          runId: result.run.id,
        });
        if (statusBlock) {
          setProcessExitCode(EVAL_RUN_BLOCKED_EXIT_CODE);
        }
      }
    );

  addProjectOption(
    evals
      .command("stage-analytics")
      .description(
        "Read the user-value chain funnel for one run (--run) or a suite's runs as a trend series (--suite)"
      )
  )
    .option("--run <id>", "Eval run ID — one run's funnel")
    .option(
      "--suite <id-or-name>",
      "Eval suite name or ID — one page of runs, newest first"
    )
    .option(
      "--cursor <cursor>",
      "Pagination cursor from a previous response (--suite only)"
    )
    .option("--limit <n>", "Documents per page, 1-100 (--suite only)")
    .action(
      async (
        options: PlatformOptions & {
          project?: string;
          run?: string;
          suite?: string;
          cursor?: string;
          limit?: string;
        },
        command
      ) => {
        // XOR, and both halves refused explicitly. `--run` and `--suite` address
        // two genuinely different reads — one document, or a page of them — so
        // "neither" has nothing to fetch and "both" would silently pick one and
        // answer a question the caller did not ask.
        if ((options.run === undefined) === (options.suite === undefined)) {
          throw usageError(
            "Provide either --run <id> or --suite <id-or-name>, not both."
          );
        }
        const suiteMode = options.suite !== undefined;
        if (
          !suiteMode &&
          (options.cursor !== undefined || options.limit !== undefined)
        ) {
          // A single run has ONE document. Accepting paging flags there would
          // imply pages that do not exist.
          throw usageError("--cursor and --limit apply to --suite only.");
        }
        const operation = suiteMode
          ? listEvalSuiteStageAnalyticsOperation
          : getEvalRunStageAnalyticsOperation;
        // `projectOptional` is load-bearing: both schemas REQUIRE `project` (a
        // run id alone is ambiguous across projects), and the cloud CLI fills it
        // from --project/env/link/automatic AFTER this point. Without the flag,
        // omitting --project would be a usage error on a command that should
        // resolve a project the way every sibling does.
        const input = validateOpInput(
          operation as PlatformOperation<Record<string, unknown>, unknown>,
          {
            ...(options.project === undefined
              ? {}
              : { project: options.project }),
            ...(suiteMode
              ? {
                  suite: options.suite,
                  ...(options.cursor !== undefined
                    ? { cursor: options.cursor }
                    : {}),
                  ...(options.limit !== undefined
                    ? { limit: parsePositiveInteger(options.limit, "--limit") }
                    : {}),
                }
              : { runId: options.run }),
          },
          { projectOptional: true }
        );
        await executeOp(
          operation as PlatformOperation<Record<string, unknown>, unknown>,
          input,
          options,
          command
        );
      }
    );

  addProjectOption(
    evals
      .command("route-facts")
      .description(
        "Read the tool routes a run's trials took — which paths were used, and which expected tools were missing or substituted"
      )
      .requiredOption("--run <id>", "Eval run ID (from `eval run`)")
  ).action(
    async (
      options: PlatformOptions & { project?: string; run: string },
      command
    ) => {
      const input = validateOpInput(
        getEvalRunRouteFactsOperation as PlatformOperation<
          Record<string, unknown>,
          unknown
        >,
        {
          runId: options.run,
          ...(options.project === undefined
            ? {}
            : { project: options.project }),
        },
        { projectOptional: true }
      );
      await executeOp(
        getEvalRunRouteFactsOperation as PlatformOperation<
          Record<string, unknown>,
          unknown
        >,
        input,
        options,
        command
      );
    }
  );

  addProjectOption(
    evals
      .command("server-facts")
      .description(
        "Read the server a run was taken against — tool surface, catalog size, annotation coverage, tool-metadata signals, and what connect and discovery observed"
      )
      .requiredOption("--run <id>", "Eval run ID (from `eval run`)")
  ).action(
    async (
      options: PlatformOptions & { project?: string; run: string },
      command
    ) => {
      const input = validateOpInput(
        getEvalRunServerFactsOperation as PlatformOperation<
          Record<string, unknown>,
          unknown
        >,
        {
          runId: options.run,
          ...(options.project === undefined
            ? {}
            : { project: options.project }),
        },
        { projectOptional: true }
      );
      await executeOp(
        getEvalRunServerFactsOperation as PlatformOperation<
          Record<string, unknown>,
          unknown
        >,
        input,
        options,
        command
      );
    }
  );

  const descriptionExperiment = evals
    .command("description-experiment")
    .description(
      "Propose, start, or read a two-arm tool-description rewrite experiment"
    );

  addProjectOption(
    descriptionExperiment
      .command("propose")
      .description(
        "Draft a rewritten tool description from a finished run's failed trials. Included with MCPJam; no customer credits consumed; subject to MCPJam's daily analysis budget. Poll `description-experiment get` rather than re-proposing."
      )
      .requiredOption("--run <id>", "Source eval run ID")
      .requiredOption("--tool <name>", "Catalog tool name to rewrite")
      .option("--case <id...>", "Limit evidence to these case ids")
  ).action(
    async (
      options: PlatformOptions & {
        project?: string;
        run: string;
        tool: string;
        case?: string[];
      },
      command
    ) => {
      // `projectOptional`, like `route-facts`: the operation's schema REQUIRES
      // `project`, and the cloud CLI fills it from --project/env/link/automatic
      // AFTER this point. Without the flag, omitting --project would be a
      // usage error on a command that should resolve a project the way every
      // sibling does.
      const input = validateOpInput(
        proposeEvalDescriptionRewriteOperation,
        {
          runId: options.run,
          toolName: options.tool,
          ...(options.case && options.case.length > 0
            ? { caseIds: options.case }
            : {}),
          ...(options.project === undefined
            ? {}
            : { project: options.project }),
        },
        { projectOptional: true }
      );
      await executeOp(
        proposeEvalDescriptionRewriteOperation as PlatformOperation<
          Record<string, unknown>,
          unknown
        >,
        input as Record<string, unknown>,
        options,
        command
      );
    }
  );

  addProjectOption(
    descriptionExperiment
      .command("start")
      .description(
        "Launch the two-arm experiment (original + rewrite). Spends eval-iteration credits; poll `description-experiment get`."
      )
      .requiredOption("--experiment <id>", "Description-experiment ID")
      .option("--case-scope <scope>", "Which cases to replay: all or affected")
      .option("--iterations <n>", "Iterations per case per arm (1–10)")
      .option("--repetitions <n>", "Legacy spelling of --iterations (1–10)")
      .option(
        "--max-iterations <n>",
        "Refuse if the planned total (cases × iterations × arms) exceeds this (max 400)"
      )
      .option("--max-trials <n>", "Legacy spelling of --max-iterations")
  ).action(
    async (
      options: PlatformOptions & {
        project?: string;
        experiment: string;
        caseScope?: string;
        iterations?: string;
        repetitions?: string;
        maxIterations?: string;
        maxTrials?: string;
      },
      command
    ) => {
      if (
        options.iterations !== undefined &&
        options.repetitions !== undefined
      ) {
        throw usageError(
          "Use --iterations or --repetitions, not both — they are two spellings of one flag."
        );
      }
      if (
        options.maxIterations !== undefined &&
        options.maxTrials !== undefined
      ) {
        throw usageError(
          "Use --max-iterations or --max-trials, not both — they are two spellings of one flag."
        );
      }
      const iterations = options.iterations ?? options.repetitions;
      const maxIterations = options.maxIterations ?? options.maxTrials;
      // The operation's own schema holds the documented limits (iterations
      // 1..10, max trials ≤ 400, case scope all|affected); validating here
      // turns an out-of-range flag into a usage error instead of a request.
      const input = validateOpInput(startEvalDescriptionExperimentOperation, {
        experiment: options.experiment,
        ...(options.caseScope !== undefined
          ? { caseScope: options.caseScope }
          : {}),
        ...(iterations !== undefined
          ? {
              iterationOverride: parsePositiveInteger(
                iterations,
                options.iterations !== undefined
                  ? "--iterations"
                  : "--repetitions"
              ),
            }
          : {}),
        ...(maxIterations !== undefined
          ? {
              maxTrials: parsePositiveInteger(
                maxIterations,
                options.maxIterations !== undefined
                  ? "--max-iterations"
                  : "--max-trials"
              ),
            }
          : {}),
        ...(options.project === undefined ? {} : { project: options.project }),
      });
      await executeOp(
        startEvalDescriptionExperimentOperation as PlatformOperation<
          Record<string, unknown>,
          unknown
        >,
        input as Record<string, unknown>,
        options,
        command
      );
    }
  );

  addProjectOption(
    descriptionExperiment
      .command("get")
      .description(
        "Read one description-experiment document, including its report when materialised"
      )
      .requiredOption("--experiment <id>", "Description-experiment ID")
  ).action(
    async (
      options: PlatformOptions & { project?: string; experiment: string },
      command
    ) => {
      await executeOp(
        getEvalDescriptionExperimentOperation as PlatformOperation<
          Record<string, unknown>,
          unknown
        >,
        {
          experiment: options.experiment,
          ...(options.project === undefined
            ? {}
            : { project: options.project }),
        },
        options,
        command
      );
    }
  );

  addProjectOption(
    evals
      .command("cancel")
      .description(
        "Cancel an in-flight eval run (no-op if already cancelled; errors if it already finished)"
      )
      .requiredOption("--run <id>", "Eval run ID (from `eval run`)")
  ).action(
    async (
      options: PlatformOptions & { project?: string; run: string },
      command
    ) => {
      await executeOp(
        cancelEvalRunOperation,
        {
          runId: options.run,
          ...(options.project === undefined
            ? {}
            : { project: options.project }),
        } as { project: string; runId: string },
        options,
        command
      );
    }
  );

  addProjectOption(
    evals
      .command("rerun")
      .description(
        "Rerun a finished eval run's failed cases as a new run. The platform picks the cases: any with a trial that did not complete and pass (cancelled and skipped trials do not count)"
      )
      .argument("<run-id>", "Eval run ID to rerun (from `eval run`)")
      .option(
        "--failed",
        "Rerun only the cases that did not pass (required; the only rerun scope)"
      )
      .option(
        "--dry-run",
        "Show which cases would rerun, and why, without starting anything"
      )
      .option("--notes <text>", "Free-text note stored on the new run")
      .option(
        "--idempotency-key <key>",
        "Retry-safety key: repeating the call returns the run it already started"
      )
      .option("--wait", "Wait for the rerun to reach a terminal status")
      .option(
        "--wait-timeout <ms>",
        "Maximum time to wait for completion (default 2100000; a run held for its judge gets up to 31 more minutes unless this flag is set)"
      )
      .option("--json", "Print machine-readable JSON (same as --format json)")
  ).action(
    async (
      runId: string,
      options: PlatformOptions & {
        project?: string;
        failed?: boolean;
        dryRun?: boolean;
        notes?: string;
        idempotencyKey?: string;
        wait?: boolean;
        waitTimeout?: string;
        json?: boolean;
      },
      command
    ) => {
      if (!options.failed) {
        throw usageError(
          "Pass --failed: rerunning the cases that did not pass is the only rerun scope."
        );
      }
      if (options.waitTimeout !== undefined && !options.wait) {
        throw usageError("--wait-timeout requires --wait.");
      }
      if (options.dryRun && options.wait) {
        throw usageError("--dry-run starts nothing, so it cannot --wait.");
      }
      const globalOptions = evalGlobalOptions(command);
      const format = options.json ? "json" : globalOptions.format;
      const waitTimeoutMs =
        options.waitTimeout !== undefined
          ? parsePositiveInteger(options.waitTimeout, "--wait-timeout")
          : DEFAULT_RUN_WAIT_TIMEOUT_MS;
      // Same rule as `eval run --wait`: an explicit budget is honoured strictly.
      const gradingExtensionMs =
        options.waitTimeout !== undefined ? 0 : GRADING_WAIT_EXTENSION_MS;
      const resolved = resolveCloudProjectArgs(options);
      // Set by the operation's first step, before any use.
      let webOrigin = "";
      let accountServerNames: ReadonlyMap<string, string> = new Map();

      let outcome;
      try {
        outcome = await runPlatformCommand(
          platformOptionsOf(command),
          options.wait
            ? Math.max(
                globalOptions.timeout,
                waitTimeoutMs + gradingExtensionMs
              )
            : globalOptions.timeout,
          async (context) => {
            webOrigin = context.webOrigin;
            const { client, signal } = context;
            const projects = await client.listProjects({}, { signal });
            const resolution = resolveProject(projects.items, resolved.project);
            if (!resolution.ok) {
              throw usageError(
                appendProjectLinkHint(resolution.message, resolved.projectScope)
              );
            }
            const projectId = resolution.project.id;
            if (options.dryRun) {
              const preview = await client.getEvalRunRerunPreview(
                { projectId, runId },
                { signal }
              );
              return { projectId, preview };
            }
            const rerun = await client.rerunEvalRun(
              {
                projectId,
                runId,
                scope: "failed_cases",
                ...(options.notes !== undefined
                  ? { notes: options.notes }
                  : {}),
                ...(options.idempotencyKey
                  ? { idempotencyKey: options.idempotencyKey }
                  : {}),
              },
              { signal }
            );
            if (!options.wait) return { projectId, rerun };
            try {
              const run = await waitForEvalRun(
                client,
                signal,
                projectId,
                rerun.runId,
                Date.now() + waitTimeoutMs,
                gradingExtensionMs
              );
              accountServerNames = await runAccountServerNames(
                client,
                signal,
                projectId,
                [run],
                format
              );
              return { projectId, rerun, run };
            } catch (error) {
              // Not thrown from here: the receipt below is the only place the
              // new run id is printed, and a wait that timed out must not cost
              // the caller the id of the run it just paid for.
              return {
                projectId,
                rerun,
                waitError: {
                  message:
                    error instanceof Error ? error.message : String(error),
                  ...(isPlatformApiError(error)
                    ? { errorCode: error.code }
                    : {}),
                },
              };
            }
          },
          { projectScope: resolved.projectScope, quiet: globalOptions.quiet }
        );
      } catch (error) {
        // Same launch-phase remap as `eval run --wait`: a refusal (nothing to
        // rerun, a source still in flight) is the request's answer, not an
        // infrastructure failure.
        if (options.wait && error instanceof CliError && error.exitCode !== 2) {
          throw new CliError(
            error.code,
            error.message,
            classifyLaunchErrorExitCode(error.code, error.details),
            error.details
          );
        }
        throw error;
      }

      if ("preview" in outcome) {
        writeResult({ preview: outcome.preview }, format);
        // Same answer the launch would give: nothing qualifies, or the run is
        // still in flight, is not a rerun that can start.
        if (outcome.preview?.rerunnable !== true) setProcessExitCode(1);
        return;
      }
      const { rerun } = outcome;
      const run = "run" in outcome ? outcome.run : undefined;
      const waitError = "waitError" in outcome ? outcome.waitError : undefined;
      writeResult(
        { rerun, ...(run ? { run } : {}), ...(waitError ? { waitError } : {}) },
        format
      );
      writeRunAccounts(format, run ? [run] : [], accountServerNames);
      writeRunLink(format, webOrigin, {
        projectId: outcome.projectId,
        suiteId: rerun.suiteId,
        runId: rerun.runId,
      });
      if (waitError) {
        throw cliError(
          "OPERATIONAL_ERROR",
          `Did not observe completion for: ${rerun.runId}. ${waitError.message}`,
          classifyWaitErrorExitCode(waitError.errorCode)
        );
      }
      if (run) {
        setProcessExitCode(
          evalRunWaitExitCode({
            launchOutcome: "started",
            runs: [{ status: run.status, result: run.result }],
            waitErrors: [],
          })
        );
      }
    }
  );

  addProjectOption(
    evals
      .command("judge-backtest")
      .description(
        "Preview draft grading instructions on recorded evidence (uses credits)"
      )
      .requiredOption("--run <id>", "Terminal eval run ID")
      .requiredOption(
        "--json <request>",
        "JSON or @file with rubric and optional continuation"
      )
  ).action(
    async (
      options: PlatformOptions & {
        project?: string;
        run: string;
        json: string;
      },
      command
    ) => {
      const body = new JsonInputContext().parseJsonInputRecord(
        options.json,
        "--json"
      );
      const input = validateOpInput(
        backtestEvalRunJudgeOperation,
        { ...body, runId: options.run, project: options.project },
        { projectOptional: true }
      );
      await executeOp(backtestEvalRunJudgeOperation, input, options, command);
    }
  );

  addProjectOption(
    evals
      .command("backtest")
      .description(
        "Preview assertion changes on stored evidence without changing results"
      )
      .requiredOption("--run <id>", "Terminal eval run ID")
      .requiredOption(
        "--json <draft>",
        "Draft JSON (or @file, or -); assertions has mode and list"
      )
      .option(
        "--continuation <json>",
        "Continuation object from the previous preview response"
      )
  ).action(
    async (
      options: PlatformOptions & {
        project?: string;
        run: string;
        json: string;
        continuation?: string;
      },
      command
    ) => {
      const draft = new JsonInputContext().parseJsonInputRecord(
        options.json,
        "--json"
      );
      const input = validateOpInput(
        backtestEvalRunOperation,
        {
          runId: options.run,
          project: options.project,
          draft,
          ...(options.continuation
            ? {
                continuation: new JsonInputContext().parseJsonInputRecord(
                  options.continuation,
                  "--continuation"
                ),
              }
            : {}),
        },
        { projectOptional: true }
      );
      await executeOp(backtestEvalRunOperation, input, options, command);
    }
  );

  addProjectOption(
    evals
      .command("judge")
      .description(
        "Grade a finished eval run with LLM as Judge (SPENDS your model budget)"
      )
      .requiredOption("--run <id>", "Eval run ID (from `eval run`)")
  )
    .option("--scope <all|failed>", "Regrade all or retry only failed grading")
    .option("--force", "Re-grade a run that already has a judge result")
    .option(
      "--enable",
      "Grade this run even though the judge was off when it ran"
    )
    .option("--judge-model <id>", "Judge model for this run only")
    .option("--judge-threshold <0-1>", "Pass threshold for this run only")
    .action(
      async (
        options: PlatformOptions & {
          project?: string;
          run: string;
          force?: boolean;
          scope?: string;
          enable?: boolean;
          judgeModel?: string;
          judgeThreshold?: string;
        },
        command
      ) => {
        const threshold =
          options.judgeThreshold !== undefined
            ? parseJudgeThreshold(options.judgeThreshold)
            : undefined;
        const input = validateOpInput(
          requestEvalRunJudgeOperation,
          {
            runId: options.run,
            // Preserved when explicitly supplied, even empty: dropping an
            // empty value would silently grade everything when the person
            // asked for something and mistyped it.
            ...(options.scope !== undefined ? { scope: options.scope } : {}),
            ...(options.project === undefined
              ? {}
              : { project: options.project }),
            ...(options.force ? { force: true } : {}),
            ...(options.enable ? { enable: true } : {}),
            ...(options.judgeModel !== undefined
              ? { model: options.judgeModel }
              : {}),
            ...(threshold !== undefined ? { threshold } : {}),
          },
          { projectOptional: true }
        );
        await executeOp(requestEvalRunJudgeOperation, input, options, command);
      }
    );

  const PROJECT_OPT = "Project name or ID (defaults to most recently updated)";

  // ── GitHub checks: run this suite on every pull request ────────────
  //
  // A subgroup, not two flat commands: the repository is a different resource
  // from the suite it points at, and flattening it would put `eval connect`
  // next to `eval run` as if they were the same kind of verb.
  //
  // The subgroup is `github`, not `checks`. `checks` under `cloud eval` already
  // meant a case's GRADING RULES — the suite's `--checks`, the app's Checks
  // section, `create_eval_case`'s `checks` — so `cloud eval checks list`
  // returning REPOSITORIES was one noun covering two resources. The app already
  // calls its section "GitHub checks", which is the disambiguated form.
  // `checks` stays registered as a deprecated alias: it is a command customers
  // have in their scripts.
  function registerGithubSubcommands(
    group: Command,
    deprecated: boolean
  ): void {
    const suffix = deprecated
      ? " [deprecated: use `mcpjam cloud eval github`]"
      : "";

    group
      .command("list")
      .description(
        `List the repositories running an eval suite on their pull requests${suffix}`
      )
      .option("--project <id-or-name>", PROJECT_OPT)
      .action(
        async (options: PlatformOptions & { project?: string }, command) => {
          await executeOp(
            listEvalGithubReposOperation,
            { project: options.project },
            options,
            command
          );
        }
      );

    group
      .command("connect")
      .description(
        `Run this suite on every pull request to a repository (affects everyone who opens one)${suffix}`
      )
      .requiredOption("--suite <id-or-name>", "Eval suite name or ID")
      .requiredOption("--repo <owner/repo>", "Repository to connect")
      .requiredOption(
        "--outage-policy <fail-open|fail-closed>",
        "What the check reports when MCPJam cannot conclude"
      )
      .option("--project <id-or-name>", PROJECT_OPT)
      .action(
        async (
          options: PlatformOptions & {
            project?: string;
            suite: string;
            repo: string;
            outagePolicy: string;
          },
          command
        ) => {
          // A Map, not an object literal: `{...}[key]` consults the prototype
          // chain, so `--outage-policy constructor` would be truthy, skip the
          // message written for the caller, and fail later against a schema
          // they never typed.
          const policy = OUTAGE_POLICY_BY_FLAG.get(options.outagePolicy);
          if (!policy) {
            throw usageError(
              '--outage-policy must be "fail-open" or "fail-closed". fail-closed blocks merges while MCPJam cannot conclude; fail-open lets an unverified change through.'
            );
          }
          const input = validateOpInput(connectEvalGithubRepoOperation, {
            project: options.project,
            suite: options.suite,
            repo: options.repo,
            outagePolicy: policy,
          });
          await executeOp(
            connectEvalGithubRepoOperation,
            input,
            options,
            command
          );
        }
      );
  }

  registerGithubSubcommands(
    evals
      .command("github")
      .description(
        "Run an eval suite on a GitHub repository's pull requests (GitHub checks)"
      ),
    false
  );

  registerGithubSubcommands(
    evals
      .command("checks")
      .description(
        "Deprecated alias for `cloud eval github` — a repository's GitHub checks, not a case's grading checks"
      ),
    true
  );

  // ── Eval run iterations + traces ───────────────────────────────────
  addProjectOption(
    evals
      .command("iterations")
      .description(
        "List per-iteration results for an eval run (pass/fail, tool calls, tokens, latency)"
      )
      .requiredOption("--run <id>", "Eval run ID (from `eval run`)")
  )
    .option("--cursor <cursor>", "Pagination cursor from a previous response")
    .option("--limit <n>", "Max iterations per page (1–200)")
    .action(
      async (
        options: PlatformOptions & {
          project?: string;
          run: string;
          cursor?: string;
          limit?: string;
        },
        command
      ) => {
        const input = validateOpInput(
          listEvalRunIterationsOperation,
          {
            runId: options.run,
            ...(options.project === undefined
              ? {}
              : { project: options.project }),
            ...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
            ...(options.limit !== undefined
              ? { limit: Number(options.limit) }
              : {}),
          },
          { projectOptional: true }
        );
        await executeOp(
          listEvalRunIterationsOperation,
          input,
          options,
          command
        );
      }
    );

  const gateCommand = addProjectOption(
    evals
      .command("gate")
      .description(
        "Apply a pass/fail policy to a finished eval run and set an exit code (0 pass or waived, 1 eval failure, 2 usage, 3 incomplete)"
      )
      // `.option`, not `.requiredOption`, ONLY so that `gate waive` and `gate
      // unwaive` below can exist: commander enforces a parent's mandatory
      // options before dispatching to a subcommand, so a required `--run`
      // here would make every `gate waive` invocation fail on the parent's
      // check. Absence is enforced in `runEvalGate` instead.
      //
      // The exit code is UNCHANGED by that move: commander's own
      // missing-option error is mapped to 2 (USAGE_ERROR) by the CLI
      // entrypoint, which is exactly what `usageError` produces.
      .option("--run <id>", "Eval run ID (from `eval run`)")
  )
    .option(
      "--min-pass-rate-percent <0-100>",
      "Minimum share of iterations that must pass, as a percentage"
    )
    .option(
      // The FLAG keeps its name. It is a published CI contract — renaming it
      // breaks every pipeline that spells it — and it names the quality gate,
      // not an assertion's policy role. Only the help text moves.
      "--no-gating-score-errors",
      "Fail if any required scorer errored during the run"
    )
    .option(
      "--min-scorer-pass-rate <scorerId=percent>",
      "Minimum pass rate for one scorer (repeatable)",
      collectRepeatable,
      [] as string[]
    )
    .option(
      "--min-mean-score <scorerId=0..1>",
      "Minimum mean score for one scorer (repeatable)",
      collectRepeatable,
      [] as string[]
    )
    .option(
      "--baseline <runId>",
      "Baseline run ID to gate a regression delta against; mutually exclusive with --baseline-sha"
    )
    .option(
      "--baseline-sha <sha>",
      "Baseline source commit SHA, resolved to the completed run in this suite recorded against it; mutually exclusive with --baseline"
    )
    .option(
      "--min-sample-size <n>",
      "Iterations required on EACH side before a pass-rate regression is decidable (default 5); requires --baseline or --baseline-sha"
    )
    .option(
      "--min-effect-size-percent <0-100>",
      "Smallest pass-rate drop worth failing on, as a percentage (default 1); requires --baseline or --baseline-sha"
    )
    .option(
      "--gate-deterministic-regressions",
      "Fail if a deterministic required scorer flipped from passed to failed; requires --baseline or --baseline-sha"
    )
    .option(
      "--max-p95-latency-increase-ms <ms>",
      "Fail if p95 end-to-end latency rose by more than this many milliseconds vs the baseline; requires --baseline or --baseline-sha"
    )
    .option(
      "--max-cost-usd <usd>",
      "Fail if the run's MCPJam-billed cost exceeded this many dollars; non-gateable when the run's cost is unknown or only partly measured"
    )
    .option(
      "--max-cost-increase-percent <percent>",
      "Fail if cost rose by more than this percentage of the baseline's; requires --baseline or --baseline-sha"
    )
    .option("--wait", "Poll until the run reaches a terminal status")
    .option(
      "--wait-timeout <ms>",
      `Give up waiting after this many milliseconds (default ${DEFAULT_RUN_WAIT_TIMEOUT_MS}; a run held for its judge gets up to 31 more minutes unless this flag is set)`
    )
    .option(
      "--reporter <json-summary|junit-xml|html>",
      "Write a structured report to stdout instead of the default output"
    )
    .option(
      "--out <path>",
      "Atomically write the structured report selected by --reporter (default: json-summary)"
    )
    .option(
      "--no-suite-policy",
      "Skip the stored suite quality-gate; evaluate only the flag/base report"
    )
    .action(
      async (
        options: PlatformOptions &
          EvalGateOptions & {
            project?: string;
            run?: string;
            wait?: boolean;
            waitTimeout?: string;
            reporter?: string;
            out?: string;
          },
        command
      ) => {
        await runEvalGate(options, command);
      }
    );

  // ── `eval gate waive` / `eval gate unwaive` ───────────────────────────────
  //
  // Subcommands of `gate`, sharing its `--run` and `--project`. Commander
  // gives a parent's declared options to the parent even when a subcommand
  // runs, so these read them off `gate` rather than redeclaring them — a
  // second `--run` on the subcommand is consumed by the parent and the
  // subcommand's own mandatory check then fails on a flag the user did pass.
  //
  // NEITHER COMMAND PRE-JUDGES AUTHORIZATION. Waiving is manage-tier and the
  // platform enforces it; a local guess would either block someone entitled to
  // waive or let an unauthorized attempt look accepted until the write failed.
  gateCommand
    .command("waive")
    .description(
      "Override a FAILING run's gate until an expiry you name. Does not make the run pass: the run keeps its result, and the waiver is named in every report and check."
    )
    .requiredOption(
      "--reason <text>",
      `Why the gate is being overridden (max ${GATE_WAIVER_MAX_REASON_LENGTH} characters). ${GATE_WAIVER_REASON_NOTICE}`
    )
    .requiredOption(
      "--expires-in <duration>",
      "How long the waiver lasts, e.g. 30m, 12h, 7d. Capped at 30 days by the platform — there is no permanent waiver."
    )
    .action(async (options: { reason: string; expiresIn: string }, command) => {
      await runEvalGateWaive(options, command);
    });

  gateCommand
    .command("unwaive")
    .description(
      "Revoke a gate waiver, putting the gate and the GitHub Check Run back. Idempotent."
    )
    .option(
      "--waiver <id>",
      "Waiver ID to revoke. Omit to revoke the waiver currently in force over --run."
    )
    .action(async (options: { waiver?: string }, command) => {
      await runEvalGateUnwaive(options, command);
    });

  addProjectOption(
    evals
      .command("compare")
      .description(
        "Compare a finished eval run against a baseline and set an exit code (0 pass, 1 regression, 2 usage, 3 incomplete)"
      )
      .requiredOption("--run <id>", "Eval run ID to compare")
  )
    .option(
      "--base-run <id>",
      "Baseline run ID (defaults to the nearest earlier completed run in the same suite); mutually exclusive with --base-sha"
    )
    .option(
      "--base-sha <sha>",
      "Baseline source commit SHA, resolved to the completed run in this suite recorded against it; mutually exclusive with --base-run"
    )
    .option(
      "--gate-regressions",
      "Fail on a statistically significant pass-rate regression"
    )
    .option(
      "--min-sample-size <n>",
      "Iterations required on EACH side before a pass-rate regression is decidable (default 5)"
    )
    .option(
      "--min-effect-size-percent <0-100>",
      "Smallest pass-rate drop worth failing on, as a percentage (default 1)"
    )
    .option(
      "--gate-deterministic-regressions",
      "Fail if a deterministic required scorer flipped from passed to failed"
    )
    .option(
      "--max-p95-latency-increase-ms <ms>",
      "Fail if p95 end-to-end latency rose by more than this many milliseconds"
    )
    .option(
      "--max-cost-increase-percent <percent>",
      "Fail if cost rose by more than this percentage of the baseline's; non-gateable when either run's cost is unknown or only partly measured"
    )
    .option(
      "--reporter <json-summary|junit-xml|html>",
      "Write a structured report to stdout instead of the default output"
    )
    .option(
      "--out <path>",
      "Atomically write the structured report selected by --reporter (default: json-summary)"
    )
    .action(
      async (
        options: PlatformOptions &
          EvalCompareOptions & {
            project?: string;
            run: string;
            baseRun?: string;
            baseSha?: string;
            reporter?: string;
            out?: string;
          },
        command
      ) => {
        await runEvalCompare(options, command);
      }
    );

  // Offline unless --project asks for the live tool-reference check.
  declareMcpjamUse(evals.command("validate"), {
    when: (options) => options.project !== undefined,
  })
    .description(
      "Validate a local eval suite file offline — no auth, no network unless --project is passed (0 valid, 1 contract-invalid or unresolved reference, 2 unreadable/oversize/malformed)"
    )
    .requiredOption(
      "--file <path>",
      "Suite file to validate, .yaml or .json (or - for stdin)"
    )
    .option(
      "--project <id-or-name>",
      "Also resolve the file's deterministic tool references against this project's live servers. Opt-in: without it the command stays entirely offline."
    )
    .action(
      async (
        options: PlatformOptions & { file: string; project?: string },
        command: Command
      ) => {
        await runEvalValidate(options, command);
      }
    );

  evals
    .command("export")
    .description(
      "Write a hosted eval suite to a local suite file, refusing anything it cannot represent losslessly"
    )
    .requiredOption("--suite <id-or-name>", "Eval suite to export (name or ID)")
    .option(
      "--project <id-or-name>",
      "Project the suite belongs to (defaults to the most recently updated project)"
    )
    .option(
      "--out <path>",
      "Where to write (default .mcpjam/evals/<suite-id>.yaml)"
    )
    .option("--force", "Replace an existing file at the output path")
    .option(
      "--schema-version <1|2>",
      "Suite-file dialect to write: 1 (repetitions, checks — the default) or 2 (iterations, assertions)"
    )
    .action(
      async (
        options: PlatformOptions & {
          suite: string;
          project?: string;
          out?: string;
          force?: boolean;
          schemaVersion?: string;
        },
        command
      ) => {
        await runEvalExport(options, command);
      }
    );

  evals
    .command("pull")
    .description(
      "LEGACY: materialize a hosted eval suite into a corpus lock for @mcpjam/vitest — new work should use `eval export` (0 clean, 1 drift under --frozen, 2 usage, 3 incomplete)"
    )
    .requiredOption("--suite <id-or-name>", "Eval suite to pull (name or ID)")
    .option(
      "--project <id-or-name>",
      "Project the suite belongs to (defaults to the most recently updated project)"
    )
    .option(
      "--lock <path>",
      `Lock file path (default ${DEFAULT_CORPUS_LOCK_PATH})`
    )
    .option(
      "--frozen",
      "Verify the lock matches the hosted suite without writing; exit 1 on drift"
    )
    .option(
      "--skip-unsupported",
      "Omit cases a local run cannot execute instead of failing"
    )
    .action(
      async (
        options: PlatformOptions & {
          suite: string;
          project?: string;
          lock?: string;
          frozen?: boolean;
          skipUnsupported?: boolean;
        },
        command
      ) => {
        await runEvalPull(options, command);
      }
    );

  addProjectOption(
    evals
      .command("trace")
      .description(
        "Fetch the full trace for one eval iteration (large: full message history + spans)"
      )
      .requiredOption("--run <id>", "Eval run ID (from `eval run`)")
      .requiredOption(
        "--iteration <id>",
        "Iteration ID (from `eval iterations`)"
      )
  ).action(
    async (
      options: PlatformOptions & {
        project?: string;
        run: string;
        iteration: string;
      },
      command
    ) => {
      await executeOp(
        getEvalIterationTraceOperation,
        {
          runId: options.run,
          iterationId: options.iteration,
          ...(options.project === undefined
            ? {}
            : { project: options.project }),
        } as Parameters<typeof getEvalIterationTraceOperation.execute>[0],
        options,
        command
      );
    }
  );

  addProjectOption(
    evals
      .command("steps")
      .description(
        "Per-authored-step results for one eval iteration: status (ok/fail/skipped/pending), reason, and evidence (screenshot/video URLs). The fastest way to see WHICH step failed and why."
      )
      .requiredOption("--run <id>", "Eval run ID (from `eval run`)")
      .requiredOption(
        "--iteration <id>",
        "Iteration ID (from `eval iterations`)"
      )
  ).action(
    async (
      options: PlatformOptions & {
        project?: string;
        run: string;
        iteration: string;
      },
      command
    ) => {
      await executeOp(
        getEvalRunStepsOperation,
        {
          runId: options.run,
          iterationId: options.iteration,
          ...(options.project === undefined
            ? {}
            : { project: options.project }),
        } as Parameters<typeof getEvalRunStepsOperation.execute>[0],
        options,
        command
      );
    }
  );

  addProjectOption(
    evals
      .command("screenshot")
      .description(
        "Show the widget screenshot(s) an eval iteration rendered — inline when the terminal supports it, otherwise the image URL"
      )
      .requiredOption("--run <id>", "Eval run ID (from `eval run`)")
      .requiredOption(
        "--iteration <id>",
        "Iteration ID (from `eval iterations`)"
      )
  )
    .option(
      "--out <path>",
      "Save the PNG(s) to a file or directory instead of rendering inline"
    )
    .option("--index <n>", "Show only the Nth screenshot (1-based)")
    .option(
      "--video",
      "With --out, also download the iteration's replay recording next to the screenshots"
    )
    .action(
      async (
        options: PlatformOptions & {
          project?: string;
          run: string;
          iteration: string;
          out?: string;
          index?: string;
          video?: boolean;
        },
        command
      ) => {
        const globalOptions = evalGlobalOptions(command);
        const index =
          options.index !== undefined
            ? parsePositiveInteger(options.index, "--index")
            : undefined;

        const resolved = resolveCloudProjectArgs(options);
        const result = await runPlatformCommand(
          platformOptionsOf(command),
          globalOptions.timeout,
          ({ client, signal }) =>
            getEvalIterationTraceOperation.execute(
              {
                runId: options.run,
                iterationId: options.iteration,
                ...(resolved.project === undefined
                  ? {}
                  : { project: resolved.project }),
              } as Parameters<typeof getEvalIterationTraceOperation.execute>[0],
              { client, signal }
            ),
          {
            projectScope: resolved.projectScope,
            quiet: globalOptions.quiet,
          }
        );

        // BEFORE any download, so a misuse costs nothing and a caller is never
        // left with half the evidence and an error.
        if (options.video) {
          if (options.out === undefined) {
            throw usageError(
              "--video needs --out: the recording is a file to save, not something to print. Use `eval video --run … --iteration …` for the URL."
            );
          }
          requireVideoOutDirectory(options.out);
        }

        let shots = extractRenderedScreenshots(result);
        if (index !== undefined) {
          if (index > shots.length) {
            throw usageError(
              `--index ${index} is out of range; this iteration rendered ${shots.length} screenshot(s).`
            );
          }
          shots = [shots[index - 1]];
        }

        const base = {
          project: result.project,
          runId: result.runId,
          iterationId: result.iterationId,
        };
        const isJson = globalOptions.format === "json";

        // Save mode: download each PNG to disk regardless of output format.
        if (options.out !== undefined) {
          const saved: ScreenshotItem[] = [];
          for (let i = 0; i < shots.length; i += 1) {
            const shot = shots[i];
            const bytes = await fetchScreenshotBytes(
              shot.screenshotUrl,
              globalOptions.timeout
            );
            const path = resolveScreenshotPath(
              options.out,
              shot,
              i,
              shots.length
            );
            mkdirSync(dirname(path), { recursive: true });
            writeFileSync(path, bytes);
            saved.push({ ...shot, savedTo: path });
          }
          // The recording, when asked for and when there is one. Named for the
          // ITERATION rather than for a step: there is one per iteration, and
          // the extension follows the recorder that made it (a hosted box
          // writes MP4, the local widget harness `.webm`) — a file named for
          // the wrong container is one a player refuses before reading a byte.
          let video: SavedIterationVideo | undefined;
          if (options.video) {
            const videoUrl = extractIterationVideoUrl(result);
            if (videoUrl) {
              const meta = extractIterationVideoMeta(result);
              const videoPath = resolveIterationVideoPath(
                options.out,
                options.iteration,
                meta
              );
              const videoBytes = await fetchArtifactBytes(
                videoUrl,
                globalOptions.timeout,
                "video"
              );
              mkdirSync(dirname(videoPath), { recursive: true });
              writeFileSync(videoPath, videoBytes);
              video = {
                videoUrl,
                savedTo: videoPath,
                ...(meta ? { videoMeta: meta } : {}),
              };
            }
          }
          if (isJson) {
            writeResult({
              ...base,
              items: saved,
              ...(options.video ? { video: video ?? null } : {}),
            });
            return;
          }
          if (saved.length === 0 && !video) {
            process.stdout.write(
              "No rendered widget screenshots for this iteration.\n"
            );
            return;
          }
          for (const shot of saved) {
            process.stdout.write(
              `Saved ${shot.toolName ?? "widget"} → ${shot.savedTo}\n`
            );
          }
          if (options.video) {
            if (video) {
              const summary = describeIterationVideo(video.videoMeta);
              process.stdout.write(
                `Saved replay recording → ${video.savedTo}${
                  summary ? `  (${summary})` : ""
                }\n`
              );
            } else {
              process.stdout.write("No replay recording for this iteration.\n");
            }
          }
          return;
        }

        // JSON without --out: structured screenshot URLs, no image bytes.
        if (isJson) {
          writeResult({ ...base, items: shots });
          return;
        }

        // Human: render inline if the terminal supports it, else print the URL.
        if (shots.length === 0) {
          process.stdout.write(
            "No rendered widget screenshots for this iteration.\n"
          );
          return;
        }
        const protocol = detectInlineImageProtocol();
        for (const shot of shots) {
          const caption = `${shot.toolName ?? "widget"} · ${shot.status}`;
          if (protocol) {
            const bytes = await fetchScreenshotBytes(
              shot.screenshotUrl,
              globalOptions.timeout
            );
            process.stdout.write(`${caption}\n`);
            process.stdout.write(encodeInlineImage(bytes, protocol));
          } else {
            process.stdout.write(`${caption}  ${shot.screenshotUrl}\n`);
          }
        }
      }
    );

  addProjectOption(
    evals
      .command("video")
      .description(
        "Get the replay recording an eval iteration made — prints the URL, or downloads it with --out. A local widget run records a .webm; an unattended run on a hosted browser records an .mp4"
      )
      .requiredOption("--run <id>", "Eval run ID (from `eval run`)")
      .requiredOption(
        "--iteration <id>",
        "Iteration ID (from `eval iterations`)"
      )
  )
    .option(
      "--out <path>",
      "Download the recording to this file instead of printing the URL"
    )
    .action(
      async (
        options: PlatformOptions & {
          project?: string;
          run: string;
          iteration: string;
          out?: string;
        },
        command
      ) => {
        const globalOptions = evalGlobalOptions(command);
        const resolved = resolveCloudProjectArgs(options);
        const result = await runPlatformCommand(
          platformOptionsOf(command),
          globalOptions.timeout,
          ({ client, signal }) =>
            getEvalIterationTraceOperation.execute(
              {
                runId: options.run,
                iterationId: options.iteration,
                ...(resolved.project === undefined
                  ? {}
                  : { project: resolved.project }),
              } as Parameters<typeof getEvalIterationTraceOperation.execute>[0],
              { client, signal }
            ),
          {
            projectScope: resolved.projectScope,
            quiet: globalOptions.quiet,
          }
        );

        const videoUrl = extractIterationVideoUrl(result);
        // What the recording says about itself. Carried on every answer,
        // because `truncated` is the one thing a reader cannot work out from
        // the file: a take that stopped at its size cap is a complete,
        // playable PREFIX of the run and reads as the whole run otherwise.
        const videoMeta = videoUrl
          ? extractIterationVideoMeta(result)
          : undefined;
        const base = {
          project: result.project,
          runId: result.runId,
          iterationId: result.iterationId,
        };
        const metaFields = videoMeta ? { videoMeta } : {};
        const isJson = globalOptions.format === "json";

        if (!videoUrl) {
          if (isJson) {
            writeResult({ ...base, videoUrl: null });
            return;
          }
          process.stdout.write("No replay recording for this iteration.\n");
          return;
        }

        const summary = describeIterationVideo(videoMeta);

        if (options.out !== undefined) {
          const bytes = await fetchArtifactBytes(
            videoUrl,
            globalOptions.timeout,
            "video"
          );
          mkdirSync(dirname(options.out), { recursive: true });
          writeFileSync(options.out, bytes);
          if (isJson) {
            writeResult({
              ...base,
              videoUrl,
              ...metaFields,
              savedTo: options.out,
            });
            return;
          }
          process.stdout.write(
            `Saved replay recording → ${options.out}${
              summary ? `  (${summary})` : ""
            }\n`
          );
          return;
        }

        if (isJson) {
          writeResult({ ...base, videoUrl, ...metaFields });
          return;
        }
        process.stdout.write(`${videoUrl}${summary ? `\n${summary}\n` : "\n"}`);
      }
    );

  // ── Suite settings: get / update / delete / schedule ───────────────
  evals
    .command("get")
    .description("Show an eval suite's full settings")
    .requiredOption("--suite <id-or-name>", "Eval suite name or ID")
    .option("--project <id-or-name>", PROJECT_OPT)
    .action(
      async (
        options: PlatformOptions & { project?: string; suite: string },
        command
      ) => {
        await executeOp(
          getEvalSuiteOperation,
          { project: options.project, suite: options.suite },
          options,
          command
        );
      }
    );

  evals
    .command("update")
    .description(
      "Edit an eval suite's settings (only the flags you pass change)"
    )
    .requiredOption("--suite <id-or-name>", "Eval suite name or ID")
    .option("--project <id-or-name>", PROJECT_OPT)
    .option("--file <path>", "Suite-update JSON body (or - for stdin)")
    .option("--json <json>", "Inline suite-update JSON (or @file, or -)")
    .option("--name <name>", "Rename the suite")
    .option("--description <text>", "Suite description")
    .option(
      "--server <id-or-name...>",
      "Replace the suite's server selection (project server names or IDs)"
    )
    .option(
      "--computer-image <id-or-name|off>",
      "Sandbox image eval runs boot from (see `mcpjam cloud images list`); off uses the default base image"
    )
    .option(
      "--client <id-or-name...>",
      "Replace client attachments (by name or ID)"
    )
    .option("--host <id-or-name...>", "Deprecated alias for --client")
    .option("--model <id>", "Execution model id")
    .option(
      "--model-selection <json>",
      "Whole saved model selection for the suite (source, connection, settings.reasoningEffort), as JSON (or @file, or -). Must be for --model when both are given."
    )
    .option("--effort <level>", EFFORT_FLAG_DESCRIPTION)
    .option(
      "--clear-effort",
      "Remove the reasoning effort from the suite's model selection"
    )
    .option("--system-prompt <text>", "Execution system prompt")
    .option("--temperature <n>", "Execution temperature")
    // The criterion, in the units its scope takes. A suite has ONE of these,
    // and `mcpjam evals get` reports which under `settings.policy`; passing
    // both is refused rather than resolved by precedence.
    .option(
      "--min-accuracy <pct>",
      "Suite accuracy threshold: one percentage, 0–100, over the whole run"
    )
    .option(
      "--pass-threshold <0-1>",
      "Pass threshold, 0–1, preserving the current criterion (suite-wide writes a percentage)"
    )
    // How many times each case runs. Same shape: a floor that RAISES a case's
    // own count, or a default that REPLACES it.
    .option(
      "--min-iterations <1-10|off>",
      "Minimum iterations per case: a floor that raises a case's own count; off removes it"
    )
    .option(
      "--iterations <n>",
      "Iterations per case: the suite default, which a case can override"
    )
    .option("--tool-call-order <any|in-order|exact>", "Tool call order")
    .option("--arguments <ignore|partial|exact>", "Argument matching")
    .option("--extra-tool-calls <unlimited|N>", "Allowed extra tool calls")
    .option(
      "--judge <on|off>",
      "Turn LLM-as-judge grading on/off (grades every run as it completes)"
    )
    .option("--judge-model <id>", "Judge model id")
    .option("--judge-threshold <0-1>", "Judge pass threshold, 0–1")
    .action(async (options: PlatformOptions & Record<string, any>, command) => {
      const built = buildSuiteUpdateInput(options);
      const input = validateOpInput(updateEvalSuiteOperation, built.input);
      const edit = built.edit;
      await executeOp(
        {
          ...updateEvalSuiteOperation,
          async execute(input, context) {
            if (Object.keys(edit).length > 0) {
              const detail = await getEvalSuiteOperation.execute(
                input,
                context
              );
              const plan = planPlatformSuiteGradingUpdate({
                settings: detail.settings,
                revisionNumber: detail.revisionNumber,
                edit,
              });
              if (!plan.ok) throw usageError(plan.message);
              input.settings = { ...input.settings, ...plan.body.settings };
              if (plan.body.expectedRevisionNumber !== undefined) {
                // Preserve an explicit caller precondition (for example a
                // reviewed quality-gate body) rather than replacing it.
                input.expectedRevisionNumber ??=
                  plan.body.expectedRevisionNumber;
              }
              if (plan.noop) {
                const hasOtherEdits = Object.entries(input).some(
                  ([key, value]) =>
                    ![
                      "project",
                      "suite",
                      "expectedRevisionNumber",
                      "revisionNote",
                    ].includes(key) &&
                    value !== undefined &&
                    (key !== "settings" ||
                      Object.keys(input.settings ?? {}).length > 0)
                );
                const message =
                  "No grading change: the suite already has these values.";
                const format = evalGlobalOptions(command).format;
                if (!hasOtherEdits) {
                  if (format === "human") process.stdout.write(`${message}\n`);
                  else writeResult({ noop: true, message }, format);
                  return undefined;
                }
                process.stderr.write(`${message}\n`);
              }
            }
            return updateEvalSuiteOperation.execute(input, context);
          },
        },
        input,
        options,
        command
      );
    });

  evals
    .command("delete")
    .description("Permanently delete an eval suite (and its cases and runs)")
    .requiredOption("--suite <id-or-name>", "Eval suite name or ID")
    .option("--project <id-or-name>", PROJECT_OPT)
    .action(
      async (
        options: PlatformOptions & { project?: string; suite: string },
        command
      ) => {
        await executeOp(
          deleteEvalSuiteOperation,
          { project: options.project, suite: options.suite },
          options,
          command
        );
      }
    );

  evals
    .command("schedule")
    .description("Enable or disable scheduled runs for a suite")
    .requiredOption("--suite <id-or-name>", "Eval suite name or ID")
    .option("--project <id-or-name>", PROJECT_OPT)
    .option("--enable", "Enable scheduled runs")
    .option("--disable", "Disable scheduled runs")
    .option("--interval <minutes>", "Run interval in minutes (5–10080)")
    .option(
      "--environment <id-or-name>",
      "Project environment the scheduled runs launch (only with --enable)"
    )
    .action(
      async (
        options: PlatformOptions & {
          project?: string;
          suite: string;
          enable?: boolean;
          disable?: boolean;
          interval?: string;
          environment?: string;
        },
        command
      ) => {
        if (options.enable && options.disable) {
          throw usageError("Pass either --enable or --disable, not both.");
        }
        if (!options.enable && !options.disable) {
          throw usageError("Pass --enable or --disable.");
        }
        const input = validateOpInput(setEvalSuiteScheduleOperation, {
          project: options.project,
          suite: options.suite,
          enabled: Boolean(options.enable),
          ...(options.interval !== undefined
            ? { intervalMinutes: Number(options.interval) }
            : {}),
          ...(options.environment ? { environment: options.environment } : {}),
        });
        await executeOp(setEvalSuiteScheduleOperation, input, options, command);
      }
    );

  // ── Suite environment attachments ──────────────────────────────────
  const environments = evals
    .command("environments")
    .description(
      "Attach or detach the project environments an eval suite runs against"
    );

  environments
    .command("set")
    .description(
      "Replace the suite's attached environments (this sets the whole list)"
    )
    .requiredOption("--suite <id-or-name>", "Eval suite name or ID")
    .requiredOption(
      "--environment <id-or-name...>",
      "Project environments to attach, in order"
    )
    .option("--project <id-or-name>", PROJECT_OPT)
    .action(
      async (
        options: PlatformOptions & {
          project?: string;
          suite: string;
          environment: string[];
        },
        command
      ) => {
        await executeOp(
          setEvalSuiteEnvironmentsOperation,
          {
            project: options.project,
            suite: options.suite,
            environments: options.environment,
          },
          options,
          command
        );
      }
    );

  environments
    .command("clear")
    .description(
      "Detach every environment, reverting the suite to its saved server selection"
    )
    .requiredOption("--suite <id-or-name>", "Eval suite name or ID")
    .option("--project <id-or-name>", PROJECT_OPT)
    .action(
      async (
        options: PlatformOptions & { project?: string; suite: string },
        command
      ) => {
        await executeOp(
          setEvalSuiteEnvironmentsOperation,
          {
            project: options.project,
            suite: options.suite,
            environments: null,
          },
          options,
          command
        );
      }
    );

  // ── Case CRUD + generate ───────────────────────────────────────────
  const cases = evals
    .command("cases")
    .description("List, author, and edit an eval suite's test cases");

  cases
    .command("list")
    .description("List a suite's test cases")
    .requiredOption("--suite <id-or-name>", "Eval suite name or ID")
    .option("--project <id-or-name>", PROJECT_OPT)
    .action(
      async (
        options: PlatformOptions & { project?: string; suite: string },
        command
      ) => {
        await executeOp(
          listEvalCasesOperation,
          { project: options.project, suite: options.suite },
          options,
          command
        );
      }
    );

  cases
    .command("get")
    .description("Show one test case")
    .requiredOption("--suite <id-or-name>", "Eval suite name or ID")
    .requiredOption("--case <id-or-title>", "Eval case title or ID")
    .option("--project <id-or-name>", PROJECT_OPT)
    .action(
      async (
        options: PlatformOptions & {
          project?: string;
          suite: string;
          case: string;
        },
        command
      ) => {
        await executeOp(
          getEvalCaseOperation,
          {
            project: options.project,
            suite: options.suite,
            case: options.case,
          },
          options,
          command
        );
      }
    );

  cases
    .command("run")
    .description(
      "Run a single case as a persisted, fully-queryable run (inspect it with `eval iterations` / `eval steps` like any run)"
    )
    .requiredOption("--suite <id-or-name>", "Eval suite name or ID")
    .requiredOption("--case <id-or-title>", "Eval case title or ID")
    .option("--project <id-or-name>", PROJECT_OPT)
    .option(
      "--server <id-or-name...>",
      "Override the suite's saved servers for this run"
    )
    .option(
      "--environment <id-or-name>",
      "Project environment to run against (must be attached to the suite)"
    )
    .option(
      "--client <id-or-name>",
      "Attached client to run against, so the run is stamped with that client's config"
    )
    .option(
      "--host <id-or-name>",
      "Deprecated alias for --client. NOT the host-compat catalog id `mcpjam tools --host` takes."
    )
    .option(
      "--iterations <n>",
      "Run the case this many times under verdict policy 2 (1-10)",
      (v) => parseIntOption(v, "--iterations")
    )
    .option("--repetitions <n>", "Legacy spelling of --iterations", (v) =>
      parseIntOption(v, "--repetitions")
    )
    .option(
      "--idempotency-key <key>",
      "Retry-safety key: repeating the call returns the run it already started"
    )
    .addOption(runModeOption())
    .option(
      "--compose-client <id-or-name>",
      "Compose a stack to run this case instead of naming a saved environment: the client it runs as. Default is EPHEMERAL."
    )
    .option(
      "--compose-host <id-or-name>",
      "Deprecated alias for --compose-client"
    )
    .option(
      "--compose-computer <id-or-name>",
      "Sandbox image to pin on the composed stack"
    )
    .option(
      "--compose-model <id>",
      "One model to run this case on. A matrix of models is suite-level (`eval run`) only."
    )
    .option(
      "--compose-model-selection <json>",
      "One whole saved model selection (source, connection, settings.reasoningEffort) as JSON (or @file, or -) to run this case on, at its effort."
    )
    .option(
      "--compose-server <id-or-name...>",
      "Server(s) to pin on the composed stack. Snapshots them into a server group, so the run keeps testing these servers even if the host's own server list changes later. Mutually exclusive with --compose-server-group."
    )
    .option(
      "--compose-server-group <id>",
      "Standalone server group to pin on the composed stack"
    )
    .option(
      "--compose-host-servers",
      "No longer supported: eval runs take their servers from a server group. Use --compose-server or --compose-server-group."
    )
    .option(
      "--compose-skill <id...>",
      "Project-shared skill IDs to pin on the composed stack"
    )
    .option(
      "--compose-secret <id...>",
      "Project SECRET IDs the composed stack grants to its runs. Without one a composed stack carries no credential — list them with `mcpjam secrets list`."
    )
    .action(
      async (
        options: PlatformOptions & {
          composeClient?: string;
          composeHost?: string;
          composeComputer?: string;
          composeModel?: string;
          composeModelSelection?: string;
          composeServer?: string[];
          composeServerGroup?: string;
          composeHostServers?: boolean;
          composeSkill?: string[];
          composeSecret?: string[];
          project?: string;
          suite: string;
          case: string;
          server?: string[];
          environment?: string;
          client?: string;
          host?: string;
          repetitions?: number;
          iterations?: number;
          idempotencyKey?: string;
          mode?: EvalRunMode;
        },
        command
      ) => {
        if (
          options.iterations !== undefined &&
          options.repetitions !== undefined
        ) {
          throw usageError(
            "Use --iterations or --repetitions, not both — they are two spellings of one flag."
          );
        }
        const clientSelector = clientSelectorOf<string>(options);
        await withCatalogHostHint(
          clientSelector === undefined ? undefined : [clientSelector],
          () =>
            executeOp(
              runEvalCaseOperation,
              {
                project: options.project,
                suite: options.suite,
                case: options.case,
                ...(options.server?.length ? { servers: options.server } : {}),
                ...(options.environment
                  ? { environment: options.environment }
                  : {}),
                ...(clientSelector ? { client: clientSelector } : {}),
                ...(options.iterations !== undefined ||
                options.repetitions !== undefined
                  ? { iterations: options.iterations ?? options.repetitions }
                  : {}),
                ...(options.idempotencyKey
                  ? { idempotencyKey: options.idempotencyKey }
                  : {}),
                ...(options.mode ? { mode: options.mode } : {}),
                ...composeField(options),
              },
              options,
              command
            )
        );
      }
    );

  cases
    .command("create")
    .description("Add a test case to a suite (definition via --file/--json)")
    .requiredOption("--suite <id-or-name>", "Eval suite name or ID")
    .option("--project <id-or-name>", PROJECT_OPT)
    .option("--file <path>", "Case JSON body (or - for stdin)")
    .option("--json <json>", "Inline case JSON (or @file, or -)")
    .option("--title <title>", "Case title (overrides the body)")
    .option(
      "--input-answers <json>",
      'What the run answers when a server asks a question: a JSON array of replies, e.g. \'[{"action":"accept","content":{"name":"Ada"}}]\''
    )
    .option("--fail-on-tool-error <bool>", FAIL_ON_TOOL_ERROR_OPT)
    .action(async (options: PlatformOptions & Record<string, any>, command) => {
      const input = validateOpInput(
        createEvalCaseOperation,
        buildCaseInput(options, { requireCase: false })
      );
      await executeOp(createEvalCaseOperation, input, options, command);
    });

  cases
    .command("update")
    .description("Edit a test case (definition via --file/--json)")
    .requiredOption("--suite <id-or-name>", "Eval suite name or ID")
    .requiredOption("--case <id-or-title>", "Eval case title or ID")
    .option("--project <id-or-name>", PROJECT_OPT)
    .option("--file <path>", "Case JSON body (or - for stdin)")
    .option("--json <json>", "Inline case JSON (or @file, or -)")
    .option("--title <title>", "Rename the case")
    .option(
      "--input-answers <json>",
      "Replace the replies the run gives a server's question: a JSON array of replies, or null to clear them"
    )
    .option("--fail-on-tool-error <bool>", FAIL_ON_TOOL_ERROR_OPT)
    .action(async (options: PlatformOptions & Record<string, any>, command) => {
      const input = validateOpInput(
        updateEvalCaseOperation,
        buildCaseInput(options, { requireCase: true })
      );
      await executeOp(updateEvalCaseOperation, input, options, command);
    });

  cases
    .command("delete")
    .description("Permanently delete a test case")
    .requiredOption("--suite <id-or-name>", "Eval suite name or ID")
    .requiredOption("--case <id-or-title>", "Eval case title or ID")
    .option("--project <id-or-name>", PROJECT_OPT)
    .action(
      async (
        options: PlatformOptions & {
          project?: string;
          suite: string;
          case: string;
        },
        command
      ) => {
        await executeOp(
          deleteEvalCaseOperation,
          {
            project: options.project,
            suite: options.suite,
            case: options.case,
          },
          options,
          command
        );
      }
    );

  cases
    .command("generate")
    .description(
      "AI-generate test cases from the suite's tools (included with MCPJam; no customer credits consumed; counts against the organization's daily generation quota)"
    )
    .requiredOption("--suite <id-or-name>", "Eval suite name or ID")
    .option("--project <id-or-name>", PROJECT_OPT)
    .option("--mode <normal|negative>", "Generation mode (default normal)")
    .option(
      "--server <id-or-name...>",
      "Servers to discover tools from (default: suite's)"
    )
    .option(
      "--environment <id-or-name>",
      "Discover tools from this attached environment's server set"
    )
    .option(
      "--case-model <id...>",
      "Execution model(s) for the generated cases"
    )
    .option("--simple <n>", "How many easy, single-tool cases")
    .option("--multi-tool <n>", "How many medium, 2+ tool cases")
    .option("--multi-turn <n>", "How many multi-turn follow-up cases")
    .option("--complex <n>", "How many hard / cross-server cases")
    .option("--negative <n>", "How many negative (no-tool) cases")
    .option(
      "--vary-user-styles",
      "Vary query phrasing across a realistic range of user styles"
    )
    .option(
      "--idempotency-key <key>",
      "Retry-safety key: repeating the call replays the first attempt's drafts instead of generating (and billing) again"
    )
    .action(
      async (
        options: PlatformOptions & {
          project?: string;
          suite: string;
          mode?: string;
          server?: string[];
          environment?: string;
          caseModel?: string[];
          simple?: string;
          multiTool?: string;
          multiTurn?: string;
          complex?: string;
          negative?: string;
          varyUserStyles?: boolean;
          idempotencyKey?: string;
        },
        command
      ) => {
        const caseMix: Record<string, number> = {};
        for (const key of [
          "simple",
          "multiTool",
          "multiTurn",
          "complex",
          "negative",
        ] as const) {
          const raw = options[key];
          if (raw !== undefined) {
            // Number() (not parseInt) so partial junk like "2abc" is rejected
            // rather than silently truncated to 2.
            const parsed = Number(raw);
            if (!Number.isInteger(parsed)) {
              const flag = key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
              throw usageError(
                `--${flag} requires an integer value, got "${raw}".`
              );
            }
            caseMix[key] = parsed;
          }
        }
        const input = validateOpInput(generateEvalCasesOperation, {
          project: options.project,
          suite: options.suite,
          ...(options.mode ? { mode: options.mode } : {}),
          ...(options.server ? { servers: options.server } : {}),
          ...(options.environment ? { environment: options.environment } : {}),
          ...(options.caseModel
            ? { caseModels: options.caseModel.map((model) => ({ model })) }
            : {}),
          ...(Object.keys(caseMix).length > 0 ? { caseMix } : {}),
          ...(options.varyUserStyles ? { varyUserStyles: true } : {}),
          ...(options.idempotencyKey
            ? { idempotencyKey: options.idempotencyKey }
            : {}),
        });
        await executeOp(generateEvalCasesOperation, input, options, command);
      }
    );

  cases
    .command("import")
    .description(
      "Turn any text document — markdown, JSON, CSV, notes — into test cases with MCPJam's AI and add them to the suite"
    )
    .requiredOption("--suite <id-or-name>", "Eval suite name or ID")
    .option("--project <id-or-name>", PROJECT_OPT)
    .option("--file <path>", 'Document to import ("-" reads stdin)')
    .option("--content <text>", "Document text, instead of --file")
    .option(
      "--file-name <name>",
      "Name recorded on each case's source (default: --file's basename)"
    )
    .option(
      "--server <id-or-name...>",
      "Servers to discover tools from (default: suite's)"
    )
    .option(
      "--environment <id-or-name>",
      "Discover tools from this attached environment's server set"
    )
    .option("--case-model <id...>", "Execution model(s) for the imported cases")
    .option(
      "--duplicate-policy <block|warn|create_anyway>",
      "What to do with a case that already exists (default block)"
    )
    .option(
      "--override-reason <text>",
      "Why importing a duplicate is intended (required by warn / create_anyway)"
    )
    .option(
      "--idempotency-key <key>",
      "Retry-safety key: repeating the call replays the first attempt's drafts instead of authoring (and billing) again"
    )
    .action(
      async (
        options: PlatformOptions & {
          project?: string;
          suite: string;
          file?: string;
          content?: string;
          fileName?: string;
          server?: string[];
          environment?: string;
          caseModel?: string[];
          duplicatePolicy?: string;
          overrideReason?: string;
          idempotencyKey?: string;
        },
        command
      ) => {
        if (!options.file === !options.content)
          throw usageError(
            "Pass exactly one of --file or --content.",
            options.file
              ? { source: "Both were given." }
              : { source: "Neither was given." }
          );
        const content = options.file
          ? readFileOrStdin(options.file, "document")
          : options.content!;
        const fileName =
          options.fileName ??
          (options.file && options.file !== "-"
            ? basename(options.file)
            : undefined);
        const input = validateOpInput(importEvalCasesOperation, {
          project: options.project,
          suite: options.suite,
          content,
          ...(fileName ? { fileName } : {}),
          ...(options.server ? { servers: options.server } : {}),
          ...(options.environment ? { environment: options.environment } : {}),
          ...(options.caseModel
            ? { caseModels: options.caseModel.map((model) => ({ model })) }
            : {}),
          ...(options.duplicatePolicy
            ? { duplicatePolicy: options.duplicatePolicy }
            : {}),
          ...(options.overrideReason
            ? { overrideReason: options.overrideReason }
            : {}),
          ...(options.idempotencyKey
            ? { idempotencyKey: options.idempotencyKey }
            : {}),
        });
        await executeOp(importEvalCasesOperation, input, options, command);
      }
    );

  registerEvalInsightsCommands(evals);
}
