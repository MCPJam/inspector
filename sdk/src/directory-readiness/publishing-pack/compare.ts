import { stableStringifyJson } from "../../widget-runtime/json-utils.js";
import type { PublishingPackComparison, PublishingPackDraft } from "./types.js";

function changes<T>(before: T[], after: T[], key: (item: T) => string) {
  const left = new Map(before.map(item => [key(item), item]));
  const right = new Map(after.map(item => [key(item), item]));
  const added = [...right.keys()].filter(k => !left.has(k)).sort();
  const removed = [...left.keys()].filter(k => !right.has(k)).sort();
  const changed = [...left.keys()].filter(k => right.has(k) &&
    stableStringifyJson(left.get(k)) !== stableStringifyJson(right.get(k))).sort();
  return { added, removed, changed };
}

export function comparePublishingDrafts(before: PublishingPackDraft, after: PublishingPackDraft): PublishingPackComparison {
  if (before.directory !== after.directory) throw new Error("Choose revisions from the same directory.");
  const tools = changes(before.server.tools, after.server.tools, t => t.name);
  const caseChanges = changes(before.cases, after.cases, c => c.id);
  const changedCases = [...caseChanges.added, ...caseChanges.changed, ...caseChanges.removed];
  const changedTools = new Set([...tools.added, ...tools.removed, ...tools.changed]);
  const endpointChanged = before.server.url !== after.server.url;
  const authenticationChanged = before.server.authentication !== after.server.authentication ||
    before.server.connectionFingerprint !== after.server.connectionFingerprint;
  const beforeFiles = { ...before.plugin?.files, ...(before.icon && { [before.icon.path]: before.icon.digest }) };
  const afterFiles = { ...after.plugin?.files, ...(after.icon && { [after.icon.path]: after.icon.digest }) };
  const paths = [...new Set([...Object.keys(beforeFiles), ...Object.keys(afterFiles)])]
    .filter(path => beforeFiles[path] !== afterFiles[path]).sort();
  const listingFields = (Object.keys(after.listing) as Array<keyof typeof after.listing>)
    .filter(key => stableStringifyJson(before.listing[key]) !== stableStringifyJson(after.listing[key]));
  const rerunCases = after.cases.filter(c => endpointChanged || authenticationChanged ||
    changedCases.includes(c.id) || c.tools.some(tool => changedTools.has(tool))).map(c => c.id);
  const proofTool = before.evidence.reviewer?.toolName;
  return {
    tools, authenticationChanged, endpointChanged, listingFields, changedCases, rerunCases,
    skills: paths.filter(path => path.startsWith("skills/")),
    assets: paths.filter(path => path.startsWith("assets/")),
    rerunReviewer: authenticationChanged || endpointChanged || Boolean(proofTool && changedTools.has(proofTool)),
    packageChanged: after.directory === "openai" && (endpointChanged || before.server.authentication !== after.server.authentication ||
      paths.length > 0 || listingFields.some(key => key !== "reviewerInstructions") || changedCases.length > 0),
  };
}
