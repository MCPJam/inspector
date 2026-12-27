/**
 * The first `max` units of `text`, or one fewer when that would keep half of a
 * character such as an emoji. Stored text has to be valid Unicode.
 */
export function clipText(text: string, max: number): string {
  const clipped = text.slice(0, max);
  return /[\ud800-\udbff]$/.test(clipped) ? clipped.slice(0, -1) : clipped;
}
