import { useEffect, useState, type ReactNode } from "react";

/** Use explicit buttons and Enter so search works in sandboxed App frames. */
export function LibrarySearch({ query, onSearch, onMore, busy, children }: {
  query: string; onSearch: (text: string) => void; onMore?: () => void; busy: boolean; children: ReactNode;
}) {
  const [text, setText] = useState(query);
  useEffect(() => setText(query), [query]);
  const submit = () => onSearch(text.trim());
  return <>
    <div role="search" className="report-library-search">
      <label>Find reports<input type="search" value={text} maxLength={120} placeholder="Report name or ID"
        onChange={e => setText(e.target.value)} onKeyDown={e => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
        }}/></label>
      <button type="button" onClick={submit}>Search reports</button>
    </div>
    {children}
    {onMore && <button type="button" disabled={busy} onClick={onMore}>Load more reports</button>}
  </>;
}
