import { useRef, useState, type ReactNode } from "react";
import { Button } from "@mcpjam/design-system/button";
import { Label } from "@mcpjam/design-system/label";
import { Textarea } from "@mcpjam/design-system/textarea";
import type {
  DirectoryTestPlan,
  PublishingPackDraft,
  PublishingPackCase,
} from "@mcpjam/sdk/browser";
import {
  draftTestPlan,
  saveTestPlan,
} from "@/lib/apis/directory-test-plan-api";
import {
  getDirectorySubmission,
  startDirectorySubmissionRun,
  updateDirectorySubmission,
  type SubmissionScope,
} from "@/lib/apis/directory-submissions-api";
import { getLatestReviewerAttempt } from "@/lib/apis/reviewer-attempts-api";
import { readPublishingPackFile } from "@/lib/apis/publishing-pack-files";
import { readinessPlatformClient } from "@/lib/apis/directory-readiness-api";
import { usePluginImportActions } from "@/hooks/usePluginImportApi";

export function reviewerCasePlan(
  plan: DirectoryTestPlan,
  reviewCase: PublishingPackCase,
  args: unknown,
  visibleValue?: string,
): DirectoryTestPlan {
  const name = reviewCase.tools[0];
  if (
    reviewCase.kind !== "positive" ||
    reviewCase.tools.length !== 1 ||
    !plan.tools.some((item) => item.tool === name && item.effect === "read")
  ) {
    throw new Error("Select a positive case that calls one read-only tool.");
  }
  if (!args || typeof args !== "object" || Array.isArray(args))
    throw new Error("Enter tool arguments as a JSON object.");
  return {
    ...plan,
    rehearseInEmulator: true,
    fixtures: [],
    cleanup: [],
    tools: plan.tools.map((tool) =>
      tool.tool === name
        ? { ...tool, action: "run", exclusion: undefined, writes: [] }
        : {
            ...tool,
            action: "excluded",
            exclusion: { reason: "other", note: "Single reviewer case" },
            writes: [],
          },
    ),
    cases: [
      {
        id: reviewCase.id,
        kind: "valid",
        tool: name,
        arguments: Object.fromEntries(Object.entries(args)),
        expectation: reviewCase.expected,
        ...(visibleValue?.trim()
          ? { expectedVisibleValue: visibleValue.trim() }
          : {}),
      },
    ],
    budget: { ...plan.budget, maxCalls: 1, concurrency: 1 },
  };
}

export function PackRehearsal({
  draft,
  scope,
  disabled,
  saveRevision,
  flushAnswers,
  reviewerSettings,
  onRun,
  onError,
  onBusy,
}: {
  draft: PublishingPackDraft;
  scope: SubmissionScope;
  disabled: boolean;
  saveRevision: () => Promise<number>;
  flushAnswers: () => Promise<boolean>;
  reviewerSettings?: (prepare: () => Promise<boolean>) => ReactNode;
  onRun: (id: string) => void;
  onError: (error: string) => void;
  onBusy: (busy: boolean) => void;
}) {
  const imports = usePluginImportActions();
  const [selected, select] = useState("");
  const running = useRef(false);
  const [visibleValue, setVisibleValue] = useState("");
  const [args, setArgs] = useState("{}");
  const candidates = draft.cases.filter(
    (entry) =>
      entry.kind === "positive" &&
      entry.tools.length === 1 &&
      draft.server.tools.some(
        (tool) =>
          tool.name === entry.tools[0] &&
          tool.annotations?.readOnlyHint === true &&
          tool.annotations.destructiveHint !== true,
      ),
  );
  const chosen = candidates.find((entry) => entry.id === selected);
  async function bindRevision() {
    const number = await saveRevision();
    let pluginVersionId: string | undefined;
    if (draft.directory === "openai") {
      const file = await readinessPlatformClient().downloadPublishingPack({
        ...scope,
        number,
        kind: "plugin",
        checkBinding: true,
      });
      if (file.boundPluginVersionId) return file.boundPluginVersionId;
      const staged = await imports
        .startImport({
          projectId: scope.projectId,
          bundle: await readPublishingPackFile(file),
          sourceLabel: file.filename,
        })
        .catch((error: unknown) => {
          if (
            error instanceof Error &&
            /requires project admin access/i.test(error.message)
          ) {
            throw new Error(
              "Ask a project admin to bind this revision’s ZIP in the publishing pack. Reopen the same submission to continue your rehearsal.",
            );
          }
          throw error;
        });
      if (staged.inspect.status !== "preview_ready")
        throw new Error(
          "Inspector could not validate this plugin ZIP. Review the pack gaps and retry.",
        );
      const result = await imports.commitImport(staged.importId, {
        setActive: false,
      });
      if (result.status !== "completed" || !result.pluginVersionId)
        throw new Error(
          "The plugin could not be saved for rehearsal. Retry the import.",
        );
      pluginVersionId = result.pluginVersionId;
      const view = await getDirectorySubmission(scope);
      if (view.pluginVersionId !== pluginVersionId) {
        await updateDirectorySubmission(scope, {
          expectedRevision: view.revision,
          plugin: { pluginVersionId },
        });
      }
    }
    return pluginVersionId;
  }
  async function prepareSignIn() {
    if (disabled || running.current) return false;
    running.current = true;
    onBusy(true);
    onError("");
    try {
      if (!(await flushAnswers()))
        throw new Error(
          "The reviewer settings could not be saved. Check those fields and retry.",
        );
      if (draft.directory === "openai") await bindRevision();
      return true;
    } catch (error) {
      onError(
        error instanceof Error
          ? error.message
          : "The pack could not be prepared for reviewer sign-in. Save the draft and retry.",
      );
      return false;
    } finally {
      running.current = false;
      onBusy(false);
    }
  }
  async function start() {
    if (disabled || running.current || !chosen) return;
    running.current = true;
    onBusy(true);
    try {
      let parsed: unknown;
      try {
        parsed = JSON.parse(args);
      } catch {
        throw new Error(
          "The arguments could not be read. Enter a JSON object such as {}.",
        );
      }
      if (!(await flushAnswers()))
        throw new Error(
          "The reviewer settings could not be saved. Check those fields and retry.",
        );
      if (
        !["none", "anonymous", "public", "no-auth"].includes(
          draft.server.authentication.toLowerCase(),
        )
      ) {
        const attempt = await getLatestReviewerAttempt(scope);
        if (attempt?.state !== "passed" || !attempt.reviewerAccountId) {
          throw new Error(
            "Complete the reviewer sign-in for this submission before running its case.",
          );
        }
      }
      const fresh = await draftTestPlan(scope);
      const plan = reviewerCasePlan(fresh.plan, chosen, parsed, visibleValue);
      const pluginVersionId = await bindRevision();
      const saved = await saveTestPlan(scope, fresh.currentRevision, plan);
      if (saved.issues.length)
        throw new Error(
          "This tool needs different inputs. Check its required fields and retry.",
        );
      const receipt = await startDirectorySubmissionRun(
        scope,
        crypto.randomUUID(),
        pluginVersionId,
        saved.revision,
      );
      onRun(receipt.runId);
    } catch (error) {
      onError(
        error instanceof Error
          ? error.message
          : "The reviewer case did not start. Check the server connection and try again.",
      );
    } finally {
      running.current = false;
      onBusy(false);
    }
  }
  return (
    <>
      {reviewerSettings?.(prepareSignIn)}
      <div className="space-y-3 rounded-md border border-border p-4">
        <h3 className="font-medium">Run one reviewer case</h3>
        {candidates.length ? (
          <>
            <Label htmlFor="pack-selected-case">Read-only case</Label>
            <select
              id="pack-selected-case"
              className="w-full rounded border border-border bg-background p-2 text-sm"
              value={selected}
              onChange={(event) => {
                select(event.target.value);
                setArgs("{}");
                setVisibleValue("");
              }}
            >
              <option value="">Choose a case</option>
              {candidates.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.prompt || item.description} · {item.tools[0]}
                </option>
              ))}
            </select>
            {chosen && (
              <>
                <p className="text-sm">Expected result: {chosen.expected}</p>
                <Label htmlFor="pack-case-arguments">
                  Tool arguments (JSON)
                </Label>
                <Textarea
                  id="pack-case-arguments"
                  value={args}
                  onChange={(e) => setArgs(e.target.value)}
                />
                <Label htmlFor="pack-visible-value">
                  Expected value with the widget hidden (optional)
                </Label>
                <Textarea
                  id="pack-visible-value"
                  value={visibleValue}
                  onChange={(e) => setVisibleValue(e.target.value)}
                  placeholder="A sample title or organization name visible to the reviewer"
                />
                <p className="text-xs text-muted-foreground">
                  This saves a one-case test plan revision. The run is
                  authorized to call {chosen.tools[0]} once.
                </p>
                <Button
                  variant="outline"
                  disabled={disabled}
                  onClick={() => void start()}
                >
                  Save plan and run case
                </Button>
              </>
            )}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            Add a positive case for one tool that declares read-only behavior to
            run it here.
          </p>
        )}
      </div>
    </>
  );
}
