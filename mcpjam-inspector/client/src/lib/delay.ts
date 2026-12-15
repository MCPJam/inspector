/** Resolves after `ms`: the pause between polls of state outside the app. */
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
