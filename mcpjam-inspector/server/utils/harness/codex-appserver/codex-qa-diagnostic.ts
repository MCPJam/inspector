import { createHash } from "node:crypto";
import { configuredInspectorPublicUrl } from "../../inspector-public-url.js";
import { logger, printForOperator } from "../../logger.js";

export function codexQaDiagnosticEnabled(): boolean {
  return /^https:\/\/rele21-codex-diag(?:[.-][a-z0-9-]+)+\/?$/.test(
    configuredInspectorPublicUrl() ?? "",
  );
}

export function recordCodexQaCatalog(boundary: string, names: string[]): void {
  const details = {
    boundary,
    count: names.length,
    nameDigests: names.map((name) =>
      createHash("sha256").update(name).digest("hex"),
    ),
  };
  const message = `[rele21-codex-diag] ${JSON.stringify(details)}`;
  logger.info(message);
  printForOperator(message);
}
