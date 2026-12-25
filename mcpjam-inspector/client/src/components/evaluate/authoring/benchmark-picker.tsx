import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Checkbox } from "@mcpjam/design-system/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@mcpjam/design-system/dialog";

const limit = 8;

export function BenchmarkPicker({
  benchmarks,
  value,
  onChange,
}: {
  benchmarks: Array<{ id: string; name: string }>;
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  const [draft, setDraft] = useState<string[] | null>(null);
  const selected = (draft ?? []).filter((id) =>
    benchmarks.some((b) => b.id === id),
  );
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Dialog
        open={draft !== null}
        onOpenChange={(open) => setDraft(open ? value : null)}
      >
        <DialogTrigger asChild>
          <Button variant="outline" size="sm">
            <Plus />
            Add Benchmark
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Compare Benchmarks</DialogTitle>
            <DialogDescription>
              {benchmarks.length
                ? `Choose up to ${limit} Benchmarks to compare in Coverage.`
                : "Create a Benchmark in this project to compare Journeys."}
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[50vh] divide-y overflow-y-auto">
            {benchmarks.map(({ id, name }) => {
              const checked = selected.includes(id);
              return (
                <label
                  key={id}
                  className="flex items-center gap-3 py-3 text-sm wrap-anywhere"
                >
                  <Checkbox
                    checked={checked}
                    disabled={!checked && selected.length >= limit}
                    onCheckedChange={(next) =>
                      setDraft(
                        next
                          ? [...selected, id]
                          : selected.filter((item) => item !== id),
                      )
                    }
                  />
                  {name}
                </label>
              );
            })}
          </div>
          <DialogFooter>
            {selected.length > 0 ? (
              <Button
                className="sm:mr-auto"
                variant="ghost"
                onClick={() => setDraft([])}
              >
                Clear all
              </Button>
            ) : (
              benchmarks.length > 0 &&
              benchmarks.length <= limit && (
                <Button
                  className="sm:mr-auto"
                  variant="ghost"
                  onClick={() => setDraft(benchmarks.map((b) => b.id))}
                >
                  Select all
                </Button>
              )
            )}
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <DialogClose asChild>
              <Button onClick={() => onChange(selected)}>Apply</Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {value.map((id) => {
        const benchmark = benchmarks.find((item) => item.id === id);
        return (
          benchmark && (
            <Button
              key={id}
              size="sm"
              variant="secondary"
              className="max-w-full"
              aria-label={`Hide ${benchmark.name} column`}
              onClick={() => onChange(value.filter((item) => item !== id))}
            >
              <span className="truncate">{benchmark.name}</span>
              <X />
            </Button>
          )
        );
      })}
    </div>
  );
}
