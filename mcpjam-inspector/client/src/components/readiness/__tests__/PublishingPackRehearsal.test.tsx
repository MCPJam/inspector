import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  draftDirectoryTestPlan,
  generatePublishingDraft,
} from "@mcpjam/sdk/browser";
import { PackRehearsal, reviewerCasePlan } from "../PublishingPackRehearsal";

const actions = vi.hoisted(() => ({
  draftTestPlan: vi.fn(),
  saveTestPlan: vi.fn(),
  getLatestReviewerAttempt: vi.fn(),
  getDirectorySubmission: vi.fn(),
  updateDirectorySubmission: vi.fn(),
  startDirectorySubmissionRun: vi.fn(),
  downloadPublishingPack: vi.fn(),
  readPublishingPackFile: vi.fn(),
  startImport: vi.fn(),
  commitImport: vi.fn(),
}));
vi.mock("@/lib/apis/directory-test-plan-api", () => actions);
vi.mock("@/lib/apis/directory-submissions-api", () => actions);
vi.mock("@/lib/apis/reviewer-attempts-api", () => actions);
vi.mock("@/lib/apis/publishing-pack-files", () => actions);
vi.mock("@/lib/apis/directory-readiness-api", () => ({
  readinessPlatformClient: () => actions,
}));
vi.mock("@/hooks/usePluginImportApi", () => ({
  usePluginImportActions: () => actions,
}));

const tools = [
  {
    name: "list_books",
    description: "List books",
    annotations: { readOnlyHint: true },
  },
  {
    name: "add_book",
    description: "Add a book",
    annotations: { readOnlyHint: false },
  },
];
const plan = draftDirectoryTestPlan(tools);
const example = {
  id: "approved-read",
  description: "Read the reviewer's catalog",
  kind: "positive" as const,
  prompt: "List my books",
  tools: ["list_books"],
  expected: "Reviewer demo title",
};
const draft = {
  ...generatePublishingDraft({
    directory: "openai",
    server: {
      name: "Library",
      url: "https://library.example/mcp",
      authentication: "oauth",
      tools,
    },
  }),
  cases: [example],
};
const scope = { projectId: "p", submissionId: "s" };
const saveRevision = vi.fn(),
  onRun = vi.fn(),
  onError = vi.fn();
async function choose(directory: "claude" | "openai" = "openai") {
  render(
    <PackRehearsal
      draft={{ ...draft, directory }}
      scope={scope}
      disabled={false}
      flushAnswers={async () => true}
      reviewerSettings={(prepare) => (
        <button onClick={() => void prepare()}>Prepare reviewer sign-in</button>
      )}
      saveRevision={saveRevision}
      onRun={onRun}
      onError={onError}
      onBusy={vi.fn()}
    />,
  );
  await userEvent.selectOptions(
    screen.getByLabelText("Read-only case"),
    example.id,
  );
}

describe("publisher-selected reviewer rehearsal", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    saveRevision.mockResolvedValue(2);
    actions.getLatestReviewerAttempt.mockResolvedValue({
      state: "passed",
      reviewerAccountId: "reviewer-connection",
    });
    actions.draftTestPlan.mockResolvedValue({ plan, currentRevision: 1 });
    actions.saveTestPlan.mockResolvedValue({ issues: [], revision: 3 });
    actions.downloadPublishingPack.mockResolvedValue({
      filename: "plugin.zip",
      sha256: "digest",
      url: "signed",
    });
    actions.readPublishingPackFile.mockResolvedValue(
      new Blob(["exact saved bytes"]),
    );
    actions.startImport.mockResolvedValue({
      importId: "import",
      inspect: { status: "preview_ready" },
    });
    actions.commitImport.mockResolvedValue({
      status: "completed",
      pluginVersionId: "v2",
    });
    actions.getDirectorySubmission.mockResolvedValue({
      revision: 5,
      pluginVersionId: "v1",
    });
    actions.startDirectorySubmissionRun.mockResolvedValue({
      runId: "verified-run",
    });
  });
  it("binds the saved upload ZIP before the first OAuth attempt", async () => {
    actions.getLatestReviewerAttempt.mockResolvedValue(null);
    await choose();
    await userEvent.click(
      screen.getByRole("button", { name: "Prepare reviewer sign-in" }),
    );
    await waitFor(() =>
      expect(actions.updateDirectorySubmission).toHaveBeenCalledWith(scope, {
        expectedRevision: 5,
        plugin: { pluginVersionId: "v2" },
      }),
    );
    expect(actions.commitImport).toHaveBeenCalledWith("import", {
      setActive: false,
    });
    expect(actions.startDirectorySubmissionRun).not.toHaveBeenCalled();
  });
  it("reuses the exact bound plugin without requiring another admin import", async () => {
    actions.downloadPublishingPack.mockResolvedValue({
      filename: "plugin.zip",
      sha256: "verified",
      url: "signed",
      boundPluginVersionId: "bound-version",
    });
    await choose();
    await userEvent.click(
      screen.getByRole("button", { name: "Save plan and run case" }),
    );
    await waitFor(() => expect(onRun).toHaveBeenCalled());
    expect(actions.startImport).not.toHaveBeenCalled();
  });
  it("limits the run to one approved read and preserves the literal widget-hidden assertion", async () => {
    await choose();
    await userEvent.type(
      screen.getByLabelText(/Expected value with the widget hidden/),
      "Sample book",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Save plan and run case" }),
    );
    await waitFor(() => expect(onRun).toHaveBeenCalledWith("verified-run"));
    expect(actions.saveTestPlan).toHaveBeenCalledWith(
      scope,
      1,
      expect.objectContaining({
        fixtures: [],
        cleanup: [],
        cases: [
          expect.objectContaining({
            id: "approved-read",
            tool: "list_books",
            expectedVisibleValue: "Sample book",
          }),
        ],
        tools: [
          expect.objectContaining({ action: "run" }),
          expect.objectContaining({ action: "excluded" }),
        ],
        budget: expect.objectContaining({ maxCalls: 1, concurrency: 1 }),
      }),
    );
    expect(actions.downloadPublishingPack).toHaveBeenCalledWith({
      ...scope,
      number: 2,
      kind: "plugin",
      checkBinding:true,
    });
    expect(actions.commitImport).toHaveBeenCalledWith("import", {
      setActive: false,
    });
    expect(actions.updateDirectorySubmission).toHaveBeenCalledWith(scope, {
      expectedRevision: 5,
      plugin: { pluginVersionId: "v2" },
    });
    expect(actions.startDirectorySubmissionRun).toHaveBeenCalledWith(
      scope,
      expect.any(String),
      "v2",
      3,
    );
  });
  it("blocks the publisher's connection from substituting for an unverified reviewer", async () => {
    actions.getLatestReviewerAttempt.mockResolvedValue({ state: "failed" });
    await choose();
    await userEvent.click(
      screen.getByRole("button", { name: "Save plan and run case" }),
    );
    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith(
        expect.stringContaining("Complete the reviewer sign-in"),
      ),
    );
    expect(saveRevision).not.toHaveBeenCalled();
    expect(actions.startDirectorySubmissionRun).not.toHaveBeenCalled();
  });
  it("checks fresh tool effects and object arguments before authorizing a case", () => {
    expect(() =>
      reviewerCasePlan(plan, { ...example, tools: ["add_book"] }, {}),
    ).toThrow("read-only");
    expect(() => reviewerCasePlan(plan, example, ["not", "arguments"])).toThrow(
      "JSON object",
    );
    expect(reviewerCasePlan(plan, example, {}).cases[0]).not.toHaveProperty(
      "expectedVisibleValue",
    );
  });
  it("saves the same pack inputs for Claude and runs without binding a ChatGPT plugin", async () => {
    await choose("claude");
    await userEvent.click(
      screen.getByRole("button", { name: "Save plan and run case" }),
    );
    await waitFor(() => expect(onRun).toHaveBeenCalledWith("verified-run"));
    expect(saveRevision).toHaveBeenCalledTimes(1);
    expect(actions.downloadPublishingPack).not.toHaveBeenCalled();
    expect(actions.startDirectorySubmissionRun).toHaveBeenCalledWith(
      scope,
      expect.any(String),
      undefined,
      3,
    );
  });
});
