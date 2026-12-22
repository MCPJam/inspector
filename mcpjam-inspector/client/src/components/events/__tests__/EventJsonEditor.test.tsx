import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { EventJsonEditor } from "../SubscribeForm";

it("focuses the named test editor when its visible label is clicked", () => {
  render(
    <>
      <EventJsonEditor label="Arguments JSON" value="{}" onChange={vi.fn()} />
      <EventJsonEditor
        label="Test event data"
        showLabel
        value="{}"
        onChange={vi.fn()}
      />
    </>,
  );

  fireEvent.click(screen.getByText("Test event data"));
  expect(screen.getByRole("textbox", { name: "Test event data" })).toHaveFocus();
});
