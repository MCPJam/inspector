/**
 * Clients slot of the environment composer — the primary fan-out axis.
 *
 * Dashed-pill-plus-popover language shared with the other slots. `max === 1`
 * makes it a single-select (picking replaces the current client and closes),
 * for surfaces that run in exactly one environment.
 */
import { useMemo, useState } from "react";
import { useConvexAuth } from "convex/react";
import { ChevronDown, Plus, UserPlus, Users } from "lucide-react";
import { CreateHostDialog } from "@/components/hosts/CreateHostDialog";
import { Checkbox } from "@mcpjam/design-system/checkbox";
import { Label } from "@mcpjam/design-system/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@mcpjam/design-system/popover";
import {
  targetProductCapReason,
  type TargetBudgetContext,
} from "@/components/environment-composer/environment-stack";
import { useHostList } from "@/hooks/useClients";
import { useWebClientsEnabled } from "@/hooks/useWebClientsEnabled";
import { pickableHosts } from "@/lib/web-accounts/clients";
import { resolveHostLogo } from "@/lib/host-logo";
import { clientDisplayName } from "@/lib/client-display-name";
import { cn } from "@/lib/utils";
import { HostChipLogo } from "@/components/hosts/host-chip";

export function ClientsPill({
  projectId,
  value,
  onChange,
  max,
  disabled,
  testId,
  inModal = false,
  budget,
  actionLabel,
  showSelection = false,
}: {
  projectId: string;
  value: string[];
  onChange: (next: string[]) => void;
  /** Cap on the fan-out. `1` switches the pill to single-select. */
  max: number;
  disabled?: boolean;
  testId?: string;
  /** Product-cap context from the composer. Absent ⇒ `selected.length >= max`. */
  budget?: TargetBudgetContext;
  /** Table surfaces use the same picker as an explicit add-row action. */
  actionLabel?: string;
  /** Give each picked client its own visible name and icon. */
  showSelection?: boolean;
  /**
   * Render the popover INLINE rather than portalled, for callers inside a Radix
   * Dialog — a portalled popover lands outside the dialog, where the modal
   * overlay swallows every click. Same escape hatch, same name, as
   * `EnvironmentPicker` and `ServerPicker`.
   */
  inModal?: boolean;
}) {
  const { isAuthenticated } = useConvexAuth();
  const { hosts: listedHosts, isLoading } = useHostList({ isAuthenticated, projectId });
  const webClientsEnabled = useWebClientsEnabled();
  // A web client picked while its flag was on keeps its row, so it can be
  // unticked; it can't be picked again until the flag is back.
  const hosts = useMemo(
    () => pickableHosts(listedHosts, webClientsEnabled, value),
    [listedHosts, webClientsEnabled, value],
  );
  const [open, setOpen] = useState(false);
  const [showCreate, setShowCreate] = useState(false);

  const single = max === 1;
  const selected = value;
  const canSelectAnother =
    single ||
    (selected.length < max &&
      (budget == null ||
        (selected.length + 1) * budget.choiceCount <= budget.maxTargets));
  const selectedHosts = selected.map((hostId) => ({
    hostId,
    host: listedHosts.find((item) => item.hostId === hostId),
  }));
  const triggerLabel =
    (actionLabel ?? selected.length === 0)
      ? single
        ? "No client · pick one"
        : "No clients · pick some"
      : selectedHosts
          .map(({ hostId, host }) =>
            host ? clientDisplayName(host) : hostId.slice(0, 8),
          )
          .join(", ");

  const toggle = (hostId: string, checked: boolean) => {
    if (single) {
      // Picking REPLACES rather than being refused by the cap — a single-target
      // surface would otherwise need the user to deselect before reselecting.
      onChange(checked ? [hostId] : []);
      setOpen(false);
      return;
    }
    if (checked) {
      if (selected.includes(hostId) || !canSelectAnother) return;
      onChange([...selected, hostId]);
    } else {
      onChange(selected.filter((id) => id !== hostId));
    }
  };

  return (
    <>
      <Popover
      open={open}
      onOpenChange={(next) => {
        // CLOSE always goes through, even when disabled: a menu open at the
        // moment the strip becomes disabled (a commit starting) would otherwise
        // be stuck open with no way out.
        if (!next || !disabled) setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          data-testid={testId}
          aria-label="Clients"
          className={cn(
            "flex items-center gap-1 border text-foreground",
            "outline-none transition-colors",
            showSelection
              ? "min-h-9 w-full rounded-md border-input bg-transparent px-3 py-1.5 text-left shadow-xs hover:bg-muted/30 focus-visible:ring-[3px] focus-visible:ring-ring/50"
              : "h-8 max-w-[260px] shrink-0 rounded-full px-2",
            !showSelection &&
              (selected.length === 0
                ? "border-dashed border-border/60 bg-muted/30 hover:bg-muted/45"
                : "border-border/60 bg-muted/40 hover:bg-muted/60"),
            disabled && "cursor-not-allowed opacity-60",
          )}
        >
          {actionLabel ? (
            <UserPlus className="size-3.5 shrink-0 text-muted-foreground" />
          ) : selectedHosts.length > 0 && !showSelection ? (
            <span className="flex shrink-0 items-center -space-x-1">
              {selectedHosts.map(({ hostId, host }) => (
                <HostChipLogo
                  key={hostId}
                  logoSrc={resolveHostLogo(host ?? { name: hostId })}
                  name={host ? clientDisplayName(host) : hostId}
                  size="sm"
                  className="rounded-full ring-1 ring-background"
                />
              ))}
            </span>
          ) : selectedHosts.length === 0 ? (
            <Users className="size-3.5 shrink-0 text-muted-foreground" />
          ) : null}
          {showSelection && selectedHosts.length > 0 ? (
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium">
              {selectedHosts.map(({ hostId, host }) => {
                const name = host
                  ? clientDisplayName(host)
                  : hostId.slice(0, 8);
                return (
                  <span
                    key={hostId}
                    className="inline-flex min-w-0 items-center gap-1"
                  >
                    <HostChipLogo
                      logoSrc={resolveHostLogo(host ?? { name: hostId })}
                      name={name}
                      size="sm"
                    />
                    <span className="[overflow-wrap:anywhere]">{name}</span>
                  </span>
                );
              })}
            </span>
          ) : (
            <span className="min-w-0 flex-1 truncate text-xs font-medium">
              {triggerLabel}
            </span>
          )}
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="w-64 p-1"
        align="start"
        sideOffset={4}
        portalled={!inModal}
      >
        <div className="px-2 pb-1 pt-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
          {single ? "Client" : "Clients"}
        </div>
        {isLoading ? (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            Loading clients…
          </p>
        ) : hosts.length === 0 ? (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            No clients in this project yet.
          </p>
        ) : (
          <div className="max-h-64 space-y-0.5 overflow-y-auto">
            {hosts.map((host) => {
              const checked = selected.includes(host.hostId);
              const hostName = clientDisplayName(host);
              const hostLogo = resolveHostLogo(host);
              const productBlocked =
                !single &&
                !checked &&
                budget != null &&
                (selected.length + 1) * budget.choiceCount > budget.maxTargets;
              const capBlocked = !checked && !canSelectAnother;
              return (
                <Label
                  key={host.hostId}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-accent/30",
                    (capBlocked || disabled) &&
                      "cursor-not-allowed opacity-60 hover:bg-transparent",
                  )}
                  title={
                    productBlocked && budget
                      ? targetProductCapReason(
                          selected.length + 1,
                          budget.choiceCount,
                          budget.maxTargets,
                        )
                      : undefined
                  }
                >
                  <Checkbox
                    checked={checked}
                    onCheckedChange={(next) =>
                      toggle(host.hostId, next === true)
                    }
                    disabled={capBlocked || disabled}
                    aria-label={hostName}
                  />
                  <HostChipLogo logoSrc={hostLogo} name={hostName} size="sm" />
                  <span className="min-w-0 flex-1 truncate font-normal">
                    {hostName}
                  </span>
                </Label>
              );
            })}
          </div>
        )}
        <div className="pt-0.5">
          <button
            type="button"
            data-testid="clients-pill-add"
            onClick={() => {
              setOpen(false);
              setShowCreate(true);
            }}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground"
          >
            <Plus className="size-3.5 shrink-0 text-muted-foreground" />
            Add clients
          </button>
        </div>
      </PopoverContent>
      </Popover>
      <CreateHostDialog
        isOpen={showCreate}
        onClose={() => setShowCreate(false)}
        projectId={projectId}
        onCreated={(hostId) => {
          if (single) {
            onChange([hostId]);
            return;
          }
          if (!canSelectAnother || selected.includes(hostId)) return;
          onChange([...selected, hostId]);
        }}
      />
    </>
  );
}
