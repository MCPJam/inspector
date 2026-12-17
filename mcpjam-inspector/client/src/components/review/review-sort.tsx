import { useState } from "react";
import { Discovery, type Choices } from "./review-discovery";
import type { DiscoveryScope } from "./review-api";
import { ArrowLeft, RotateCcw } from "lucide-react";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import { Checkbox } from "@mcpjam/design-system/checkbox";
import { Input } from "@mcpjam/design-system/input";
import { cn } from "@/lib/utils";
import { fixShort, type FixIn, type SessionNote } from "./review-api";
import { sourceLabel, type SortCard } from "./review-cards";
import { FixSelect, Kbd, anchorLabel } from "./review-parts";

function Card({
  card,
  fix,
  focused,
  onFocus,
  onFix,
  onAccept,
  onDismiss,
  onUndo,
}: {
  card: SortCard;
  fix: FixIn;
  focused: boolean;
  onFocus: () => void;
  onFix: (v: FixIn) => void;
  onAccept: () => void;
  onDismiss: () => void;
  onUndo: () => void;
}) {
  const open = card.status === "open";
  return (
    <li
      onClick={onFocus}
      data-testid={`sort-${card.id}`}
      className={cn(
        "space-y-3 rounded-md border bg-card p-4",
        focused ? "border-primary ring-1 ring-primary/40" : "border-border",
        !open && "bg-muted/30",
      )}
    >
      <div>
        <Badge variant="secondary" className="mb-1.5">
          {sourceLabel(card.source)}
        </Badge>
        <p className="text-sm font-medium">{card.title}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {card.sessionCount} {card.sessionCount === 1 ? "session" : "sessions"}
        </p>
      </div>
      {card.lines.length > 0 ? (
        <div className="space-y-1 text-sm">
          {card.lines.map((l) => (
            <p key={l.label}>
              <span className="font-medium">{l.label}. </span>
              {l.text}
            </p>
          ))}
        </div>
      ) : null}
      {open ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
          <FixSelect id={card.id} value={fix} onChange={onFix} />
          <Button size="sm" onClick={onAccept}>
            Accept <Kbd>A</Kbd>
          </Button>
          <Button size="sm" variant="ghost" onClick={onDismiss}>
            Dismiss <Kbd>D</Kbd>
          </Button>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-3">
          <span className="text-sm font-medium">
            {card.status === "dismissed"
              ? "Dismissed"
              : `Accepted. The fix belongs to ${fixShort(card.fixIn)}.`}
          </span>
          <Button size="sm" variant="ghost" onClick={onUndo}>
            <RotateCcw /> Undo <Kbd>U</Kbd>
          </Button>
        </div>
      )}
    </li>
  );
}

/** Tick notes, name a finding, say where its fix belongs. */
function NewFinding({
  notes,
  discovery,
  onCreate,
}: {
  notes: SessionNote[];
  discovery?: DiscoveryScope;
  onCreate: (
    title: string,
    noteIds: string[],
    fix: FixIn,
    sessionIds?: string[],
  ) => Promise<boolean>;
}) {
  const [ticked, setTicked] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [fix, setFix] = useState<FixIn>("unknown");
  const [source, setSource] = useState<string | null>(null);
  const selected =
    discovery &&
    notes.find(
      (n) =>
        n._id === source &&
        n.authorUserId === discovery.userId &&
        ticked.includes(n._id),
    );
  const ready = ticked.length > 0 && title.trim().length > 0;
  const [choices, setChoices] = useState<Record<string, Choices>>({});
  const sessionIds = Array.from(
    new Set(
      ticked.flatMap((noteId) =>
        Object.entries(choices[noteId] ?? {})
          .filter(([, decision]) => decision === "included")
          .map(([id]) => id),
      ),
    ),
  );
  const controls = (
    <div className="flex flex-wrap items-center gap-2">
      <FixSelect id="new" value={fix} onChange={setFix} />
      <Button
        size="sm"
        disabled={!ready}
        onClick={async () => {
          // Keep the draft when adding fails, so the retry has it.
          if (!(await onCreate(title.trim(), ticked, fix, sessionIds))) return;
          setSource(null);
          setChoices({});
          setTicked([]);
          setTitle("");
        }}
      >
        Add as a finding
      </Button>
    </div>
  );
  return (
    <div
      className="space-y-3 rounded-md border border-border bg-card p-4"
      data-testid="new-finding"
    >
      <ul className="space-y-1.5">
        {notes.map((n) => (
          <li
            key={n._id}
            className="flex items-start gap-2 rounded-md bg-muted/50 px-2.5 py-2 text-sm"
          >
            <Checkbox
              className="mt-0.5"
              checked={ticked.includes(n._id)}
              aria-label={`Include note: ${n.body}`}
              onCheckedChange={(on) => {
                if (!on) {
                  if (source === n._id) setSource(null);
                  setChoices((current) => {
                    const next = { ...current };
                    delete next[n._id];
                    return next;
                  });
                }
                setTicked((t) =>
                  on ? [...t, n._id] : t.filter((id) => id !== n._id),
                );
              }}
            />
            <span>
              <Badge variant="outline" className="mr-2">
                {anchorLabel(n.anchor)}
              </Badge>
              {n.body}
              {discovery &&
                n.authorUserId === discovery.userId &&
                ticked.includes(n._id) && (
                  <Button
                    size="sm"
                    variant="link"
                    onClick={() => setSource(source === n._id ? null : n._id)}
                  >
                    {source === n._id
                      ? "Close comparison"
                      : "Find similar sessions"}
                  </Button>
                )}
            </span>
          </li>
        ))}
      </ul>
      <Input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Name the finding"
        aria-label="Finding name"
        className="h-8"
      />
      {selected && discovery && (
        <Discovery
          key={selected._id}
          scope={discovery}
          noteId={selected._id}
          choices={choices[selected._id] ?? {}}
          setChoices={(update) =>
            setChoices((current) => ({
              ...current,
              [selected._id]: update(current[selected._id] ?? {}),
            }))
          }
        />
      )}
      {sessionIds.length > 0 && (
        <div className="flex items-center gap-2 text-sm">
          {sessionIds.length === 1
            ? "1 session included"
            : `${sessionIds.length} sessions included`}
          <Button size="sm" variant="link" onClick={() => setChoices({})}>
            Clear selections
          </Button>
        </div>
      )}
      {controls}
    </div>
  );
}

export function SortStep({
  cards,
  notes,
  fixes,
  focusId,
  onFocus,
  onFix,
  onAccept,
  onDismiss,
  onUndo,
  discovery,
  onCreate,
  onBack,
  onFinish,
}: {
  cards: SortCard[];
  notes: SessionNote[];
  fixes: Record<string, FixIn>;
  focusId: string | null;
  onFocus: (id: string) => void;
  onFix: (id: string, v: FixIn) => void;
  onAccept: (card: SortCard) => void;
  onDismiss: (card: SortCard) => void;
  onUndo: (card: SortCard) => void;
  discovery?: DiscoveryScope;
  onCreate: (
    title: string,
    noteIds: string[],
    fix: FixIn,
    sessionIds?: string[],
  ) => Promise<boolean>;
  onBack: () => void;
  onFinish: () => void;
}) {
  const written = notes.filter((n) => n.kind === "note");
  const sorted = cards.filter((c) => c.status !== "open").length;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-4 border-b border-border px-6 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold">Sort your notes</h2>
          <p
            className="text-sm text-muted-foreground"
            data-testid="sort-progress"
          >
            {written.length} {written.length === 1 ? "note" : "notes"}. {sorted}{" "}
            of {cards.length} sorted.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={onBack}>
          <ArrowLeft /> Back to the queue
        </Button>
        <Button size="sm" onClick={onFinish} data-testid="finish">
          Finish review
        </Button>
      </div>
      <div className="grid min-h-0 flex-1 divide-border overflow-auto md:grid-cols-2 md:divide-x">
        <section className="min-h-0 overflow-auto p-6" aria-label="Your notes">
          <h3 className="text-sm font-semibold">Your notes</h3>
          <p className="mb-3 text-xs text-muted-foreground">
            Tick the notes that describe one problem, name it, and say where its
            fix belongs.
          </p>
          {written.length > 0 ? (
            <NewFinding
              discovery={discovery}
              notes={written}
              onCreate={onCreate}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              You wrote no notes, so there is nothing to group. Accept or
              dismiss the suggestions, or go back and read more sessions.
            </p>
          )}
        </section>
        <section
          className="min-h-0 overflow-auto p-6"
          aria-label="Suggestions and proposals"
        >
          <h3 className="text-sm font-semibold">Suggested</h3>
          <p className="mb-3 text-xs text-muted-foreground">
            Guesses from MCPJam and proposals from agents. Accept the ones your
            reading supports and dismiss the rest. When you accept, say where
            the fix belongs.
          </p>
          {cards.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nothing has been suggested for this run.
            </p>
          ) : (
            <ul className="space-y-4">
              {cards.map((c) => (
                <Card
                  key={c.id}
                  card={c}
                  fix={fixes[c.id] ?? "unknown"}
                  focused={focusId === c.id}
                  onFocus={() => onFocus(c.id)}
                  onFix={(v) => onFix(c.id, v)}
                  onAccept={() => onAccept(c)}
                  onDismiss={() => onDismiss(c)}
                  onUndo={() => onUndo(c)}
                />
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
