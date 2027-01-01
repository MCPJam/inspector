/**
 * A caller's `max-w-*` on DialogContent or AlertDialogContent must replace
 * the 512px default and keep the 1rem gutter. jsdom computes no layout, so
 * this checks the merged classes: before PUR-46 the base cap was `sm:`-
 * prefixed, tailwind-merge kept it next to an unprefixed override (which
 * lost on every viewport >= 640px), and dropped the gutter instead.
 */
// @vitest-environment jsdom
//
// Per FILE: this package's `tokens-parity` test reads `tokens.css` through
// `import.meta.url`, which jsdom turns into http: and `readFileSync` rejects.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "../components/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../components/dialog";

// The package has no setup file and no `globals`, so Testing Library cannot
// register its own auto-cleanup. Do it explicitly.
afterEach(cleanup);

const GUTTER = "w-[calc(100%-2rem)]";

function renderDialog(className?: string) {
  render(
    <Dialog open>
      <DialogContent className={className}>
        <DialogTitle>Title</DialogTitle>
        <DialogDescription>Body</DialogDescription>
      </DialogContent>
    </Dialog>,
  );
  return screen.getByRole("dialog");
}

function renderAlertDialog(className?: string) {
  render(
    <AlertDialog open>
      <AlertDialogContent className={className}>
        <AlertDialogTitle>Title</AlertDialogTitle>
        <AlertDialogDescription>Body</AlertDialogDescription>
      </AlertDialogContent>
    </AlertDialog>,
  );
  return screen.getByRole("alertdialog");
}

describe.each([
  ["DialogContent", renderDialog],
  ["AlertDialogContent", renderAlertDialog],
])("%s width", (_name, renderContent) => {
  it("defaults to 512px with the gutter", () => {
    const content = renderContent();
    expect(content).toHaveClass(GUTTER, "max-w-lg");
  });

  it("lets an unprefixed max-w-* replace the default and keeps the gutter", () => {
    const content = renderContent("max-w-2xl");
    expect(content).toHaveClass(GUTTER, "max-w-2xl");
    expect(content).not.toHaveClass("max-w-lg");
  });

  it("keeps the default below sm when the caller only sets sm:max-w-*", () => {
    const content = renderContent("sm:max-w-2xl");
    expect(content).toHaveClass(GUTTER, "max-w-lg", "sm:max-w-2xl");
  });
});
