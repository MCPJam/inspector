import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { JsonHighlighter, JsonText } from "../json-highlighter";

describe("JsonHighlighter search matches", () => {
  it("keeps JSON token colors around active and inactive search matches", () => {
    const content = '{"name":"value"}';
    const { container } = render(
      <JsonHighlighter
        content={content}
        searchMatches={[
          { start: 2, end: 6, index: 0, active: false },
          { start: 9, end: 14, index: 1, active: true },
        ]}
      />,
    );

    const matches = container.querySelectorAll("[data-match-index]");
    expect(matches).toHaveLength(2);
    expect(matches[0]).toHaveTextContent("name");
    expect(matches[0]).toHaveClass("text-inherit");
    expect(matches[0]?.closest(".json-key")).toBeTruthy();
    expect(matches[1]).toHaveTextContent("value");
    expect(matches[1]).toHaveClass("text-inherit");
    expect(matches[1]?.closest(".json-string")).toBeTruthy();
    expect(matches[1]).toHaveAttribute("data-active", "true");
  });

  it("renders many sorted matches across JSON tokens", () => {
    const content = JSON.stringify(
      Array.from({ length: 64 }, (_, index) => ({ needle: `needle-${index}` })),
    );
    const searchMatches = [];
    let start = 0;
    while ((start = content.indexOf("needle", start)) >= 0) {
      searchMatches.push({
        start,
        end: start + "needle".length,
        index: searchMatches.length,
        active: false,
      });
      start += "needle".length;
    }

    const { container } = render(
      <JsonHighlighter content={content} searchMatches={searchMatches} />,
    );

    expect(container.querySelectorAll("[data-search-match]")).toHaveLength(
      searchMatches.length,
    );
  });
});

describe("JsonText", () => {
  it("preserves the exact text without nesting copy controls in clickable rows", () => {
    const text = '  {"count": 2, "title": "<img src=x>", "items": [false, null]}';
    const { container } = render(<button type="button"><JsonText text={text} /></button>);
    expect(container.textContent).toBe(text);
    expect(container.querySelector(".json-key")).toHaveTextContent('"count"');
    expect(container.querySelector("img, button button")).toBeNull();
  });

  it("keeps prose and oversized messages intact without creating token spans", () => {
    for (const text of ["Error 404", JSON.stringify(["x".repeat(100_000)])]) {
      const { container } = render(<JsonText text={text} />);
      expect(container.textContent).toBe(text);
      expect(container.childElementCount).toBe(0);
    }
  });
});
