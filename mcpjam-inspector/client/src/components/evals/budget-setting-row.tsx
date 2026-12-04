import type { ChangeEvent, ReactNode } from "react";
import { Input } from "@mcpjam/design-system/input";
import { FieldError } from "@mcpjam/design-system/field-error";
import { SuiteSettingsRow } from "./suite-settings-row";
import type { ExecutionBudgetBounds } from "./suite-settings-draft";
import type { EvalSuiteSettingKey } from "@/shared/eval-suite-settings-manifest";

/**
 * One authored execution budget: a clock, or a plain count.
 *
 * A clock is authored in the unit a person thinks in and stored in
 * milliseconds, because "6" is what someone types and `360000` is what the
 * runner spends. An EMPTY input is not zero — it is un-authored, and the
 * placeholder shows the platform default the run will inherit instead, so "no
 * value" reads as inheritance rather than as something missing. A count with
 * no default (Max concurrent cases) says what blank means through
 * `placeholder` and drops the inheritance note.
 *
 * `max` is the PLATFORM ceiling. An organization that lowered its own ceiling
 * is enforced by the server, which refuses the save with
 * EXECUTION_BUDGET_EXCEEDS_CEILING naming the field and the bound — the same
 * refuse-don't-clamp rule the resolver follows. Pre-empting it here would need
 * the effective ceiling, which suite capabilities do not carry yet.
 */
export function BudgetSettingRow({
  settingKey,
  label,
  hint,
  unit,
  unitMs,
  bounds,
  defaultMs,
  value,
  onChange,
  accessory,
  placeholder,
  blankNote = "inheriting the platform default",
  step = "any",
  error,
}: {
  settingKey: EvalSuiteSettingKey;
  label: string;
  hint: string;
  /** The word after the input; omitted for a count its label already names. */
  unit?: string;
  /** Milliseconds in one unit; 1 for a plain count like retries. */
  unitMs: number;
  /** Both platform bounds, so the control cannot offer what the save refuses. */
  bounds: ExecutionBudgetBounds;
  /** The platform default an empty input inherits; omitted when there is none. */
  defaultMs?: number;
  value: number | undefined;
  onChange: (next: number | undefined) => void;
  accessory?: ReactNode;
  /** What an empty input shows; defaults to the platform default. */
  placeholder?: string;
  /** The note beside an empty input; null for none. */
  blankNote?: string | null;
  /** "1" for a whole count; clocks keep "any" (see below). */
  step?: string;
  /** The inline message for a value the save will refuse. */
  error?: string;
}) {
  const toUnit = (ms: number) => ms / unitMs;
  const errorId = `${settingKey}-error`;
  return (
    <SuiteSettingsRow
      settingKey={settingKey}
      chained={false}
      data-subsection-id={settingKey}
      accessory={accessory}
      hint={hint}
    >
      <div className="flex items-center gap-2">
        <Input
          type="number"
          className="w-28"
          aria-label={label}
          min={toUnit(bounds.min)}
          max={toUnit(bounds.max)}
          // The stored unit is milliseconds; minutes and seconds are only how
          // the number is shown. Without "any" the browser steps by 1 FROM the
          // floor, so a 10s floor on a minutes field makes every whole minute
          // a step mismatch — and a legal 45s could never be typed anyway.
          step={step}
          placeholder={
            placeholder ??
            (defaultMs === undefined ? undefined : `${toUnit(defaultMs)}`)
          }
          value={value === undefined ? "" : String(toUnit(value))}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(event: ChangeEvent<HTMLInputElement>) => {
            const raw = event.target.value.trim();
            if (raw === "") {
              onChange(undefined);
              return;
            }
            const parsed = Number(raw);
            // Refuse to turn a half-typed or nonsense entry into a stored
            // number: leave the previous value alone rather than writing NaN.
            if (!Number.isFinite(parsed)) return;
            // A whole count keeps what was typed, so 1.5 is refused with the
            // inline error rather than silently saved as 2.
            onChange(step === "1" ? parsed : Math.round(parsed * unitMs));
          }}
        />
        {unit ? (
          <span className="text-muted-foreground text-xs">{unit}</span>
        ) : null}
        {value === undefined && blankNote ? (
          <span className="text-muted-foreground text-xs">{blankNote}</span>
        ) : null}
      </div>
      <FieldError id={errorId} className="text-xs">
        {error}
      </FieldError>
    </SuiteSettingsRow>
  );
}
