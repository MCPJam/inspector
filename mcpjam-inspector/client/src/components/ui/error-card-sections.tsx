export function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
      {children}
    </div>
  );
}

/**
 * One item is a statement; several are a list. Bulleting a single sentence
 * makes a definite answer look like the first of several guesses.
 */
export function SectionBody({ items }: { items: string[] }) {
  if (items.length === 1) {
    return <p className="mt-1 leading-relaxed text-foreground">{items[0]}</p>;
  }
  return (
    <ul className="mt-1 list-disc space-y-1 pl-4 text-foreground">
      {items.map((item, idx) => (
        <li key={idx} className="leading-relaxed">
          {item}
        </li>
      ))}
    </ul>
  );
}

/**
 * `break-words`, never `break-all`. `break-all` splits inside words at the
 * exact column the box ends, which turned "Reconnect" into "R / econnect" and
 * made ordinary prose look like corrupted output.
 */
export function MonoBlock({ children }: { children: React.ReactNode }) {
  // Ligatures off: a script's `!=` must not render as `≠`.
  return (
    <div className="mt-1 whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-muted-foreground [font-variant-ligatures:none]">
      {children}
    </div>
  );
}
