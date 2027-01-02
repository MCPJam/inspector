import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  APP_SESSION_HEADER,
  OBSERVABILITY_FIELDS,
  REQUEST_ID_HEADER,
  REQUEST_OUTCOMES,
  REQUEST_ROW_EVENT,
  REQUEST_ROW_FIELDS,
  REQUEST_ROW_RULES,
  SURFACES,
  userHash,
} from "../observability-vocabulary";

const source = readFileSync(
  fileURLToPath(new URL("../observability-vocabulary.ts", import.meta.url)),
  "utf8",
);

describe("shared observability vocabulary", () => {
  it("exports the shared fields and request-row spellings", () => {
    expect(OBSERVABILITY_FIELDS).toEqual([
      "request_id",
      "trace_id",
      "session_id",
      "app_session_id",
      "user_hash",
      "org_id",
      "project_id",
      "route",
      "surface",
      "deployment",
      "environment",
      "release",
      "error_origin",
      "error_slug",
      "mcp_session_id",
    ]);
    expect(REQUEST_ROW_FIELDS).toEqual([
      "route",
      "method",
      "status",
      "outcome",
      "durationMs",
      "hop_backend_ms",
      "hop_mcp_ms",
      "hop_llm_ms",
      "error_origin",
      "error_slug",
      "sampleRate",
    ]);
    expect(REQUEST_ROW_EVENT).toBe("http_request");
    expect(REQUEST_OUTCOMES).toEqual(["ok", "routine", "cancelled", "failed"]);
    expect(SURFACES).toEqual([
      "preview",
      "share_link",
      "chat_v2",
      "mcpjam_agent",
      "desktop",
      "mcp-worker",
      "preview-router",
      "tunnel-edge",
      "slack-app",
      "discord-app",
      "soundcheck",
      "backstage",
      "backend-http",
    ]);
    expect(APP_SESSION_HEADER).toBe("x-mcpjam-app-session");
    expect(REQUEST_ID_HEADER).toBe("x-request-id");
  });

  it("bounds surface values to canonical spellings", () => {
    const surfaceValues: readonly string[] = REQUEST_ROW_RULES.surface.values;
    const allowedSurfaces = new Set(surfaceValues);

    for (const surface of [
      "mcp-worker",
      "preview-router",
      "tunnel-edge",
      "slack-app",
      "discord-app",
      "soundcheck",
      "backstage",
      "backend-http",
    ]) {
      expect(allowedSurfaces.has(surface)).toBe(true);
    }
    for (const surface of [
      "mcp_worker",
      "preview_router",
      "tunnel_edge",
      "slack_app",
      "discord_app",
      "sound-check",
      "back-stage",
      "backend_http",
      "unknown",
    ]) {
      expect(allowedSurfaces.has(surface)).toBe(false);
    }
    expect(allowedSurfaces.size).toBe(surfaceValues.length);
  });

  it("keeps field names unique and snake_case except documented camelCase", () => {
    const camelCaseFields = new Set(["durationMs", "sampleRate"]);

    for (const fields of [OBSERVABILITY_FIELDS, REQUEST_ROW_FIELDS]) {
      expect(new Set(fields).size).toBe(fields.length);
      for (const field of fields) {
        expect(
          /^[a-z][a-z0-9_]*$/.test(field) || camelCaseFields.has(field),
        ).toBe(true);
      }
    }
  });

  it("has a rule for every shared and request-row field", () => {
    const fields = new Set([...OBSERVABILITY_FIELDS, ...REQUEST_ROW_FIELDS]);
    for (const field of fields) {
      expect(REQUEST_ROW_RULES).toHaveProperty(field);
    }
    expect(REQUEST_ROW_RULES.method.values).toEqual([
      "GET",
      "POST",
      "PUT",
      "PATCH",
      "DELETE",
      "OPTIONS",
      "HEAD",
      "OTHER",
    ]);
    expect(REQUEST_ROW_RULES.outcome.values).toBe(REQUEST_OUTCOMES);
    expect(REQUEST_ROW_RULES.surface.values).toBe(SURFACES);
    expect(REQUEST_ROW_RULES.error_origin.values).toEqual([
      "user_server",
      "user_config",
      "mcpjam",
      "ambiguous",
    ]);
    expect(REQUEST_ROW_RULES.request_id.kind).toBe("uuid");
    expect(REQUEST_ROW_RULES.app_session_id.kind).toBe("uuid");
    expect(REQUEST_ROW_RULES.route).toEqual({
      kind: "pattern",
      regex: "^(?:/[A-Za-z0-9_\\-/:.*{}]*|[a-z][a-z0-9-]*:[A-Za-z0-9_.\\-/:]+)$",
      max: 200,
    });
    const routePattern = new RegExp(REQUEST_ROW_RULES.route.regex);
    for (const route of [
      "/api/v1/hosts/{id}",
      "/api/web/*",
      "tool:list",
      "slack:event:channel",
    ]) {
      expect(routePattern.test(route)).toBe(true);
    }
    expect(routePattern.test("GET /api/v1/hosts/{id}")).toBe(false);
    expect(routePattern.test("unmatched")).toBe(false);
  });

  it("uses only Web Crypto for a stable 16-character lowercase user hash", async () => {
    const actual = await userHash("user_123");
    const expected = createHash("sha256")
      .update("user_123")
      .digest("hex")
      .slice(0, 16);

    expect(actual).toBe(expected);
    expect(actual).toMatch(/^[0-9a-f]{16}$/);
    expect(source).not.toMatch(/^\s*import\s/m);
  });
});
