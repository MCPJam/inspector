import * as sentry from "../sentry.js";
import { toolNameReporter } from "./tool-name-rejection.js";

toolNameReporter.capture = (tags) => {
  void sentry.captureMessage("MCPJam tool name rejected", { tags }).catch(() => {});
};
