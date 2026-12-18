import { createContext, useContext } from "react";
import type { ClientAnalyticsEventName } from "@/shared/analytics-events";

/**
 * Records one product event. The event names are analytics' own, so a sink
 * that forwards to `track` needs no cast, and a sink that takes any string
 * fits too.
 */
export type TelemetrySink = (
  event: ClientAnalyticsEventName,
  properties?: Record<string, unknown>,
) => void;

/**
 * What a surface provides its client page that isn't session state. The
 * session says what the user sees and can do; these are how the page reaches
 * the surface around it. Each surface's adapter supplies them beside its
 * session, so no part of the page imports the app-wide module a service
 * stands for. A field joins when a part of the page needs it.
 */
export interface ClientPageServices {
  /** Where the page's product events go. */
  telemetry: TelemetrySink;
}

/** A surface that provides nothing records nothing. */
const NO_SERVICES: ClientPageServices = { telemetry: () => undefined };

const ClientPageServicesContext =
  createContext<ClientPageServices>(NO_SERVICES);

/** Gives the parts below it their surface's services. */
export const ClientPageServicesProvider = ClientPageServicesContext.Provider;

export function useClientPageServices(): ClientPageServices {
  return useContext(ClientPageServicesContext);
}
