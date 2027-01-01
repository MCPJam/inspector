import type { StoreApi } from "zustand/vanilla";
import type { PageStore } from "@/components/client-workspace/page-stores";

let current: object = {};

/**
 * The page every render in this test shares, as a route's parts share one:
 * `setup.ts` renders each test under it and starts a fresh one before each.
 */
export function currentTestPage(): object {
  return current;
}

export function startTestPage(): void {
  current = {};
}

/** This test's instance of `store`, as the parts it renders read it. */
export function pageStore<S>(store: PageStore<S>): StoreApi<S> {
  return store.instanceFor(current);
}
