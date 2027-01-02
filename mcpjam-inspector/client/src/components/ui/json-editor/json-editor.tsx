import { useState, useCallback, useEffect, useRef, useMemo } from "react";
import { Button } from "@mcpjam/design-system/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import { AlertTriangle, Maximize2, Minimize2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { copyToClipboard } from "@/lib/clipboard";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { expandJsonStringsInValue, useJsonEditor } from "./use-json-editor";
import { JsonFullscreenButton } from "./json-fullscreen-button";
import { JsonEditorView } from "./json-editor-view";
import { JsonEditorEdit } from "./json-editor-edit";
import { CodeMirrorJsonEditor } from "./codemirror-json-editor";
import { JsonEditorToolbar } from "./json-editor-toolbar";
import { JsonEditorStatusBar } from "./json-editor-status-bar";
import type { JsonEditorProps, JsonEditorMode } from "./types";
import JsonDraftView from "./json-draft-view";

function stringifyValue(value: unknown): string {
  if (value === undefined) {
    return "null";
  }

  try {
    return JSON.stringify(value, null, 2) ?? "null";
  } catch {
    return "null";
  }
}

function JsonEditorErrorFallback() {
  return (
    <div className="flex items-center justify-center p-4 text-sm text-muted-foreground">
      <AlertTriangle className="h-4 w-4 mr-2 text-destructive" />
      Failed to render JSON content
    </div>
  );
}

/**
 * View-only JSON with a plain `value` renders the tree without the edit
 * buffer. The buffer keeps a serialized copy of `value` in state and updates
 * it whenever `value` changes. A trace fed a new value on every streamed token
 * (the Raw view, the timeline's detail pane) did that after every token's
 * commit, and a fast stream can stack those into React's "Maximum update
 * depth exceeded". View-only raw content still goes through the editor, which
 * parses it. Turning `viewOnly` off mounts the editor from the current value.
 */
export function JsonEditor(props: JsonEditorProps) {
  if (props.viewOnly && props.rawContent === undefined) {
    return <ViewOnlyJson {...props} />;
  }
  return <EditableJsonEditor {...props} />;
}

function ViewOnlyJson({
  allowMaximize = true,
  value,
  expandJsonStrings = false,
  className,
  height,
  maxHeight,
  collapsible = false,
  defaultExpandDepth,
  collapsedPaths,
  onCollapseChange,
  showLineNumbers = true,
  searchMatches,
  collapseStringsAfterLength,
  wrapLongLinesInView = true,
}: JsonEditorProps) {
  const viewValue = useMemo(
    () => (expandJsonStrings ? expandJsonStringsInValue(value) : value),
    [expandJsonStrings, value],
  );

  return (
    <ErrorBoundary fallback={<JsonEditorErrorFallback />}>
      <JsonEditorView
        allowMaximize={allowMaximize}
        value={viewValue}
        className={className}
        height={height ?? "100%"}
        maxHeight={maxHeight}
        collapsible={collapsible}
        defaultExpandDepth={defaultExpandDepth}
        collapsedPaths={collapsedPaths}
        onCollapseChange={onCollapseChange}
        showLineNumbers={showLineNumbers}
        searchMatches={searchMatches}
        collapseStringsAfterLength={collapseStringsAfterLength}
        wrapLongLinesInView={wrapLongLinesInView}
      />
    </ErrorBoundary>
  );
}

function EditableJsonEditor({
  value,
  onChange,
  rawContent,
  ariaLabel,
  errorId,
  onRawChange,
  mode: controlledMode,
  onModeChange,
  readOnly = false,
  showModeToggle = true,
  showToolbar = true,
  allowMaximize = true,
  height,
  maxHeight,
  className,
  onValidationError,
  collapsible = false,
  defaultExpandDepth,
  collapsedPaths,
  onCollapseChange,
  collapseStringsAfterLength,
  viewOnly = false,
  expandJsonStrings = false,
  autoFormatOnEdit = true,
  wrapLongLinesInEdit = false,
  editSurface = "codemirror",
  wrapLongLinesInView = true,
  showLineNumbers = true,
  searchMatches,
  toolbarLeftContent,
  toolbarRightContent,
  error,
  showValidationErrorInStatusBar = true,
}: JsonEditorProps) {
  // Determine if we're in raw mode (string content) vs parsed mode
  const isRawMode = rawContent !== undefined;

  // Mode state (controlled or uncontrolled)
  // Always call hooks to preserve hook order even in viewOnly mode
  const [fullscreenMode, setFullscreenMode] = useState<JsonEditorMode | null>(
    null,
  );
  const expandButton = useRef<HTMLButtonElement>(null);
  const [internalMode, setInternalMode] = useState<JsonEditorMode>("view");
  const mode = readOnly ? "view" : (controlledMode ?? internalMode);

  // Editor hook for edit mode
  const editor = useJsonEditor({
    initialValue: isRawMode ? undefined : value,
    initialContent: isRawMode ? rawContent : undefined,
    onChange,
    onRawChange: isRawMode ? onRawChange : undefined,
    onValidationError,
    expandJsonStrings,
  });

  const sourceContent = isRawMode ? (rawContent ?? "") : editor.sourceContent;
  const hasUnsavedChanges = editor.content !== sourceContent;
  const previousModeRef = useRef<JsonEditorMode>(mode);
  const hasMountedRef = useRef(false);
  const showDraft =
    mode === "view" && !readOnly && hasUnsavedChanges;
  const viewValue = useMemo(() => {
    if (isRawMode || showDraft) {
      return editor.getParsedValue();
    }

    return expandJsonStrings ? expandJsonStringsInValue(value) : value;
  }, [editor.content, expandJsonStrings, isRawMode, showDraft, value]);

  useEffect(() => {
    const previousMode = previousModeRef.current;
    const isFirstRun = !hasMountedRef.current;

    hasMountedRef.current = true;
    previousModeRef.current = mode;

    if (viewOnly || readOnly || !autoFormatOnEdit) {
      return;
    }

    const enteredEditMode =
      mode === "edit" && (isFirstRun || previousMode !== "edit");
    if (!enteredEditMode || !editor.isValid) {
      return;
    }

    editor.format();
  }, [
    mode,
    editor.format,
    editor.isValid,
    autoFormatOnEdit,
    readOnly,
    viewOnly,
  ]);

  const handleModeChange = useCallback(
    (newMode: JsonEditorMode) => {
      if (readOnly) {
        return;
      }

      // Warn before switching from edit to view if there are unsaved changes
      if (mode === "edit" && newMode === "view" && hasUnsavedChanges) {
        if (!editor.isValid) {
          const confirmed = window.confirm(
            "The JSON is invalid. Switching to view mode will lose your changes. Continue?",
          );
          if (!confirmed) return;
          editor.reset();
        }
      }

      setInternalMode(newMode);
      onModeChange?.(newMode);
    },
    [mode, hasUnsavedChanges, editor, onModeChange, readOnly],
  );

  const handleCopy = useCallback(async () => {
    let textToCopy: string;
    if (fullscreenMode !== null || mode === "edit" || showDraft) {
      textToCopy = editor.content;
    } else if (isRawMode) {
      textToCopy = rawContent ?? "";
    } else {
      textToCopy = stringifyValue(value);
    }

    return copyToClipboard(textToCopy);
  }, [
    fullscreenMode,
    mode,
    showDraft,
    editor.content,
    value,
    isRawMode,
    rawContent,
  ]);

  const handleEscape = useCallback(() => {
    if (hasUnsavedChanges) {
      const confirmed = window.confirm(
        "You have unsaved changes. Discard them?",
      );
      if (!confirmed) return;
    }
    editor.reset();
    setInternalMode("view");
    onModeChange?.("view");
  }, [hasUnsavedChanges, editor, onModeChange]);

  if (viewOnly) {
    return (
      <ViewOnlyJson
        value={viewValue}
        allowMaximize={allowMaximize}
        className={className}
        height={height}
        maxHeight={maxHeight}
        collapsible={collapsible}
        defaultExpandDepth={defaultExpandDepth}
        collapsedPaths={collapsedPaths}
        onCollapseChange={onCollapseChange}
        showLineNumbers={showLineNumbers}
        searchMatches={searchMatches}
        collapseStringsAfterLength={collapseStringsAfterLength}
        wrapLongLinesInView={wrapLongLinesInView}
      />
    );
  }

  // The dialog owns its mode so a controlled inline editor can stay in Edit
  // while previewing the draft, without reformatting or resetting it.
  const editable =
    !readOnly &&
    (mode === "edit" ||
      !!onChange ||
      !!onRawChange ||
      (showToolbar && showModeToggle && !controlledMode));
  const fullscreen = fullscreenMode !== null && editable && allowMaximize;
  const activeMode = fullscreen ? fullscreenMode : mode;
  const editorHeight = fullscreen ? "100%" : (height ?? "100%");
  const editorMaxHeight = fullscreen ? undefined : maxHeight;
  const action =
    allowMaximize &&
    (!editable ? (
      <JsonFullscreenButton value={viewValue} />
    ) : (
      <Button
        ref={expandButton}
        type="button"
        variant="ghost"
        size="sm"
        aria-label={fullscreen ? "Exit fullscreen" : "Expand JSON editor"}
        title={fullscreen ? "Exit fullscreen" : "Expand to fullscreen"}
        aria-haspopup={fullscreen ? undefined : "dialog"}
        className={cn(
          "size-7 shrink-0 p-0 text-muted-foreground hover:text-foreground",
          !showToolbar &&
            !fullscreen &&
            "absolute right-1 top-1 z-30 bg-background/90 shadow-xs",
        )}
        onClick={(event) => {
          event.stopPropagation();
          setFullscreenMode(fullscreen ? null : mode);
        }}
      >
        {fullscreen ? (
          <Minimize2 className="size-3.5" />
        ) : (
          <Maximize2 className="size-3.5" />
        )}
      </Button>
    ));

  const panel = (
    <div
      className={cn(
        "relative flex flex-col rounded-lg bg-background overflow-hidden",
        !fullscreen && className,
      )}
      style={{ height: editorHeight, maxHeight: editorMaxHeight }}
    >
      {/* Toolbar */}
      {(showToolbar || fullscreen) && (
        <JsonEditorToolbar
          mode={activeMode}
          onModeChange={fullscreen ? setFullscreenMode : handleModeChange}
          showModeToggle={fullscreen || (showModeToggle && !readOnly)}
          readOnly={readOnly}
          onFormat={editor.format}
          onCopy={
            fullscreen && activeMode === "view" && editor.isValid
              ? undefined
              : handleCopy
          }
          onUndo={editor.undo}
          onRedo={editor.redo}
          canUndo={editor.canUndo}
          canRedo={editor.canRedo}
          fullscreenAction={action}
          isValid={editor.isValid}
          leftContent={toolbarLeftContent}
          rightContent={toolbarRightContent}
          error={error}
        />
      )}

      {!showToolbar && !fullscreen && editable && action}
      {/* Content area */}
      <div className="flex-1 min-h-0 h-full">
        {activeMode === "view" && (fullscreen || (editable && !editor.isValid)) ? (
          <JsonDraftView content={editor.content} />
        ) : activeMode === "view" ? (
          <JsonEditorView
            allowMaximize={allowMaximize && !showToolbar && !editable}
            value={viewValue}
            height={editorHeight}
            collapsible={collapsible}
            defaultExpandDepth={defaultExpandDepth}
            collapsedPaths={collapsedPaths}
            onCollapseChange={onCollapseChange}
            showLineNumbers={showLineNumbers}
            searchMatches={searchMatches}
            collapseStringsAfterLength={collapseStringsAfterLength}
            wrapLongLinesInView={wrapLongLinesInView}
          />
        ) : editSurface === "codemirror" ? (
          <CodeMirrorJsonEditor
            ariaLabel={ariaLabel}
            errorId={errorId}
            content={editor.content}
            onChange={editor.setContent}
            onCursorChange={editor.setCursorPosition}
            onUndo={editor.undo}
            onRedo={editor.redo}
            onEscape={fullscreen ? undefined : handleEscape}
            isValid={editor.isValid}
            // Only the space the toolbar and status bar leave, not the whole box.
            height="100%"
            maxHeight={editorMaxHeight}
            showLineNumbers={showLineNumbers}
            wrapLongLines={wrapLongLinesInEdit}
          />
        ) : (
          <JsonEditorEdit
            content={editor.content}
            onChange={editor.setContent}
            onCursorChange={editor.setCursorPosition}
            onUndo={editor.undo}
            onRedo={editor.redo}
            onEscape={fullscreen ? undefined : handleEscape}
            isValid={editor.isValid}
            height={editorHeight}
            maxHeight={editorMaxHeight}
            showLineNumbers={showLineNumbers}
            wrapLongLinesInEdit={wrapLongLinesInEdit}
            wrapLongLinesInView={wrapLongLinesInView}
          />
        )}
      </div>

      {/* Status bar (only in edit mode) */}
      {activeMode === "edit" && (
        <JsonEditorStatusBar
          cursorPosition={editor.cursorPosition}
          characterCount={editor.content.length}
          validationError={
            showValidationErrorInStatusBar ? editor.validationError : null
          }
        />
      )}
    </div>
  );

  return (
    <ErrorBoundary fallback={<JsonEditorErrorFallback />}>
      {fullscreen ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setFullscreenMode(null);
          }}
        >
          <DialogContent
            aria-describedby={undefined}
            showCloseButton={false}
            className="flex h-[90dvh] w-[90vw] max-w-none flex-col overflow-hidden p-0"
            onOpenAutoFocus={(event) => {
              const field =
                event.currentTarget instanceof HTMLElement
                  ? event.currentTarget.querySelector<HTMLElement>(
                      '[contenteditable="true"], textarea',
                    )
                  : null;
              if (field) {
                event.preventDefault();
                field.focus();
              }
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              expandButton.current?.focus({ preventScroll: true });
            }}
          >
            <DialogTitle className="sr-only">Edit JSON</DialogTitle>
            {panel}
          </DialogContent>
        </Dialog>
      ) : (
        panel
      )}
    </ErrorBoundary>
  );
}
