import {
  evaluateAllHosts,
  evaluateHostCompat,
} from "../../host-compat/evaluator.js";
import { deriveServerRequirements } from "../../host-compat/server-requirements.js";
import { detectHostCompatBridgeFromMeta } from "../../host-compat/ui-detection.js";
import {
  scanWidgetMeta,
  scanWidgetSource,
} from "../../host-compat/widget-scan.js";
import type { MethodHandlers } from "../context.js";
import type { hostCompatMethods } from "../protocol/host-compat.js";

/** Pure functions over data; the scans' sets cross as lists. */
export const hostCompatHandlers: MethodHandlers<
  keyof typeof hostCompatMethods
> = {
  async "functions.deriveServerRequirements"({
    toolsData,
    widgetUsage,
    connectionFacts,
  }) {
    return deriveServerRequirements(toolsData, widgetUsage, connectionFacts);
  },
  async "functions.evaluateHostCompat"({ requirements, profile }) {
    return evaluateHostCompat(requirements, profile);
  },
  async "functions.evaluateAllHosts"({ toolsData, profiles, options }) {
    return evaluateAllHosts(toolsData, profiles, options);
  },
  async "functions.scanWidgetSource"({ source }) {
    return [...scanWidgetSource(source)];
  },
  async "functions.scanWidgetMeta"({ meta }) {
    return [...scanWidgetMeta(meta)];
  },
  async "functions.detectHostCompatBridgeFromMeta"({ toolMeta }) {
    return detectHostCompatBridgeFromMeta(toolMeta);
  },
};
