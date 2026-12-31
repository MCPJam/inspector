// A tiny SDK-free bridge lets the transport install before SDK imports.
let reader: () => "strict" | "full" = () => "strict";
export function setTelemetryTransportPolicyReader(value: typeof reader): void { reader = value; }
export function liveTelemetryContentPolicy(): "strict" | "full" { return reader(); }

// The SDK checks consent at capture but can flush an older batch on unload.
let optedOut: () => boolean = () => false;

export function setPostHogOptOutReader(read: () => boolean): void {
  optedOut = read;
}

export function postHogOptedOut(): boolean {
  try {
    return optedOut() !== false;
  } catch {
    // A preference we cannot read must not release a queued payload.
    return true;
  }
}
