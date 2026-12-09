/**
 * Ask grows into the docked panel: opening flies the header Ask button to the
 * panel's title row while the dock widens in from the right; closing flies it
 * back. Narrow overlays, the Describe dock and reduced motion skip the flight.
 */
import { useCallback, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import { MessageCircle } from "lucide-react";
import { useAgentPanelStore } from "@/stores/agent-panel/agent-panel-store";

const ASK_MORPH_MS = 460;
const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
/** Height of the panel's title row, which the button lands on. */
export const ASK_TITLE_HEIGHT = 48;

/** Where the docked card starts: in the header row, or level with the main panel. */
export type AskDockTop = "header" | "level";

export function readAskDockTop(): AskDockTop {
  if (typeof window === "undefined") return "level";
  const fromUrl = new URLSearchParams(window.location.search).get("askDock");
  if (fromUrl === "header" || fromUrl === "level") {
    window.sessionStorage.setItem("askDock", fromUrl);
    return fromUrl;
  }
  return window.sessionStorage.getItem("askDock") === "header"
    ? "header"
    : "level";
}

type Phase = "idle" | "opening" | "closing";

export const useAskMorph = create<{ enabled: boolean; phase: Phase }>(() => ({
  enabled: false,
  phase: "idle",
}));

const canFly = () =>
  typeof document.body.animate === "function" &&
  !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

// Runs inside the open/close `set`, so the trigger and the dock re-render
// already knowing a flight is under way.
let triggerEl: HTMLElement | null = null;
let opened: {
  rect: DOMRect;
  inset: number;
  gap: number;
  fill: string;
  edge: string;
} | null = null;

/** Ref for the header Ask button the flight starts from and returns to. */
export function registerAskTrigger(el: HTMLElement | null) {
  triggerEl = el;
}

// Runs inside the open/close `set`, before React re-renders, so the button is
// still in place to measure and the trigger and dock render knowing a flight
// is under way.
useAgentPanelStore.subscribe((state, previous) => {
  if (state.isOpen === previous.isOpen) return;
  if (!useAskMorph.getState().enabled || !canFly()) return;
  if (state.isOpen) {
    const rect = triggerEl?.getBoundingClientRect();
    if (!triggerEl || !rect?.width) return;
    const style = getComputedStyle(triggerEl);
    const row = triggerEl.parentElement;
    opened = {
      rect,
      inset: window.innerWidth - rect.right,
      gap: row ? parseFloat(getComputedStyle(row).columnGap) || 0 : 0,
      fill: style.backgroundColor,
      edge: style.borderColor,
    };
  }
  useAskMorph.setState({ phase: state.isOpen ? "opening" : "closing" });
});

type Box = { left: number; top: number; width: number; height: number };

const toFrame = (
  box: Box,
  radius: string,
  fill: string,
  edge: string,
  inset: number,
): Keyframe => ({
  left: `${box.left}px`,
  top: `${box.top}px`,
  width: `${box.width}px`,
  height: `${box.height}px`,
  borderRadius: radius,
  paddingLeft: `${inset}px`,
  backgroundColor: fill,
  borderColor: edge,
});

/**
 * Animates the dock's width and the flying button for the current phase.
 * `dockRef` is the aside, `cardRef` the card inside it.
 */
export function AskMorphLayer({
  enabled,
  dockRef,
  cardRef,
  width,
  gutter,
}: {
  enabled: boolean;
  dockRef: RefObject<HTMLElement | null>;
  cardRef: RefObject<HTMLElement | null>;
  width: number;
  gutter: number;
}) {
  const phase = useAskMorph((s) => s.phase);
  const labelRef = useRef<HTMLSpanElement>(null);
  const publish = useCallback(
    (marker: HTMLSpanElement | null) => {
      if (!marker) return;
      useAskMorph.setState({ enabled, phase: "idle" });
      return () => useAskMorph.setState({ enabled: false, phase: "idle" });
    },
    [enabled],
  );

  // The flight starts when the flying button mounts and is cancelled when it
  // unmounts or the direction flips mid-flight.
  const fly = useCallback(
    (ghost: HTMLDivElement | null) => {
      const dock = dockRef.current;
      const card = cardRef.current;
      if (phase === "idle" || !dock || !card || !ghost) return;
      const opening = phase === "opening";
      const cardBox = card.getBoundingClientRect();
      const title: Box = {
        left: window.innerWidth - width + gutter,
        top: cardBox.top,
        width: width - gutter * 2,
        height: ASK_TITLE_HEIGHT,
      };
      // The button returns to the same distance from the viewport's right
      // edge it left from, since the header is still narrowed by the dock.
      const start =
        !opening && opened && triggerEl
          ? {
              ...opened,
              rect: new DOMRect(
                window.innerWidth - opened.inset - opened.rect.width,
                opened.rect.top,
                opened.rect.width,
                opened.rect.height,
              ),
              fill: getComputedStyle(triggerEl).backgroundColor,
              edge: getComputedStyle(triggerEl).borderColor,
            }
          : opened;
      if (!start || !triggerEl) {
        useAskMorph.setState({ phase: "idle" });
        return;
      }
      const timing = { duration: ASK_MORPH_MS, easing: EASE };
      const open: Keyframe = {
        width: `${width}px`,
        paddingLeft: `${gutter}px`,
        paddingRight: `${gutter}px`,
      };
      const shut: Keyframe = {
        width: "0px",
        paddingLeft: "0px",
        paddingRight: "0px",
      };
      const cardFill = getComputedStyle(card).backgroundColor;
      const frames = [
        toFrame(start.rect, "0.375rem", start.fill, start.edge, 10),
        toFrame(title, "1rem 1rem 0 0", cardFill, "transparent", 12),
      ];
      if (!opening) frames.reverse();
      // The label waits until the flying button is wide enough to hold it.
      const fade = [
        { opacity: 0 },
        { opacity: 0, offset: 0.35 },
        { opacity: 1 },
      ];
      if (!opening) fade.reverse();
      // The header button collapses as the dock grows, so its neighbours
      // slide over with the header instead of jumping when it hides. The
      // keyframes hide it too, since the chrome button transitions visibility.
      const slot: Keyframe = {
        visibility: "hidden",
        width: `${start.rect.width}px`,
        minWidth: "0px",
        marginLeft: "0px",
        paddingLeft: "10px",
        paddingRight: "10px",
        borderWidth: "1px",
      };
      const gone: Keyframe = {
        visibility: "hidden",
        width: "0px",
        minWidth: "0px",
        marginLeft: `${-start.gap}px`,
        paddingLeft: "0px",
        paddingRight: "0px",
        borderWidth: "0px",
      };
      const animations = [
        dock.animate(opening ? [shut, open] : [open, shut], timing),
        triggerEl.animate(opening ? [slot, gone] : [gone, slot], {
          ...timing,
          fill: "forwards",
        }),
        ghost.animate(frames, { ...timing, fill: "both" }),
        labelRef.current?.animate(fade, { ...timing, fill: "both" }),
      ];
      let cancelled = false;
      const settle = () => {
        if (!cancelled) useAskMorph.setState({ phase: "idle" });
      };
      void Promise.all(animations.map((a) => a?.finished)).then(settle, settle);
      return () => {
        cancelled = true;
        for (const animation of animations) animation?.cancel();
      };
    },
    [cardRef, dockRef, gutter, phase, width],
  );

  return (
    <>
      <span ref={publish} hidden />
      {phase !== "idle" &&
        createPortal(
          <div
            ref={fly}
            aria-hidden
            data-slot="ask-morph"
            className="pointer-events-none fixed z-50 flex items-center gap-1.5 overflow-hidden border px-2.5 text-sm text-foreground"
          >
            <MessageCircle className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="whitespace-nowrap font-semibold">
              Ask<span ref={labelRef}> MCPJam</span>
            </span>
          </div>,
          document.body,
        )}
    </>
  );
}
