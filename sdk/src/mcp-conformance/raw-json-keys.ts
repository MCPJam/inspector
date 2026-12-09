/**
 * Read the keys of one object in raw JSON text, as written. `JSON.parse`
 * keeps only the last of a repeated key, so a repeat shows only in the text.
 */

/** One `"key": value` of an object: the key decoded, where its value starts. */
interface Member {
  key: string;
  start: number;
}

const WHITESPACE = new Set([" ", "\t", "\n", "\r"]);

/** Walks JSON text without building values. Throws on text that is not JSON. */
class RawJsonReader {
  constructor(private readonly text: string) {}

  space(pos: number): number {
    while (pos < this.text.length && WHITESPACE.has(this.text[pos]!)) pos++;
    return pos;
  }

  /** Just past the closing quote of the string that starts at `pos`. */
  private stringEnd(pos: number): number {
    for (let at = pos + 1; at < this.text.length; at++) {
      if (this.text[at] === "\\") at++;
      else if (this.text[at] === '"') return at + 1;
    }
    throw new SyntaxError("Unterminated string");
  }

  private expect(pos: number, char: string): void {
    if (this.text[pos] !== char) {
      throw new SyntaxError(`Expected ${char} at ${pos}`);
    }
  }

  /** Just past the value that starts at `pos` (after any whitespace). */
  valueEnd(pos: number): number {
    pos = this.space(pos);
    const char = this.text[pos];
    if (char === '"') return this.stringEnd(pos);
    if (char === "{") return this.members(pos).end;
    if (char === "[") {
      pos = this.space(pos + 1);
      if (this.text[pos] === "]") return pos + 1;
      for (;;) {
        pos = this.space(this.valueEnd(pos));
        if (this.text[pos] === "]") return pos + 1;
        this.expect(pos, ",");
        pos++;
      }
    }
    // A number, true, false or null.
    const start = pos;
    while (pos < this.text.length && !/[\s,\]}]/.test(this.text[pos]!)) pos++;
    if (pos === start) throw new SyntaxError(`No value at ${start}`);
    return pos;
  }

  /** The members of the object that starts at `pos`, repeats included. */
  members(pos: number): { members: Member[]; end: number } {
    pos = this.space(pos);
    this.expect(pos, "{");
    const members: Member[] = [];
    pos = this.space(pos + 1);
    if (this.text[pos] === "}") return { members, end: pos + 1 };
    for (;;) {
      pos = this.space(pos);
      this.expect(pos, '"');
      const keyEnd = this.stringEnd(pos);
      // JSON.parse decodes escapes, so "name" and "name" are one key.
      const key = JSON.parse(this.text.slice(pos, keyEnd)) as string;
      pos = this.space(keyEnd);
      this.expect(pos, ":");
      const start = this.space(pos + 1);
      members.push({ key, start });
      pos = this.space(this.valueEnd(start));
      if (this.text[pos] === "}") return { members, end: pos + 1 };
      this.expect(pos, ",");
      pos++;
    }
  }
}

/**
 * The keys of the object at `path` in `text`, in the order written, a
 * repeated key once per time it is written. Along the path a repeated key is
 * followed to its last value, the one `JSON.parse` keeps. Undefined when the
 * text is not JSON or the path does not lead to an object.
 */
export function rawObjectKeys(
  text: string,
  path: readonly string[]
): string[] | undefined {
  const reader = new RawJsonReader(text);
  try {
    let pos = reader.space(0);
    for (const name of path) {
      if (text[pos] !== "{") return undefined;
      const member = reader
        .members(pos)
        .members.filter((entry) => entry.key === name)
        .at(-1);
      if (!member) return undefined;
      pos = member.start;
    }
    if (text[pos] !== "{") return undefined;
    return reader.members(pos).members.map((member) => member.key);
  } catch (error) {
    // Text that is not JSON (or nests too deep to walk) has no keys to read.
    if (error instanceof SyntaxError || error instanceof RangeError) {
      return undefined;
    }
    throw error;
  }
}

/** Each key written more than once, with how many times it was written. */
export function repeatedKeys(keys: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return new Map([...counts].filter(([, count]) => count > 1));
}
