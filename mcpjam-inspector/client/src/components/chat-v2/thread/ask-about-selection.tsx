import { useState, useSyncExternalStore, type RefObject } from "react";
import { createPortal } from "react-dom";
import { MessageCircleQuestion } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import "./parts/chat-motion.css";

/** Marks an assistant reply's content, the only text the button offers on. */
export const ASSISTANT_REPLY_ATTRIBUTE = "data-assistant-reply";

const GAP_PX = 8;
const BUTTON_HEIGHT_PX = 32;
const EDGE_PX = 72;

interface Picked {
  text: string;
  left: number;
  top: number;
}

/** The passage as a markdown quote, above whatever was already typed. */
export function quoteIntoDraft(passage: string, draft: string): string {
  const quote = passage
    .trim()
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
  return `${quote}\n\n${draft}`;
}

function replyOf(node: Node | null): Element | null {
  const element = node instanceof Element ? node : node?.parentElement;
  return element?.closest(`[${ASSISTANT_REPLY_ATTRIBUTE}]`) ?? null;
}

/** The selection, when all of it sits in one reply inside `root`. */
function readSelection(root: HTMLElement | null): Picked | null {
  const selection = root?.ownerDocument.getSelection();
  if (!root || !selection || selection.isCollapsed || !selection.rangeCount) {
    return null;
  }
  const text = selection.toString().trim();
  const reply = replyOf(selection.anchorNode);
  if (!text || !reply || !root.contains(reply)) return null;
  if (replyOf(selection.focusNode) !== reply) return null;
  const box = selection.getRangeAt(0).getBoundingClientRect();
  const below = box.bottom + GAP_PX;
  const fitsBelow = below + BUTTON_HEIGHT_PX < window.innerHeight;
  return {
    text,
    left: Math.min(
      Math.max(box.left + box.width / 2, EDGE_PX),
      window.innerWidth - EDGE_PX,
    ),
    top: fitsBelow
      ? below
      : Math.max(GAP_PX, box.top - GAP_PX - BUTTON_HEIGHT_PX),
  };
}

/** The settled selection under `rootRef`, as a store React can subscribe to. */
function createSelectionStore(rootRef: RefObject<HTMLElement | null>) {
  let picked: Picked | null = null;
  return {
    getSnapshot: () => picked,
    subscribe(onChange: () => void) {
      const set = (next: Picked | null) => {
        if (next === picked) return;
        picked = next;
        onChange();
      };
      // Offered once the selection settles, not while it is being dragged.
      const settle = () => set(readSelection(rootRef.current));
      const hide = () => set(null);
      const hideWhenCleared = () => {
        if (document.getSelection()?.isCollapsed !== false) hide();
      };
      const onKeyUp = (event: KeyboardEvent) =>
        event.key === "Escape" ? hide() : settle();
      document.addEventListener("pointerup", settle);
      document.addEventListener("keyup", onKeyUp);
      document.addEventListener("selectionchange", hideWhenCleared);
      // Capture: the transcript scrolls in its own container.
      document.addEventListener("scroll", hide, true);
      window.addEventListener("resize", hide);
      return () => {
        document.removeEventListener("pointerup", settle);
        document.removeEventListener("keyup", onKeyUp);
        document.removeEventListener("selectionchange", hideWhenCleared);
        document.removeEventListener("scroll", hide, true);
        window.removeEventListener("resize", hide);
      };
    },
  };
}

/**
 * Offers "Ask about this" on text highlighted in an assistant reply. The
 * caller puts the passage in its message box; nothing is sent.
 */
export function AskAboutSelection({
  rootRef,
  onAsk,
}: {
  rootRef: RefObject<HTMLElement | null>;
  onAsk: (passage: string) => void;
}) {
  const [store] = useState(() => createSelectionStore(rootRef));
  const picked = useSyncExternalStore(store.subscribe, store.getSnapshot);

  if (!picked) return null;
  return createPortal(
    <div
      className="fixed z-50 -translate-x-1/2"
      style={{ left: picked.left, top: picked.top }}
    >
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="chat-text-swap h-8 bg-popover text-popover-foreground"
        // Keep the highlight, and with it this button, through the press.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          // Clearing the highlight also hides this button, and comes first so
          // it can't take the caret from a message box `onAsk` focuses.
          document.getSelection()?.removeAllRanges();
          onAsk(picked.text);
        }}
      >
        <MessageCircleQuestion aria-hidden />
        Ask about this
      </Button>
    </div>,
    document.body,
  );
}
