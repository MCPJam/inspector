import { useCallback, useImperativeHandle, useRef, type Ref } from "react";
import {
  defaultKeymap,
  history,
  historyKeymap,
  isolateHistory,
} from "@codemirror/commands";
import {
  HighlightStyle,
  StreamLanguage,
  syntaxHighlighting,
} from "@codemirror/language";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { EditorState } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";

const theme = EditorView.theme({
  "&": {
    backgroundColor: "var(--code-bg)",
    color: "var(--code-text)",
    fontSize: "14px",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    maxHeight: "24rem",
    overflow: "auto",
    fontFamily: "var(--font-code)",
    fontVariantLigatures: "none",
    lineHeight: "22px",
  },
  ".cm-content": { padding: "12px 0", caretColor: "var(--code-text)" },
  ".cm-line": { padding: "0 16px 0 12px" },
  ".cm-gutters": {
    backgroundColor: "var(--code-bg)",
    color: "var(--code-comment)",
    border: "none",
  },
  ".cm-lineNumbers .cm-gutterElement": {
    minWidth: "2.75rem",
    padding: "0 4px 0 0",
  },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "transparent" },
  "&.cm-focused .cm-activeLine, &.cm-focused .cm-activeLineGutter": {
    backgroundColor: "color-mix(in oklch, var(--code-text) 5%, transparent)",
  },
  "&.cm-focused .cm-activeLineGutter": { color: "var(--code-text)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection":
    {
      backgroundColor: "color-mix(in oklch, var(--primary) 20%, transparent)",
    },
  "&.cm-focused .cm-cursor": { borderLeftColor: "var(--code-text)" },
  ".cm-placeholder": { color: "var(--code-comment)" },
});

/** Room to write in; a script that is only read takes the height it needs. */
const roomToWrite = EditorView.theme({
  ".cm-content, .cm-gutter": { minHeight: "10rem" },
});

const colors = HighlightStyle.define([
  { tag: tags.comment, color: "var(--code-comment)", fontStyle: "italic" },
  { tag: tags.meta, color: "var(--code-comment)" },
  { tag: tags.keyword, color: "var(--code-keyword)" },
  {
    tag: tags.standard(tags.variableName),
    color: "var(--code-keyword)",
  },
  {
    tag: [tags.definition(tags.variableName), tags.attributeName],
    color: "var(--code-property)",
  },
  { tag: tags.string, color: "var(--code-string)" },
  { tag: tags.number, color: "var(--code-number)" },
  { tag: tags.operator, color: "var(--code-operator)" },
]);

const bash = StreamLanguage.define(shell);

export type ScriptEditorHandle = {
  /** Swaps the whole script and moves focus to it. One undo step. */
  replace: (text: string) => void;
};

/**
 * Bash with line numbers and highlighting. Tab is left alone, so it moves on
 * to the next control as it does everywhere else in settings.
 *
 * The editor owns its text once it mounts: give it a new `key` to load text
 * that changed somewhere else.
 */
export default function ScriptEditor({
  initialText,
  onChange,
  readOnly = false,
  isInvalid,
  labelledBy,
  describedBy,
  ref,
}: {
  initialText: string;
  onChange: (text: string) => void;
  readOnly?: boolean;
  isInvalid: (text: string) => boolean;
  labelledBy: string;
  describedBy: string;
  ref?: Ref<ScriptEditorHandle>;
}) {
  const viewRef = useRef<EditorView | null>(null);
  const latestOnChange = useRef(onChange);
  latestOnChange.current = onChange;
  const mounted = useRef({
    initialText,
    readOnly,
    isInvalid,
    labelledBy,
    describedBy,
  });

  const host = useCallback((parent: HTMLDivElement) => {
    const start = mounted.current;
    const view = new EditorView({
      parent,
      doc: start.initialText,
      extensions: [
        theme,
        start.readOnly ? [] : roomToWrite,
        bash,
        syntaxHighlighting(colors),
        lineNumbers(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        drawSelection(),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        placeholder("# Write Bash here"),
        EditorView.lineWrapping,
        EditorState.readOnly.of(start.readOnly),
        EditorView.editable.of(!start.readOnly),
        EditorView.contentAttributes.of(({ state }) => ({
          "aria-labelledby": start.labelledBy,
          "aria-describedby": start.describedBy,
          ...(start.isInvalid(state.doc.toString())
            ? { "aria-invalid": "true" }
            : {}),
          // Still reachable, so a long script scrolls from the keyboard.
          ...(start.readOnly ? { "aria-readonly": "true", tabindex: "0" } : {}),
        })),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            latestOnChange.current(update.state.doc.toString());
          }
        }),
      ],
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useImperativeHandle(ref, () => ({
    replace: (text) => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        // Its own undo step, however soon it follows typing.
        annotations: isolateHistory.of("full"),
      });
      view.focus();
    },
  }));

  // Scripts can hold secrets, so session recordings leave them out.
  return <div ref={host} data-ph-no-capture className="ph-no-capture" />;
}
