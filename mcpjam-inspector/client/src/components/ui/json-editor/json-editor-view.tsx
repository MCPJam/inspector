import { cn } from "@/lib/utils";
import { useMemo } from "react";
import { JsonEditorEdit } from "./json-editor-edit";
import { JsonFullscreenButton } from "./json-fullscreen-button";
import { JsonTreeView } from "./json-tree-view";
import type { JsonSearchMatch } from "./types";

interface JsonEditorViewProps {
  value: unknown;
  allowMaximize?: boolean;
  className?: string;
  height?: string | number;
  maxHeight?: string | number;
  showLineNumbers?: boolean;
  searchMatches?: ReadonlyArray<JsonSearchMatch>;
  collapseStringsAfterLength?: number;
  wrapLongLinesInView?: boolean;
  collapsible?: boolean;
  defaultExpandDepth?: number;
  collapsedPaths?: Set<string>;
  onCollapseChange?: (paths: Set<string>) => void;
}

export function JsonEditorView({
  value,
  allowMaximize = true,
  className,
  height,
  maxHeight,
  showLineNumbers = true,
  searchMatches,
  collapseStringsAfterLength,
  wrapLongLinesInView = true,
  collapsible = false,
  defaultExpandDepth,
  collapsedPaths,
  onCollapseChange,
}: JsonEditorViewProps) {
  // Convert value to formatted JSON string (only needed for flat view)
  const content = useMemo(() => {
    if (value === null || value === undefined) {
      return "null";
    }
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }, [value]);

  const view = collapsible ? (
    <JsonTreeView
      value={value}
      className={cn(className, allowMaximize && "pr-9")}
      height={height ?? "100%"}
      maxHeight={maxHeight}
      defaultExpandDepth={defaultExpandDepth}
      collapsedPaths={collapsedPaths}
      onCollapseChange={onCollapseChange}
      collapseStringsAfterLength={collapseStringsAfterLength}
    />
  ) : (
    <JsonEditorEdit
      content={content}
      readOnly
      className={className}
      height={height ?? "100%"}
      maxHeight={maxHeight}
      showLineNumbers={showLineNumbers}
      searchMatches={searchMatches}
      collapseStringsAfterLength={collapseStringsAfterLength}
      wrapLongLinesInView={wrapLongLinesInView}
    />
  );

  if (!allowMaximize) return view;
  return (
    <div
      className="relative min-h-0 min-w-0 [&_pre]:pr-9"
      style={{ height: height ?? "100%", maxHeight }}
    >
      {view}
      <JsonFullscreenButton value={value} floating />
    </div>
  );
}
