import { AlertTriangle, Clock, Key, Trash2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@mcpjam/design-system/cn";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@mcpjam/design-system/table";
import { describeApiKeyExpiry } from "@/lib/api-key-expiry";
import type { ApiKey } from "@/lib/apis/web/api-keys";

export function keyLabel(key: ApiKey): string {
  return key.name ?? key.id;
}

export function ownerLabel(key: ApiKey): string {
  return key.owner
    ? `${key.owner.name} · ${key.owner.email}`
    : "Unknown user (account removed)";
}

function KeyExpiry({ expiresAt }: { expiresAt?: string | null }) {
  const { label, state } = describeApiKeyExpiry(expiresAt);
  const Icon = state === "active" ? Clock : AlertTriangle;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-xs",
        state === "expired"
          ? "text-[color:color-mix(in_oklch,var(--destructive)_70%,var(--foreground))]"
          : state === "expiring" || state === "none"
            ? "text-[color:color-mix(in_oklch,var(--warning)_38%,var(--foreground))] dark:text-warning"
            : "text-foreground/80",
      )}
      data-testid="api-key-expiry"
      data-expiry-state={state}
    >
      <Icon className="size-3.5 shrink-0" aria-hidden />
      {label}
    </span>
  );
}

interface ApiKeyInventoryProps {
  keys: ApiKey[];
  organizationScope: boolean;
  organizationNames: ReadonlyMap<string, string>;
  onRevoke: (key: ApiKey) => void;
}

export function ApiKeyInventory({
  keys,
  organizationScope,
  organizationNames,
  onRevoke,
}: ApiKeyInventoryProps) {
  return (
    <div className="@container overflow-hidden rounded-md border border-border">
      <Table
        role="table"
        aria-label={organizationScope ? "Organization keys" : "Your keys"}
        className="block @xl:table @xl:table-fixed"
      >
        <TableHeader
          role="rowgroup"
          className="sr-only bg-muted/30 text-xs @xl:not-sr-only @xl:table-header-group"
        >
          <TableRow role="row" className="hover:bg-transparent">
            <TableHead role="columnheader" scope="col" className="w-1/4 pl-10">
              Name
            </TableHead>
            <TableHead role="columnheader" scope="col" className="w-1/4">
              {organizationScope ? "Owner" : "Organization"}
            </TableHead>
            <TableHead role="columnheader" scope="col" className="w-1/5">
              Key
            </TableHead>
            <TableHead role="columnheader" scope="col">
              Expiry
            </TableHead>
            <TableHead role="columnheader" scope="col" className="w-12">
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody role="rowgroup" className="block @xl:table-row-group">
          {keys.map((key) => (
            <TableRow
              role="row"
              key={key.id}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-start px-3 py-2 @xl:table-row"
            >
              <TableCell
                role="cell"
                className="col-start-1 row-start-1 px-0 py-1 whitespace-normal @xl:px-3 @xl:py-2"
              >
                <div className="flex items-start gap-2.5">
                  <Key
                    className="mt-0.5 size-4 shrink-0 text-primary"
                    aria-hidden
                  />
                  <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
                    {key.name ?? "Unnamed key"}
                  </span>
                </div>
              </TableCell>
              <TableCell
                role="cell"
                className={cn(
                  "col-start-1 px-0 py-0.5 pl-6.5 text-xs whitespace-normal text-foreground/80 [overflow-wrap:anywhere] @xl:p-2",
                  organizationScope && !key.owner && "italic",
                )}
              >
                {organizationScope
                  ? ownerLabel(key)
                  : (organizationNames.get(key.organizationId ?? "") ??
                    key.organizationId ??
                    "Organization unavailable")}
              </TableCell>
              <TableCell
                role="cell"
                className="col-start-1 px-0 py-0.5 pl-6.5 whitespace-normal @xl:p-2"
              >
                <code className="rounded border border-border bg-muted/30 px-1.5 py-0.5 text-xs [overflow-wrap:anywhere]">
                  {key.obfuscated_value ?? key.id}
                </code>
              </TableCell>
              <TableCell
                role="cell"
                className="col-start-1 px-0 py-0.5 pl-6.5 whitespace-normal @xl:p-2"
              >
                <KeyExpiry expiresAt={key.expires_at} />
              </TableCell>
              <TableCell
                role="cell"
                className="col-start-2 row-start-1 p-0 text-right @xl:pr-3"
              >
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-8 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  aria-label={`Revoke ${keyLabel(key)}`}
                  onClick={() => onRevoke(key)}
                >
                  <Trash2 className="size-3.5" aria-hidden />
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
