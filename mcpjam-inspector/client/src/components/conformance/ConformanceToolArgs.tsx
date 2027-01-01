/**
 * The arguments a conformance check sends with its tool or prompt. When the
 * input schema lists its arguments, they are filled in as a form, one field
 * per argument, the same form the Events checks use; nobody has to know the
 * names or write JSON, but Raw JSON is one click away. A tool whose schema
 * takes no arguments shows nothing; one with no schema at all (a saved tool
 * the server no longer lists), or saved arguments the schema does not list,
 * keep the free-form editor.
 */
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { EventJsonEditor } from "@/components/events/SubscribeForm";
import { ToolCallArgsEditor } from "@/components/evals/checks-section";
import {
  applyParametersToFields,
  buildParametersFromFields,
  generateFormFieldsFromSchema,
  type FormField,
} from "@/lib/tool-form";
import { ArgumentFields, ArgumentsBlock, pickedEmpty } from "./ArgumentFields";
import { formatOptionalJson, parseJsonObject } from "./events-conformance-draft";

function listedArguments(schema: Record<string, unknown> | undefined) {
  const properties = schema?.properties;
  return properties && typeof properties === "object"
    ? Object.keys(properties)
    : [];
}

/** A field whose text cannot become its type: not sent, so the run must wait. */
function unparsable(field: FormField): boolean {
  if (!field.required && !field.isSet) return false;
  // An empty box is left out, not parsed; a required one then needs input.
  if (field.value === "") return false;
  if (field.type === "number" || field.type === "integer")
    return Number.isNaN(Number(field.value));
  if (field.type === "array" || field.type === "object") {
    if (typeof field.value !== "string") return false;
    try {
      JSON.parse(field.value);
      return false;
    } catch {
      return true;
    }
  }
  return false;
}

export function ConformanceToolArgs({
  label = "Tool arguments",
  stringsOnly = false,
  inputSchema,
  argProperties,
  value,
  includeOptionalDefaults = true,
  onChange,
  onInvalidChange,
}: {
  label?: string;
  /** Prompt arguments are always strings, so Raw JSON takes nothing else. */
  stringsOnly?: boolean;
  inputSchema?: Record<string, unknown>;
  argProperties?: Record<string, unknown>;
  value: Record<string, unknown>;
  includeOptionalDefaults?: boolean;
  onChange: (next: Record<string, unknown>) => void;
  onInvalidChange: (invalid: boolean) => void;
}) {
  const [raw, setRaw] = useState(false);
  const listed = listedArguments(inputSchema);
  const saved = Object.keys(value);
  // A tool whose schema takes no arguments gets nothing to fill in. One that
  // requires arguments without listing them still needs the editor.
  const required = Array.isArray(inputSchema?.required)
    ? inputSchema.required
    : [];
  if (
    inputSchema &&
    listed.length === 0 &&
    required.length === 0 &&
    saved.length === 0
  )
    return null;
  // Saved arguments the form has no field for would still be sent, so the
  // free-form editor stays until they are renamed or removed. Not while one
  // is being typed as Raw JSON: that editor must not change mid-word.
  if (
    listed.length === 0 ||
    (!raw && saved.some((key) => !listed.includes(key)))
  ) {
    return (
      <ArgumentsBlock label={label}>
        <ToolCallArgsEditor
          value={value}
          onChange={onChange}
          argProperties={argProperties}
          onInvalidChange={onInvalidChange}
        />
      </ArgumentsBlock>
    );
  }
  return (
    <SchemaArgsForm
      label={label}
      stringsOnly={stringsOnly}
      inputSchema={inputSchema!}
      value={value}
      includeOptionalDefaults={includeOptionalDefaults}
      raw={raw}
      onRawChange={setRaw}
      onChange={onChange}
      onInvalidChange={onInvalidChange}
    />
  );
}

/**
 * The schema's fields holding `value`. A tool just picked also shows its
 * schema defaults; after that, an argument missing from `value` was left out,
 * so its field is empty.
 */
function fieldsFor(
  inputSchema: Record<string, unknown>,
  value: Record<string, unknown>,
  defaults: { required: boolean; optional: boolean },
): FormField[] {
  return applyParametersToFields(
    generateFormFieldsFromSchema(inputSchema).map((field) => {
      const shown = field.required
        ? defaults.required
        : defaults.optional && field.isSet;
      return shown ? field : { ...field, value: "", isSet: false };
    }),
    value,
  );
}

const NO_DEFAULTS = { required: false, optional: false };

const jsonOf = (value: Record<string, unknown>) =>
  formatOptionalJson(Object.keys(value).length > 0 ? value : undefined);

function SchemaArgsForm({
  label,
  stringsOnly,
  inputSchema,
  value,
  includeOptionalDefaults,
  raw,
  onRawChange,
  onChange,
  onInvalidChange,
}: {
  label: string;
  stringsOnly: boolean;
  inputSchema: Record<string, unknown>;
  value: Record<string, unknown>;
  includeOptionalDefaults: boolean;
  raw: boolean;
  onRawChange: (raw: boolean) => void;
  onChange: (next: Record<string, unknown>) => void;
  onInvalidChange: (invalid: boolean) => void;
}) {
  // The fields and the Raw JSON text keep their own drafts (a half-typed
  // number, a JSON box mid-edit), so they live here and the saved arguments
  // follow them. The draft remembers which arguments it is FOR: arguments
  // replaced from elsewhere (a reset, another row's choice) re-derive it, as
  // `RawArgsJsonEditor` does with its text.
  const valueKey = JSON.stringify(value);
  const draftFor = (defaults = NO_DEFAULTS) => ({
    fields: fieldsFor(inputSchema, value, defaults),
    text: jsonOf(value),
    forValue: valueKey,
  });
  const [saved, setDraft] = useState(() =>
    draftFor(
      Object.keys(value).length === 0
        ? { required: true, optional: includeOptionalDefaults }
        : NO_DEFAULTS,
    ),
  );
  const draft = saved.forValue === valueKey ? saved : draftFor();
  if (draft !== saved) setDraft(draft);
  const { fields, text } = draft;
  const reportInvalid = useEffectEvent(onInvalidChange);
  const errorId = useId();
  const invalidField = fields.find(unparsable);
  const parsedText = parseJsonObject(text, label);
  const notStrings = (args: Record<string, unknown> = {}) =>
    stringsOnly &&
    Object.values(args).some((entry) => typeof entry !== "string");
  const textNotStrings = parsedText.ok && notStrings(parsedText.value);
  const invalid = raw
    ? !parsedText.ok || textNotStrings
    : invalidField !== undefined;
  useEffect(() => {
    reportInvalid(invalid);
  }, [invalid]);
  useEffect(() => () => reportInvalid(false), []);

  // An empty box is not an answer: a required one left empty stays out, so
  // the check keeps saying it needs input instead of sending "". A box that
  // does not parse stays out too, rather than going out as raw text. An ""
  // given on purpose (picked from a list, or saved as Raw JSON) stays until
  // its own field changes.
  const argsFrom = (next: FormField[]) => ({
    ...Object.fromEntries(
      next
        .filter(
          (field) =>
            pickedEmpty(field) ||
            (field.isSet && field.value === "" && value[field.name] === ""),
        )
        .map((field) => [field.name, ""]),
    ),
    ...buildParametersFromFields(
      next.filter((field) => field.value !== "" && !unparsable(field)),
    ),
  });
  const update = (next: FormField[]) => {
    const args = argsFrom(next);
    setDraft({
      fields: next,
      text: jsonOf(args),
      forValue: JSON.stringify(args),
    });
    onChange(args);
  };
  const updateText = (next: string) => {
    const parsed = parseJsonObject(next, label);
    if (!parsed.ok || notStrings(parsed.value)) {
      setDraft({ ...draft, text: next });
      return;
    }
    const args = parsed.value ?? {};
    setDraft({
      fields: fieldsFor(inputSchema, args, NO_DEFAULTS),
      text: next,
      forValue: JSON.stringify(args),
    });
    onChange(args);
  };
  // A tool picked with nothing saved shows its schema defaults as set, so
  // they are sent too: what the form shows is what Run sends. Once, for the
  // arguments the field was opened with.
  const opened = useRef({ value, fields, argsFrom, update });
  useEffect(() => {
    const { value, fields, argsFrom, update } = opened.current;
    if (Object.keys(value).length > 0) return;
    if (Object.keys(argsFrom(fields)).length > 0) update(fields);
  }, []);

  return (
    <ArgumentsBlock
      label={label}
      raw={{
        on: raw,
        disabled: invalid,
        onToggle: () => {
          // The text may name arguments the fields were not made with.
          if (raw) setDraft(draftFor());
          onRawChange(!raw);
        },
      }}
    >
      {raw ? (
        <>
          <EventJsonEditor
            label={label}
            errorId={textNotStrings ? errorId : undefined}
            value={text}
            onChange={updateText}
          />
          {textNotStrings && (
            <p id={errorId} className="text-[11px] text-destructive">
              Prompt argument values must be strings.
            </p>
          )}
        </>
      ) : (
        <ArgumentFields
          fields={fields}
          invalidField={
            invalidField?.type === "array" || invalidField?.type === "object"
              ? invalidField.name
              : undefined
          }
          onChange={update}
        />
      )}
    </ArgumentsBlock>
  );
}
