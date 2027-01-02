import { useId, useMemo, useRef, useState } from "react";
import { CheckIcon, ChevronDownIcon, Search, X } from "lucide-react";
import { cn } from "../cn";
import { Input } from "./input";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

export interface SearchableSelectOption {
  value: string;
  label: string;
}

export interface SearchableSelectProps {
  options: readonly SearchableSelectOption[];
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
  ariaInvalid?: boolean;
  ariaDescribedBy?: string;
  triggerClassName?: string;
  contentClassName?: string;
  align?: "start" | "center" | "end";
  /** Disable portalling when rendered inside a modal Dialog so clicks are not swallowed. */
  inModal?: boolean;
  dataTestId?: string;
}

export function SearchableSelect({
  options,
  value,
  onValueChange,
  placeholder = "Select…",
  searchPlaceholder = "Search…",
  emptyMessage = "No matches found.",
  disabled = false,
  id,
  ariaLabel,
  ariaInvalid,
  ariaDescribedBy,
  triggerClassName,
  contentClassName,
  align = "start",
  inModal = false,
  dataTestId,
}: SearchableSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const listboxId = useId();

  const scrollOptionIntoView = (index: number) => {
    optionRefs.current[index]?.scrollIntoView?.({ block: "nearest" });
  };

  const selectedOption = useMemo(
    () => options.find((option) => option.value === value) ?? null,
    [options, value],
  );

  const normalizedQuery = query.trim().toLowerCase();
  const visibleOptions = useMemo(
    () =>
      normalizedQuery
        ? options.filter((option) =>
            option.label.toLowerCase().includes(normalizedQuery),
          )
        : options,
    [options, normalizedQuery],
  );

  const clampedActiveIndex =
    visibleOptions.length === 0
      ? -1
      : Math.min(Math.max(activeIndex, 0), visibleOptions.length - 1);
  const activeOption =
    clampedActiveIndex >= 0 ? visibleOptions[clampedActiveIndex] : null;
  const activeOptionId = activeOption
    ? `${listboxId}-option-${clampedActiveIndex}`
    : undefined;

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      const selectedIdx = options.findIndex((option) => option.value === value);
      setActiveIndex(selectedIdx >= 0 ? selectedIdx : 0);
    } else {
      setQuery("");
      setActiveIndex(0);
    }
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={open ? listboxId : undefined}
          aria-label={ariaLabel}
          aria-invalid={ariaInvalid}
          aria-describedby={ariaDescribedBy}
          data-testid={dataTestId}
          data-placeholder={!selectedOption ? "" : undefined}
          disabled={disabled}
          onKeyDown={(event) => {
            if (
              !open &&
              (event.key === "ArrowDown" || event.key === "ArrowUp")
            ) {
              event.preventDefault();
              handleOpenChange(true);
            }
          }}
          className={cn(
            "border-input data-[placeholder]:text-muted-foreground [&_svg:not([class*='text-'])]:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/30 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:bg-input/30 dark:hover:bg-input/50 flex h-9 w-fit items-center justify-between gap-2 rounded-md border bg-transparent px-3 py-2 text-sm whitespace-nowrap shadow-xs transition-[color,box-shadow] outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-50",
            triggerClassName,
          )}
        >
          <span className="min-w-0 truncate">
            {selectedOption ? selectedOption.label : placeholder}
          </span>
          <ChevronDownIcon className="size-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align={align}
        sideOffset={4}
        portalled={!inModal}
        className={cn("w-64 p-1.5", contentClassName)}
      >
        {options.length > 0 ? (
          <div className="relative p-1 pb-1.5">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3.5 top-1/2 size-3 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) {
                  return;
                }
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  if (visibleOptions.length > 0) {
                    const nextIndex =
                      clampedActiveIndex + 1 < visibleOptions.length
                        ? clampedActiveIndex + 1
                        : 0;
                    setActiveIndex(nextIndex);
                    scrollOptionIntoView(nextIndex);
                  }
                  return;
                }
                if (event.key === "ArrowUp") {
                  event.preventDefault();
                  if (visibleOptions.length > 0) {
                    const nextIndex =
                      clampedActiveIndex > 0
                        ? clampedActiveIndex - 1
                        : visibleOptions.length - 1;
                    setActiveIndex(nextIndex);
                    scrollOptionIntoView(nextIndex);
                  }
                  return;
                }
                if (event.key === "Enter") {
                  event.preventDefault();
                  if (activeOption) {
                    onValueChange(activeOption.value);
                    handleOpenChange(false);
                  }
                }
              }}
              placeholder={searchPlaceholder}
              type="search"
              role="searchbox"
              aria-label={searchPlaceholder}
              aria-controls={listboxId}
              aria-activedescendant={activeOptionId}
              autoComplete="off"
              spellCheck={false}
              className="h-8 w-full border-border bg-background pl-7 pr-8 text-xs leading-4 text-foreground placeholder:text-muted-foreground/70 md:text-xs [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden"
            />
            {query ? (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setActiveIndex(0);
                }}
                aria-label="Clear search"
                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            ) : null}
          </div>
        ) : null}
        <div
          id={listboxId}
          role="listbox"
          className="max-h-60 space-y-0.5 overflow-y-auto"
        >
          {visibleOptions.length === 0 ? (
            <p className="px-2 py-2 text-xs text-muted-foreground">
              {emptyMessage}
            </p>
          ) : (
            visibleOptions.map((option, index) => {
              const selected = option.value === value;
              const active = index === clampedActiveIndex;
              return (
                <button
                  key={option.value}
                  ref={(node) => {
                    optionRefs.current[index] = node;
                  }}
                  id={`${listboxId}-option-${index}`}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => {
                    onValueChange(option.value);
                    handleOpenChange(false);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left text-sm outline-hidden transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground",
                    active && "bg-accent text-accent-foreground",
                    selected && "font-medium",
                    selected && !active && "bg-accent/50",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">
                    {option.label}
                  </span>
                  {selected ? (
                    <CheckIcon className="size-4 shrink-0 text-primary" />
                  ) : null}
                </button>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
