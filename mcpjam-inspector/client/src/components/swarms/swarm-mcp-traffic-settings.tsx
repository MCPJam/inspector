import { useId } from "react";
import { Button } from "@mcpjam/design-system/button";
import { Checkbox } from "@mcpjam/design-system/checkbox";
import { Input } from "@mcpjam/design-system/input";
import { Label } from "@mcpjam/design-system/label";
import { Gauge } from "lucide-react";

export interface SwarmMcpTrafficDraft {
  rate: string;
  backoff: boolean;
}

export function validSwarmRequestRate(rate: string) {
  return (
    rate === "" ||
    (/^\d+$/.test(rate) && Number(rate) >= 1 && Number(rate) <= 600)
  );
}

export function SwarmMcpTrafficSettings({
  value,
  onChange,
  disabled,
}: {
  value: SwarmMcpTrafficDraft | null;
  onChange: (value: SwarmMcpTrafficDraft | null) => void;
  disabled: boolean;
}) {
  const id = useId();
  const valid = !value || validSwarmRequestRate(value.rate);
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="rounded-xl border border-border px-4 py-3"
    >
      <div className="flex items-center justify-between gap-3">
        <p
          id={`${id}-title`}
          className="flex items-center gap-2 text-sm font-medium"
        >
          <Gauge
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
          MCP request limits
        </p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          aria-expanded={Boolean(value)}
          aria-controls={`${id}-settings`}
          onClick={() =>
            onChange(value ? null : { rate: "120", backoff: true })
          }
        >
          {value ? "Reset to defaults" : "Customize"}
        </Button>
      </div>
      {value ? (
        <div id={`${id}-settings`} className="mt-3 space-y-4">
          <div className="space-y-2">
            <Label htmlFor={`${id}-rate`}>
              Requests per minute per server{" "}
              <span className="text-muted-foreground">Optional</span>
            </Label>
            <Input
              id={`${id}-rate`}
              className="w-24"
              inputMode="numeric"
              value={value.rate}
              disabled={disabled}
              aria-invalid={!valid}
              aria-describedby={`${id}-rate-help`}
              onChange={(event) =>
                onChange({ ...value, rate: event.target.value })
              }
            />
            <p
              id={`${id}-rate-help`}
              className={
                valid
                  ? "text-sm text-muted-foreground"
                  : "text-sm text-destructive"
              }
            >
              {valid
                ? "This swarm can send up to this many requests per minute to each MCP server."
                : "Enter a whole number from 1 to 600."}
              {valid && value.rate !== "" && Number(value.rate) < 60
                ? " At this rate, queued requests can time out before they’re sent."
                : null}
            </p>
          </div>
          <div className="flex items-start gap-2">
            <Checkbox
              id={`${id}-backoff`}
              checked={value.backoff}
              disabled={disabled}
              aria-describedby={`${id}-backoff-help`}
              onCheckedChange={(checked) =>
                onChange({ ...value, backoff: checked === true })
              }
            />
            <div className="space-y-1">
              <Label htmlFor={`${id}-backoff`}>
                Pause on server rate limits
              </Label>
              <p
                id={`${id}-backoff-help`}
                className="text-sm text-muted-foreground"
              >
                If a server asks us to slow down, wait before sending more
                requests to it.
              </p>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
