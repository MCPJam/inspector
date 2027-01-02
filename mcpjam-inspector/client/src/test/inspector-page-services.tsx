import type { ReactNode } from "react";
import { ClientPageServicesProvider } from "@/components/client-workspace/client-page-services";
import { INSPECTOR_PAGE_SERVICES } from "@/lib/inspector-page-services";

/**
 * Renders under the services the Inspector's app roots provide, so a test's
 * mocks of the modules behind them (`authFetch`, the API) reach the page.
 */
export function InspectorPageServices({ children }: { children: ReactNode }) {
  return (
    <ClientPageServicesProvider value={INSPECTOR_PAGE_SERVICES}>
      {children}
    </ClientPageServicesProvider>
  );
}
