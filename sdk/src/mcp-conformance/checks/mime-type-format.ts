// A MIME type is `type/subtype`, each part an RFC 6838 restricted name: a
// letter or digit first, then up to 126 of letters, digits and
// `! # $ & - ^ _ . +`. Optional parameters follow RFC 9110 (`; name=value`,
// the value a token or a quoted string). No surrounding spaces, no bare `png`,
// no empty subtype. We check the syntax only, so a registered or unregistered
// type passes, and we don't compare it with the bytes it labels.
const RESTRICTED_NAME = "[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}";
const TOKEN = "[!#$%&'*+.^_`|~0-9A-Za-z-]+";
// RFC 9110 section 5.6.4: `qdtext` is HTAB, SP, a visible character other
// than `"` or `\`, or obs-text; `quoted-pair` escapes HTAB, SP, a visible
// character or obs-text. No other control character (NUL, DEL, ...) is allowed.
const QUOTED_STRING =
  '"(?:[\\t \\x21\\x23-\\x5B\\x5D-\\x7E\\u0080-\\uFFFF]|\\\\[\\t \\x21-\\x7E\\u0080-\\uFFFF])*"';
const PARAMETER = `${TOKEN}=(?:${TOKEN}|${QUOTED_STRING})`;
// RFC 9110 section 5.6.6: `*( OWS ";" OWS [ parameter ] )`, so an empty
// parameter (`image/png;`, `image/png; `) is valid. Spaces after a `;` belong
// to a parameter or the end; spaces before the next `;` belong to it, so the
// regex never has two ways to match the same spaces.
const PARAMETERS = `(?:[ \\t]*;(?:[ \\t]*(?:${PARAMETER}|$))?)*`;
const MEDIA_TYPE = new RegExp(
  `^${RESTRICTED_NAME}/${RESTRICTED_NAME}${PARAMETERS}$`,
);

/** Whether a value is a syntactically valid MIME type (RFC 6838, RFC 9110). */
export function isMediaType(value: unknown): value is string {
  return typeof value === "string" && MEDIA_TYPE.test(value);
}
