/** The text of anything that was thrown. For logs and for people. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
