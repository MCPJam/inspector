/**
 * How every conformance check shows its inputs: the box around them, and the
 * arguments of the tool or event picked. The suites share it, so their forms
 * look the same.
 */
import { useState, type ReactNode } from "react";
import { Button } from "@mcpjam/design-system/button";
import { ChevronRight, Code2 } from "lucide-react";
import { FieldInput } from "@/components/ui-playground/ParametersForm";
import type { FormField } from "@/lib/tool-form";

/** The box around a check's inputs, the same one in every suite. */
export const FIELD_BOX = "rounded-lg border border-border bg-card p-4 text-xs";

/** The option for a listed "": its own value, since "" means not set. */
const EMPTY_CHOICE = "__empty__";

/** "" picked from a list that has it: an answer, not an empty box. */
export const pickedEmpty = (field: FormField) =>
  field.isSet && field.value === "" && Boolean(field.enum?.includes(""));

/** The arguments' heading and side line, with the Raw JSON switch if any. */
export function ArgumentsBlock({
  label,
  raw,
  children,
}: {
  label: string;
  /** Absent when there is only one way to fill the arguments in. */
  raw?: { on: boolean; disabled: boolean; onToggle: () => void };
  children: ReactNode;
}) {
  return (
    <div className="space-y-2 border-l-2 border-border pl-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-card-foreground">
          {label}
        </span>
        {raw && (
          <Button
            type="button"
            disabled={raw.disabled}
            variant="ghost"
            size="sm"
            className="h-5 gap-1 px-1.5 text-[11px] text-muted-foreground"
            onClick={raw.onToggle}
          >
            <Code2 className="size-3" />
            {raw.on ? "Form" : "Raw JSON"}
          </Button>
        )}
      </div>
      {children}
    </div>
  );
}

/**
 * One input per argument: the required ones first, the optional ones folded
 * away until one of them is set. `onChange` gives every field back.
 */
export function ArgumentFields({
  fields,
  invalidField,
  onChange: onFieldsChange,
}: {
  fields: FormField[];
  /** The field whose text is not valid JSON yet. */
  invalidField?: string | null;
  onChange: (fields: FormField[]) => void;
}) {
  const onChange = (name: string, value: unknown, isSet = value !== "") =>
    onFieldsChange(
      fields.map((field) =>
        field.name === name
          ? { ...field, value, isSet: field.required || isSet }
          : field,
      ),
    );
  const optional = fields.filter((field) => !field.required);
  const populated = optional.filter((field) => field.isSet).length;
  const [open, setOpen] = useState(populated > 0);

  function renderChoice(field: FormField) {
    const current = String(field.value);
    const choices = (
      field.type === "boolean" ? ["true", "false"] : (field.enum ?? [])
    ).map(String);
    // A saved value the list does not have is still sent, so it is shown.
    if (field.isSet && !choices.includes(current)) choices.unshift(current);
    return (
      <select
        className="h-8 w-full rounded-md border border-input bg-background px-2"
        aria-required={field.required}
        value={field.isSet ? current || EMPTY_CHOICE : ""}
        onChange={(e) => {
          const picked = e.target.value;
          if (picked === "") return onChange(field.name, "", false);
          const value = picked === EMPTY_CHOICE ? "" : picked;
          onChange(
            field.name,
            field.type === "boolean" ? value === "true" : value,
            true,
          );
        }}
      >
        <option value="" disabled={field.required}>
          {field.required ? "Select an option" : "Not set"}
        </option>
        {choices.map((choice) => (
          <option key={choice} value={choice || EMPTY_CHOICE}>
            {choice || "(empty)"}
          </option>
        ))}
      </select>
    );
  }

  function renderField(field: FormField) {
    return (
      <label key={field.name} className="block min-w-0 space-y-1 text-xs">
        <span className="block break-words">
          <code>{field.name}</code>
          {!field.required && (
            <span className="ml-2 text-muted-foreground">(optional)</span>
          )}
        </span>
        {/* A tick box cannot say "not set", so it would show an answer that
            is not sent. */}
        {field.type === "boolean" || field.type === "enum" ? (
          renderChoice(field)
        ) : (
          <FieldInput field={field} disabled={false} onFieldChange={onChange} />
        )}
        {field.description && (
          <span className="block text-[11px] text-muted-foreground">
            {field.description}
          </span>
        )}
      </label>
    );
  }

  return (
    <div className="@container space-y-3">
      {fields.filter((field) => field.required).map(renderField)}
      {optional.length > 0 && (
        <details
          className="group/arguments"
          open={open}
          onToggle={(e) => setOpen(e.currentTarget.open)}
        >
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground">
            <ChevronRight className="size-3.5 group-open/arguments:rotate-90" />
            {open ? "Hide" : "Show"} optional{" "}
            {optional.length === 1 ? "argument" : "arguments"} ({optional.length})
            {!open && populated > 0 && <span>· {populated} set</span>}
          </summary>
          <div className="mt-2 grid gap-3 @sm:grid-cols-2">
            {optional.map(renderField)}
          </div>
        </details>
      )}
      {invalidField && (
        <p className="text-[11px] text-destructive">
          Field "{invalidField}" must be valid JSON before it is applied.
        </p>
      )}
    </div>
  );
}
