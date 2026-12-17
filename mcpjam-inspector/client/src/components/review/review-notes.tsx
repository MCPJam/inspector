import { useState } from "react";
import { Lock, NotebookPen } from "lucide-react";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import { Switch } from "@mcpjam/design-system/switch";
import { Textarea } from "@mcpjam/design-system/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import type { NoteAnchor, QueueItem, SessionNote, Suggestion } from "./review-api";
import { Kbd, anchorLabel } from "./review-parts";

type Kind = NoteAnchor["kind"];
const KINDS: { kind: Kind; label: string }[] = [
  { kind: "session", label: "Session" },
  { kind: "turn", label: "Turn" },
  { kind: "missing", label: "Missing step" },
];

function NoteComposer({
  turns,
  onSave,
  onCancel,
}: {
  turns: number;
  /** Settles when the save does. The composer closes once the note is saved. */
  onSave: (anchor: NoteAnchor, body: string) => Promise<unknown>;
  onCancel: () => void;
}) {
  const [kind, setKind] = useState<Kind>("session");
  const [turn, setTurn] = useState(0);
  const [expected, setExpected] = useState("");
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const ready = text.trim().length > 0 && (kind !== "missing" || expected.trim().length > 0);
  const save = async () => {
    if (!ready || saving) return;
    const anchor: NoteAnchor =
      kind === "turn"
        ? { kind, promptIndex: turn }
        : kind === "missing"
          ? { kind, expected: expected.trim() }
          : { kind: "session" };
    // The note saves as it was when Save was pressed, so nothing in the form
    // can change until the save settles. A failed save leaves it editable.
    setSaving(true);
    try {
      await onSave(anchor, text.trim());
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="rounded-md border border-primary/50 bg-card p-3" data-testid="composer">
      <div className="mb-2 flex flex-wrap gap-1">
        {KINDS.map((k) => (
          <Button
            key={k.kind}
            type="button"
            size="sm"
            variant={kind === k.kind ? "default" : "outline"}
            disabled={saving || (k.kind === "turn" && turns === 0)}
            onClick={() => setKind(k.kind)}
          >
            {k.label}
          </Button>
        ))}
      </div>
      {kind === "turn" ? (
        <Select value={String(turn)} onValueChange={(v) => setTurn(Number(v))} disabled={saving}>
          <SelectTrigger className="mb-2 w-full" aria-label="Turn">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Array.from({ length: turns }, (_, i) => (
              <SelectItem key={i} value={String(i)}>
                Turn {i + 1}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      {kind === "missing" ? (
        <Input
          className="mb-2"
          placeholder="What should have happened, for example: called list_projects"
          value={expected}
          onChange={(e) => setExpected(e.target.value)}
          readOnly={saving}
          aria-label="What should have happened"
        />
      ) : null}
      <Textarea
        autoFocus
        rows={3}
        value={text}
        placeholder="What is wrong here?"
        onChange={(e) => setText(e.target.value)}
        readOnly={saving}
        aria-label="Note"
        onKeyDown={(e) => {
          if (e.key === "Escape") return onCancel();
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void save();
          }
        }}
      />
      <div className="mt-2 flex items-center gap-2">
        <Button size="sm" disabled={!ready || saving} onClick={() => void save()} data-testid="save-note">
          Save note <Kbd>Enter</Kbd>
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel <Kbd>Esc</Kbd>
        </Button>
      </div>
    </div>
  );
}

const REASONS = {
  group: (size: number) =>
    `One of the most typical of ${size} sessions that failed in a similar way.`,
  same_case: () => "Passed a case that failed in other sessions.",
  random: () => "Picked at random from the whole run.",
  spread: () => "Failed. Picked to spread across cases and environments.",
};

export function NotesPane({
  blind,
  item,
  notes,
  isMine,
  authorOf,
  guess,
  turns,
  composing,
  onCompose,
  onAdd,
}: {
  blind: boolean;
  item: QueueItem;
  notes: SessionNote[];
  // The signed-in member's own notes, which unlock MCPJam's guess for them.
  isMine: (note: SessionNote) => boolean;
  // "You", a member's name, or null when it isn't known.
  authorOf: (note: SessionNote) => string | null;
  guess: Suggestion | null;
  turns: number;
  composing: boolean;
  onCompose: (open: boolean) => void;
  onAdd: (kind: "note" | "nothing_to_note", anchor: NoteAnchor, body: string) => Promise<unknown>;
}) {
  const [showEarly, setShowEarly] = useState(false);
  const unlocked = showEarly || notes.some(isMine);
  const reason = item.reason;
  return (
    <div className="space-y-5 p-4">
      <div>
        <h3 className="mb-2 text-sm font-semibold">Notes on this session ({notes.length})</h3>
        {notes.length > 0 ? (
          <ul className="mb-2 space-y-2">
            {notes.map((n) => (
              <li key={n._id} className="rounded-md border border-border bg-card p-3" data-testid="note-item">
                <div className="mb-1.5 flex items-center gap-2">
                  <Badge variant="outline">{anchorLabel(n.anchor)}</Badge>
                  {n.kind === "suggested" ? <Badge variant="secondary">Agent</Badge> : null}
                  {authorOf(n) ? (
                    <span className="ml-auto truncate text-xs text-muted-foreground" data-testid="note-author">
                      {authorOf(n)}
                    </span>
                  ) : null}
                </div>
                <p className="text-sm leading-snug">
                  {/* A note always has a body, so an empty one says nothing to note:
                      an agent's is stored as a suggestion with no body. */}
                  {n.kind === "nothing_to_note" || !n.body ? "Nothing to note." : n.body}
                </p>
              </li>
            ))}
          </ul>
        ) : composing ? null : (
          <p className="mb-2 text-sm text-muted-foreground">No notes yet.</p>
        )}
        {composing ? (
          <NoteComposer
            key={item.sessionId}
            turns={turns}
            onSave={(anchor, body) => onAdd("note", anchor, body)}
            onCancel={() => onCompose(false)}
          />
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => onCompose(true)} data-testid="add-note">
              <NotebookPen /> Add a note <Kbd>N</Kbd>
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void onAdd("nothing_to_note", { kind: "session" }, "")}
              data-testid="nothing"
            >
              Nothing to note <Kbd>X</Kbd>
            </Button>
          </div>
        )}
      </div>
      {!blind && <div>
        <h3 className="mb-1 text-sm font-semibold">Why it is in your queue</h3>
        <p className="text-sm leading-snug">
          {reason.kind === "group" ? REASONS.group(reason.groupSize) : REASONS[reason.kind]()}
        </p>
        {item.digest.error ? (
          <p className="mt-1 text-xs text-destructive">{item.digest.error}</p>
        ) : null}
      </div>}
      {guess ? (
        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">MCPJam's guess</h3>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              Show guess
              <Switch
                checked={showEarly}
                onCheckedChange={setShowEarly}
                aria-label="Show guess"
                data-testid="guess-switch"
              />
            </label>
          </div>
          {unlocked ? (
            <div className="space-y-2 rounded-md border border-border bg-muted/40 p-3 text-sm" data-testid="guess">
              <p>
                <span className="font-medium">What happened. </span>
                {guess.title}
              </p>
              {guess.rootCause ? (
                <p>
                  <span className="font-medium">Likely cause. </span>
                  {guess.rootCause}
                </p>
              ) : null}
              <p>
                <span className="font-medium">Suggested fix. </span>
                {guess.recommendation}
              </p>
              <p className="text-xs text-muted-foreground">
                Written by a model. A guess to check against what you read.
              </p>
            </div>
          ) : (
            <div
              className="flex items-start gap-2 rounded-md border border-dashed border-border p-3 text-sm text-muted-foreground"
              data-testid="guess-hidden"
            >
              <Lock className="mt-0.5 size-4 shrink-0" />
              <p>Hidden so it does not steer your reading. It shows once you save a note on this session.</p>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
