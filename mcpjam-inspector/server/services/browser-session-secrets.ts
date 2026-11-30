import type { ToolSet } from "ai";
import {
  createSecretScrubber,
  type SecretRegistryEntry,
  type SecretScrubber,
} from "../../shared/secret-scrubber.js";

/**
 * An agent step's secret values, kept out of what one browser session records
 * and hands on. Once a value is typed, the app can show or pass it on
 * anywhere: its text and control names, the tool calls it makes, its
 * follow-ups, model context and view tool results, its console, and a failed
 * check's reason. So every record the session keeps or returns goes through
 * `scrub`, which writes `{{secret:NAME}}` in a value's place, and no image of
 * the page is kept after a value is typed, since a scrubber can't read one.
 */
export interface SessionSecrets {
  protect(secrets: readonly SecretRegistryEntry[]): void;
  /** A protected value was typed: no more screenshots, frames or video. */
  noteTyped(): void;
  readonly typed: boolean;
  scrub<T>(value: T): T;
  /** A record as the session keeps it: scrubbed, without a screenshot once a value is typed. */
  keep<T extends { screenshotBase64?: string }>(record: T): T;
  /** The same tools, with each result scrubbed, for tools that read the app. */
  scrubResults(tools: ToolSet): ToolSet;
}

export function createSessionSecrets(): SessionSecrets {
  const entries: SecretRegistryEntry[] = [];
  let scrubber: SecretScrubber | null = null;
  let typed = false;
  const scrub = <T>(value: T): T => (scrubber ? scrubber.scrubDeep(value) : value);
  return {
    protect(secrets) {
      entries.push(...secrets);
      scrubber = createSecretScrubber(entries, { replacement: (name) => `{{secret:${name}}}` });
    },
    noteTyped() {
      typed = true;
    },
    get typed() {
      return typed;
    },
    scrub,
    keep(record) {
      if (!scrubber && !typed) return record;
      // The screenshot is left out of the scrub: it is an image, and long.
      const { screenshotBase64, ...rest } = record;
      return { ...scrub(rest), ...(!typed && screenshotBase64 !== undefined && { screenshotBase64 }) } as typeof record;
    },
    scrubResults(tools) {
      return Object.fromEntries(
        Object.entries(tools).map(([name, tool]) => {
          const execute = tool.execute;
          return [name, execute ? { ...tool, execute: async (...args: Parameters<typeof execute>) => scrub(await execute(...args)) } : tool];
        }),
      );
    },
  };
}
