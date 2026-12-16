import { beforeEach, describe, expect, it } from "vitest";
import type { EvalAuthoringDraft } from "@mcpjam/sdk/contract";
import type {
  PendingGenerated,
  PendingGeneratedGroup,
} from "@/lib/evals/generated-recovery-api";
import {
  evalSuiteKey,
  useEvalGeneration,
  type GeneratedDraft,
} from "../eval-workspace";
import {
  dropGeneratedDrafts,
  hydrateGeneratedDrafts,
} from "../eval-generated-recovery";

const scope = { projectId: "p", suiteId: "s" };
const key = evalSuiteKey(scope);

function serverDraft(draftId: string, source?: object): EvalAuthoringDraft {
  return {
    version: 1,
    draftId,
    revision: 0,
    additions: [],
    issues: [],
    review: "required",
    ...(source ? { source } : {}),
    case: {
      title: `Test ${draftId}`,
      steps: [{ id: "p", kind: "prompt", prompt: "Find ticket" }],
      expectedOutput: "Found",
    },
  } as unknown as EvalAuthoringDraft;
}
function group(
  jobId: string,
  draftIds: string[],
  running = false,
): PendingGeneratedGroup {
  return {
    jobId,
    status: running ? "pending" : "completed",
    phase: "publish",
    running,
    createdAt: 1,
    createdBy: null,
    availableTools: [{ name: "search", serverId: "srv" }],
    suiteServers: ["srv"],
    drafts: draftIds.map((id) => serverDraft(id)),
  };
}
function pending(...groups: PendingGeneratedGroup[]): PendingGenerated {
  return {
    waitingCount: groups.reduce((n, g) => n + g.drafts.length, 0),
    running: groups.some((g) => g.running),
    groups,
  };
}
function local(
  draftId: string,
  extra: Partial<GeneratedDraft> = {},
  source?: object,
): GeneratedDraft {
  return {
    id: `authoring-${draftId}`,
    revision: "local",
    authoring: serverDraft(draftId, source),
    authoringJobId: "job-old",
    input: { suiteId: "s", title: "Edited locally", steps: [] } as never,
    ...extra,
  };
}
const drafts = () => useEvalGeneration.getState().suites[key]?.drafts ?? [];

beforeEach(() => useEvalGeneration.setState({ suites: {} }));

describe("hydrateGeneratedDrafts", () => {
  it("stages waiting tests from every generation, tagged with their job", () => {
    hydrateGeneratedDrafts(
      scope,
      pending(group("j2", ["c"]), group("j1", ["a", "b"])),
    );
    expect(
      drafts().map((d) => [d.authoring?.draftId, d.authoringJobId]),
    ).toEqual([
      ["c", "j2"],
      ["a", "j1"],
      ["b", "j1"],
    ]);
    const state = useEvalGeneration.getState().suites[key]!;
    expect(state.authoringSource).toBe("generation");
    expect(state.availableTools).toHaveLength(1);
  });

  it("keeps local edits for a test it already holds", () => {
    useEvalGeneration.setState({
      suites: { [key]: { status: "ready", drafts: [local("a")] } },
    });
    hydrateGeneratedDrafts(scope, pending(group("j1", ["a"])));
    expect(drafts()).toHaveLength(1);
    expect(drafts()[0].input.title).toBe("Edited locally");
  });

  it("drops tests the server no longer lists, but not imports, Describe or a save in flight", () => {
    const describe = {
      id: "describe-1",
      revision: "r",
      input: { suiteId: "s", title: "Mine", steps: [] } as never,
    };
    useEvalGeneration.setState({
      suites: {
        [key]: {
          status: "ready",
          drafts: [
            local("added-elsewhere"),
            local("saving", { saving: true }),
            local("imported", {}, { fileName: "cases.md" }),
            describe,
          ],
        },
      },
    });
    hydrateGeneratedDrafts(scope, pending());
    expect(drafts().map((d) => d.id)).toEqual([
      "authoring-saving",
      "authoring-imported",
      "describe-1",
    ]);
  });

  it("marks a running generation and never ends one this tab just started", () => {
    hydrateGeneratedDrafts(scope, pending(group("j1", [], true)));
    expect(useEvalGeneration.getState().suites[key]?.status).toBe("running");
    hydrateGeneratedDrafts(scope, pending());
    expect(useEvalGeneration.getState().suites[key]?.status).toBe("running");
  });
});

describe("dropGeneratedDrafts", () => {
  it("removes dismissed tests by server draft id", () => {
    hydrateGeneratedDrafts(scope, pending(group("j1", ["a", "b"])));
    dropGeneratedDrafts(scope, ["a"]);
    expect(drafts().map((d) => d.authoring?.draftId)).toEqual(["b"]);
  });
});
