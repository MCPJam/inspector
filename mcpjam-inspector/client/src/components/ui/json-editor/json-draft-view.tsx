import { useMemo } from "react";
import { FullPayloadPane } from "@/components/shared/full-payload-pane";
import { JsonEditorEdit } from "./json-editor-edit";

export default function JsonDraftView({ content }: { content: string }) {
  const draft = useMemo(() => {
    try {
      const value: unknown = JSON.parse(content);
      return { value, source: JSON.stringify(value, null, 2) };
    } catch {
      return null;
    }
  }, [content]);

  if (!draft) {
    return (
      <div className="flex h-full flex-col gap-2 p-3">
        <p role="status" className="text-xs text-muted-foreground">
          Showing raw text until the JSON is valid.
        </p>
        <JsonEditorEdit content={content} readOnly height="100%" />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-3 p-3">
      <FullPayloadPane tree hasPayload {...draft} copyText={content} />
    </div>
  );
}
