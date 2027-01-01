import { useRef } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AskAboutSelection, quoteIntoDraft } from "../ask-about-selection";

const onAsk = vi.fn();

function Chat() {
  const rootRef = useRef<HTMLDivElement>(null);
  return (
    <div ref={rootRef}>
      <AskAboutSelection rootRef={rootRef} onAsk={onAsk} />
      <p>My question</p>
      <div data-assistant-reply="">
        <p>First reply</p>
      </div>
      <div data-assistant-reply="">
        <p>Second reply</p>
      </div>
    </div>
  );
}

function select(from: string, to = from) {
  const start = screen.getByText(from).firstChild!;
  const end = screen.getByText(to).firstChild!;
  act(() => {
    document
      .getSelection()!
      .setBaseAndExtent(start, 0, end, end.textContent!.length);
  });
  fireEvent.pointerUp(document);
}

const button = () => screen.queryByRole("button", { name: "Ask about this" });

beforeEach(() => onAsk.mockReset());
afterEach(() => act(() => document.getSelection()!.removeAllRanges()));

describe("AskAboutSelection", () => {
  it("hands over the highlighted text and clears the highlight", () => {
    render(<Chat />);
    select("First reply");
    fireEvent.click(button()!);
    expect(onAsk).toHaveBeenCalledExactlyOnceWith("First reply");
    expect(document.getSelection()!.isCollapsed).toBe(true);
    // A browser announces the cleared selection itself; the test DOM does not.
    fireEvent(document, new Event("selectionchange"));
    expect(button()).toBeNull();
  });

  it("offers nothing on the user's own message or across two replies", () => {
    render(<Chat />);
    select("My question");
    expect(button()).toBeNull();
    select("First reply", "Second reply");
    expect(button()).toBeNull();
  });

  it("goes away on Escape and on scroll", () => {
    render(<Chat />);
    select("First reply");
    fireEvent.keyUp(document, { key: "Escape" });
    expect(button()).toBeNull();
    select("First reply");
    expect(button()).not.toBeNull();
    fireEvent.scroll(document);
    expect(button()).toBeNull();
  });
});

it("quotes every line and keeps what was already typed", () => {
  expect(quoteIntoDraft(" one\n\ntwo ", "why?")).toBe(
    "> one\n>\n> two\n\nwhy?",
  );
});
