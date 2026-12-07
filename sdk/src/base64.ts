/**
 * Standard Base64 (RFC 4648): only A-Z, a-z, 0-9, `+` and `/`, a length that
 * is a multiple of 4, and at most two `=` pads, only at the end. `atob()` and
 * `Buffer.from(data, "base64")` are looser: both accept missing padding and
 * spaces, and Buffer also skips stray characters. One copy for every
 * conformance check that grades a Base64 field.
 */
export function isStandardBase64(data: string): boolean {
  if (data.length % 4 !== 0) return false;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  const contentLength = data.length - padding;
  for (let index = 0; index < contentLength; index += 1) {
    const code = data.charCodeAt(index);
    if (!(
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      (code >= 0x30 && code <= 0x39) ||
      code === 0x2b ||
      code === 0x2f
    )) {
      return false;
    }
  }
  return true;
}
