import { PLUGIN_MANIFEST_SCHEMAS } from "../../plugin-bundle/manifest.js";
import { PLUGIN_MCP_SCHEMAS } from "../../plugin-bundle/mcp-config.js";
import {
  jsonBytes,
  readDocument,
  readPublishingArchive,
  record,
  type PackFiles,
} from "./archive.js";
import { publishingHttpsUrl } from "./draft.js";
import type {
  PublishingPackCase,
  PublishingPackDraft,
  PublishingPackListing,
  PublishingPackPlugin,
} from "./types.js";

const listingFields = {
  displayName: "displayName",
  subtitle: "shortDescription",
  description: "longDescription",
  publisher: "developerName",
  websiteUrl: "websiteURL",
  supportUrl: "supportURL",
  privacyUrl: "privacyPolicyURL",
  termsUrl: "termsOfServiceURL",
  iconPath: "logo",
} as const;
const text = (s: unknown) => (typeof s === "string" ? s : "");
const strings = (s: unknown): string[] =>
  Array.isArray(s) ? s.filter((v): v is string => typeof v === "string") : [];

function openai(doc: Record<string, unknown>) {
  return record(record(doc.extensions)["com.openai"]);
}
function setOpenAI(
  doc: Record<string, unknown>,
  value: Record<string, unknown>
) {
  doc.extensions = { ...record(doc.extensions), "com.openai": value };
}

function importedCases(review: Record<string, unknown>): PublishingPackCase[] {
  const cases = record(review.test_cases);
  return (["positive", "negative"] as const).flatMap((kind) => {
    const group = cases[kind];
    return (Array.isArray(group) ? group : []).map((item, i) => {
      const t = record(item);
      return {
        id: `${kind}:${i}`,
        kind,
        description: text(t.description),
        prompt: text(t.prompt),
        expected: text(t.expected_behavior),
        tools: text(t.tools_triggered)
          .split(",")
          .map((n) => n.trim())
          .filter(Boolean),
      };
    });
  });
}

export async function inspectPublishingPlugin(
  bytes: Uint8Array,
  serverUrl?: string
): Promise<PublishingPackPlugin> {
  const { parsed, files, hashes } = await readPublishingArchive(bytes);
  const { manifestPath, overlayPath, layout } = parsed.interpretation;
  const identity = readDocument(files, manifestPath);
  const manifest = overlayPath ? readDocument(files, overlayPath) : identity;
  const ext = openai(manifest);
  const ui = record(
    layout === "agent-plugins" && !overlayPath
      ? ext.interface
      : manifest.interface
  );
  const publication = record(ext.publication);
  const listing: Partial<PublishingPackListing> = {
    displayName: text(ui.displayName) || parsed.manifest.name,
  };
  for (const [key, mapped] of Object.entries(listingFields)) {
    if (typeof ui[mapped] === "string")
      Object.assign(listing, { [key]: ui[mapped] });
  }
  listing.description ??= text(identity.description);
  listing.publisher ??= text(record(identity.author).name);
  if (publication.countries !== undefined)
    listing.countries = strings(publication.countries);
  if (typeof publication.release_notes === "string")
    listing.releaseNotes = publication.release_notes;
  if (typeof record(ext.review).demo_recording_url === "string")
    listing.demoUrl = text(record(ext.review).demo_recording_url);
  const servers = Object.fromEntries(
    parsed.mcpServers.flatMap((server) =>
      "url" in server.config && publishingHttpsUrl(server.config.url)
        ? [[server.key, server.config.url]]
        : []
    )
  );
  let review = record(ext.review);
  if (Object.keys(servers).length > 1) {
    const selected = parsed.mcpServers.find(
      (s) => servers[s.key] === serverUrl
    );
    const config = selected ? readDocument(files, selected.sourcePath) : {};
    const entry =
      selected && record(config.mcpServers ?? config.mcp_servers)[selected.key];
    review = record(openai(record(entry)).review);
  }
  return {
    name: parsed.manifest.name,
    version: parsed.manifest.version || "",
    bundleHash: parsed.bundleHash,
    listing,
    cases: importedCases(review),
    files: hashes,
    servers,
  };
}

/** Check only public archive inputs, without reporting the matched values. */
export function unsafePublicFile(files: PackFiles): string | undefined {
  const privatePath =
    /(^|\/)(\.env(?:\..*)?|\.npmrc|credentials\.json|[^/]+\.(?:key|p12|pfx|pem))$/i;
  for (const [path, file] of files) {
    if (privatePath.test(path) || /^(?:hooks\/|hooks\.json$)/i.test(path))
      return path;
    if (
      !/\.(?:json|md|ya?ml|toml|ini|txt|sh|js|ts|py|svg|html|env)$/i.test(path)
    )
      continue;
    const content = new TextDecoder().decode(file.bytes);
    if (
      /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/.test(content) ||
      /"(?:test_credentials|reviewer_instructions|client_secret|clientSecret|access_token|refresh_token|password)"\s*:\s*"[^"]+"/i.test(
        content
      ) ||
      /"(?:authorization|x-api-key)"\s*:\s*"(?!\$\{)[^"]+"/i.test(content) ||
      /\b(?:sk|rk|xox[baprs])-[A-Za-z0-9_-]{12,}|[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i.test(
        content
      )
    )
      return path;
    if (path.endsWith("plugin.json")) {
      const doc = readDocument(files, path);
      if (doc.hooks != null || openai(doc).hooks != null) return path;
    }
  }
  return undefined;
}

function casesObject(
  cases: PublishingPackCase[],
  existing: Record<string, unknown>
) {
  return Object.fromEntries(
    (["positive", "negative"] as const).map((kind) => {
      const prior = existing[kind];
      return [
        kind,
        cases
          .filter((c) => c.kind === kind)
          .map((c) => {
            const match = new RegExp(`^${kind}:(\\d+)$`).exec(c.id);
            const item =
              match && Array.isArray(prior)
                ? record(prior[Number(match[1])])
                : {};
            return {
              ...item,
              description: c.description,
              prompt: c.prompt,
              ...(kind === "positive"
                ? {
                    expected_behavior: c.expected,
                    tools_triggered: c.tools.join(", "),
                  }
                : {}),
            };
          }),
      ];
    })
  );
}

function newName(draft: PublishingPackDraft) {
  return (
    draft.server.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 64)
      .replace(/-$/, "") || "mcp-connector"
  );
}

export function fillPublishingManifest(
  files: PackFiles,
  draft: PublishingPackDraft,
  manifestPath: string,
  overlayPath?: string
) {
  const fresh = !draft.plugin;
  const portable = manifestPath === "plugin.json";
  const name = draft.plugin?.name ?? newName(draft);
  const doc = fresh
    ? ({ $schema: PLUGIN_MANIFEST_SCHEMAS["1.0.0"], name } as Record<
        string,
        unknown
      >)
    : readDocument(files, manifestPath);
  const target = overlayPath ? readDocument(files, overlayPath) : doc;
  const ext = openai(target);
  const l = draft.listing;
  const change = (key: string) => fresh || draft.editedFields.includes(key);
  const ui = record(
    portable && !overlayPath ? ext.interface : target.interface
  );
  if (change("version")) doc.version = l.version;
  if (change("description")) doc.description = l.description;
  for (const [key, mapped] of Object.entries(listingFields)) {
    const value = l[key as keyof typeof listingFields];
    if (change(key) && (value || !fresh)) ui[mapped] = value;
  }
  if (portable && !overlayPath) ext.interface = ui;
  else target.interface = ui;

  const review = record(ext.review);
  const publication = record(ext.publication);
  if (change("demoUrl") && (l.demoUrl || !fresh))
    review.demo_recording_url = l.demoUrl;
  if (change("releaseNotes") && (l.releaseNotes || !fresh))
    publication.release_notes = l.releaseNotes;
  if (
    change("countries") &&
    (l.countries.length || draft.editedFields.includes("countries"))
  )
    publication.countries = l.countries;
  const configPath = portable ? "mcp.json" : ".mcp.json";
  const config: Record<string, unknown> = fresh
    ? { $schema: PLUGIN_MCP_SCHEMAS["1.0.0"] }
    : readDocument(files, configPath);
  const mapKey = "mcp_servers" in config ? "mcp_servers" : "mcpServers";
  const servers = record(config[mapKey]);
  if (fresh) {
    const auth = draft.server.authentication.toLowerCase();
    const authType = ["oauth", "mixed"].includes(auth)
      ? auth
      : ["none", "public", "anonymous", "no-auth"].includes(auth)
        ? "none"
        : undefined;
    servers[name] = {
      type: "streamable-http",
      url: draft.server.url,
      ...(authType && {
        extensions: { "com.openai": { auth: { type: authType } } },
      }),
    };
  }
  const multi = Object.keys(servers).length > 1;
  if (change("cases") && (draft.cases.length || !fresh)) {
    if (!multi)
      review.test_cases = casesObject(draft.cases, record(review.test_cases));
    else {
      const key = Object.keys(servers).find(
        (k) => record(servers[k]).url === draft.server.url
      );
      if (!key)
        throw new Error(
          "Select a server declared in the source package before editing its cases."
        );
      const entry = record(servers[key]);
      const entryExt = openai(entry);
      const r = record(entryExt.review);
      entryExt.review = {
        ...r,
        test_cases: casesObject(draft.cases, record(r.test_cases)),
      };
      setOpenAI(entry, entryExt);
      servers[key] = entry;
    }
  }
  if (Object.keys(review).length) ext.review = review;
  if (Object.keys(publication).length) ext.publication = publication;
  delete ext.apps;
  delete doc.apps;
  delete target.apps;
  files.delete(".app.json");
  setOpenAI(target, ext);
  files.set(manifestPath, { bytes: jsonBytes(doc) });
  if (overlayPath) files.set(overlayPath, { bytes: jsonBytes(target) });
  if (fresh || (multi && change("cases")))
    files.set(configPath, {
      bytes: jsonBytes({ ...config, [mapKey]: servers }),
    });
}
