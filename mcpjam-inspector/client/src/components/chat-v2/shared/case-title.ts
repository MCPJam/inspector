/**
 * The name Save as test case seeds for a case, from its prompt. Cut the way
 * `propose_eval_case` cuts the title it proposes (`titleFrom` in the SDK), so
 * the name the dialog shows is the name the draft opens with: the first line,
 * ending at its first sentence when that fits, else at the last whole word
 * that fits, marked with an ellipsis.
 */
const TITLE_CHARS = 80;

export function seedTitleFromPrompt(prompt: string | null | undefined): string {
  const line = prompt?.trim().split("\n")[0]?.trim() ?? "";
  if (line.length <= TITLE_CHARS) return line;
  const sentence = /^.*?[.!?](?=\s)/.exec(line)?.[0];
  if (sentence && sentence.length <= TITLE_CHARS) return sentence;
  // One character is left for the ellipsis.
  const room = line.slice(0, TITLE_CHARS - 1);
  const words = /\s/.test(line.charAt(room.length))
    ? room
    : room.replace(/\s+\S*$/, "");
  return `${words.replace(/[\s.,;:!?([{/\-–—]+$/, "") || room}…`;
}
