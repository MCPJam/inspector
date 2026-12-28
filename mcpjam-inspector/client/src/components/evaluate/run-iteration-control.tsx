import { useId } from "react";
import { Minus, Plus } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
export function RunIterationControl({
  value,
  onChange,
  disabled = false,
  label = "Iterations per case",
  fewerLabel = "Fewer iterations",
  moreLabel = "More iterations",
  min = 1,
  max = 10,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  /** The count's name, for surfaces that count something other than iterations. */
  label?: string;
  fewerLabel?: string;
  moreLabel?: string;
  min?: number;
  max?: number;
}) {
  const id = useId();
  const count = Number(value);
  const valid = Number.isInteger(count) && count >= min && count <= max;
  return (
    <section>
      <label htmlFor={id} className="mb-3 block text-sm font-semibold">
        {label}
      </label>
      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="icon"
          aria-label={fewerLabel}
          disabled={disabled || !valid || count <= min}
          onClick={() => onChange(String(count - 1))}
        >
          <Minus className="size-4" />
        </Button>
        <Input
          id={id}
          type="number"
          min={min}
          max={max}
          step={1}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          className="w-20 text-center font-mono"
          aria-invalid={!valid}
        />
        <Button
          variant="outline"
          size="icon"
          aria-label={moreLabel}
          disabled={disabled || !valid || count >= max}
          onClick={() => onChange(String(count + 1))}
        >
          <Plus className="size-4" />
        </Button>
      </div>
      {!valid && (
        <p role="alert" className="mt-2 text-xs text-destructive">
          Enter a whole number from {min} to {max}.
        </p>
      )}
    </section>
  );
}
