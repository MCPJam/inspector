import { Check } from "lucide-react";
import { getCatalogHost } from "@mcpjam/sdk/host-compat";
import { useHostCatalog } from "@/lib/host-compat/use-host-catalog";
import { formatVerifiedAt } from "../../verified-at";
import { cn } from "@/lib/utils";

interface HostVerifiedAtStampProps {
  /** Catalog host id the client is built from (`draft.hostStyle`). */
  hostStyle: string;
  className?: string;
}

const stampPillClass =
  "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11.5px] font-medium leading-tight";

export function HostVerifiedAtStamp({
  hostStyle,
  className,
}: HostVerifiedAtStampProps) {
  const catalogState = useHostCatalog();
  if (hostStyle === "mcpjam") return null;
  // Whichever catalog we ended up with, live or bundled fallback — Host
  // Compare reads it the same way, and a date that disagrees with the table
  // is worse than a date from the fallback. `catalog` is null only while
  // loading or after a hard failure.
  const catalogHost = catalogState.catalog
    ? getCatalogHost(catalogState.catalog, hostStyle)
    : undefined;
  const verifiedAt = catalogHost?.verifiedAt;
  if (verifiedAt === undefined || !Number.isFinite(verifiedAt)) return null;

  const formatted = formatVerifiedAt(verifiedAt);

  return (
    <span
      data-testid="host-verified-at-stamp"
      title={`Last checked ${formatted}`}
      className={cn(
        stampPillClass,
        "tabular-nums border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
        className,
      )}
    >
      <Check className="size-3.5 shrink-0" aria-hidden />
      Verified {formatted}
    </span>
  );
}
