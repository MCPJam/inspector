import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { JsonHighlighter } from "../json-highlighter";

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
});
