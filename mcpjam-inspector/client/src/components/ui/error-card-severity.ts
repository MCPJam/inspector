import { AlertTriangle, CircleAlert, Info } from "lucide-react";
import type { NormalizedError } from "@mcpjam/sdk/browser";

/** The glyphs for diagnosed errors and the filled palette for standalone notices. */
export function severityStyles(severity: NormalizedError["severity"]) {
  switch (severity) {
    case "info":
      return {
        container:
          "border-blue-300/40 bg-blue-500/10 text-blue-700 dark:text-blue-300",
        icon: Info,
        iconClass: "text-blue-600 dark:text-blue-400",
      };
    case "warning":
      return {
        container:
          "border-amber-300/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
        icon: AlertTriangle,
        iconClass: "text-amber-600 dark:text-amber-400",
      };
    case "error":
    default:
      return {
        container: "border-destructive/20 bg-destructive/10 text-destructive",
        icon: CircleAlert,
        iconClass: "text-destructive",
      };
  }
}
