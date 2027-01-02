/** Builds its table on the first call only, as lazily set up code does. */
let table: number[] | undefined;
let many = 0;

export function turn(digits: readonly number[]): string | number {
  if (!table) {
    table = [];
    for (let at = 0; at < 20; at++) table.push(at % 3 === 0 ? 1 : 0);
  }
  let score = 0;
  for (const digit of digits) {
    if (table[digit]) score++;
    else if (digit === 7) score--;
  }
  if (digits[0] === 1) {
    if (digits[1] === 17) {
      if (digits[2] === 5) return "deep";
      return "two";
    }
    return "one";
  }
  if (digits.length > 4 && score > 2) {
    many++;
    return "many";
  }
  return score;
}
