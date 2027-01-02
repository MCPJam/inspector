import { JsonEditor } from "@/components/ui/json-editor";

interface SchemaViewerProps {
  schema: object;
}

export function SchemaViewer({ schema }: SchemaViewerProps) {
  return (
    <div className="w-0 min-w-full overflow-x-auto rounded-md bg-muted/30">
      <JsonEditor viewOnly value={schema} height="auto" showLineNumbers={false} />
    </div>
  );
}
