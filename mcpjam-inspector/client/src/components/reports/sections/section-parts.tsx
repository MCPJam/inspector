/** Pieces the report's numbered sections share. */
import type { ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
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
import { useReportLinkResolver } from "../report-links";

/** What a section body draws from: the version's document and its project. */
export type ReportSectionBodyProps = {
  document: EvaluationReport;
  /** The report's project, for product links. */
  projectId: string;
};

/** The anchor the contents rail links a numbered section to. */
export const reportSectionAnchor = (n: number) => `report-section-${n}`;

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
  const resolve = useReportLinkResolver(projectId);
  const link = links.find((candidate) => candidate.kind === kind);
  const target = link ? resolve(link) : null;
  if (!target) return null;
  return (
    <a
      href={target.href}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        target.open();
      }}
      className="inline-flex items-center gap-0.5 text-sm font-medium text-foreground underline-offset-4 hover:underline"
    >
      {children}
      <ArrowUpRight className="size-3.5" aria-hidden />
    </a>
  );
}

export function SectionHeading({ n, title }: { n: number; title: string }) {
  return (
    <div
      id={reportSectionAnchor(n)}
      className="flex scroll-mt-6 items-baseline gap-3 border-b border-border/60 pb-2"
    >
      <span className="w-5 shrink-0 text-sm tabular-nums text-muted-foreground">
        {n}
      </span>
      <h2
        id={`${reportSectionAnchor(n)}-title`}
        className="text-lg font-semibold tracking-tight text-foreground"
      >
        {title}
      </h2>
    </div>
  );
}

export function SubHeading({ children }: { children: ReactNode }) {
  return (
    <h3 className="mt-6 mb-2 text-sm font-semibold text-foreground">
      {children}
    </h3>
  );
}

export function Prose({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <p className={cn("mt-3 max-w-[68ch] text-sm leading-6", className)}>
      {children}
    </p>
  );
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
