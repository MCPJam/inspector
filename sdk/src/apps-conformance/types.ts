import type { ConformanceProfileStamp } from "../conformance-profile.js";
import type {
  ConformanceRunOutcome,
  ConformanceSkipReason,
} from "../conformance-outcome.js";
import type {
  MCPReadResourceResult,
  MCPServerConfig,
} from "../mcp-client-manager/index.js";
import type {
  MCPPassedAdvice,
  MCPReadinessWarning,
} from "../mcp-conformance/types.js";

export const MCP_APPS_CHECK_CATEGORIES = ["tools", "resources"] as const;

export type MCPAppsCheckCategory = (typeof MCP_APPS_CHECK_CATEGORIES)[number];

export const MCP_APPS_CHECK_IDS = [
  "ui-tool-metadata-valid",
  "ui-listed-resources-valid",
  "ui-resources-readable",
  "ui-resource-mime-type-valid",
  "ui-resource-contents-valid",
  "ui-resource-meta-valid",
  "ui-tool-result-content-present",
] as const;

/** Saved selections can still name the retired presence check. */
export const MCP_APPS_SELECTABLE_CHECK_IDS = [
  ...MCP_APPS_CHECK_IDS,
  "ui-tools-present",
] as const;

export type MCPAppsCheckId = (typeof MCP_APPS_CHECK_IDS)[number];

/**
 * The Apps suite's advice channel, typed with its spec strength like the
 * protocol suite's readiness warnings. Informational until advice has a
 * grading rubric.
 */
export const MCP_APPS_READINESS_IDS = [
  "apps-readiness-deprecated-resource-uri",
  "apps-readiness-listed-ui-mime-type",
] as const;

export type MCPAppsReadinessId = (typeof MCP_APPS_READINESS_IDS)[number];

export interface MCPAppsReadinessWarning extends Omit<
  MCPReadinessWarning,
  "id"
> {
  id: MCPAppsReadinessId;
  /** The check that produced this advice. */
  checkId: MCPAppsCheckId;
}

/** Advice the run checked and the server already meets. */
export interface MCPAppsPassedAdvice extends Omit<MCPPassedAdvice, "id"> {
  id: MCPAppsReadinessId;
}

export type MCPAppsCheckStatus = "passed" | "failed" | "skipped";

/** @see {@link ConformanceSkipReason} — the vocabulary is shared by every suite. */
export type MCPAppsSkipReason = ConformanceSkipReason;

/** @see {@link ConformanceRunOutcome} — the vocabulary is shared by every suite. */
export type MCPAppsRunOutcome = ConformanceRunOutcome;

export interface MCPAppsCheckResult {
  id: MCPAppsCheckId;
  category: MCPAppsCheckCategory;
  title: string;
  description: string;
  status: MCPAppsCheckStatus;
  /** Always set when `status` is `"skipped"`. */
  skipReason?: MCPAppsSkipReason;
  durationMs: number;
  error?: {
    message: string;
    details?: unknown;
  };
  details?: Record<string, unknown>;
  warnings?: string[];
}

export type MCPAppsConformanceConfig = MCPServerConfig & {
  /** Cancel this run and its active requests. */
  signal?: AbortSignal;
  /**
   * @internal set by a host that counts the run itself (the CLI, the
   * Inspector) and by suites for their inner runs. See `captureConformanceRun`.
   */
  __suppressTelemetry?: boolean;
  checkIds?: (typeof MCP_APPS_SELECTABLE_CHECK_IDS)[number][];
  /**
   * Tools the operator says are safe to call. A check that needs a real
   * `tools/call` result calls them; without this no tool is ever called.
   */
  fixtures?: MCPAppsConformanceFixtures;
};

/** @see {@link MCPAppsConformanceConfig.fixtures} */
export interface MCPAppsConformanceFixtures {
  /** `tools/call` targets the operator declares safe to execute. */
  toolCalls?: MCPAppsToolCallFixture[];
}

export interface MCPAppsToolCallFixture {
  toolName: string;
  arguments?: Record<string, unknown>;
}

export type MCPAppsConformanceSuiteDefaults = Partial<
  Omit<MCPAppsConformanceConfig, keyof MCPServerConfig>
>;

export type MCPAppsConformanceSuiteRun = Partial<
  Omit<MCPAppsConformanceConfig, keyof MCPServerConfig>
> & {
  label?: string;
};

export interface NormalizedMCPAppsConformanceConfig {
  signal?: AbortSignal;
  serverConfig: MCPServerConfig;
  target: string;
  timeout: number;
  checkIds?: MCPAppsCheckId[];
  /** Always present, so a check reads `fixtures.toolCalls` directly. */
  fixtures: Required<MCPAppsConformanceFixtures>;
}

export interface MCPAppsResourceReadOutcome {
  uri: string;
  referencedByTools: string[];
  listed: boolean;
  result?: MCPReadResourceResult;
  error?: unknown;
}

export interface MCPAppsConformanceResult {
  /**
   * True ONLY when `outcome` is `"passed"`: every selected check either ran and
   * passed or was inapplicable to this server. A check that could not run keeps
   * this false, so a skip can never add up to a green run.
   */
  passed: boolean;
  outcome: MCPAppsRunOutcome;
  /**
   * Present when `outcome` is `"incomplete"`: which checks did not run and what
   * the caller has to change to make them run.
   */
  incompleteReason?: string;
  target: string;
  /**
   * The revision the run's connection negotiated (or the caller pinned).
   * Absent when the connection never succeeded — the run established no
   * version, and a score label must not invent one.
   */
  protocolVersion?: string;
  checks: MCPAppsCheckResult[];
  /** SHOULD/MAY advice, beside the verdict. Absent when there is none. */
  readiness?: MCPAppsReadinessWarning[];
  /** Advice the run checked and found nothing to change. Absent when none. */
  passedAdvice?: MCPAppsPassedAdvice[];
  summary: string;
  /**
   * The `mcp-apps` profile stamp, like the protocol and Tasks results': which
   * questions were scored, and the ids this run reports but does not score.
   * Optional because results saved before the profile existed carry none, or
   * only `pendingCheckIds`.
   */
  profile?: Pick<ConformanceProfileStamp, "pendingCheckIds"> &
    Partial<ConformanceProfileStamp>;
  durationMs: number;
  categorySummary: Record<
    MCPAppsCheckCategory,
    {
      total: number;
      passed: number;
      failed: number;
      /** Every skip, of either reason. */
      skipped: number;
      /** The subset of `skipped` that is `"could-not-run"`. */
      couldNotRun: number;
    }
  >;
  discovery: {
    toolCount: number;
    uiToolCount: number;
    listedResourceCount: number;
    listedUiResourceCount: number;
    checkedUiResourceCount: number;
  };
}

export interface MCPAppsConformanceSuiteConfig {
  name?: string;
  /** @internal set by a host that counts the run itself. See `captureConformanceRun`. */
  __suppressTelemetry?: boolean;
  target: MCPServerConfig;
  defaults?: MCPAppsConformanceSuiteDefaults;
  runs: MCPAppsConformanceSuiteRun[];
}

export interface MCPAppsConformanceSuiteResult {
  name: string;
  target: string;
  passed: boolean;
  results: Array<MCPAppsConformanceResult & { label: string }>;
  summary: string;
  durationMs: number;
}
