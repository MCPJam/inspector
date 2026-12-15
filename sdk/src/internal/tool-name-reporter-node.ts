import * as sentry from "../sentry.js";
import { toolNameReporter } from "./tool-name-rejection.js";

toolNameReporter.capture = (tags) =>
  sentry.captureMessage("MCPJam tool name rejected", { level: "error", tags });
