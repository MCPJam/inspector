import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, describe, expect, it } from "vitest";
import { acmeNotesReport } from "@/shared/__fixtures__/evaluation-report";
import {
  evaluationReportPrintHtml,
  printSectionTitle,
} from "@/shared/evaluation-report-print";
import { REPORT_SECTIONS } from "@/shared/evaluation-report-sections";
import { isChromiumInstalled } from "../../../utils/browser-rendering-setup.js";
import {
  closeHeadlessChromium,
  withStaticPage,
} from "../../headless-chromium.js";
import { pdfOutlinePages } from "../pdf-outline.js";
import { renderEvaluationReportPdf } from "../render.js";

const PUBLISHED_AT = 1_765_360_000_000;

/** The PDF's objects, which Chromium writes as plain dictionaries. */
function pdfObjects(pdf: Uint8Array): string[] {
  const text = Buffer.from(pdf).toString("latin1");
  return [...text.matchAll(/\d+ 0 obj\b([\s\S]*?)\bendobj\b/g)].map(
    ([, body]) => body ?? "",
  );
}

// CI's inspector job installs Chromium; elsewhere there is nothing to print.
const chromium = await isChromiumInstalled();

describe.skipIf(!chromium)("renderEvaluationReportPdf", () => {
  afterAll(() => closeHeadlessChromium());

  it("prints a static document with every font embedded", async () => {
    const pdf = await renderEvaluationReportPdf(acmeNotesReport(), {
      version: 2,
      publishedAt: PUBLISHED_AT,
    });
    expect(pdf).not.toBeNull();
    expect(Buffer.from(pdf!.subarray(0, 5)).toString("latin1")).toBe("%PDF-");

    const objects = pdfObjects(pdf!);
    const pages = objects.filter((body) => /\/Type\s*\/Page\b/.test(body));
    // The cover, the contents and at least one page of sections.
    expect(pages.length).toBeGreaterThanOrEqual(3);
    // Nothing to click or run: no link annotations, actions or outline.
    for (const body of objects) {
      expect(body).not.toMatch(/\/Subtype\s*\/Link\b|\/URI\b|\/JavaScript\b/);
      expect(body).not.toMatch(/\/Type\s*\/Outlines\b/);
    }
    const fonts = objects.filter((body) =>
      /\/Type\s*\/FontDescriptor\b/.test(body),
    );
    expect(fonts.length).toBeGreaterThan(0);
    for (const body of fonts) expect(body).toMatch(/\/FontFile[23]?\s/);
    const names = fonts.map((body) => /\/FontName\s*\/(\S+)/.exec(body)?.[1]);
    expect(names.some((name) => /InstrumentSans/.test(name ?? ""))).toBe(true);
    expect(names.some((name) => /JetBrainsMono/.test(name ?? ""))).toBe(true);
  }, 120_000);

  it("finds the page each numbered section starts on", async () => {
    const report = acmeNotesReport();
    const html = evaluationReportPrintHtml(report, {
      version: 2,
      publishedAt: PUBLISHED_AT,
      fontFaceCss: "",
    });
    const pdf = await withStaticPage(null, async (context) => {
      const page = await context.newPage();
      await page.setContent(html);
      return page.pdf({ format: "A4", outline: true, tagged: true });
    });
    const outline = pdfOutlinePages(pdf!);
    const starts = REPORT_SECTIONS.map(({ n, title }) =>
      outline.get(printSectionTitle(n, title)),
    );
    // After the cover and the contents, in order.
    expect(starts.every((page) => page !== undefined && page >= 3)).toBe(true);
    expect(starts).toEqual([...starts].sort((a, b) => a! - b!));
  }, 120_000);

  it("runs no script and fetches nothing, whatever the page asks for", async () => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(request.url ?? "");
      response.end("body{color:red}");
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as AddressInfo;
    try {
      const title = await withStaticPage(null, async (context) => {
        const page = await context.newPage();
        await page.setContent(
          `<title>static</title>
           <link rel="stylesheet" href="http://127.0.0.1:${port}/style.css">
           <img src="http://127.0.0.1:${port}/image.png">
           <script>document.title = "ran"</script>`,
        );
        return page.title();
      });
      expect(title).toBe("static");
      expect(requests).toEqual([]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }, 120_000);
});
