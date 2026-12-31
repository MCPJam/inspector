/**
 * The run timeout, as a section of a server's Conformance Settings. Like the
 * rest of Settings it has no Save button: a typed change saves when the field
 * loses focus or on Enter, and a click on - or + saves right away. Clearing the
 * field goes back to the default.
 */

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS,
  MAX_CONFORMANCE_RUN_TIMEOUT_SECONDS,
} from "@/shared/conformance-timeout";
import { Minus, Plus } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import { Label } from "@mcpjam/design-system/label";
import { toast } from "@/lib/toast";

const INVALID = `Enter a whole number from 1 to ${MAX_CONFORMANCE_RUN_TIMEOUT_SECONDS} seconds.`;

/** The field's value as a timeout: null is the default, NaN is invalid. */
function parseTimeout(draft: string): number | null {
  if (draft.trim() === "") return null;
  const value = Number(draft);
  return Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_CONFORMANCE_RUN_TIMEOUT_SECONDS
    ? value
    : Number.NaN;
}

export function ConformanceTimeoutSetting({
  seconds,
  onSave,
  onInvalidChange,
}: {
  /** The saved override; absent means the default. */
  seconds?: number;
  onSave: (seconds: number | null) => Promise<void>;
  /**
   * True while the field holds a value that cannot be saved, so Settings can
   * hold Back until it is fixed. A save in flight does not hold Back:
   * pressing Back is what blurs the field and starts that save, so holding it
   * would swallow the click. The save finishes, and reports a failure, after
   * Settings closes.
   */
  onInvalidChange?: (invalid: boolean) => void;
}) {
  const id = useId();
  // What this field last knows is saved: the prop, or its own save that
  // landed before the prop caught up (a saved run's Settings reads a
  // snapshot), so a later change is compared with the value really stored.
  const saved = useRef(seconds);
  const [draft, setDraft] = useState(
    String(seconds ?? DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS),
  );
  // A number field reports text it cannot parse (e.g. "3e" or "-") as "",
  // the same as a cleared field; only its validity tells them apart.
  const [badInput, setBadInput] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [saving, setSaving] = useState(false);
  // The newest value not sent yet. Clicks made during a save replace each other
  // here, so they go out as one save after it, also when Settings has closed.
  const waiting = useRef<{ value: number | null } | null>(null);
  const sending = useRef(false);
  const editing = useRef(false);

  // A teammate's save shows here, unless the field is being edited or saved.
  // It replaces whatever the field held, an invalid value included, so that
  // error goes with it. This field's own saves change nothing: it already
  // shows that value, or a newer one, which stays for a retry if it fails.
  useEffect(() => {
    if (seconds === saved.current) return;
    saved.current = seconds;
    if (editing.current) return;
    setDraft(String(seconds ?? DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS));
    setBadInput(false);
    setInvalid(false);
  }, [seconds]);

  useEffect(() => {
    onInvalidChange?.(invalid);
  }, [invalid, onInvalidChange]);

  const save = async (value: number | null) => {
    waiting.current = { value };
    editing.current = true;
    if (sending.current) return;
    sending.current = true;
    setSaving(true);
    while (waiting.current) {
      const next = waiting.current.value;
      waiting.current = null;
      try {
        await onSave(next);
        saved.current = next ?? undefined;
      } catch {
        // Like the checks and inputs on this page: a toast, which still shows
        // when Back already closed Settings.
        toast.error("Could not save the run timeout. Try again.");
      }
    }
    editing.current = false;
    sending.current = false;
    setSaving(false);
  };

  const commit = async () => {
    if (saving) return;
    editing.current = false;
    const value = badInput ? Number.NaN : parseTimeout(draft);
    if (Number.isNaN(value)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    // A cleared field reads as the default again.
    setDraft(String(value ?? DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS));
    const unchanged =
      (value ?? undefined) === saved.current ||
      (saved.current === undefined &&
        value === DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS);
    if (unchanged) return;
    await save(value);
  };

  // Runs on `onInput` too: React skips `onChange` when the value stays the
  // same, as it does for text like "-" typed into a cleared field.
  const edit = ({ currentTarget }: FormEvent<HTMLInputElement>) => {
    editing.current = true;
    setDraft(currentTarget.value);
    setBadInput(currentTarget.validity.badInput);
    setInvalid(false);
  };

  const current =
    invalid || badInput
      ? Number.NaN
      : (parseTimeout(draft) ?? DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS);
  const step = (by: 1 | -1) => {
    const value = current + by;
    setDraft(String(value));
    void save(value);
  };

  return (
    <form
      noValidate
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        void commit();
      }}
    >
      <Label htmlFor={id}>Total run timeout (seconds)</Label>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Less time"
          disabled={!(current > 1)}
          onClick={() => step(-1)}
        >
          <Minus />
        </Button>
        <Input
          id={id}
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_CONFORMANCE_RUN_TIMEOUT_SECONDS}
          step={1}
          value={draft}
          // Not `disabled`, which would dim the number on every click.
          readOnly={saving}
          className="w-20 text-center font-mono [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          onChange={edit}
          onInput={edit}
          onBlur={() => void commit()}
          aria-invalid={invalid}
          aria-describedby={`${id}-help${invalid ? ` ${id}-error` : ""}`}
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="More time"
          disabled={!(current < MAX_CONFORMANCE_RUN_TIMEOUT_SECONDS)}
          onClick={() => step(1)}
        >
          <Plus />
        </Button>
      </div>
      <p id={`${id}-help`} className="text-sm text-muted-foreground">
        {saving
          ? "Saving..."
          : "Maximum time for the whole run. Defaults to 300 seconds (5 minutes)."}
      </p>
      {invalid && (
        <p id={`${id}-error`} role="alert" className="text-sm text-result-fail">
          {INVALID}
        </p>
      )}
    </form>
  );
}
