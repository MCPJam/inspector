/** Pieces the report page's sections share. */
import type { ReactNode } from "react";
import { ArrowUpRight, Check, CircleAlert, Minus } from "lucide-react";
import type { EvaluationReportLink } from "@mcpjam/sdk/contract";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@mcpjam/design-system/table";
import { cn } from "@/lib/utils";
import type {
  ReportSource,
  ReportSourceStatus,
  ReportSurface,
} from "./report-api";
import { linkLabel } from "./report-format";
import { useReportLinkResolver } from "./report-links";
import { formatWhen } from "./report-status";

export const SURFACES: readonly ReportSurface[] = ["ui", "api", "mcp"];

export const SURFACE_LABEL: Record<ReportSurface, string> = {
  ui: "UI",
  api: "API",
  mcp: "MCP",
};

/** The anchor the contents rail links a numbered section to. */
export const sectionAnchor = (n: number) => `report-section-${n}`;

/** A numbered section's heading, with where the section stands. */
export function SectionHeading({
  n,
  title,
  status,
}: {
  n: number;
  title: string;
  status?: ReactNode;
}) {
  return (
    <div
      id={sectionAnchor(n)}
      className="flex scroll-mt-6 items-baseline gap-3 border-b border-border/60 pb-2"
    >
      <span className="w-5 shrink-0 text-sm tabular-nums text-muted-foreground">
        {n}
      </span>
      <h2
        id={`${sectionAnchor(n)}-title`}
        className="text-lg font-semibold tracking-tight text-foreground"
      >
        {title}
      </h2>
      {status ? (
        <span className="ml-auto text-xs text-muted-foreground">{status}</span>
      ) : null}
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
    <p
      className={cn(
        "max-w-[68ch] text-sm leading-6 text-foreground",
        className,
      )}
    >
      {children}
    </p>
  );
}

/** A link the report cites, shown as host and path. */
export function SourceLink({
  url,
  className,
}: {
  url: string;
  className?: string;
}) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className={cn(
        "min-w-0 truncate font-mono text-xs text-foreground underline-offset-2 hover:underline",
        className,
      )}
    >
      {linkLabel(url)}
    </a>
  );
}

/** A link to a run or session in the report's project, opened in the app. */
export function ProductLink({
  projectId,
  link,
  children,
}: {
  projectId: string;
  link: EvaluationReportLink;
  children: ReactNode;
}) {
  const target = useReportLinkResolver(projectId)(link);
  if (!target) return null;
  return (
    <a
      href={target.href}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        target.open();
      }}
      className="inline-flex w-fit items-center gap-0.5 text-sm font-medium text-foreground underline-offset-4 hover:underline"
    >
      {children}
      <ArrowUpRight className="size-3.5" aria-hidden />
    </a>
  );
}

const SOURCE_STATE: Record<
  ReportSourceStatus,
  { label: string; icon: ReactNode }
> = {
  read: {
    label: "Read",
    icon: <Check className="size-3.5 text-success" aria-hidden />,
  },
  unreadable: {
    label: "Couldn't read",
    icon: <CircleAlert className="size-3.5 text-warning" aria-hidden />,
  },
  not_read: {
    label: "Not read",
    icon: <Minus className="size-3.5 text-muted-foreground" aria-hidden />,
  },
};

/** Every link the coverage search found, with when each was read. */
export function SourcesTable({
  sources,
}: {
  sources: readonly ReportSource[];
}) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="pl-3">Page</TableHead>
            <TableHead className="w-48">Read</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sources.map((source) => {
            const state = SOURCE_STATE[source.status];
            return (
              <TableRow
                key={source.sourceId}
                className="hover:bg-transparent"
                data-source-state={source.status}
              >
                <TableCell className="max-w-0 pl-3">
                  {source.title ? (
                    <div className="truncate font-medium text-foreground">
                      {source.title}
                    </div>
                  ) : null}
                  <SourceLink
                    url={source.url}
                    className="block text-muted-foreground"
                  />
                </TableCell>
                <TableCell>
                  <span className="flex items-center gap-1.5 text-sm">
                    {state.icon}
                    {source.status === "read" && source.readAt
                      ? `Read ${formatWhen(source.readAt)}`
                      : state.label}
                  </span>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

/**
 * Where a later view of the report goes. Each slot names the work that fills
 * it, so the page says plainly what it can't show yet.
 */
export function ReportSlot({
  slot,
  title,
  children,
}: {
  /** Which later view this is, for tests and for the PR that fills it. */
  slot: "reader" | "history";
  title: string;
  children: ReactNode;
}) {
  return (
    <section
      className="space-y-1 rounded-lg border border-dashed border-border px-4 py-3 text-sm"
      data-testid={`report-slot-${slot}`}
      data-report-slot={slot}
    >
      <p className="font-medium text-foreground">{title}</p>
      <div className="text-muted-foreground">{children}</div>
    </section>
  );
}

/** A surface cell in a read-only feature table. */
function SurfaceMark({ on }: { on: boolean }) {
  return on ? (
    <Check className="mx-auto size-4 text-foreground" aria-label="Yes" />
  ) : (
    <span className="sr-only">No</span>
  );
}

/** Features by surface, read-only: the approved inventory. */
export function FeatureTable({
  features,
}: {
  features: readonly {
    key: string;
    name: string;
    surfaces: readonly ReportSurface[];
  }[];
}) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="pl-3">Feature</TableHead>
            {SURFACES.map((surface) => (
              <TableHead key={surface} className="w-14 text-center">
                {SURFACE_LABEL[surface]}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {features.map((feature) => (
            <TableRow key={feature.key} className="hover:bg-transparent">
              <TableCell className="pl-3 font-medium whitespace-normal">
                {feature.name}
              </TableCell>
              {SURFACES.map((surface) => (
                <TableCell key={surface} className="text-center">
                  <SurfaceMark on={feature.surfaces.includes(surface)} />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
