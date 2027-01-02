// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { Badge } from "../components/badge";

afterEach(cleanup);

it("keeps the primary fill with no tone", () => {
  render(<Badge>New</Badge>);
  const badge = screen.getByText("New");
  expect(badge.className).toContain("bg-primary");
  expect(badge.dataset.tone).toBeUndefined();
});

it("tints a tone with the reading foreground, on the outline variant", () => {
  render(<Badge tone="warning">Needs review</Badge>);
  const badge = screen.getByText("Needs review");
  expect(badge.dataset.tone).toBe("warning");
  expect(badge.className).toContain("bg-warning/15");
  expect(badge.className).toContain("text-foreground");
  expect(badge.className).not.toContain("bg-primary");
});

it("keeps the destructive hue for danger text", () => {
  render(<Badge tone="danger">Failed</Badge>);
  const badge = screen.getByText("Failed");
  expect(badge.className).toContain("bg-destructive/10");
  expect(badge.className).toContain("text-destructive");
  expect(badge.className).not.toContain("text-foreground");
});
