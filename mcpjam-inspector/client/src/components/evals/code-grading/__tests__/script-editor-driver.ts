import { act, screen } from "@testing-library/react";
import { EditorView } from "@codemirror/view";

/** The open script editor with this title, once its code has loaded. */
export function findScriptEditor(title: string): Promise<HTMLElement> {
  return screen.findByRole("textbox", { name: title });
}

/** Replaces the script as typing would; jsdom can't lay out CodeMirror's keys. */
export async function writeScript(title: string, text: string) {
  const view = EditorView.findFromDOM(await findScriptEditor(title));
  if (!view) throw new Error(`No editor for ${title}`);
  act(() =>
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
    }),
  );
}

export async function readScript(title: string): Promise<string | undefined> {
  return EditorView.findFromDOM(
    await findScriptEditor(title),
  )?.state.doc.toString();
}
