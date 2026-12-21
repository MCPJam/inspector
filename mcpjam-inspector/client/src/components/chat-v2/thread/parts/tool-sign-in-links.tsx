import { filterSafeExternalLinkUrls } from "@/lib/safe-external-url";

/**
 * The one-time code a device-flow sign-in prints beside its link, as in
 * `gh auth login`'s "copy your one-time code: 1A2B-3C4D" or Azure's "enter
 * the code FQK5HW3UF to authenticate". Only an upper-case word counts, so a
 * word that follows "code" in a sentence doesn't read as one.
 */
const ONE_TIME_CODE =
  /(?:one-time code|user code|device code|enter (?:the )?code)(?: is)?[:\s]+([a-z0-9]{4,12}(?:-[a-z0-9]{4,12})?)(?![a-z0-9-])/gi;

/**
 * The sign-in a command's output asks for: its links, each checked again
 * because tool output is untrusted, and the one-time code printed with them.
 */
export function readDeviceSignIn(output: unknown): {
  urls: string[];
  code?: string;
} {
  const result = output as
    | { authUrls?: unknown; stdout?: unknown; stderr?: unknown }
    | null
    | undefined;
  const urls = filterSafeExternalLinkUrls(result?.authUrls);
  if (urls.length === 0) return { urls };
  const printed = [result?.stdout, result?.stderr]
    .filter((text): text is string => typeof text === "string")
    .join("\n");
  for (const [, code] of printed.matchAll(ONE_TIME_CODE)) {
    if (code === code.toUpperCase()) return { urls, code };
  }
  return { urls };
}

/**
 * A command's sign-in, as the client shows it: the links to open and the
 * code to enter there, outside the card's details, which a client page
 * doesn't open.
 */
export function ToolSignInLinks({ output }: { output: unknown }) {
  const { urls, code } = readDeviceSignIn(output);
  if (urls.length === 0) return null;
  return (
    <div className="space-y-1 px-3 pb-3" data-testid="tool-part-sign-in">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/70">
        Sign-in {urls.length > 1 ? "links" : "link"}
      </div>
      <ul className="space-y-1">
        {urls.map((url) => (
          <li key={url}>
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs text-primary underline underline-offset-2 break-all"
            >
              {url}
            </a>
          </li>
        ))}
      </ul>
      {code ? (
        <p className="text-xs text-foreground">
          Enter the code{" "}
          <code className="select-all font-mono font-semibold">{code}</code>{" "}
          when the page asks for it.
        </p>
      ) : null}
    </div>
  );
}
