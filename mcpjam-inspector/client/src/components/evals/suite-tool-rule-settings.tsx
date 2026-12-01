import { useState, type FormEvent } from "react";
import {
  getEditor,
  setRule,
  revokeRule,
  type SetRuleArgs,
  type Snapshot,
} from "./suite-tool-rule-api";
import { useMutation, useQuery } from "convex/react";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import { Textarea } from "@mcpjam/design-system/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import { useDeadlinePassed } from "@/hooks/use-contract-expiry";
import { describeConvexFailure } from "@/lib/convex-error";
import { approvedRuleDigests } from "./suite-tool-rule";
import type { EvalCase } from "./types";

type ReplyCase = Pick<EvalCase, "_id" | "title" | "inputAnswers">;

export function SuiteToolRuleSettings({
  suiteId,
  cases,
}: {
  suiteId: string;
  cases: ReplyCase[];
}) {
  const editor = useQuery(getEditor, { suiteId });
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const expired = useDeadlinePassed(editor?.rule?.expiresAt);
  if (!editor) return null;
  const { rule } = editor;
  let state = "Approved";
  if (rule) {
    if (rule.revokedAt !== undefined) state = "Revoked";
    else if (expired) state = "Expired";
    else if (!rule.connectionMatches)
      state = editor.targets.length
        ? "The selected client or server changed. Replace this rule."
        : "The selected client or server changed. Attach an eligible client to replace this rule.";
    else if (!rule.authorAuthorized)
      state =
        "The rule author no longer has administrator access. Replace this rule.";
  }
  const target = editor.targets.find(
    (t) => t.hostId === rule?.hostId && t.serverId === rule.serverId,
  );
  return (
    <section
      aria-label="Approved tool rule"
      className="space-y-2 border-t py-4"
    >
      <h3 className="text-sm font-medium">Approved tool rule</h3>
      {rule ? (
        <p className="text-sm">
          {state} · {rule.tool}
          {target && ` on ${target.serverName} (${target.hostName})`} ·{" "}
          {rule.maxCalls} {rule.maxCalls === 1 ? "call" : "calls"} per run ·{" "}
          {rule.hasForm ? "Includes a form reply" : "Tool only"} · Expires{" "}
          {new Date(rule.expiresAt).toLocaleString()}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          {editor.targets.length
            ? "Allow a hosted Suite to make a specific tool call without asking each time."
            : "Attach a saved Claude Code client with one supported HTTP server to add a rule."}
        </p>
      )}
      <div className="flex gap-2">
        {editor.targets.length > 0 && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setSnapshot({ editor, mode: "save" })}
          >
            {rule ? "Replace rule" : "Add rule"}
          </Button>
        )}
        {rule && rule.revokedAt === undefined && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setSnapshot({ editor, mode: "revoke" })}
          >
            Revoke rule
          </Button>
        )}
      </div>
      {snapshot && (
        <RuleDialog
          suiteId={suiteId}
          cases={cases}
          snapshot={snapshot}
          close={() => setSnapshot(null)}
        />
      )}
    </section>
  );
}

function RuleDialog({
  suiteId,
  cases,
  snapshot,
  close,
}: {
  suiteId: string;
  cases: ReplyCase[];
  snapshot: Snapshot;
  close: () => void;
}) {
  const { rule, targets } = snapshot.editor;
  const revoking = snapshot.mode === "revoke";
  const save = useMutation(setRule);
  const revoke = useMutation(revokeRule);
  const [hostId, setHostId] = useState(
    rule?.hostId && targets.some((t) => t.hostId === rule.hostId)
      ? rule.hostId
      : targets[0]?.hostId,
  );
  const [tool, setTool] = useState(rule?.tool ?? "");
  const [args, setArgs] = useState("{}");
  const [limit, setLimit] = useState(String(rule?.maxCalls ?? 1));
  const [expiry, setExpiry] = useState("");
  const [caseId, setCaseId] = useState("");
  const [question, setQuestion] = useState("");
  const [schema, setSchema] = useState("");
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const operation = revoking
    ? "Revoke rule"
    : rule
      ? "Replace rule"
      : "Save rule";
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError("");
    let payload: SetRuleArgs | undefined;
    if (!revoking) {
      const selected = targets.find((t) => t.hostId === hostId);
      const expiresAt = new Date(expiry).getTime();
      const maxCalls = Number(limit);
      if (
        !selected ||
        !tool.trim() ||
        tool !== tool.trim() ||
        !Number.isInteger(maxCalls) ||
        maxCalls < (caseId ? 2 : 1) ||
        maxCalls > 100 ||
        !Number.isFinite(expiresAt) ||
        expiresAt <= Date.now()
      ) {
        setError(
          "Choose a client, enter an exact tool name, set a valid call limit and choose a future expiry.",
        );
        return;
      }
      try {
        const digests = approvedRuleDigests(
          args,
          caseId
            ? {
                tool,
                server: selected.serverName,
                message: question,
                schemaText: schema,
                replyText: reply,
                answers:
                  cases.find((c) => c._id === caseId)?.inputAnswers ?? [],
              }
            : undefined,
        );
        payload = {
          suiteId,
          hostId: selected.hostId,
          serverId: selected.serverId,
          tool,
          maxCalls,
          expiresAt,
          ...digests,
          reviewed: {
            revisionId: rule?.revisionId ?? null,
            revokedAt: rule?.revokedAt ?? null,
            hostConfigId: selected.hostConfigId,
            serverRevision: selected.serverRevision,
          },
        };
      } catch (cause) {
        setError(
          cause instanceof Error
            ? cause.message
            : "Check the tool arguments and form reply.",
        );
        return;
      }
    }
    setBusy(true);
    try {
      if (payload) await save(payload);
      else if (rule) await revoke({ suiteId, revisionId: rule.revisionId });
      close();
    } catch (cause) {
      setError(
        describeConvexFailure(
          cause,
          "The rule could not be updated. Reopen the rule and try again.",
        ).message,
      );
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {revoking
              ? "Revoke approved tool rule?"
              : "Approve a suite tool call"}
          </DialogTitle>
          <DialogDescription>
            {revoking
              ? `Future calls to ${rule?.tool} under this rule will be refused. A call already sent may still finish.`
              : "This rule applies to the selected client and server when the tool and arguments match exactly. Use nonsecret test data."}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={submit}>
          {!revoking && (
            <fieldset className="grid gap-3 text-sm" disabled={busy}>
              <label>
                Client and server
                <select
                  className="mt-1 w-full rounded-md border bg-background p-2"
                  value={hostId}
                  onChange={(e) => setHostId(e.target.value)}
                >
                  {targets.map((t) => (
                    <option key={t.hostId} value={t.hostId}>
                      {t.hostName} · {t.serverName}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Tool name
                <Input
                  required
                  maxLength={256}
                  value={tool}
                  onChange={(e) => setTool(e.target.value)}
                />
              </label>
              <label>
                Exact arguments (JSON)
                <Textarea
                  required
                  value={args}
                  onChange={(e) => setArgs(e.target.value)}
                />
              </label>
              <label>
                Call limit per run
                <Input
                  type="number"
                  required
                  min={caseId ? 2 : 1}
                  max={100}
                  value={limit}
                  onChange={(e) => setLimit(e.target.value)}
                />
              </label>
              <label>
                Expiry (local time)
                <Input
                  type="datetime-local"
                  required
                  value={expiry}
                  onChange={(e) => setExpiry(e.target.value)}
                />
              </label>
              <label>
                Form reply
                <select
                  className="mt-1 w-full rounded-md border bg-background p-2"
                  value={caseId}
                  onChange={(e) => setCaseId(e.target.value)}
                >
                  <option value="">Tool only</option>
                  {cases
                    .filter((c) => c.inputAnswers?.length)
                    .map((c) => (
                      <option key={c._id} value={c._id}>
                        Use a saved reply from {c.title}
                      </option>
                    ))}
                </select>
              </label>
              {caseId ? (
                <>
                  <p className="text-muted-foreground">
                    Enter the server’s exact question and the reply saved in the
                    case. Allow at least two calls for the question and answer.
                  </p>
                  <label>
                    Exact server question
                    <Textarea
                      required
                      value={question}
                      onChange={(e) => setQuestion(e.target.value)}
                    />
                  </label>
                  <label>
                    Requested form schema (JSON)
                    <Textarea
                      required
                      value={schema}
                      onChange={(e) => setSchema(e.target.value)}
                    />
                  </label>
                  <label>
                    Expected reply (JSON)
                    <Textarea
                      required
                      placeholder={'{"action":"accept","content":{}}'}
                      value={reply}
                      onChange={(e) => setReply(e.target.value)}
                    />
                  </label>
                </>
              ) : (
                !cases.some((c) => c.inputAnswers?.length) && (
                  <p className="text-muted-foreground">
                    To approve a form reply, import a suite case with a saved
                    input answer.
                  </p>
                )
              )}
            </fieldset>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={close}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {operation}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
