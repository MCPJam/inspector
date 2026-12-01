import {
  templateLiterals,
  templateMayMatch,
} from "../../src/mcp-conformance/checks/resource-templates.js";

describe("templateLiterals", () => {
  it.each([
    ["test://items/{id}", ["test://items/", ""]],
    ["{+uri}", ["", ""]],
    ["a{x}b{y}c", ["a", "b", "c"]],
    ["{v0}{v1}/", ["", "", "/"]],
    ["a{x{y}b", ["a", "b"]],
    ["plain://text", ["plain://text"]],
    ["a{unclosed", ["a{unclosed"]],
  ])("splits %s", (template, literals) => {
    expect(templateLiterals(template)).toEqual(literals);
  });

  it("splits many unmatched braces in linear time", () => {
    const template = "{".repeat(200_000);
    const startedAt = Date.now();
    expect(templateLiterals(template)).toEqual([template]);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });
});

describe("templateMayMatch", () => {
  const uri = "mcpjam-conformance://missing/123";
  it.each([
    ["{+uri}", true],
    ["mcpjam-conformance://{path}", true],
    ["mcpjam-conformance://missing/{id}", true],
    ["{scheme}://missing/{id}", true],
    ["test://items/{id}", false],
    [`${"{v}".repeat(25)}/`, false],
    ["{".repeat(50_000), false],
  ])("%s matches the made-up URI: %s", (template, expected) => {
    expect(templateMayMatch(template, uri)).toBe(expected);
  });
});
