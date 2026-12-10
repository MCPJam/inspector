/**
 * Checkpoint 1: the feature inventory. Features only unread pages describe
 * come first, each with Keep or Remove; the rest can have their surfaces
 * changed, be removed, or be added by hand with a link to a page that
 * describes them.
 */
import { useState, type Dispatch, type FormEvent } from "react";
import { Plus, TriangleAlert, Undo2, X } from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@mcpjam/design-system/alert";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import { Checkbox } from "@mcpjam/design-system/checkbox";
import { FieldError } from "@mcpjam/design-system/field-error";
import { Input } from "@mcpjam/design-system/input";
import { Label } from "@mcpjam/design-system/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@mcpjam/design-system/table";
import { cn } from "@/lib/utils";
import { CheckpointGroup, DecisionItem } from "./decision-list";
import {
  summarizeInventory,
  type InventoryAction,
  type InventoryDraft,
  type InventoryRow,
} from "./inventory-draft";
import type { ReportView } from "./report-api";
import { countOf, linkLabel, normalizeWebAddress } from "./report-format";
import {
  SURFACES,
  SURFACE_LABEL,
  SectionHeading,
  SourceLink,
  SourcesTable,
  SubHeading,
} from "./report-parts";
import { COVERAGE_SECTION } from "./report-status";

function SearchOutcomeNotice({ report }: { report: ReportView }) {
  const inventory = report.inventory;
  const unread = (report.sources ?? []).filter(
    (source) => source.status !== "read",
  );
  if (inventory?.outcome === "by_hand") {
    return (
      <Alert layout="detailed" tone="warning" data-testid="search-by-hand">
        <TriangleAlert data-slot="alert-icon" aria-hidden />
        <AlertTitle className="text-sm">
          Add the features from {linkLabel(report.website)} by hand
        </AlertTitle>
        <AlertDescription className="text-sm text-foreground">
          {inventory.outcomeReason ? `${inventory.outcomeReason} ` : null}
          Add each feature the report should cover, with a link to a page that
          describes it.
        </AlertDescription>
      </Alert>
    );
  }
  if (inventory?.outcome === "partial") {
    return (
      <Alert layout="detailed" tone="warning" data-testid="search-partial">
        <TriangleAlert data-slot="alert-icon" aria-hidden />
        <AlertTitle className="text-sm">
          The search didn't read every page
        </AlertTitle>
        <AlertDescription className="text-sm text-foreground">
          {inventory.outcomeReason ? `${inventory.outcomeReason} ` : null}
          {unread.length > 0
            ? `It didn't read ${unread.map((source) => linkLabel(source.url)).join(", ")}. Features only those pages describe need a decision below.`
            : "Check the list for features it missed, and add them by hand."}
        </AlertDescription>
      </Alert>
    );
  }
  return null;
}

function FeatureRow({
  row,
  removed,
  dispatch,
}: {
  row: InventoryRow;
  removed: boolean;
  dispatch: Dispatch<InventoryAction>;
}) {
  return (
    <TableRow
      className={cn("hover:bg-transparent", removed && "text-muted-foreground")}
      data-testid={`inventory-row-${row.key}`}
      data-removed={removed || undefined}
    >
      <TableCell className="pl-3 align-top whitespace-normal">
        <span className={cn("font-medium", removed && "line-through")}>
          {row.name}
        </span>
        {row.addedByHand ? (
          <Badge variant="outline" className="ml-2 font-normal">
            Added by hand
          </Badge>
        ) : null}
        {row.description ? (
          <p className="text-xs text-muted-foreground">{row.description}</p>
        ) : null}
      </TableCell>
      {SURFACES.map((surface) => (
        <TableCell key={surface} className="text-center align-top">
          <Checkbox
            checked={row.surfaces.includes(surface)}
            disabled={removed}
            onCheckedChange={() =>
              dispatch({ type: "toggle_surface", key: row.key, surface })
            }
            aria-label={`${row.name} on the ${SURFACE_LABEL[surface]}`}
          />
        </TableCell>
      ))}
      <TableCell className="max-w-64 align-top">
        <ul className="space-y-0.5">
          {row.sources.map((source) => (
            <li key={source.url} className="flex min-w-0">
              <SourceLink url={source.url} />
            </li>
          ))}
        </ul>
      </TableCell>
      <TableCell className="pr-3 text-right align-top">
        {removed ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => dispatch({ type: "restore", key: row.key })}
            aria-label={`Undo removing ${row.name}`}
          >
            <Undo2 className="size-3.5" aria-hidden />
            Undo
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => dispatch({ type: "remove", key: row.key })}
            aria-label={`Remove ${row.name}`}
          >
            <X className="size-3.5" aria-hidden />
            Remove
          </Button>
        )}
      </TableCell>
    </TableRow>
  );
}

/** Adds a feature by hand. A link to a page that describes it is required. */
function AddFeatureForm({
  onAdd,
}: {
  onAdd: (name: string, sourceUrl: string) => void;
}) {
  const [name, setName] = useState("");
  const [link, setLink] = useState("");
  const [errors, setErrors] = useState<{ name?: string; link?: string }>({});
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const url = normalizeWebAddress(link);
    const next = {
      name: name.trim() ? undefined : "Enter the feature's name.",
      link: url
        ? undefined
        : link.trim()
          ? "Enter a source link, such as https://example.com/help."
          : "Add a link to a page that describes the feature.",
    };
    setErrors(next);
    if (next.name || next.link || !url) return;
    onAdd(name.trim(), url);
    setName("");
    setLink("");
  };
  return (
    <form
      onSubmit={submit}
      noValidate
      className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_auto] sm:items-start"
      data-testid="add-feature"
    >
      <div className="space-y-1.5">
        <Label
          htmlFor="feature-name"
          className={errors.name ? "text-destructive" : undefined}
        >
          Feature
        </Label>
        <Input
          id="feature-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          aria-invalid={Boolean(errors.name)}
          aria-describedby={errors.name ? "feature-name-error" : undefined}
        />
        <FieldError id="feature-name-error">{errors.name}</FieldError>
      </div>
      <div className="space-y-1.5">
        <Label
          htmlFor="feature-link"
          className={errors.link ? "text-destructive" : undefined}
        >
          Source link
        </Label>
        <Input
          id="feature-link"
          value={link}
          inputMode="url"
          placeholder="https://"
          onChange={(event) => setLink(event.target.value)}
          aria-invalid={Boolean(errors.link)}
          aria-describedby={errors.link ? "feature-link-error" : undefined}
        />
        <FieldError id="feature-link-error">{errors.link}</FieldError>
      </div>
      <Button type="submit" variant="outline" className="sm:mt-6">
        <Plus className="size-4" aria-hidden />
        Add feature
      </Button>
    </form>
  );
}

export function InventoryEditor({
  report,
  draft,
  dispatch,
}: {
  report: ReportView;
  draft: InventoryDraft;
  dispatch: Dispatch<InventoryAction>;
}) {
  const summary = summarizeInventory(draft);
  const byHand = report.inventory?.outcome === "by_hand";
  const sources = report.sources ?? [];
  return (
    <section className="space-y-6" data-testid="inventory-editor">
      <div className="space-y-4">
        <SectionHeading
          n={COVERAGE_SECTION}
          title="Coverage"
          status={byHand ? "Needs an inventory" : "In review"}
        />
        <SearchOutcomeNotice report={report} />
      </div>

      {summary.flagged.length > 0 ? (
        <CheckpointGroup
          title={summary.pending > 0 ? "Needs a decision" : "Decisions"}
          count={summary.pending || undefined}
          testId="inventory-decisions"
        >
          <div className="space-y-2">
            {summary.flagged.map((row) => (
              <DecisionItem
                key={row.key}
                testId={`decide-${row.key}`}
                title={row.name}
                value={draft.decisions[row.key]}
                options={[
                  { value: "keep", label: "Keep" },
                  { value: "remove", label: "Remove" },
                ]}
                onChange={(value) =>
                  dispatch({ type: "decide", key: row.key, value })
                }
                decidedText={(value) =>
                  value === "keep"
                    ? "Kept in the inventory"
                    : "Removed from the inventory"
                }
              >
                Check this feature against the unread pages{" "}
                {row.sources.map((source) => linkLabel(source.url)).join(", ")}.
              </DecisionItem>
            ))}
          </div>
        </CheckpointGroup>
      ) : null}

      <CheckpointGroup
        title={byHand ? "Inventory" : "Ready to approve"}
        count={
          summary.listed.filter((row) => !draft.removed.includes(row.key))
            .length
        }
        hint={`${countOf(summary.kept.length, "feature")}, ${summary.onMcp} on the MCP server. Personas and goals are drafted for the features on the MCP server.`}
        testId="inventory-ready"
      >
        {summary.listed.length > 0 ? (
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
                  <TableHead>Sources</TableHead>
                  <TableHead className="w-28 pr-3 text-right">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {summary.listed.map((row) => (
                  <FeatureRow
                    key={row.key}
                    row={row}
                    removed={draft.removed.includes(row.key)}
                    dispatch={dispatch}
                  />
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            No features yet. Add the ones the report should cover.
          </p>
        )}
        <AddFeatureForm
          onAdd={(name, sourceUrl) =>
            dispatch({ type: "add", name, sourceUrl })
          }
        />
      </CheckpointGroup>

      {sources.length > 0 ? (
        <div>
          <SubHeading>Links</SubHeading>
          <SourcesTable sources={sources} />
        </div>
      ) : null}
    </section>
  );
}
