import { track } from "@/lib/analytics";
import type { ClientPageServices } from "@/components/client-workspace/client-page-services";

/**
 * The services the Inspector's own pages provide: today's analytics as the
 * telemetry sink. The app's roots provide them rather than the Playground
 * alone, because whichever page loads the host catalog first reports its
 * degradation, so every page keeps sending the events it sends today.
 */
export const INSPECTOR_PAGE_SERVICES: ClientPageServices = { telemetry: track };
