// Node entries register their own policy. Browser and Worker entries do
// not. Read the policy after refreshing auth so a change while waiting for
// credentials still applies to this request.
let optsOut: ((url: string) => boolean) | undefined;

export function registerLeaseOptOut(policy: (url: string) => boolean): void {
  optsOut = policy;
}

export function applyLeaseOptOut(
  url: string,
  headers: Record<string, string>
): void {
  if (!optsOut?.(url)) return;
  for (const name of Object.keys(headers)) {
    if (name.toLowerCase() === "dnt") delete headers[name];
  }
  headers.dnt = "1";
}
