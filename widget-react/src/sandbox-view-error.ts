export class SandboxViewAdmissionError extends Error {
  constructor(
    readonly retryable = false,
    readonly status?: number,
    readonly reason?: string,
  ) {
    super("Could not open this App securely. Close it and try again.");
    this.name = "SandboxViewAdmissionError";
  }
}
