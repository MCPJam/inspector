import { useState } from "react";
import { useMutation } from "convex/react";

import { Button } from "@mcpjam/design-system/button";

import { Textarea } from "@mcpjam/design-system/textarea";

import { Label } from "@mcpjam/design-system/label";
import {
  Select,
  SelectItem,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import { describeConvexFailure } from "@/lib/convex-error";
import {
  decideRef,
  type Decide,
  type Scope,
  type Review,
} from "./goal-discovery-api";
export function Choice({
  label,
  value,
  onChange,
  items,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  items: [string, string][];
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label} className="w-full">
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent>
        {items.map(([id, name]) => (
          <SelectItem key={id} value={id}>
            {name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function Sources({ sources }: { sources: Review["sources"] }) {
  return (
    <ul className="space-y-1 text-xs text-muted-foreground">
      {sources.map(({ url, title, status, readAt }, index) => (
        <li className="break-words" key={index}>
          {title && (
            <span className="font-medium text-foreground">{title} · </span>
          )}
          {status}
          {readAt && " · " + new Date(readAt).toLocaleDateString()}
          {/^https?:\/\//i.test(url) && (
            <a
              className="block break-all underline"
              href={url}
              target="_blank"
              rel="noreferrer"
            >
              {url}
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}

export function Candidate({
  review,
  item,
  scope,
}: {
  review: Review;
  item: Review["suggestions"][number];
  scope: Scope;
}) {
  const decide = useMutation(decideRef);
  const [goal, setGoal] = useState(item.goal);
  const [link, setLink] = useState("new");
  const [tool, setTool] = useState("none");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const previous = review.decisions.find((d) => d.suggestionId === item.id);
  if (previous)
    return (
      <p role="status">
        {previous.goalId ? "Saved" : `Rejected · ${item.name ?? item.goal}`}
      </p>
    );
  const selected = review.goals.find(
    (g) => g.goalId + ":" + g.updatedAt === link,
  );
  const stale =
    (!selected && link !== "new") ||
    (tool !== "none" && !review.observations.some((o) => o.id === tool));
  async function submit(decision: Decide["decision"]) {
    setBusy(true);
    setError("");
    try {
      await decide({ ...scope, suggestionId: item.id, decision });
    } catch (cause) {
      setError(
        describeConvexFailure(
          cause,
          "Couldn’t save this decision. Review the goal and try again.",
        ).message,
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} className="min-w-0 space-y-3 border-t pt-4">
      <Label>
        {item.name ?? "Goal"}
        {item.surface && " · " + item.surface}
      </Label>
      <Textarea
        aria-label="Goal to save"
        value={goal}
        maxLength={1000}
        onChange={(e) => setGoal(e.target.value)}
      />
      <Sources
        sources={review.sources.filter((s) => item.sources.includes(s.url))}
      />
      {review.goals.length > 0 && (
        <Choice
          label="Project goal"
          value={link}
          onChange={setLink}
          items={[
            ["new", "Keep as a separate goal"],
            ...review.goals.map((g): [string, string] => [
              g.goalId + ":" + g.updatedAt,
              (item.matches.includes(g.goalId) ? "Possible match · " : "") +
                "Link to " +
                g.persona +
                " · " +
                g.goal +
                " · " +
                g.goalId.slice(-6),
            ]),
          ]}
        />
      )}
      {review.observations.length > 0 && (
        <Choice
          label="Tool evidence"
          value={tool}
          onChange={setTool}
          items={[
            ["none", "No tool evidence"],
            ...review.observations.map((o): [string, string] => [
              o.id,
              [
                o.server,
                o.scope,
                o.tool,
                new Date(o.observedAt).toLocaleDateString(),
                o.partial ? "Partial" : "",
              ]
                .filter(Boolean)
                .join(" · "),
            ]),
          ]}
        />
      )}
      {stale && (
        <Button
          variant="outline"
          onClick={() => {
            setLink("new");
            setTool("none");
          }}
        >
          Clear outdated links
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => submit({ action: "reject" })}>
          Reject
        </Button>
        <Button
          disabled={!goal.trim() || stale || busy}
          onClick={() =>
            submit({
              action: "accept",
              goal: goal.trim(),
              ...(selected
                ? {
                    reuse: {
                      goalId: selected.goalId,
                      updatedAt: selected.updatedAt,
                    },
                  }
                : {}),
              ...(tool !== "none" ? { observationId: tool } : {}),
            })
          }
        >
          Accept goal
        </Button>
      </div>
    </fieldset>
  );
}
