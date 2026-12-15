import { Skeleton } from "@mcpjam/design-system/skeleton";

export function SwarmSessionListSkeleton({ grouped }: { grouped: boolean }) {
  return (
    <div aria-hidden="true" className="motion-reduce:[&_[data-slot=skeleton]]:animate-none">
      {grouped ? (
        <div className="border-b border-border px-3 py-2.5">
          <Skeleton className="h-3 w-2/3 bg-muted" />
        </div>
      ) : null}
      {Array.from({ length: 5 }, (_, index) => (
        <div key={index} className="flex h-14 items-center gap-3 px-3">
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-3 w-1/2 bg-muted" />
            <Skeleton className="h-2.5 w-4/5 bg-muted" />
          </div>
          <Skeleton className="h-2.5 w-6 bg-muted" />
        </div>
      ))}
    </div>
  );
}

export function SwarmSessionDetailSkeleton() {
  return (
    <div aria-hidden="true" className="motion-reduce:[&_[data-slot=skeleton]]:animate-none">
      <div className="flex items-center justify-between gap-4 border-b border-border px-4 py-3">
        <Skeleton className="h-4 w-1/3 max-w-48 bg-muted" />
        <Skeleton className="h-8 w-24 bg-muted" />
      </div>
      <div className="space-y-5 px-4 py-5 sm:px-6">
        <Skeleton className="h-8 w-full bg-muted" />
        <Skeleton className="ml-auto h-16 w-3/4 bg-muted" />
        <div className="w-4/5 space-y-2">
          <Skeleton className="h-3 w-full bg-muted" />
          <Skeleton className="h-3 w-5/6 bg-muted" />
          <Skeleton className="h-3 w-2/3 bg-muted" />
        </div>
      </div>
    </div>
  );
}
