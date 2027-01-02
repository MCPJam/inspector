/** Pieces the report's numbered sections share. */
import type { ReactNode } from "react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@mcpjam/design-system/table";
import type {
  EvaluationReport,
  EvaluationReportLink,
} from "@mcpjam/sdk/contract";
import { cn } from "@/lib/utils";
import { ProductLink } from "../report-parts";
export {
  sectionAnchor as reportSectionAnchor,
  SubHeading,
  Prose,
} from "../report-parts";

/** What a section body draws from: the version's document and its project. */
export type ReportSectionBodyProps = {
  document: EvaluationReport;
  /** The report's project, for product links. */
  projectId: string;
};

/** A link to the run, session or check an item came from. */
export function EvidenceLink({
  projectId,
  links,
  kind,
  children,
}: {
  projectId: string;
  links: readonly EvaluationReportLink[];
  /** Which of the item's links to follow. */
  kind: EvaluationReportLink["kind"];
  children: ReactNode;
}) {
  const link = links.find((candidate) => candidate.kind === kind);
  return link ? (
    <ProductLink projectId={projectId} link={link}>
      {children}
    </ProductLink>
  ) : null;
}

/** Label and value pairs, one per line. */
export function FactList({ rows }: { rows: readonly [string, ReactNode][] }) {
  if (rows.length === 0) return null;
  return (
    <dl className="grid max-w-[68ch] grid-cols-[11rem_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export type Column = {
  head: string;
  /** Right-aligned, for counts. */
  numeric?: boolean;
};

/** A read-only table: hairline rows, counts right-aligned. */
export function ReportTable({
  columns,
  rows,
  footer,
  label,
}: {
  columns: readonly Column[];
  rows: readonly { key: string; cells: ReactNode[] }[];
  /** A totals row, set in medium weight. */
  footer?: ReactNode[];
  label?: string;
}) {
  const cell = (index: number, extra?: string) =>
    cn(
      "whitespace-normal",
      index === 0 && "pl-3",
      index === columns.length - 1 && "pr-3",
      columns[index]?.numeric && "text-right tabular-nums",
      extra,
    );
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <Table aria-label={label}>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {columns.map((column, i) => (
              <TableHead key={column.head} className={cell(i)}>
                {column.head}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.key} className="hover:bg-transparent">
              {row.cells.map((value, i) => (
                <TableCell key={columns[i]?.head ?? i} className={cell(i)}>
                  {value}
                </TableCell>
              ))}
            </TableRow>
          ))}
          {footer ? (
            <TableRow className="font-medium hover:bg-transparent">
              {footer.map((value, i) => (
                <TableCell key={columns[i]?.head ?? i} className={cell(i)}>
                  {value}
                </TableCell>
              ))}
            </TableRow>
          ) : null}
        </TableBody>
      </Table>
    </div>
  );
}
