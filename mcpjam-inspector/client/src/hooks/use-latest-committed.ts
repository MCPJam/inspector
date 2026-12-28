import { useLayoutEffect, useRef } from "react";

/** Suspended renders must not publish a new value to running callbacks. */
export function useLatestCommitted<T>(value: T) {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}
