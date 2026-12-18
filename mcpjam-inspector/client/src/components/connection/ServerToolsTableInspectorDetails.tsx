import type { Tool } from "@modelcontextprotocol/client";
import { ScrollableJsonView } from "@/components/ui/json-editor";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@mcpjam/design-system/table";
import type { ListToolsResultWithMetadata } from "@/lib/apis/mcp-tools-api";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function metadataForTool(
  tool: Tool,
  toolsData: ListToolsResultWithMetadata | null,
): Record<string, unknown> | undefined {
  const value = tool._meta ?? toolsData?.toolsMetadata?.[tool.name];
  return isRecord(value) ? value : undefined;
}

export function hasEntries(value: unknown): boolean {
  return isRecord(value) && Object.keys(value).length > 0;
}

export function formatJsonValue(value: unknown): string {
  const formatted = JSON.stringify(value, null, 2);
  return formatted ?? String(value);
}

function schemaType(value: unknown): string {
  const schema = isRecord(value) ? value : undefined;
  const type = schema?.type;
  if (typeof type === "string") return type;
  if (Array.isArray(type)) {
    const types = type.filter(
      (item): item is string => typeof item === "string",
    );
    if (types.length > 0) return types.join(" | ");
  }
  return "Not declared";
}

const SCHEMA_COPY = {
  input: {
    title: "Input schema",
    empty: "No input schema was provided.",
    raw: "Raw input schema",
    testId: "raw-input-schema",
  },
  output: {
    title: "Output schema",
    empty: "No output schema was provided.",
    raw: "Raw output schema",
    testId: "raw-output-schema",
  },
} as const;

function SchemaJson({ schema, testId }: { schema: unknown; testId: string }) {
  return (
    <div data-testid={testId} className="max-w-full">
      <ScrollableJsonView
        value={schema}
        collapsible
        defaultExpandDepth={3}
        showLineNumbers={false}
        containerClassName="max-h-96 rounded-md bg-muted/40"
      />
    </div>
  );
}

export function SchemaSummary({
  schema,
  kind = "input",
}: {
  schema: unknown;
  /** Output schema is raw JSON. Its root is not always an object, so it has no parameter table. */
  kind?: keyof typeof SCHEMA_COPY;
}) {
  const copy = SCHEMA_COPY[kind];
  if (!isRecord(schema)) {
    return (
      <div className="space-y-3">
        <h3 className="text-sm font-medium">{copy.title}</h3>
        <p className="text-sm text-muted-foreground">{copy.empty}</p>
      </div>
    );
  }

  if (kind === "output") {
    return (
      <div className="space-y-3">
        <h3 className="text-sm font-medium">{copy.title}</h3>
        <SchemaJson schema={schema} testId={copy.testId} />
      </div>
    );
  }

  const properties = isRecord(schema.properties) ? schema.properties : {};
  const required = new Set(
    Array.isArray(schema.required)
      ? schema.required.filter(
          (name): name is string => typeof name === "string",
        )
      : [],
  );
  const propertyNames = Object.keys(properties);
  const names = [
    ...propertyNames,
    ...Array.from(required).filter((name) => !propertyNames.includes(name)),
  ];

  return (
    <div className="space-y-3">
      <h3 className="text-sm font-medium">{copy.title}</h3>

      {names.length > 0 ? (
        <Table className="table-fixed text-xs">
          <TableHeader>
            <TableRow>
              <TableHead className="w-[42%] px-2 py-1.5 text-xs whitespace-normal">
                Parameter
              </TableHead>
              <TableHead className="w-[28%] px-2 py-1.5 text-xs whitespace-normal">
                Type
              </TableHead>
              <TableHead className="w-[30%] px-2 py-1.5 text-xs whitespace-normal">
                Top-level required
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {names.map((name) => {
              const property = isRecord(properties[name])
                ? properties[name]
                : undefined;
              const description =
                typeof property?.description === "string"
                  ? property.description
                  : undefined;

              return (
                <TableRow key={name}>
                  <TableCell className="px-2 py-2 whitespace-normal break-all align-top">
                    <div className="font-mono">{name}</div>
                    {description !== undefined && (
                      <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">
                        {description}
                      </p>
                    )}
                  </TableCell>
                  <TableCell className="px-2 py-2 whitespace-normal break-words align-top font-mono">
                    {schemaType(property)}
                  </TableCell>
                  <TableCell className="px-2 py-2 whitespace-normal align-top">
                    {required.has(name) ? "Yes" : "No"}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      ) : (
        <p className="text-sm text-muted-foreground">
          No top-level properties are declared.
        </p>
      )}

      <p className="text-xs text-muted-foreground">
        Top-level required status uses the root schema&apos;s required list. See
        the raw schema for composed or conditional rules.
      </p>

      <details className="border-t border-border/60 pt-3">
        <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
          {copy.raw}
        </summary>
        <div className="mt-2">
          <SchemaJson schema={schema} testId={copy.testId} />
        </div>
      </details>
    </div>
  );
}

function StructuredJsonValue({
  value,
  testId,
}: {
  value: unknown;
  testId: string;
}) {
  return (
    <div data-testid={testId} className="min-w-0">
      <ScrollableJsonView
        value={value}
        collapsible
        defaultExpandDepth={2}
        showLineNumbers={false}
        containerClassName="rounded-md bg-muted/40"
      />
    </div>
  );
}

export function JsonEntries({
  value,
  emptyMessage,
  testIdPrefix,
}: {
  value: unknown;
  emptyMessage: string;
  testIdPrefix: string;
}) {
  if (!isRecord(value)) {
    return value === undefined ? (
      <p className="text-sm text-muted-foreground">{emptyMessage}</p>
    ) : (
      <StructuredJsonValue value={value} testId={`${testIdPrefix}-value`} />
    );
  }

  const entries = Object.entries(value);
  if (entries.length === 0) {
    return <p className="text-sm text-muted-foreground">{emptyMessage}</p>;
  }

  return (
    <dl className="space-y-3">
      {entries.map(([key, entryValue]) => (
        <div
          key={key}
          className="grid min-w-0 grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-2 border-b border-border/50 pb-3"
        >
          <dt className="break-all text-xs font-medium text-muted-foreground">
            {key}
          </dt>
          <dd className="min-w-0">
            <StructuredJsonValue
              value={entryValue}
              testId={`${testIdPrefix}-value-${key}`}
            />
          </dd>
        </div>
      ))}
    </dl>
  );
}
