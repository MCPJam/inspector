/**
 * The evaluation report's numbered sections, in reading order. The live
 * report page's contents rail, the reader and the print document use the same
 * numbers and titles.
 */
export const REPORT_SECTIONS = [
  { n: 1, title: "Key findings" },
  { n: 2, title: "Results by client" },
  { n: 3, title: "Findings" },
  { n: 4, title: "Tool errors by cause" },
  { n: 5, title: "Session analysis" },
  { n: 6, title: "Coverage" },
  { n: 7, title: "Personas and goals" },
  { n: 8, title: "Protocol conformance" },
  { n: 9, title: "Server revision" },
  { n: 10, title: "Test data and exclusions" },
  { n: 11, title: "Methodology" },
] as const;

export type ReportSectionNumber = (typeof REPORT_SECTIONS)[number]["n"];
