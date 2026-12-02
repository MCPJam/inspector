import { describe, expect, it } from "vitest";
import { evalTraceSpanZ } from "../eval-trace";
import { scrubSkillUri, toolSkillSpanField } from "../tool-skill";

const toolFor = (skill: unknown) => ({ _skillForInput: () => skill });

describe("toolSkillSpanField", () => {
  it("is empty for a tool with no _skillForInput", () => {
    expect(toolSkillSpanField({ execute: () => "x" }, { name: "a" })).toEqual(
      {},
    );
    expect(toolSkillSpanField(undefined, {})).toEqual({});
    expect(toolSkillSpanField(null, {})).toEqual({});
  });

  it("passes the call's input to the tool", () => {
    const tool = {
      _skillForInput: (input: { name: string }) => ({ name: input.name }),
    };
    expect(toolSkillSpanField(tool, { name: "deploy" })).toEqual({
      skill: { name: "deploy" },
    });
  });

  it("keeps text members and drops the rest", () => {
    expect(
      toolSkillSpanField(
        toolFor({
          name: "refunds",
          uri: "skill://acme/refunds/SKILL.md",
          serverId: 7,
          resource: "",
          description: "prose",
        }),
        {},
      ),
    ).toEqual({
      skill: { name: "refunds", uri: "skill://acme/refunds/SKILL.md" },
    });
  });

  it("is empty when neither a name nor a URI is left", () => {
    expect(toolSkillSpanField(toolFor(undefined), {})).toEqual({});
    expect(toolSkillSpanField(toolFor("refunds"), {})).toEqual({});
    expect(
      toolSkillSpanField(toolFor({ serverId: "s1", resource: "a.md" }), {}),
    ).toEqual({});
    // A URI that does not parse is left out, and with it the whole field.
    expect(
      toolSkillSpanField(toolFor({ uri: "skill:// bad", serverId: "s1" }), {}),
    ).toEqual({});
  });

  it("removes user info, query and fragment from the URI", () => {
    expect(
      toolSkillSpanField(
        toolFor({
          uri: "skill://me:secret@acme/refunds/SKILL.md?token=abc#intro",
          serverId: "s1",
        }),
        {},
      ),
    ).toEqual({
      skill: { uri: "skill://acme/refunds/SKILL.md", serverId: "s1" },
    });
  });

  it("scrubs a path shaped like a URI and keeps a relative one as passed", () => {
    const resource = (path: string) =>
      toolSkillSpanField(toolFor({ name: "refunds", resource: path }), {}).skill
        ?.resource;
    expect(resource("skill://acme/refunds/a.md?x=1#y")).toBe(
      "skill://acme/refunds/a.md",
    );
    expect(resource("scripts/../run.py")).toBe("scripts/../run.py");
    expect(resource("https://u:p@host/a")).toBe("https://host/a");
    expect(resource("skill:// bad")).toBeUndefined();
  });
});

describe("scrubSkillUri", () => {
  it("leaves a clean URI as it was", () => {
    expect(scrubSkillUri("skill://demo/good/SKILL.md")).toBe(
      "skill://demo/good/SKILL.md",
    );
  });

  it("refuses what does not parse", () => {
    expect(scrubSkillUri("not a uri")).toBeUndefined();
  });
});

describe("the client's Zod mirror", () => {
  it("strips skill: no screen reads it", () => {
    const parsed = evalTraceSpanZ.parse({
      id: "s",
      name: "loadSkill",
      category: "tool",
      startMs: 0,
      endMs: 1,
      skill: { name: "refunds" },
    });
    expect(parsed).not.toHaveProperty("skill");
  });
});
