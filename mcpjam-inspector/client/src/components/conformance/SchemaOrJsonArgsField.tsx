import { useState } from "react";
import { Button } from "@mcpjam/design-system/button";
import { ChevronRight, Code2 } from "lucide-react";
import { EventJsonEditor } from "@/components/events/SubscribeForm";
import { FieldInput } from "@/components/ui-playground/ParametersForm";
import {
  buildParametersFromFields,
  generateFormFieldsFromSchema,
  type FormField,
} from "@/lib/tool-form";
import { parseJsonObject } from "./events-conformance-draft";

function fieldsFromSchemaAndJson(
  schema: Record<string, unknown> | undefined,
  jsonText: string,
): { fields: FormField[]; extraArgs: Record<string, unknown> } {
  const base = generateFormFieldsFromSchema(schema);
  if (base.length === 0) return { fields: [], extraArgs: {} };
  const parsed = parseJsonObject(jsonText, "arguments");
  const parsedObj = parsed.ok && parsed.value ? parsed.value : {};
  const schemaNames = new Set(base.map((field) => field.name));
  const extraArgs: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsedObj)) {
    if (!schemaNames.has(key)) {
      extraArgs[key] = value;
    }
  }
  const fields = base.map((field) => {
    if (field.name in parsedObj) {
      const raw = parsedObj[field.name];
      return {
        ...field,
        value:
          field.type === "array" || field.type === "object"
            ? JSON.stringify(raw, null, 2)
            : raw,
        isSet: true,
      };
    }
    return {
      ...field,
      value: field.type === "boolean" ? false : "",
      isSet: false,
    };
  });
  return { fields, extraArgs };
}

function serializeFormFields(
  fields: FormField[],
  extraArgs: Record<string, unknown>,
): { json: string; invalidField?: string } {
  const validFields: FormField[] = [];
  for (const field of fields) {
    if (!field.isSet) continue;
    if (field.type === "array" || field.type === "object") {
      const text = typeof field.value === "string" ? field.value.trim() : "";
      if (!text) continue;
      try {
        JSON.parse(text);
      } catch {
        return { json: text, invalidField: field.name };
      }
    }
    validFields.push(field);
  }
  const built = {
    ...extraArgs,
    ...buildParametersFromFields(validFields),
  };
  return {
    json: Object.keys(built).length > 0 ? JSON.stringify(built, null, 2) : "",
  };
}

/** Keywords that say nothing about the arguments. */
const PLAIN_KEYWORDS = ["$schema", "type", "title", "description"];

/**
 * A schema that names no arguments. One that says more, such as `anyOf` or
 * open `additionalProperties`, may still take some.
 */
function takesNoArguments(schema: Record<string, unknown>): boolean {
  return Object.entries(schema).every(([keyword, value]) => {
    if (keyword === "additionalProperties") return value === false;
    if (keyword === "properties" || keyword === "required") {
      return Object.keys(value ?? {}).length === 0;
    }
    return PLAIN_KEYWORDS.includes(keyword);
  });
}

export function SchemaOrJsonArgsField({
  label,
  schema,
  valueJson,
  onChangeJson,
}: {
  label: string;
  schema?: Record<string, unknown>;
  valueJson: string;
  onChangeJson: (nextJson: string) => void;
}) {
  const [syncKey, setSyncKey] = useState<{
    schema: Record<string, unknown> | undefined;
    valueJson: string;
  }>({ schema, valueJson });
  const [formState, setFormState] = useState(() =>
    fieldsFromSchemaAndJson(schema, valueJson),
  );
  const [invalidField, setInvalidField] = useState<string | null>(null);
  const [rawMode, setRawMode] = useState(false);

  if (syncKey.schema !== schema || syncKey.valueJson !== valueJson) {
    setSyncKey({ schema, valueJson });
    setFormState(fieldsFromSchemaAndJson(schema, valueJson));
    setInvalidField(null);
  }

  const { fields, extraArgs } = formState;
  const hasSchemaForm = fields.length > 0;
  const showRaw = !hasSchemaForm || rawMode;
  // Nothing to fill in, so nothing to show, as in the other checks.
  if (schema && !valueJson.trim() && takesNoArguments(schema)) return null;

  const updateFields = (nextFields: FormField[]) => {
    setFormState({ fields: nextFields, extraArgs });
    const serialized = serializeFormFields(nextFields, extraArgs);
    // Keep invalid drafts in the run validator too, never the last valid arguments.
    setInvalidField(serialized.invalidField ?? null);
    setSyncKey({ schema, valueJson: serialized.json });
    onChangeJson(serialized.json);
  };

  return (
    <div className="space-y-2 border-l-2 border-border pl-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-card-foreground">
          {label}
        </span>
        {hasSchemaForm && (
          <Button
            type="button"
            disabled={
              !!invalidField ||
              (showRaw && !parseJsonObject(valueJson, label).ok)
            }
            variant="ghost"
            size="sm"
            className="h-5 gap-1 px-1.5 text-[11px] text-muted-foreground"
            onClick={() => {
              if (showRaw) {
                setFormState(fieldsFromSchemaAndJson(schema, valueJson));
                setInvalidField(null);
              }
              setRawMode((prev) => !prev);
            }}
          >
            <Code2 className="size-3" />
            {showRaw ? "Form" : "Raw JSON"}
          </Button>
        )}
      </div>
      {showRaw ? (
        <EventJsonEditor
          label={label}
          value={valueJson}
          onChange={(next) => {
            setSyncKey({ schema, valueJson: next });
            onChangeJson(next);
          }}
        />
      ) : (
        <div className="space-y-1">
          <ArgumentFields
            fields={fields}
            onChange={(name, value) =>
              updateFields(
                fields.map((f) =>
                  f.name === name
                    ? { ...f, value, isSet: f.required || value !== "" }
                    : f,
                ),
              )
            }
          />
          {invalidField && (
            <p className="text-[11px] text-destructive">
              Field "{invalidField}" must be valid JSON before it is applied.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function ArgumentFields({
  fields,
  onChange,
}: {
  fields: FormField[];
  onChange: (name: string, value: unknown) => void;
}) {
  const optional = fields.filter((field) => !field.required);
  const populated = optional.filter((field) => field.isSet).length;
  const [open, setOpen] = useState(populated > 0);

  function renderField(field: FormField) {
    return (
      <label key={field.name} className="block min-w-0 space-y-1 text-xs">
        <span className="block break-words">
          <code>{field.name}</code>
          {!field.required && (
            <span className="ml-2 text-muted-foreground">(optional)</span>
          )}
        </span>
        {!field.required &&
        (field.type === "boolean" || field.type === "enum") ? (
          <select
            className="h-8 w-full rounded-md border border-input bg-background px-2"
            value={field.isSet ? String(field.value) : ""}
            onChange={(e) => {
              const value = e.target.value;
              onChange(
                field.name,
                field.type === "boolean" && value ? value === "true" : value,
              );
            }}
          >
            <option value="">Not set</option>
            {(field.type === "boolean" ? ["true", "false"] : field.enum)?.map(
              (value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ),
            )}
          </select>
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
            {optional.length === 1 ? "field" : "fields"} ({optional.length})
            {!open && populated > 0 && <span>· {populated} set</span>}
          </summary>
          <div className="mt-2 grid gap-3 @sm:grid-cols-2">
            {optional.map(renderField)}
          </div>
        </details>
      )}
    </div>
  );
}
