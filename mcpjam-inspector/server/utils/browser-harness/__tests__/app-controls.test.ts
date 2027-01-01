import { describe, expect, it, vi } from "vitest";
import { MAX_APP_TEXT_CHARS, readAppScreenText } from "../app-controls";

const harnessShowing = (tree: string) => ({
  captureSnapshot: vi.fn(async () => ({ mode: "a11y" as const, tree, elements: [], capturedAt: 0 })),
});

describe("readAppScreenText", () => {
  it("keeps the app's text and drops every field's value", async () => {
    // As Playwright's ARIA snapshot shows a filled form, password included.
    const tree = [
      '- heading "Flights to Lima" [level=2]',
      "- list:",
      "  - listitem:",
      "    - text: LA2045 · $412",
      '    - button "Select LA2045"',
      '- textbox "Loyalty PIN": s3cr3t-pin',
      '- textbox "Name": "Ana: Torres"',
      "- textbox: unnamed-value",
      '- spinbutton "Bags": "2"',
      '- combobox "Seat":',
      '  - option "12A" [selected]',
      '- searchbox "Find \\"x\\": y" [disabled]: typed query',
    ].join("\n");

    const text = await readAppScreenText(harnessShowing(tree), "tc-1");

    expect(text).toBe([
      '- heading "Flights to Lima" [level=2]',
      "- list:",
      "  - listitem:",
      "    - text: LA2045 · $412",
      '    - button "Select LA2045"',
      '- textbox "Loyalty PIN"',
      '- textbox "Name"',
      "- textbox",
      '- spinbutton "Bags"',
      '- combobox "Seat"',
      '  - option "12A" [selected]',
      '- searchbox "Find \\"x\\": y" [disabled]',
    ].join("\n"));
    for (const value of ["s3cr3t-pin", "Torres", "unnamed-value", "typed query"]) {
      expect(text).not.toContain(value);
    }
  });

  it("drops a field's value that the snapshot prints on a line of its own", async () => {
    // As Playwright 1.63 prints a field with a placeholder: the value is a `text` child.
    const tree = [
      '- textbox "PIN":',
      "  - /placeholder: Enter PIN",
      "  - text: hunter2-value",
      '- textbox "Notes":',
      "  - /placeholder: Type notes",
      '  - text: "line one: secret"',
      '- paragraph: "Order total: 49 USD"',
      "- list:",
      "  - listitem:",
      "    - text: LA2045 · $412",
    ].join("\n");

    const text = await readAppScreenText(harnessShowing(tree), "tc-1");

    expect(text).toBe([
      '- textbox "PIN"',
      "  - /placeholder: Enter PIN",
      '- textbox "Notes"',
      "  - /placeholder: Type notes",
      '- paragraph: "Order total: 49 USD"',
      "- list:",
      "  - listitem:",
      "    - text: LA2045 · $412",
    ].join("\n"));
    for (const value of ["hunter2-value", "line one"]) expect(text).not.toContain(value);
  });

  it("drops a field's value when its name makes the snapshot quote the key", async () => {
    // As Playwright 1.63 prints a name with a colon and a space, a hash or an apostrophe.
    const tree = [
      "- 'textbox \"Account: PIN\"':",
      "  - /placeholder: Enter PIN",
      "  - text: quoted-placeholder-val",
      "- 'textbox \"Account: Name\"': quoted-inline-val",
      "- 'textbox \"it''s: x\"': apostrophe-inline-val",
      "- 'textbox \"it''s: y\"':",
      "  - text: apostrophe-placeholder-val",
      "- 'textbox \"Disabled: x\" [disabled]': disabled-inline-val",
      "- 'spinbutton \"Qty: n\"': \"77\"",
      "- 'button \"Pay: 49 USD\"'",
    ].join("\n");

    const text = await readAppScreenText(harnessShowing(tree), "tc-1");

    expect(text).toBe([
      "- 'textbox \"Account: PIN\"'",
      "  - /placeholder: Enter PIN",
      "- 'textbox \"Account: Name\"'",
      "- 'textbox \"it''s: x\"'",
      "- 'textbox \"it''s: y\"'",
      "- 'textbox \"Disabled: x\" [disabled]'",
      "- 'spinbutton \"Qty: n\"'",
      "- 'button \"Pay: 49 USD\"'",
    ].join("\n"));
    for (const value of ["quoted-placeholder-val", "quoted-inline-val", "apostrophe-", "disabled-inline-val", "77"]) {
      expect(text).not.toContain(value);
    }
  });

  it("cuts long text and says so", async () => {
    const text = await readAppScreenText(harnessShowing(`- text: ${"a".repeat(MAX_APP_TEXT_CHARS * 2)}`), "tc-1");
    expect(text.length).toBeLessThan(MAX_APP_TEXT_CHARS + 20);
    expect(text.endsWith("… [cut]")).toBe(true);
  });

  it("scrubs a secret the app shows before cutting, so no part of it is left at the cut", async () => {
    const secret = "pin-7d2f9c41";
    const prefix = "- text: ";
    // The secret straddles the cut.
    const tree = `${prefix}${"a".repeat(MAX_APP_TEXT_CHARS - prefix.length - 4)}${secret} and more`;
    const scrub = (text: string) => text.replaceAll(secret, "{{secret:PIN}}");

    const text = await readAppScreenText(harnessShowing(tree), "tc-1", scrub);

    expect(text).not.toContain(secret.slice(0, 4));
    expect(text.endsWith("{{se\n… [cut]")).toBe(true);
  });
});
