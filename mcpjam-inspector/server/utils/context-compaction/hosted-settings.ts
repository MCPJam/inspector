import { logger } from "../logger.js";
import {
  DEFAULT_CONTEXT_COMPACTION_THRESHOLD,
  readContextCompactionSettings,
  type ContextCompactionSettings,
} from "@mcpjam/sdk/internal/context-compaction";

let invalidSettingsWarningLogged = false;

export function hostedContextCompactionSettings(
  environment: NodeJS.ProcessEnv | undefined,
  settings?: ContextCompactionSettings,
): ContextCompactionSettings {
  if (settings) return settings;
  try {
    return readContextCompactionSettings(environment);
  } catch (error) {
    if (!invalidSettingsWarningLogged) {
      logger.warn(
        "[context-compaction] Invalid settings; disabling context compaction.",
        { error: error instanceof Error ? error.message : String(error) },
      );
      invalidSettingsWarningLogged = true;
    }
    return {
      enabled: false,
      threshold: DEFAULT_CONTEXT_COMPACTION_THRESHOLD,
    };
  }
}
