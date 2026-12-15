import { Ajv, addFormats } from "@modelcontextprotocol/client/validators/ajv";

// The spec defines a resource URI by RFC 3986, and every schema revision marks
// `uri` as `format: uri`. ajv-formats checks exactly that; `new URL()` follows
// the WHATWG URL Standard instead (it rejects `hello://host:99999` and accepts
// `hello:{x}`). RFC 3986 is ASCII only, so `hello://ñandú` is not a URI.
const uriFormat = new Ajv({ strict: false });
addFormats(uriFormat);

const validateUri = uriFormat.compile({ type: "string", format: "uri" });

/** Whether a value is an absolute RFC 3986 URI. */
export function isRfc3986Uri(value: unknown): boolean {
  return validateUri(value);
}
