import { describe, expect, it } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import {
  MCP_RESOURCE_TOOL_NAMES,
  MODEL_OUTPUT_CAP,
  isMcpResourceToolName,
  isTruncatedForModel,
  isUiResourceUri,
  modelResourcesPolicyFromMcpProfile,
  truncateMiddleForModel,
} from "../mcp-resource-tools";

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

describe("mcp-resource-tools shared helpers", () => {
  it("recognizes only the three built-in resource tool names", () => {
    for (const name of MCP_RESOURCE_TOOL_NAMES) {
      expect(isMcpResourceToolName(name)).toBe(true);
    }
    expect(isMcpResourceToolName("read_server_resource")).toBe(false);
    expect(isMcpResourceToolName("search_mcp_tools")).toBe(false);
    expect(isMcpResourceToolName("")).toBe(false);
  });

  it("identifies ui:// resource URIs case-insensitively", () => {
    expect(isUiResourceUri("ui://widget/chart.html")).toBe(true);
    expect(isUiResourceUri("UI://widget/chart.html")).toBe(true);
    expect(isUiResourceUri("file:///tmp/readme.md")).toBe(false);
    expect(isUiResourceUri("https://example.com/ui://nested")).toBe(false);
  });

  it("leaves results at or under MODEL_OUTPUT_CAP unchanged", () => {
    const small = { resources: [{ server: "docs", uri: "file:///a.md" }] };
    expect(truncateMiddleForModel(small)).toBe(small);

    const exactPayload = "a".repeat(MODEL_OUTPUT_CAP - 2);
    expect(JSON.stringify(exactPayload).length).toBe(MODEL_OUTPUT_CAP);
    expect(truncateMiddleForModel(exactPayload)).toBe(exactPayload);
  });

  it("keeps first and last 12,000 chars with exact omitted count when over cap", () => {
    const payload = { text: "A".repeat(15_000) + "M".repeat(5_000) + "Z".repeat(15_000) };
    const serialized = JSON.stringify(payload);
    const result = truncateMiddleForModel(payload);

    expect(isTruncatedForModel(result)).toBe(true);
    if (!isTruncatedForModel(result)) return;

    const omitted = serialized.length - MODEL_OUTPUT_CAP;
    expect(result.totalChars).toBe(serialized.length);
    expect(result.preview).toBe(
      `${serialized.slice(0, 12_000)}…${omitted} chars truncated…${serialized.slice(serialized.length - 12_000)}`,
    );
  });

  it("never splits a surrogate pair at either cut boundary", () => {
    // Prefix length chosen so the high surrogate of 😀 lands at index 11_999
    // (charCodeAt(headEnd - 1)) and a low surrogate lands at tailStart.
    // JSON.stringify(str) adds a leading quote at index 0.
    const emoji = "😀"; // 2 UTF-16 code units: high + low
    const headPadding = "a".repeat(11_998); // index 0 = '"', 1..11998 = 'a', 11999 = high, 12000 = low
    const tailPadding = "z".repeat(11_998); // trailing '"' at length-1, 11998 'z's, so emoji low surrogate sits at length-12000
    const value = `${headPadding}${emoji}${"m".repeat(5_000)}${emoji}${tailPadding}`;
    const serialized = JSON.stringify(value);
    expect(serialized.charCodeAt(11_999)).toBe(emoji.charCodeAt(0));
    expect(serialized.charCodeAt(serialized.length - 12_000)).toBe(
      emoji.charCodeAt(1),
    );

    const result = truncateMiddleForModel(value);
    expect(isTruncatedForModel(result)).toBe(true);
    if (!isTruncatedForModel(result)) return;

    expect(hasLoneSurrogate(result.preview)).toBe(false);
    expect(result.totalChars).toBe(serialized.length);
    // Both boundaries shifted inward by 1 to avoid splitting the surrogate pairs.
    const expectedOmitted = serialized.length - MODEL_OUTPUT_CAP + 2;
    expect(result.preview).toContain(`…${expectedOmitted} chars truncated…`);
  });

  it("satisfies truncation invariants across varied string lengths and characters", async () => {
    const report = await checkProperty(
      (draw) => {
        const overCap = draw.pick([true, false]);
        const extra = overCap ? 1 + draw.choice(4_000) : draw.choice(500);
        const useEmoji = draw.pick([true, false]);
        const unit = useEmoji ? "😀" : "x";
        const body = overCap
          ? "a".repeat(11_997 + draw.choice(3)) +
            unit.repeat(Math.ceil((extra + 10) / unit.length)) +
            "z".repeat(11_997 + draw.choice(3))
          : unit.repeat(Math.floor(extra / unit.length));
        const serialized = JSON.stringify(body);
        const out = truncateMiddleForModel(body);

        if (serialized.length <= MODEL_OUTPUT_CAP) {
          draw.saw("unchanged");
          expect(out).toBe(body);
          expect(isTruncatedForModel(out)).toBe(false);
        } else {
          draw.saw("truncated");
          expect(isTruncatedForModel(out)).toBe(true);
          if (isTruncatedForModel(out)) {
            expect(out.totalChars).toBe(serialized.length);
            expect(hasLoneSurrogate(out.preview)).toBe(false);
          }
        }
      },
      { runs: 100, seed: 42 },
    );

    expect(report.saw.unchanged).toBeGreaterThan(0);
    expect(report.saw.truncated).toBeGreaterThan(0);
  });

  it("returns an error envelope when serialization fails", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(truncateMiddleForModel(circular)).toEqual({
      error: "Result could not be serialized.",
    });
  });

  it("detects only valid truncated envelopes", () => {
    expect(
      isTruncatedForModel({ truncated: true, totalChars: 30_000, preview: "x" }),
    ).toBe(true);
    expect(isTruncatedForModel({ truncated: true, preview: "x" })).toBe(false);
    expect(isTruncatedForModel({ truncated: false, totalChars: 10, preview: "x" })).toBe(
      false,
    );
    expect(isTruncatedForModel(null)).toBe(false);
    expect(isTruncatedForModel("truncated")).toBe(false);
  });
});

describe("modelResourcesPolicyFromMcpProfile", () => {
  const allOn = { list: true, templates: true, read: true, omitUiFromLists: true };

  it("turns every tool on for a client without the setting", () => {
    expect(modelResourcesPolicyFromMcpProfile(undefined)).toEqual(allOn);
    expect(modelResourcesPolicyFromMcpProfile({ profileVersion: 1 })).toEqual(
      allOn
    );
  });

  it("needs an explicit true per operation once set, and hides ui:// by default", () => {
    expect(
      modelResourcesPolicyFromMcpProfile({ modelResources: { list: true } })
    ).toEqual({
      list: true,
      templates: false,
      read: false,
      omitUiFromLists: true,
    });
    expect(
      modelResourcesPolicyFromMcpProfile({
        modelResources: { ...allOn, omitUiFromLists: false },
      })
    ).toEqual({ ...allOn, omitUiFromLists: false });
  });

  it("lets no part of the setting change another part", async () => {
    const keys = ["list", "templates", "read", "omitUiFromLists"] as const;
    const read = (modelResources: unknown) =>
      modelResourcesPolicyFromMcpProfile({ modelResources });
    const report = await checkProperty(
      (draw) => {
        const setting: Record<string, unknown> = {};
        for (const key of keys) {
          const value = draw.pick(["missing", true, false, "true", null]);
          if (value !== "missing") setting[key] = value;
        }
        const policy = read(setting);
        for (const key of keys) {
          // Alone, a part gives the same answer as next to any other parts.
          expect(policy[key]).toBe(read({ [key]: setting[key] })[key]);
          draw.saw(`${key} ${policy[key] ? "on" : "off"}`);
        }
      },
      { runs: 200, seed: 42, maxMs: 1_000 },
    );
    for (const key of keys) {
      expect(report.saw[`${key} on`]).toBeGreaterThan(0);
      expect(report.saw[`${key} off`]).toBeGreaterThan(0);
    }
  });
});
