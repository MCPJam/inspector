/**
 * Prints a published evaluation report version to PDF in headless Chromium,
 * from the static print document in `shared/evaluation-report-print.ts`.
 *
 * It prints twice. The first printing carries an outline, which records the
 * page each section heading landed on; the second fills those numbers into
 * the contents page, which keeps its size either way. Chromium numbers the
 * pages in the footer itself.
 *
 * The page runs no JavaScript and every request it makes is aborted
 * (`withStaticPage`): the report holds text from tools, servers and web
 * pages, and the document carries its fonts inline.
 */
import type { Page } from "playwright";
import type { EvaluationReport } from "@mcpjam/sdk/contract";
import {
  REPORT_SECTIONS,
  type ReportSectionNumber,
} from "@/shared/evaluation-report-sections";
import {
  evaluationReportPrintFooter,
  evaluationReportPrintHtml,
  printSectionTitle,
  type PrintOptions,
} from "@/shared/evaluation-report-print";
import { inlineFontFaceCss, withStaticPage } from "../headless-chromium.js";
import { pdfOutlinePages } from "./pdf-outline.js";

const RENDER_TIMEOUT_MS = 30_000;

const PRINT_FONT_FACES = [
  {
    family: "Instrument Sans",
    weight: 400,
    file: "@fontsource/instrument-sans/files/instrument-sans-latin-400-normal.woff2",
  },
  {
    family: "Instrument Sans",
    weight: 600,
    file: "@fontsource/instrument-sans/files/instrument-sans-latin-600-normal.woff2",
  },
  {
    family: "JetBrains Mono",
    weight: 400,
    file: "@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2",
  },
] as const;

async function print(
  page: Page,
  html: string,
  footer: string,
  outline: boolean,
): Promise<Uint8Array> {
  await page.setContent(html, { timeout: RENDER_TIMEOUT_MS });
  return page.pdf({
    format: "A4",
    margin: { top: "16mm", bottom: "18mm", left: "16mm", right: "16mm" },
    displayHeaderFooter: true,
    headerTemplate: "<span></span>",
    footerTemplate: footer,
    printBackground: true,
    outline,
    tagged: true,
  });
}

/** Where each numbered section starts, from a printing with an outline. */
function sectionPages(pdf: Uint8Array): Map<ReportSectionNumber, number> {
  const pages = pdfOutlinePages(pdf);
  const found = new Map<ReportSectionNumber, number>();
  for (const { n, title } of REPORT_SECTIONS) {
    const page = pages.get(printSectionTitle(n, title));
    if (page !== undefined) found.set(n, page);
  }
  return found;
}

/**
 * The version as a PDF, or null where this server has no Chromium. A
 * published version never changes, so the caller stores the file and serves
 * the same bytes on later exports.
 */
export async function renderEvaluationReportPdf(
  report: EvaluationReport,
  version: Pick<PrintOptions, "version" | "publishedAt">,
): Promise<Uint8Array | null> {
  return withStaticPage(null, async (context) => {
    const page = await context.newPage();
    const options: PrintOptions = {
      ...version,
      fontFaceCss: await inlineFontFaceCss(PRINT_FONT_FACES),
    };
    const footer = evaluationReportPrintFooter(report, options.fontFaceCss);
    const first = await print(
      page,
      evaluationReportPrintHtml(report, options),
      footer,
      true,
    );
    const pages = sectionPages(first);
    return print(
      page,
      evaluationReportPrintHtml(report, { ...options, pages }),
      footer,
      false,
    );
  });
}
