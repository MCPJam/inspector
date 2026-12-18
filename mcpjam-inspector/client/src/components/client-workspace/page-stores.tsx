import { createContext, useContext, useState, type ReactNode } from "react";
import { useStore, type StoreApi } from "zustand";

/**
 * Presentation state a client page owns, such as a composer draft, form
 * values or a display mode. A module declares the store once; each
 * `PageStoresProvider` gets its own instance, so two pages on one screen,
 * such as Compare lanes, never share one, and none is app-wide.
 */
export interface PageStore<S> {
  /** Names the store in the error a reader outside any page gets. */
  readonly name: string;
  /** The page's instance, made the first time that page reads the store. */
  readonly instanceFor: (page: object) => StoreApi<S>;
}

/** Declares a page store; `create` makes each page's instance. */
export function definePageStore<S>(
  name: string,
  create: () => StoreApi<S>,
): PageStore<S> {
  // Keyed by page, so a page's stores go when the page does.
  const instances = new WeakMap<object, StoreApi<S>>();
  return {
    name,
    instanceFor(page) {
      let store = instances.get(page);
      if (!store) {
        store = create();
        instances.set(page, store);
      }
      return store;
    },
  };
}

const PageContext = createContext<object | null>(null);

/**
 * One page: every page store read below it is this page's instance. Give
 * `page` only to reach its stores from outside, as a test or an adapter that
 * seeds them does, and keep it for the provider's life.
 */
export function PageStoresProvider({
  children,
  page: given,
}: {
  children: ReactNode;
  page?: object;
}) {
  const [own] = useState(() => ({}));
  return (
    <PageContext.Provider value={given ?? own}>{children}</PageContext.Provider>
  );
}

/** The page's instance of `store`, for handlers that read or write it. */
export function usePageStoreApi<S>(store: PageStore<S>): StoreApi<S> {
  const page = useContext(PageContext);
  if (!page) {
    throw new Error(
      `${store.name} is page-scoped; read it inside a PageStoresProvider.`,
    );
  }
  return store.instanceFor(page);
}

/** Selects from the page's instance of `store`; re-renders when it changes. */
export function usePageStore<S, T>(
  store: PageStore<S>,
  selector: (state: S) => T,
): T {
  return useStore(usePageStoreApi(store), selector);
}
