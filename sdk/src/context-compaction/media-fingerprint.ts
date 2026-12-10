import {
  isContextCompactionObject,
  type ContextCompactionMessage,
} from "./types.js";

function messageParts(message: ContextCompactionMessage): unknown[] {
  if (Array.isArray(message.content)) return message.content;
  if (Array.isArray(message.parts)) return message.parts;
  return [];
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    ""
  );
}

async function fingerprintBytes(bytes: Uint8Array): Promise<string> {
  const input = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(input).set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return bytesToHex(new Uint8Array(digest));
}

async function userMediaFingerprint(
  value: unknown
): Promise<string | undefined> {
  if (!isContextCompactionObject(value)) return undefined;
  if (value.type !== "file" && value.type !== "image") return undefined;
  const data =
    isContextCompactionObject(value.data) && value.data.type === "data"
      ? value.data.data
      : value.data;
  const media =
    value.type === "image"
      ? (value.image ?? data ?? value.url)
      : (data ?? value.url);
  let bytes: Uint8Array;
  if (typeof media === "string") {
    const match = /^data:[^;,]+;base64,([A-Za-z0-9+/]*={0,2})$/.exec(media);
    if (!match) return "unrepresentable";
    try {
      bytes = Uint8Array.from(atob(match[1]!), (character) =>
        character.charCodeAt(0)
      );
    } catch {
      return "unrepresentable";
    }
  } else if (media instanceof Uint8Array) {
    bytes = media;
  } else if (media instanceof ArrayBuffer) {
    bytes = new Uint8Array(media);
  } else {
    return "unrepresentable";
  }
  const mediaType = typeof value.mediaType === "string" ? value.mediaType : "";
  return `${mediaType}:${await fingerprintBytes(bytes)}`;
}

export async function digestableUserMedia(
  message: ContextCompactionMessage
): Promise<{
  fingerprints: string[];
  unverifiable: boolean;
  ordered: (
    { type: "text"; text: string } | { type: "media"; fingerprint: string }
  )[];
}> {
  const fingerprints: string[] = [];
  const ordered: (
    { type: "text"; text: string } | { type: "media"; fingerprint: string }
  )[] = [];
  let unverifiable = false;
  const appendText = (text: string) => {
    if (text.length === 0) return;
    const last = ordered.at(-1);
    if (last?.type === "text") last.text += text;
    else ordered.push({ type: "text", text });
  };
  if (isEphemeralPluginContext(message)) {
    return { fingerprints, unverifiable, ordered };
  }
  if (typeof message.content === "string") appendText(message.content);
  for (const part of messageParts(message)) {
    if (!isContextCompactionObject(part)) continue;
    if (isEphemeralPluginContext(part)) continue;
    if (part.type === "text" && typeof part.text === "string") {
      appendText(part.text);
    } else if (part.type === "file" || part.type === "image") {
      const fingerprint = await userMediaFingerprint(part);
      if (!fingerprint || fingerprint === "unrepresentable") {
        unverifiable = true;
      } else {
        fingerprints.push(fingerprint);
        ordered.push({ type: "media", fingerprint });
      }
    }
  }
  return { fingerprints, unverifiable, ordered };
}

export function isEphemeralPluginContext(value: unknown): boolean {
  if (!isContextCompactionObject(value)) return false;
  for (const key of ["providerOptions", "providerMetadata"] as const) {
    const container = isContextCompactionObject(value[key])
      ? value[key]
      : undefined;
    const mcpjam =
      container && isContextCompactionObject(container.mcpjam)
        ? container.mcpjam
        : undefined;
    if (mcpjam?.ephemeralPluginContext === true) return true;
  }
  return false;
}
