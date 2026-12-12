import { render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import {
  CHOOSE_ORG_JUDGE_MODEL,
  hasBlockingPreflight,
  scopePreflightToEnvironments,
  useSuiteRunPreflight,
} from "../suite-run-preflight";
import type { EvalCase, EvalSuite } from "../../evals/types";
import { SuiteRunReviewContent } from "../suite-run-review";

// The org's Cursor key, as the run sheet reads it; the environment
// resolutions stay empty.
const cursorKey = vi.hoisted(() => ({ readiness: "missing" }));
// The org config the sheet reads: by default the key policy with one OpenAI
// connection.
const POLICY_ORG_CONFIG = vi.hoisted(() => ({
  aiKeyPolicy: { requireOrgKeys: true, revision: 1 } as
    { requireOrgKeys: boolean; revision: number } | undefined,
  providers: [
    {
      id: "openai",
      providerKey: "openai",
      enabled: true,
      hasSecret: true,
      policyEligibility: { eligible: true },
    },
  ],
}));
const orgConfig = vi.hoisted(() => ({ current: POLICY_ORG_CONFIG }));
const hasOrgModels = vi.hoisted(() => ({ current: true }));
const manageModels = vi.hoisted(() => vi.fn());
const resolutions = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
afterEach(() => {
  cursorKey.readiness = "missing";
  orgConfig.current = POLICY_ORG_CONFIG;
  hasOrgModels.current = true;
  manageModels.mockClear();
  resolutions.current = {};
});
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
  useQueries: (queries: Record<string, unknown>) =>
    "cursor" in queries
      ? { cursor: { readiness: cursorKey.readiness } }
      : resolutions.current,
}));
vi.mock("@/state/app-state-context", () => ({
  useOptionalSharedAppState: () => undefined,
}));
vi.mock("@/state/server-actions-context", () => ({
  useServerActionsOptional: () => undefined,
}));
vi.mock("@/hooks/useProjects", () => ({
  shouldQueryProjectId: () => true,
  useProjectServers: () => ({ servers: [] }),
}));
vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => true,
}));
vi.mock("@/hooks/useClients", () => ({
  useHostList: () => ({
    hosts: [
      { hostId: "codex", harness: "codex" },
      { hostId: "cursor", harness: "cursor" },
    ],
  }),
}));
vi.mock("@/hooks/use-available-models", () => ({
  useAvailableModels: () => ({
    availableModels: hasOrgModels.current
      ? [
          {
            id: "openai/gpt-5",
            name: "GPT-5",
            provider: "openai",
            hosted: false,
            orgProvider: { id: "openai", providerKey: "openai" },
            judgeEligible: true,
          },
        ]
      : [],
    modelSelectionsSupported: true,
  }),
}));
vi.mock("@/hooks/use-org-models-handoff", () => ({
  useOrgModelsHandoff: () => manageModels,
}));
vi.mock("@/hooks/use-hosted-org-model-config", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/use-hosted-org-model-config")
  >()),
  useHostedOrgModelConfig: () => orgConfig.current,
}));

const suite: EvalSuite = {
  _id: "suite",
  createdBy: "user",
  name: "Suite",
  description: "",
  configRevision: "1",
  environment: { servers: [] },
  createdAt: 0,
  updatedAt: 0,
  environmentIds: ["supported", "unsupported"],
  judgeConfig: { goalCompletion: { enabled: false } },
};
const environments = [
  {
    environmentId: "supported",
    hostId: "codex",
    modelId: "openai/gpt-5",
    modelSelection: {
      modelId: "openai/gpt-5",
      source: "org",
      connectionRef: { kind: "orgProvider", id: "openai" },
    },
  },
  { environmentId: "unsupported", hostId: "cursor", modelId: "cursor/auto" },
];
const renderCase: EvalCase = {
  _id: "render",
  testSuiteId: suite._id,
  createdBy: "user",
  title: "Render",
  query: 'Tool call: echo on "Fixture"',
  models: [],
  runs: 1,
  expectedToolCalls: [],
  steps: [
    {
      id: "call",
      kind: "toolCall",
      serverName: "Fixture",
      toolName: "echo",
      arguments: {},
    },
  ],
  createdAt: 0,
  updatedAt: 0,
};
const promptCase: EvalCase = {
  ...renderCase,
  _id: "prompt",
  query: "Say hello.",
  steps: [{ id: "prompt", kind: "prompt", prompt: "Say hello." }],
};
const echoCheck = {
  kind: "assert",
  id: "check",
  assertion: { type: "toolCalledWith", toolName: "echo", args: { args: {} } },
} satisfies NonNullable<EvalCase["steps"]>[number];

const rubricQuestion = {
  id: "echo",
  kind: "yesno",
  label: "Echo",
  instructions: "Does the result echo the input?",
  pass: { answer: "yes" },
} satisfies NonNullable<NonNullable<EvalSuite["judgeConfig"]>["rubricChecks"]>["questions"][number];

const customJudge = {
  id: "echo",
  label: "Echo",
  prompt: "Check the result.",
  output: { kind: "passfail" },
} as const;

it.each<{
  setting: string;
  judgeConfig: EvalSuite["judgeConfig"];
  casePatch?: Partial<EvalCase>;
}>([
  {
    setting: "disabled custom judges",
    judgeConfig: { customJudges: { enabled: false, judges: [customJudge] } },
  },
  {
    setting: "disabled suite rubric checks",
    judgeConfig: { rubricChecks: { enabled: false, questions: [rubricQuestion] } },
  },
  {
    setting: "disabled case rubric checks",
    judgeConfig: { rubricChecks: { questions: [rubricQuestion] } },
    casePatch: { judgeConfigOverride: { rubricChecks: { enabled: false } } },
  },
  {
    setting: "case goal grading off with suite rubric questions",
    judgeConfig: { rubricChecks: { questions: [rubricQuestion] } },
    casePatch: { judgeConfigOverride: { goalCompletion: { enabled: false } } },
  },
  {
    setting: "suite goal grading off with an explicit outcome",
    judgeConfig: { goalCompletion: { enabled: false } },
    casePatch: { expectedOutput: "Returns a greeting." },
  },
])("does not require an org judge with $setting", ({ judgeConfig, casePatch }) => {
  const { result } = renderHook(() =>
    useSuiteRunPreflight({
      projectId: "project",
      suite: { ...suite, judgeConfig },
      cases: [{ ...renderCase, ...casePatch }],
      environments,
    }),
  );
  expect(hasBlockingPreflight(result.current)).toBe(false);
});

it.each([
  { expectedOutput: "", skip: false, isCaseRun: false, blocked: false },
  { expectedOutput: "", skip: true, isCaseRun: false, blocked: false },
  { expectedOutput: "Returns a greeting.", skip: false, isCaseRun: false, blocked: true },
  { expectedOutput: "Returns a greeting.", skip: true, isCaseRun: false, blocked: true },
  { expectedOutput: "Returns a greeting.", skip: true, isCaseRun: true, blocked: false },
])("gates Run Setup for outcome $expectedOutput, Skip Judge $skip, case run $isCaseRun", async ({ expectedOutput, skip, isCaseRun, blocked }) => {
  hasOrgModels.current = false;
  orgConfig.current = { ...POLICY_ORG_CONFIG, providers: [] };
  const onStart = vi.fn();
  const runSuite = { ...suite, environmentIds: ["supported"], judgeConfig: undefined };
  const cases = [{
    ...renderCase,
    expectedOutput,
    judgeConfigOverride: skip ? { goalCompletion: { enabled: false } } : undefined,
  }];
  function Review() {
    const preflight = useSuiteRunPreflight({
      projectId: "project",
      suite: runSuite,
      cases,
      environments,
      isCaseRun,
    });
    return (
      <SuiteRunReviewContent
        suite={runSuite}
        cases={cases}
        environments={environments}
        caseTitle={isCaseRun ? "Render" : undefined}
        hostNamesById={new Map([["codex", "Codex"]])}
        preflight={preflight}
        onStart={onStart}
        onClose={vi.fn()}
      />
    );
  }
  render(<Review />);
  const start = screen.getByRole("button", {
    name: isCaseRun ? "Run test case" : "Start run",
  });
  const judgeNotice = /needs an organization judge model/i;
  if (blocked) {
    expect(start).toBeDisabled();
    const notice = screen.getByText(judgeNotice);
    expect(notice).toBeVisible();
    expect(notice).toHaveTextContent(/“Render”.*expected outcome/);
    if (skip) expect(notice).toHaveTextContent(/skips grading.*suite still needs/);
  } else {
    expect(start).toBeEnabled();
    expect(screen.queryByText(judgeNotice)).toBeNull();
  }
  if (!isCaseRun) {
    await userEvent.setup().click(start);
    expect(onStart).toHaveBeenCalledTimes(blocked ? 0 : 1);
  }
});

it.each([false, true])(
  "names the grading input when only the judge needs a provider (CI-managed: %s)",
  async (configLocked) => {
    hasOrgModels.current = false;
    orgConfig.current = { ...POLICY_ORG_CONFIG, providers: [] };
    const runSuite = {
      ...suite,
      environmentIds: ["supported"],
      judgeConfig: undefined,
    };
    const onStart = vi.fn();
    const cases = [{ ...renderCase, expectedOutput: "Returns a greeting." }];
    function Review() {
      const preflight = useSuiteRunPreflight({
        projectId: "project",
        suite: runSuite,
        cases,
        environments,
        isCaseRun: true,
      });
      return (
        <SuiteRunReviewContent
          suite={runSuite}
          cases={cases}
          environments={environments}
          caseTitle="Render"
          configLocked={configLocked}
          hostNamesById={new Map([["codex", "Codex"]])}
          preflight={preflight}
          onStart={onStart}
          onClose={vi.fn()}
        />
      );
    }
    render(<Review />);
    expect(screen.getByRole("button", { name: "Run test case" })).toBeDisabled();
    expect(
      screen.getByText(/“Render” needs an organization judge model.*expected outcome/),
    ).toBeVisible();
    const recovery = configLocked
      ? /Managed by CI/
      : /choose a judge model in suite settings/i;
    expect(screen.getByText(recovery)).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Manage AI providers" }),
    );
    expect(manageModels).toHaveBeenCalledOnce();
    expect(onStart).not.toHaveBeenCalled();
  },
);

it("blocks Cursor only when its environment is selected", () => {
  const { result } = renderHook(() =>
    useSuiteRunPreflight({
      projectId: "project",
      suite,
      cases: [],
      environments,
    }),
  );
  expect(hasBlockingPreflight(result.current)).toBe(true);
  expect(
    hasBlockingPreflight(
      scopePreflightToEnvironments(result.current, ["supported"]),
    ),
  ).toBe(false);
  const blocked = scopePreflightToEnvironments(result.current, ["unsupported"]);
  expect(hasBlockingPreflight(blocked)).toBe(true);
  expect(blocked.orgConfigProblems).toEqual([
    "Ask an org admin to add a Cursor key in Organization → AI providers.",
  ]);
});

it("lets Cursor through once the org's Cursor key is ready", () => {
  cursorKey.readiness = "ready";
  const { result } = renderHook(() =>
    useSuiteRunPreflight({
      projectId: "project",
      suite,
      cases: [],
      environments,
    }),
  );
  expect(hasBlockingPreflight(result.current)).toBe(false);
  expect(
    scopePreflightToEnvironments(result.current, ["unsupported"])
      .orgConfigProblems,
  ).toEqual([]);
});

it("retains the required judge problem after deselecting Cursor", () => {
  const { result } = renderHook(() =>
    useSuiteRunPreflight({
      projectId: "project",
      suite: { ...suite, judgeConfig: undefined },
      cases: [renderCase, promptCase],
      environments,
    }),
  );
  const scoped = scopePreflightToEnvironments(result.current, ["supported"]);
  expect(scoped.orgConfigProblems).toEqual([CHOOSE_ORG_JUDGE_MODEL]);
  expect(hasBlockingPreflight(scoped)).toBe(true);
});

it("starts pinned tool calls without an org judge in both launch paths", () => {
  const { result, rerender } = renderHook(
    ({ planned }: { planned: boolean }) =>
      useSuiteRunPreflight({
        projectId: "project",
        suite: { ...suite, judgeConfig: undefined },
        cases: [renderCase],
        environments,
        planned: planned
          ? { environmentIds: ["supported"], templateOnlyIds: [], targets: [] }
          : undefined,
      }),
    { initialProps: { planned: false } },
  );
  expect(hasBlockingPreflight(result.current)).toBe(false);
  expect(
    hasBlockingPreflight(
      scopePreflightToEnvironments(result.current, ["supported"]),
    ),
  ).toBe(false);
  rerender({ planned: true });
  expect(hasBlockingPreflight(result.current)).toBe(false);
});

it.each<{
  anchor: string;
  casePatch?: Partial<EvalCase>;
  suitePatch?: Partial<EvalSuite>;
}>([
  {
    anchor: "a saved query distinct from the tool-call label",
    casePatch: { query: "Render a greeting." },
  },
  {
    anchor: "an expected output",
    casePatch: { expectedOutput: "Returns a greeting." },
  },
  {
    anchor: "a negative-test expectation",
    casePatch: { isNegativeTest: true },
  },
  {
    anchor: "an authored required tool-call check",
    casePatch: { steps: [...(renderCase.steps ?? []), echoCheck] },
  },
  {
    anchor: "suite rubric criteria",
    suitePatch: {
      judgeRubric: { criteria: [{ id: "echo", label: "Echoes input" }] },
    },
  },
  {
    anchor: "suite rubric instructions",
    suitePatch: {
      judgeRubric: { instructions: "Check that the tool echoed the input." },
    },
  },
  {
    anchor: "custom judges",
    suitePatch: {
      judgeConfig: {
        customJudges: {
          judges: [
            {
              id: "echo",
              label: "Echo",
              prompt: "Check the result.",
              output: { kind: "passfail" },
            },
          ],
        },
      },
    },
  },
  {
    anchor: "rubric check questions",
    suitePatch: {
      judgeConfig: {
        rubricChecks: {
          questions: [
            {
              id: "echo",
              kind: "yesno",
              label: "Echo",
              instructions: "Does the result echo the input?",
              pass: { answer: "yes" },
            },
          ],
        },
      },
    },
  },
])("retains the org judge requirement for $anchor", ({ casePatch, suitePatch }) => {
  const { result } = renderHook(() =>
    useSuiteRunPreflight({
      projectId: "project",
      suite: { ...suite, judgeConfig: undefined, ...suitePatch },
      cases: [{ ...renderCase, ...casePatch }],
      environments,
    }),
  );
  expect(result.current.orgConfigProblems).toEqual([CHOOSE_ORG_JUDGE_MODEL]);
  expect(hasBlockingPreflight(result.current)).toBe(true);
});

it("does not treat an advisory tool-call check or its stored projection as a judge input", () => {
  const { result } = renderHook(() =>
    useSuiteRunPreflight({
      projectId: "project",
      suite: { ...suite, judgeConfig: undefined },
      cases: [
        {
          ...renderCase,
          steps: [
            ...(renderCase.steps ?? []),
            {
              ...echoCheck,
              assertion: { ...echoCheck.assertion, role: "advisory" },
            },
          ],
          expectedToolCalls: [{ toolName: "echo", arguments: {} }],
        },
      ],
      environments,
    }),
  );
  expect(hasBlockingPreflight(result.current)).toBe(false);
});

it("blocks an Azure model with no deployment only when its environment is selected, without the key policy", () => {
  orgConfig.current = {
    aiKeyPolicy: undefined,
    providers: [
      ...POLICY_ORG_CONFIG.providers,
      {
        id: "azure",
        providerKey: "azure",
        enabled: true,
        hasSecret: true,
        policyEligibility: { eligible: true },
      },
    ],
  };
  const { result } = renderHook(() =>
    useSuiteRunPreflight({
      projectId: "project",
      suite: { ...suite, environmentIds: ["supported", "azure"] },
      cases: [],
      environments: [
        environments[0]!,
        {
          environmentId: "azure",
          hostId: "codex",
          modelId: "azure/gpt-5.1",
          modelSelection: {
            modelId: "azure/gpt-5.1",
            source: "org",
            connectionRef: { kind: "orgProvider", id: "azure" },
          },
        },
      ],
    }),
  );
  expect(
    scopePreflightToEnvironments(result.current, ["azure"]).orgConfigProblems,
  ).toEqual([
    "azure/gpt-5.1 has no Azure deployment. Pick a deployment for it, or add one in Organization → AI providers.",
  ]);
  expect(
    hasBlockingPreflight(
      scopePreflightToEnvironments(result.current, ["supported"]),
    ),
  ).toBe(false);
});

it("names the servers its environments resolve, not the ones its CI reported", () => {
  resolutions.current = {
    supported: { servers: [{ serverId: "server-asana", name: "Asana" }] },
  };
  const { result } = renderHook(() =>
    useSuiteRunPreflight({
      projectId: "project",
      suite: { ...suite, source: "sdk", environment: { servers: ["everything"] } },
      cases: [],
      environments,
    }),
  );
  expect(result.current.serverNames).toEqual(["Asana"]);
});
