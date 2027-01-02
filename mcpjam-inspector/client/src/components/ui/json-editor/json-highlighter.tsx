import { useState, useCallback, useMemo } from "react";
import { Copy, Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { copyToClipboard } from "@/lib/clipboard";
import { tokenizeJson } from "./json-syntax-highlighter";
import { TruncatableString } from "./truncatable-string";
import type { JsonSearchMatch } from "./types";

interface JsonHighlighterProps {
  interactive?: boolean;
  content: string;
  onCopy?: (value: string) => void;
  collapseStringsAfterLength?: number;
  searchMatches?: ReadonlyArray<JsonSearchMatch>;
}

const EMPTY_SEARCH_MATCHES: ReadonlyArray<JsonSearchMatch> = [];

interface CopyableValueProps {
  children: React.ReactNode;
  value: string;
  onCopy?: (value: string) => void;
}

function renderSearchMatches(segment: string, offset: number, matches: ReadonlyArray<JsonSearchMatch> = EMPTY_SEARCH_MATCHES) {
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let low = 0;
  let high = matches.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (matches[middle]!.end <= offset) low = middle + 1;
    else high = middle;
  }
  for (let index = low; index < matches.length; index++) {
    const match = matches[index]!;
    const start = Math.max(match.start, offset);
    const end = Math.min(match.end, offset + segment.length);
    if (match.start >= offset + segment.length) break;
    if (start >= end) continue;
    if (start > offset + cursor) parts.push(segment.slice(cursor, start - offset));
    parts.push(
      <mark
        key={`${match.index}-${start}`}
        data-search-match
        data-match-index={start === match.start ? match.index : undefined}
        data-active={String(match.active)}
        className={match.active ? "rounded bg-primary/35 text-inherit ring-2 ring-primary" : "rounded bg-primary/15 text-inherit"}
      >
        {segment.slice(start - offset, end - offset)}
      </mark>,
    );
    cursor = end - offset;
  }
  if (cursor < segment.length) parts.push(segment.slice(cursor));
  return parts;
}

function renderUntokenizedSegment(key: string, segment: string, offset: number, matches: ReadonlyArray<JsonSearchMatch> = []) {
  if (!segment) return null;

  return (
    <span key={key} className="json-punctuation">
      {renderSearchMatches(segment, offset, matches)}
    </span>
  );
}

function CopyableValue({ children, value, onCopy }: CopyableValueProps) {
  const [copied, setCopied] = useState(false);
  const [isHovered, setIsHovered] = useState(false);

  const handleCopy = useCallback(
    async (text: string) => {
      const success = await copyToClipboard(text);
      if (success) {
        setCopied(true);
        onCopy?.(text);
        setTimeout(() => setCopied(false), 1500);
      }
    },
    [onCopy],
  );

  return (
    <span
      className="relative group/copy"
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      {children}
      <button
        onClick={(e) => {
          e.stopPropagation();
          handleCopy(value);
        }}
        className={cn(
          "inline-flex items-center justify-center ml-1 p-0.5 rounded",
          "transition-all duration-150",
          "hover:bg-muted",
          isHovered || copied ? "opacity-100" : "opacity-0",
        )}
        style={{ verticalAlign: "middle" }}
      >
        {copied ? (
          <Check className="h-3 w-3 text-green-500" />
        ) : (
          <Copy className="h-3 w-3 text-muted-foreground/60 hover:text-muted-foreground" />
        )}
      </button>
    </span>
  );
}

// Helper to extract the full object/array content from a position
function extractObjectOrArray(content: string, startPos: number): string {
  const openChar = content[startPos];
  const closeChar = openChar === "{" ? "}" : "]";
  let depth = 1;
  let i = startPos + 1;
  let inString = false;
  let escape = false;

  while (i < content.length && depth > 0) {
    const char = content[i];

    if (escape) {
      escape = false;
    } else if (char === "\\") {
      escape = true;
    } else if (char === '"') {
      inString = !inString;
    } else if (!inString) {
      if (char === openChar) {
        depth++;
      } else if (char === closeChar) {
        depth--;
      }
    }
    i++;
  }

  return content.slice(startPos, i);
}

export const JSON_PREVIEW_HIGHLIGHT_LIMIT = 100_000;

// Inline previews are often inside a button. Keep the original text and
// spacing without adding copy buttons or extra keyboard stops.
export function JsonText({ text }: { text: string | undefined }) {
  // Like Chat UI's JsonView, avoid creating a span per token for large logs.
  if (!text || text.length > JSON_PREVIEW_HIGHLIGHT_LIMIT) return text;
  const first = text.trimStart()[0];
  if (first !== "{" && first !== "[") return text;
  return <JsonHighlighter content={text} interactive={false} />;
}

export function JsonHighlighter({
  content,
  interactive = true,
  onCopy,
  collapseStringsAfterLength,
  searchMatches = EMPTY_SEARCH_MATCHES,
}: JsonHighlighterProps) {
  const tokens = useMemo(() => tokenizeJson(content), [content]);
  const elements = useMemo(() => {
    const result: React.ReactNode[] = [];
    let lastIndex = 0;
    // Track when a key's value is an object/array
    let pendingObjectCopy: { start: number } | null = null;
    let isFirstStructural = true;

    // Helper to find the next value token (skip colon punctuation)
    const findNextValueToken = (startIndex: number) => {
      for (let j = startIndex + 1; j < tokens.length; j++) {
        const nextToken = tokens[j];
        if (nextToken.type === "punctuation" && nextToken.value === ":")
          continue;
        return nextToken;
      }
      return null;
    };

    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];

      // Add any whitespace between tokens
      if (token.start > lastIndex) {
        result.push(
          renderUntokenizedSegment(
            `ws-${lastIndex}`,
            content.slice(lastIndex, token.start),
            lastIndex,
            searchMatches,
          ),
        );
      }

      const className = `json-${token.type}`;

      if (!interactive) {
        result.push(
          <span key={token.start} className={className}>
            {content.slice(token.start, token.end)}
          </span>,
        );
        lastIndex = token.end;
        continue;
      }

      // Check if this key's value is an object or array
      if (token.type === "key") {
        const nextValueToken = findNextValueToken(i);
        if (
          nextValueToken &&
          nextValueToken.type === "punctuation" &&
          (nextValueToken.value === "{" || nextValueToken.value === "[")
        ) {
          // Mark that we need to add copy to the opening brace
          pendingObjectCopy = { start: nextValueToken.start };
        }
        // Render key without copy button
        result.push(
          <span key={`token-${i}`} className={className}>
            {renderSearchMatches(token.value, token.start, searchMatches)}
          </span>,
        );
        lastIndex = token.end;
        continue;
      }

      // Handle root-level opening brace/bracket (no preceding key)
      if (
        isFirstStructural &&
        token.type === "punctuation" &&
        (token.value === "{" || token.value === "[")
      ) {
        isFirstStructural = false;
        const objectContent = extractObjectOrArray(content, token.start);
        result.push(
          <CopyableValue
            key={`token-${i}`}
            value={objectContent}
            onCopy={onCopy}
          >
            <span className={className}>{renderSearchMatches(token.value, token.start, searchMatches)}</span>
          </CopyableValue>,
        );
        lastIndex = token.end;
        continue;
      }

      // Handle opening brace/bracket with pending object copy
      if (
        pendingObjectCopy &&
        token.type === "punctuation" &&
        (token.value === "{" || token.value === "[") &&
        token.start === pendingObjectCopy.start
      ) {
        const objectContent = extractObjectOrArray(content, token.start);
        pendingObjectCopy = null;
        result.push(
          <CopyableValue
            key={`token-${i}`}
            value={objectContent}
            onCopy={onCopy}
          >
            <span className={className}>{renderSearchMatches(token.value, token.start, searchMatches)}</span>
          </CopyableValue>,
        );
        lastIndex = token.end;
        continue;
      }

      // Determine if this token should be copyable (values only, not keys)
      const isCopyable =
        token.type === "string" ||
        token.type === "number" ||
        token.type === "boolean" ||
        token.type === "boolean-false" ||
        token.type === "null";

      // Get the raw value to copy (without quotes for strings)
      const getCopyValue = () => {
        if (token.type === "string") {
          // Remove surrounding quotes and unescape
          try {
            return JSON.parse(token.value);
          } catch {
            // If parsing fails, just remove quotes
            return token.value.slice(1, -1);
          }
        }
        return token.value;
      };

      // Use TruncatableString for strings when truncation is enabled
      if (token.type === "string" && collapseStringsAfterLength !== undefined) {
        const rawValue = getCopyValue();
        result.push(
          <TruncatableString
            key={`token-${i}`}
            value={rawValue}
            displayValue={token.value}
            maxLength={collapseStringsAfterLength}
            onCopy={onCopy}
            keyName={token.keyName}
            path={token.path}
          />,
        );
      } else if (isCopyable) {
        result.push(
          <CopyableValue
            key={`token-${i}`}
            value={getCopyValue()}
            onCopy={onCopy}
          >
            <span className={className}>{renderSearchMatches(token.value, token.start, searchMatches)}</span>
          </CopyableValue>,
        );
      } else {
        result.push(
          <span key={`token-${i}`} className={className}>
            {renderSearchMatches(token.value, token.start, searchMatches)}
          </span>,
        );
      }

      lastIndex = token.end;
    }

    // Add any remaining content
    if (lastIndex < content.length) {
      result.push(renderUntokenizedSegment(`ws-end`, content.slice(lastIndex), lastIndex, searchMatches));
    }

    return result;
  }, [content, onCopy, collapseStringsAfterLength, searchMatches, tokens, interactive]);

  return <>{elements}</>;
}
