/**
 * Reading both browsers' accessibility trees, and finding claude.ai's Apps in
 * one recorded from a live claude.ai page.
 *
 * Evidence: fixture (a recorded tree), not a live vendor.
 */
import { describe, expect, it } from "vitest";
import { parseA11yTree, walkA11y } from "../a11y-tree";
import { claudeAppFrames } from "../claude-web";
import { CLAUDE_APP_TREE } from "./claude-app-tree.fixture";
import { chatgptAppFrames } from "../chatgpt-web";
import { CHATGPT_APP_TREE } from "./chatgpt-app-tree.fixture";

describe("parseA11yTree", () => {
  it("reads roles, names, values, refs and nesting from Playwright's tree", () => {
    const nodes = [...walkA11y(parseA11yTree(CLAUDE_APP_TREE))];
    expect(nodes.find((node) => node.ref === "f6e305")).toMatchObject({
      role: "textbox",
      name: "Edit message",
      text: "Draw it again",
    });
    expect(nodes.find((node) => node.ref === "f6e159")).toMatchObject({
      role: "heading",
      name: "Claude responded: I've drawn it.",
    });
    expect(nodes.find((node) => node.ref === "f6e190")?.text).toBe("· create_view");
    const proxy = nodes.find((node) => node.ref === "f6e222")!;
    expect(proxy.children.map((node) => node.ref)).toEqual(["f12e2"]);
  });

  it("reads the hosted browser's tree the same way", () => {
    const [nav] = parseA11yTree(
      ['- navigation "Primary"', '  - link "Docs" [ref=e1 url=https://x.test/docs]', '  - button "Sign in" [disabled ref=e2]'].join(
        "\n",
      ),
    );
    expect(nav!.children.map((node) => [node.role, node.name, node.ref])).toEqual([
      ["link", "Docs", "e1"],
      ["button", "Sign in", "e2"],
    ]);
  });
});

describe("claudeAppFrames", () => {
  it("finds each App's own frame and the tool its card names, and nothing of claude.ai's", () => {
    const apps = claudeAppFrames(parseA11yTree(CLAUDE_APP_TREE));
    expect(apps).toHaveLength(1);
    expect(apps[0]!.toolName).toBe("create_view");
    expect(apps[0]!.root.ref).toBe("f12e2");
    const refs = [...walkA11y([apps[0]!.root])].map((node) => node.ref);
    expect(refs).toContain("f14e10");
    expect(refs).not.toContain("f6e150");
  });

  it("finds none on a page without one", () => {
    expect(claudeAppFrames(parseA11yTree('- main [ref=e1]:\n  - button "Edit" [ref=e2]'))).toEqual([]);
  });
});

describe("chatgptAppFrames", () => {
  it("finds the App's own frame, and nothing of ChatGPT's, with no tool name to go on", () => {
    const apps = chatgptAppFrames(parseA11yTree(CHATGPT_APP_TREE));
    expect(apps).toHaveLength(1);
    // ChatGPT names the tool's title ("Draw Diagram"), not the tool, so a step runs on the newest App.
    expect(apps[0]!.toolName).toBeUndefined();
    expect(apps[0]!.root.ref).toBe("f26e2");
    const refs = [...walkA11y([apps[0]!.root])].map((node) => node.ref);
    expect(refs).toContain("f27e10");
    expect(refs).not.toContain("f21e671");
  });

  it("finds none on a page without one", () => {
    expect(chatgptAppFrames(parseA11yTree('- main [ref=e1]:\n  - button "Edit message" [ref=e2]'))).toEqual([]);
  });
});
