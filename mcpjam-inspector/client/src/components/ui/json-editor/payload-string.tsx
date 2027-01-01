import { createContext, useContext, useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";

function isBase64Blob(text: string, key?: string) {
  const labeled = /(?:^blob$|base64$|^b64$)/i.test(key ?? "");
  if (text.length < (labeled ? 4 : 8)) return false;
  if (!labeled && text.length < 128 && !text.endsWith("=")) return false;
  const encoded = text.includes("\n") ? text.replace(/[\r\n]/g, "") : text;
  if (encoded.length < 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
    return false;
  if (encoded.endsWith("=")) return encoded.length % 4 === 0;
  if (encoded.length % 4 === 1) return false;
  if (labeled) return true;

  // Unpadded base64 shares its alphabet with ordinary words and IDs.
  // Prefer leaving ambiguous strings visible, including long hex digests.
  return (
    encoded.length >= 128 &&
    /[A-Za-z]/.test(encoded) &&
    /[0-9+/]/.test(encoded) &&
    /[^a-fA-F0-9]/.test(encoded)
  );
}

// Recognize HTML fragments without parsing untrusted markup or treating XML as HTML.
const htmlTags = new Set(
  `a abbr address area article aside audio b base bdi bdo blockquote body br button canvas
   caption cite code col colgroup data datalist dd del details dfn dialog div dl dt em embed
   fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hgroup hr html i
   iframe img input ins kbd label legend li link main map mark menu meta meter nav noscript
   object ol optgroup option output p picture pre progress q rp rt ruby s samp script search
   section select slot small source span strong style sub summary sup table tbody td template
   textarea tfoot th thead time title tr track u ul var video wbr`.split(/\s+/),
);

export function payloadStringKind(value: string, key?: string) {
  const text = value.trim();
  if (/^data:(?:[\w.+-]+\/[\w.+-]+)?(?:;[^,]*)?,/i.test(text))
    return "Data URI";
  if (!text.startsWith("<")) return isBase64Blob(text, key) ? "Base64" : null;

  let markup = text.replace(/^<\?xml\b[^>]*\?>\s*/i, "");
  while (markup.startsWith("<!--")) {
    const end = markup.indexOf("-->");
    if (end < 0) return null;
    markup = markup.slice(end + 3).trimStart();
  }
  if (/^<!doctype\s+svg\b/i.test(markup)) return "SVG";
  if (/^<!doctype\s+html\b/i.test(markup)) return "HTML";
  const tag = /^<([a-z][a-z0-9]*)(?=[\s/>])[^>]*>/i
    .exec(markup)?.[1]
    .toLowerCase();
  if (tag === "svg") return "SVG";
  return tag && htmlTags.has(tag) ? "HTML" : null;
}

type Folds = { collapsed: boolean; exceptions: Set<string> };

export function usePayloadStringFolds() {
  const [folds, setFolds] = useState<Folds>(() => ({
    collapsed: true,
    exceptions: new Set(),
  }));
  return useMemo(
    () => ({
      ...folds,
      setAll: (collapsed: boolean) =>
        setFolds({ collapsed, exceptions: new Set() }),
      toggle: (path: string) =>
        setFolds((prev) => {
          const exceptions = new Set(prev.exceptions);
          if (exceptions.has(path)) exceptions.delete(path);
          else exceptions.add(path);
          return { ...prev, exceptions };
        }),
    }),
    [folds],
  );
}

export const PayloadStringFolds = createContext<ReturnType<
  typeof usePayloadStringFolds
> | null>(null);

export function PayloadString({
  value,
  path,
  keyName,
}: {
  value: string;
  path: string;
  keyName?: string;
}) {
  const folds = useContext(PayloadStringFolds);
  const enabled = folds !== null;
  const kind = useMemo(
    () => (enabled ? payloadStringKind(value, keyName) : null),
    [enabled, value, keyName],
  );
  const collapsed =
    folds && kind && folds.collapsed !== folds.exceptions.has(path);
  return (
    <>
      {folds && kind && (
        <button
          type="button"
          aria-label={`${collapsed ? "Expand" : "Collapse"} ${kind} at ${path}`}
          aria-expanded={!collapsed}
          className="inline-flex items-center gap-1 rounded px-1 align-middle text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={(event) => {
            event.stopPropagation();
            folds.toggle(path);
          }}
        >
          <ChevronRight
            className="json-collapse-toggle size-3"
            data-state={collapsed ? "closed" : "open"}
          />
          {collapsed && `${kind} · ${value.length.toLocaleString()} chars`}
        </button>
      )}
      {!collapsed && (
        <span className="json-string">{JSON.stringify(value)}</span>
      )}
    </>
  );
}
