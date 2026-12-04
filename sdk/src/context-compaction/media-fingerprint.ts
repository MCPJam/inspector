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
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function fingerprintBytes(bytes: Uint8Array): Promise<string> {
  const input = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(input).set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return bytesToHex(new Uint8Array(digest));
}

async function userMediaFingerprint(value: unknown): Promise<string | undefined> {
  if (!isContextCompactionObject(value)) return undefined;
  if (value.type !== "file" && value.type !== "image") return undefined;
  const media = value.data ?? value.url;
  let bytes: Uint8Array;
  if (typeof media === "string") {
    const match = /^data:[^;,]+;base64,([A-Za-z0-9+/]*={0,2})$/.exec(media);
    if (!match) return "unrepresentable";
    try {
      bytes = Uint8Array.from(atob(match[1]!), (character) =>
        character.charCodeAt(0),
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
  message: ContextCompactionMessage,
): Promise<{ fingerprints: string[]; unverifiable: boolean }> {
  const fingerprints: string[] = [];
  let unverifiable = false;
  for (const part of messageParts(message)) {
    if (!isContextCompactionObject(part)) continue;
    if (part.type !== "file" && part.type !== "image") continue;
    const fingerprint = await userMediaFingerprint(part);
    if (!fingerprint || fingerprint === "unrepresentable") {
      unverifiable = true;
    } else {
      fingerprints.push(fingerprint);
    }
  }
  return { fingerprints, unverifiable };
}
