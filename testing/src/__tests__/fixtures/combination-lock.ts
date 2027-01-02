/** Opens after the right digits in a row, and says how far it got. */
export function turn(digits: readonly number[]): "open" | number {
  const right = [3, 14, 7, 11];
  let at = 0;
  for (const digit of digits) {
    if (at === 0 && digit !== right[0]) return 0;
    if (at === 1 && digit !== right[1]) return 1;
    if (at === 2 && digit !== right[2]) return 2;
    if (at === 3 && digit !== right[3]) return 3;
    at++;
    if (at === right.length) return "open";
  }
  return at;
}
