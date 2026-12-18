import { useAuth } from "@workos-inc/authkit-react";
import { useMemo, useRef, useState } from "react";
import { useAction, useQueries, useQuery } from "convex/react";

import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import { Textarea } from "@mcpjam/design-system/textarea";
import { Checkbox } from "@mcpjam/design-system/checkbox";
import { Label } from "@mcpjam/design-system/label";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogHeader,
  DialogDescription,
  DialogFooter,
} from "@mcpjam/design-system/dialog";
import { describeConvexFailure } from "@/lib/convex-error";
import { authoringApi } from "./authoring-api";

import {
  type Scope,
  type Review,
  type Explore,
  exploreRef,
  reviewRef,
} from "./goal-discovery-api";
import { Choice, Sources, Candidate } from "./goal-discovery-review";
type Mode = "public" | "manual";
export function GoalDiscoveryActions({ projectId }: { projectId: string }) {
  const { user } = useAuth();
  const pendingKey = user?.id
    ? `pending-goal-search:${user.id}:${projectId}`
    : undefined;
  const [mode, setMode] = useState<Mode>();
  const trigger = useRef<HTMLButtonElement>(null);
  const open = (next: Mode) => (event: React.MouseEvent<HTMLButtonElement>) => {
    trigger.current = event.currentTarget;
    setMode(next);
  };
  return (
    <>
      <Button size="sm" variant="outline" onClick={open("manual")}>
        Add goal
      </Button>
      <Button size="sm" onClick={open("public")}>
        Explore goals
      </Button>
      {mode && (
        <DiscoveryDialog
          key={pendingKey ?? projectId}
          pendingKey={pendingKey}
          projectId={projectId}
          initial={mode}
          restoreFocus={() => trigger.current?.focus()}
          close={() => setMode(undefined)}
        />
      )}
    </>
  );
}

function DiscoveryDialog({
  projectId,
  pendingKey,
  initial,
  restoreFocus,
  close,
}: {
  projectId: string;
  pendingKey?: string;
  initial: Mode;
  restoreFocus: () => void;
  close: () => void;
}) {
  const personas = useQuery(authoringApi.personas, { projectId });
  const explore = useAction(exploreRef);
  const [manual, setManual] = useState(initial === "manual");
  const [persona, setPersona] = useState("");
  const personaId = persona || personas?.[0]?._id || "";
  const [goal, setGoal] = useState("");
  const [product, setProduct] = useState("");
  const [domain, setDomain] = useState("");
  const [focus, setFocus] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [scope, setScope] = useState<Scope | undefined>(() => {
    if (!pendingKey || initial === "manual") return;
    try {
      const requestId = sessionStorage.getItem(pendingKey);
      if (requestId) return { projectId, requestId };
    } catch {
      return undefined;
    }
  });
  const last = useRef<{ key: string; requestId: string } | null>(null);
  const queries = useMemo(() => {
    const requests: Record<string, { query: typeof reviewRef; args: Scope }> =
      {};
    if (scope) requests.review = { query: reviewRef, args: scope };
    return requests;
  }, [scope]);
  const review: Review | Error | undefined = useQueries(queries).review;
  const reviewedPersonaId =
    review && !(review instanceof Error) ? review.personaId : persona;
  function onReviewShown(node: HTMLButtonElement | null) {
    if (!node || manual || !pendingKey || !scope || !review) return;
    if (!(review instanceof Error) && review.outcome === "searching") return;
    try {
      if (sessionStorage.getItem(pendingKey) === scope.requestId)
        sessionStorage.removeItem(pendingKey);
    } catch {
      setError(
        "Browser storage is unavailable. You can still add a goal manually.",
      );
    }
  }
  async function start() {
    const input: Explore["input"] = manual
      ? { manualGoal: goal.trim() }
      : {
          publicProduct: product.trim(),
          publicDomain: domain.trim(),
          ...(focus.trim() ? { publicFocus: focus.trim() } : {}),
          confirmPublic: true,
        };
    const key = JSON.stringify([personaId, input]);
    if (last.current?.key !== key)
      last.current = { key, requestId: crypto.randomUUID() };
    const requestId = last.current.requestId;
    if (!manual) {
      if (!pendingKey) {
        setError("Sign in to search or add a goal manually.");
        return;
      }
      try {
        sessionStorage.setItem(pendingKey, requestId);
      } catch {
        setError("Enable browser storage to search or add a goal manually.");
        return;
      }
    }
    setError("");
    setPersona(personaId);
    setBusy(true);
    try {
      await explore({ projectId, requestId, personaId, input });
      setScope({ projectId, requestId });
    } catch (cause) {
      if (!manual) setScope({ projectId, requestId });
      setError(
        describeConvexFailure(
          cause,
          "Couldn’t load goals. Try again or add one manually.",
        ).message,
      );
    } finally {
      setBusy(false);
    }
  }
  const ready =
    personaId &&
    (manual ? goal.trim() : confirmed && product.trim() && domain.trim());
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && (!busy || !manual)) close();
      }}
    >
      <DialogContent
        className="max-h-[85vh] overflow-y-auto sm:max-w-xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {scope ? "Review goals" : manual ? "Add goal" : "Explore goals"}
          </DialogTitle>
          <DialogDescription>
            {scope
              ? "Only goals you accept are saved for " +
                (personas?.find((p) => p._id === reviewedPersonaId)?.name ??
                  "this persona") +
                "."
              : manual
                ? "Review the goal before saving. No search or credits required."
                : "Enter a public product, domain and optional focus for web search."}
          </DialogDescription>
        </DialogHeader>
        {!scope ? (
          <fieldset disabled={busy} className="space-y-3">
            {personas?.length === 0 ? (
              <p>Create a persona first.</p>
            ) : (
              <Choice
                label="Persona"
                value={personaId}
                onChange={setPersona}
                items={
                  personas?.map((p) => [
                    p._id,
                    p.name + " · " + p.role + " · " + p._id.slice(-6),
                  ]) ?? []
                }
              />
            )}
            {manual ? (
              <Label className="grid">
                Goal
                <Textarea
                  maxLength={1000}
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                />
              </Label>
            ) : (
              <>
                <Label className="grid">
                  Public product
                  <Input
                    value={product}
                    maxLength={60}
                    onChange={(e) => setProduct(e.target.value)}
                  />
                </Label>
                <Label className="grid">
                  Public domain
                  <Input
                    placeholder="example.com"
                    value={domain}
                    onChange={(e) => setDomain(e.target.value)}
                  />
                </Label>
                <Label className="grid">
                  Focus (optional)
                  <Input
                    value={focus}
                    maxLength={59}
                    onChange={(e) => setFocus(e.target.value)}
                  />
                </Label>
                <Label>
                  <Checkbox
                    checked={confirmed}
                    onCheckedChange={(checked) =>
                      setConfirmed(checked === true)
                    }
                  />
                  These terms are public. Use credits to search.
                </Label>
              </>
            )}
            {error && <p role="alert">{error}</p>}
          </fieldset>
        ) : review instanceof Error ? (
          <p role="alert">
            {error || "Review unavailable. Check your access and try again."}
          </p>
        ) : !review ? (
          <p role="status">Loading goals…</p>
        ) : (
          <>
            {review.outcome !== "manual" && review.outcome !== "complete" && (
              <p role="status">
                {review.outcome === "partial"
                  ? "Results are partial. Check Sources or add a goal manually."
                  : review.outcome === "searching"
                    ? "Searching public pages…"
                    : "Search didn’t finish. Add a goal manually."}
              </p>
            )}
            {review.sources.length > 0 && (
              <details>
                <summary>Sources ({review.sources.length})</summary>
                <Sources sources={review.sources} />
              </details>
            )}
            <p className="text-xs text-muted-foreground">
              {review.matching === "unknown" &&
                "Check existing goals before saving. "}
              Tool inventory is{" "}
              {review.inventory === "incomplete" ? "incomplete" : "unknown"}.
              Missing tools don’t rule out support.
            </p>
            {review.suggestions.map((item) => (
              <Candidate
                key={item.id}
                scope={scope}
                review={review}
                item={item}
              />
            ))}
          </>
        )}
        <DialogFooter>
          {!manual && error && review instanceof Error && (
            <Button
              variant="outline"
              onClick={() => {
                setConfirmed(false);
                setScope(undefined);
              }}
            >
              Edit search
            </Button>
          )}
          {!manual && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setError("");
                setPersona(reviewedPersonaId);
                setManual(true);
                setScope(undefined);
              }}
            >
              Add manually
            </Button>
          )}
          {scope ? (
            <Button ref={onReviewShown} variant="outline" onClick={close}>
              Done
            </Button>
          ) : (
            <Button disabled={!ready || busy} onClick={start}>
              {busy
                ? "Loading…"
                : manual
                  ? "Review goal"
                  : "Search public pages"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
