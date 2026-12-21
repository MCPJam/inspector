import { createContext, useContext } from "react";

/**
 * Whether a part draws inside a client page. A part that the Playground's
 * own chat draws too, such as a tool's card, reads it to show what the
 * client shows where the Playground's debug tabs would hold it.
 */
const InClientPageContext = createContext(false);

export const InClientPageProvider = InClientPageContext.Provider;

export function useInClientPage(): boolean {
  return useContext(InClientPageContext);
}
