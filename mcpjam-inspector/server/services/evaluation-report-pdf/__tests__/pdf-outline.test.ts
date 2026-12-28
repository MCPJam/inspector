import { describe, expect, it } from "vitest";
import { decodePdfString, pdfOutlinePages } from "../pdf-outline.js";

/** A PDF's object table in the shape Chromium writes it, without streams. */
function pdf(...objects: string[]): Uint8Array {
  const body = objects
    .map((object, index) => `${index + 1} 0 obj\n${object}\nendobj`)
    .join("\n");
  return new Uint8Array(Buffer.from(`%PDF-1.4\n${body}\n%%EOF`, "latin1"));
}

describe("decodePdfString", () => {
  it("reads literal strings and their escapes", () => {
    expect(decodePdfString("(1 Key findings)")).toBe("1 Key findings");
    expect(decodePdfString("(a \\(b\\) c\\\\d\\nend)")).toBe("a (b) c\\d\nend");
    expect(decodePdfString("(caf\\351)")).toBe("café");
  });

  it("reads hex strings, as UTF-16 when they start with a byte order mark", () => {
    expect(decodePdfString("<313020546F6F6C>")).toBe("10 Tool");
    expect(
      decodePdfString("<FEFF0039002000530065007300730069006F006E2019>"),
    ).toBe("9 Session’");
    // A stray odd byte is dropped rather than misread.
    expect(decodePdfString("<FEFF004100>")).toBe("A");
  });
});

describe("pdfOutlinePages", () => {
  it("maps each outline title to its page in page-tree order", () => {
    const outline = pdfOutlinePages(
      pdf(
        "<< /Type /Catalog /Pages 2 0 R /Outlines 6 0 R >>",
        // The tree lists page 5 before page 4, so 5 is the first page.
        "<< /Type /Pages /Kids [5 0 R 3 0 R] /Count 3 >>",
        "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 3 0 R >>",
        "<< /Type /Page /Parent 2 0 R >>",
        "<< /Type /Outlines /First 7 0 R /Last 8 0 R >>",
        "<< /Title (1  Key\nfindings) /Dest [4 0 R /XYZ 0 800 0] /Parent 6 0 R >>",
        "<< /Title <FEFF003200200052006500730075006C00740073> /Dest [5 0 R /XYZ 0 800 0] >>",
        "<< /Title (1 Key findings) /Dest [5 0 R /XYZ 0 800 0] >>",
      ),
    );
    expect(outline.get("2 Results")).toBe(1);
    // The first entry for a title wins, with its whitespace folded.
    expect(outline.get("1 Key findings")).toBe(2);
    expect(outline.size).toBe(2);
  });

  it("finds nothing in a PDF without an outline", () => {
    expect(
      pdfOutlinePages(
        pdf("<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [] >>"),
      ).size,
    ).toBe(0);
  });
});
