/** What a `resources/read` of an MCP Apps UI resource must contain. */

import { Buffer } from "node:buffer";

export function isPlainObject(
  value: unknown
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function decodeHtmlPayload(content: Record<string, unknown>): {
  hasText: boolean;
  hasBlob: boolean;
  html: string;
} {
  const text = typeof content.text === "string" ? content.text : undefined;
  const blob = typeof content.blob === "string" ? content.blob : undefined;

  if (text !== undefined) {
    return {
      hasText: true,
      hasBlob: false,
      html: text,
    };
  }

  if (blob !== undefined) {
    return {
      hasText: false,
      hasBlob: true,
      html: Buffer.from(blob, "base64").toString("utf8"),
    };
  }

  return {
    hasText: false,
    hasBlob: false,
    html: "",
  };
}

export function looksLikeHtmlDocument(html: string): boolean {
  const normalized = html.trim().toLowerCase();
  return (
    normalized.startsWith("<!doctype html") || normalized.includes("<html")
  );
}

export function validateUiMeta(
  meta: unknown,
  uri: string,
  contentIndex: number
): string[] {
  if (meta === undefined) {
    return [];
  }

  if (!isPlainObject(meta)) {
    return [`${uri} contents[${contentIndex}] _meta must be an object`];
  }

  const ui = meta.ui;
  if (ui === undefined) {
    return [];
  }

  if (!isPlainObject(ui)) {
    return [`${uri} contents[${contentIndex}] _meta.ui must be an object`];
  }

  const violations: string[] = [];
  const csp = ui.csp;
  if (csp !== undefined) {
    if (!isPlainObject(csp)) {
      violations.push(
        `${uri} contents[${contentIndex}] _meta.ui.csp must be an object`
      );
    } else {
      for (const key of [
        "connectDomains",
        "resourceDomains",
        "frameDomains",
        "baseUriDomains",
      ] as const) {
        const value = csp[key];
        if (
          value !== undefined &&
          (!Array.isArray(value) ||
            value.some(
              (entry) => typeof entry !== "string" || entry.trim().length === 0
            ))
        ) {
          violations.push(
            `${uri} contents[${contentIndex}] _meta.ui.csp.${key} must be an array of non-empty strings`
          );
        }
      }
    }
  }

  const permissions = ui.permissions;
  if (permissions !== undefined) {
    if (!isPlainObject(permissions)) {
      violations.push(
        `${uri} contents[${contentIndex}] _meta.ui.permissions must be an object`
      );
    } else {
      const allowedPermissions = new Set([
        "camera",
        "microphone",
        "geolocation",
        "clipboardWrite",
      ]);
      for (const [key, value] of Object.entries(permissions)) {
        if (!allowedPermissions.has(key)) {
          violations.push(
            `${uri} contents[${contentIndex}] _meta.ui.permissions.${key} is not a recognized permission`
          );
          continue;
        }
        if (!isPlainObject(value)) {
          violations.push(
            `${uri} contents[${contentIndex}] _meta.ui.permissions.${key} must be an object`
          );
        }
      }
    }
  }

  if (ui.domain !== undefined) {
    if (typeof ui.domain !== "string" || ui.domain.trim().length === 0) {
      violations.push(
        `${uri} contents[${contentIndex}] _meta.ui.domain must be a non-empty string`
      );
    }
  }

  if (ui.prefersBorder !== undefined && typeof ui.prefersBorder !== "boolean") {
    violations.push(
      `${uri} contents[${contentIndex}] _meta.ui.prefersBorder must be a boolean`
    );
  }

  return violations;
}

/** `SdkErrorCode.InvalidResult`, matched by its string value. */
const INVALID_RESULT_CODE = "INVALID_RESULT";

type SchemaIssue = {
  code?: string;
  path?: Array<string | number>;
  message?: string;
  errors?: SchemaIssue[][];
};

function issuePath(path: Array<string | number> = []): string {
  return path
    .map((part, index) =>
      typeof part === "number" ? `[${part}]` : index === 0 ? part : `.${part}`
    )
    .join("");
}

function describeIssue(
  issue: SchemaIssue,
  prefix: Array<string | number> = []
): string {
  const path = [...prefix, ...(issue.path ?? [])];
  const message = (issue.message ?? "invalid").replace(/^Invalid input: /, "");
  return path.length > 0 ? `${issuePath(path)}: ${message}` : message;
}

const isMimeTypeIssue = (issue: SchemaIssue) => issue.path?.[0] === "mimeType";

/**
 * Sort one refused content entry's issues between the two content checks: a
 * `mimeType` issue belongs to the MIME check, any other to the payload check.
 * The entry is a union (text or blob), so the client reports each branch's
 * issues; the branch with the fewest is the one the server came closest to.
 */
function sortIssue(issue: SchemaIssue, refusal: ContentRefusal): void {
  const path = issue.path ?? [];
  const branches = issue.code === "invalid_union" ? issue.errors : undefined;
  if (!branches?.length) {
    (path[2] === "mimeType" ? refusal.mimeType : refusal.payload).push(
      describeIssue(issue)
    );
    return;
  }
  const closest = branches.reduce((best, branch) =>
    branch.length < best.length ? branch : best
  );
  for (const inner of closest.filter(isMimeTypeIssue)) {
    refusal.mimeType.push(describeIssue(inner, path));
  }
  const rest = branches.map((branch) =>
    branch.filter((inner) => !isMimeTypeIssue(inner))
  );
  if (
    rest.every((branch) => branch.length > 0) &&
    rest
      .flat()
      .every(
        (inner) => inner.path?.[0] === "text" || inner.path?.[0] === "blob"
      )
  ) {
    // Neither the text branch nor the blob branch had the member it needs.
    refusal.payload.push(`${issuePath(path)} has neither a text nor a blob`);
    return;
  }
  for (const inner of closest.filter((entry) => !isMimeTypeIssue(entry))) {
    refusal.payload.push(describeIssue(inner, path));
  }
}

/** What the client found wrong, split by the check that owns it. */
export interface ContentRefusal {
  mimeType: string[];
  payload: string[];
}

/**
 * What the MCP client found wrong with the CONTENT of a `resources/read`
 * answer it refused (`SdkErrorCode.InvalidResult`): the server answered, with
 * content no client accepts. `undefined` for any other read error, and for a
 * refusal about something else in the answer (a 2026-07-28 `cacheScope`, say):
 * those leave the content unseen, so they judge nothing here.
 */
export function clientRejectedContent(
  error: unknown
): ContentRefusal | undefined {
  if ((error as { code?: unknown } | null)?.code !== INVALID_RESULT_CODE) {
    return undefined;
  }
  const message = error instanceof Error ? error.message : String(error);
  const issues = parseIssues(message.slice(message.indexOf("[")));
  const contentIssues = issues?.filter(
    (issue) => issue.path?.[0] === "contents"
  );
  if (!contentIssues?.length) return undefined;

  const refusal: ContentRefusal = { mimeType: [], payload: [] };
  for (const issue of contentIssues) sortIssue(issue, refusal);
  return refusal;
}

function parseIssues(json: string): SchemaIssue[] | undefined {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as SchemaIssue[]) : undefined;
  } catch {
    return undefined;
  }
}
