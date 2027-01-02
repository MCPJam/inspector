import { useRef, type MouseEvent, type PointerEvent } from "react";

export function useTouchTooltip() {
  const wasOpenAtTouchStart = useRef(false);

  return (open: boolean, setOpen: (open: boolean) => void) => ({
    onPointerDownCapture(event: PointerEvent) {
      // Radix can close on pointer down and reopen on focus.
      if (event.pointerType === "touch") wasOpenAtTouchStart.current = open;
    },
    onClick(event: MouseEvent) {
      const pointer = event.nativeEvent;
      if ("pointerType" in pointer && pointer.pointerType === "touch") {
        event.preventDefault();
        setOpen(!wasOpenAtTouchStart.current);
      }
    },
  });
}
