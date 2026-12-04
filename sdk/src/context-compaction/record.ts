import { sha256Hex } from "../host-config/hash.js";
import { digestableUserMedia } from "./media-fingerprint.js";
import {
  isContextCompactionObject,
  isContextCompactionRecord,
  isContextCompactionUsage,
  type ContextCompactionMessage,
  type ContextCompactionRecord,
  type ContextCompactionSigningKey,
  type ContextCompactionUsage,
} from "./types.js";

const COMPACTION_DIGEST_DOMAIN = "mcpjam.context-compaction.prefix.v1";
const encoder = new TextEncoder();

export interface ContextCompactionRecordBinding {
  projectId: string;
  chatId: string;
}

export interface ContextCompactionRecordLookupOptions
  extends Partial<ContextCompactionRecordBinding> {
  keys?: readonly ContextCompactionSigningKey[];
  requireSignature?: boolean;
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return isContextCompactionObject(value) ? value : undefined;
}

function messageParts(message: ContextCompactionMessage): unknown[] {
  if (Array.isArray(message.content)) return message.content;
  if (Array.isArray(message.parts)) return message.parts;
  return [];
}

function metadataValue(
  value: unknown,
  field: "compaction" | "usage"
): unknown {
  const object = asObject(value);
  if (!object) return undefined;
  for (const key of ["providerOptions", "providerMetadata"] as const) {
    const container = asObject(object[key]);
    const mcpjam = asObject(container?.mcpjam);
    if (mcpjam?.[field] !== undefined) return mcpjam[field];
  }
  return undefined;
}

function recordsInMessage(
  message: ContextCompactionMessage
): ContextCompactionRecord[] {
  const values = [message, ...messageParts(message)];
  const records: ContextCompactionRecord[] = [];
  for (const value of values) {
    const candidate = metadataValue(value, "compaction");
    if (isContextCompactionRecord(candidate)) records.push(candidate);
  }
  return records;
}

function isEphemeralPluginContext(value: unknown): boolean {
  const object = asObject(value);
  if (!object) return false;
  for (const key of ["providerOptions", "providerMetadata"] as const) {
    const mcpjam = asObject(asObject(object[key])?.mcpjam);
    if (mcpjam?.ephemeralPluginContext === true) return true;
  }
  return false;
}

function digestableUserText(message: ContextCompactionMessage): string {
  if (isEphemeralPluginContext(message)) return "";
  if (typeof message.content === "string") return message.content;
  return messageParts(message)
    .filter((part) => {
      const object = asObject(part);
      return (
        object?.type === "text" &&
        typeof object.text === "string" &&
        !isEphemeralPluginContext(part)
      );
    })
    .map((part) => String(asObject(part)?.text))
    .join("");
}

function digestableToolCalls(message: ContextCompactionMessage): {
  toolCallId: string;
  toolName: string;
}[] {
  return messageParts(message).flatMap((part) => {
    const object = asObject(part);
    if (
      typeof object?.toolCallId !== "string" ||
      typeof object.toolName !== "string"
    ) {
      return [];
    }
    return [
      {
        toolCallId: object.toolCallId,
        toolName: object.toolName,
      },
    ];
  });
}

async function digestableMessage(
  message: ContextCompactionMessage,
): Promise<{ value: string; unverifiableUserMedia: boolean }> {
  const role = typeof message.role === "string" ? message.role : "";
  const media =
    role === "user"
      ? await digestableUserMedia(message)
      : { fingerprints: [], unverifiable: false };
  return {
    value: JSON.stringify({
      role,
      userText: role === "user" ? digestableUserText(message) : "",
      ...(media.fingerprints.length > 0 ? { userMedia: media.fingerprints } : {}),
      toolCalls: role === "assistant" ? digestableToolCalls(message) : [],
    }),
    unverifiableUserMedia: media.unverifiable,
  };
}

async function prefixDigests(
  messages: readonly ContextCompactionMessage[]
): Promise<{ digests: string[]; unverifiableUserMedia: boolean[] }> {
  const digests = [await sha256Hex(COMPACTION_DIGEST_DOMAIN)];
  const unverifiableUserMedia = [false];
  let hasUnverifiableUserMedia = false;
  for (const message of messages) {
    const digestable = await digestableMessage(message);
    hasUnverifiableUserMedia ||= digestable.unverifiableUserMedia;
    const previous = digests[digests.length - 1];
    digests.push(
      await sha256Hex(previous + "\n" + digestable.value),
    );
    unverifiableUserMedia.push(hasUnverifiableUserMedia);
  }
  return { digests, unverifiableUserMedia };
}

export async function digestContextCompactionPrefix(
  messages: readonly ContextCompactionMessage[],
  covers: number
): Promise<string> {
  if (!Number.isSafeInteger(covers) || covers < 1 || covers > messages.length) {
    throw new RangeError("Compaction covers must name a non-empty message prefix.");
  }
  return (await prefixDigests(messages)).digests[covers];
}

export async function createContextCompactionRecord(
  messages: readonly ContextCompactionMessage[],
  summary: string,
  covers: number
): Promise<ContextCompactionRecord> {
  if (summary.trim().length === 0) {
    throw new Error("A context compaction summary cannot be empty.");
  }
  return {
    v: 1,
    summary,
    covers,
    digest: await digestContextCompactionPrefix(messages, covers),
  };
}

function signaturePayload(
  record: ContextCompactionRecord,
  binding: ContextCompactionRecordBinding
): ArrayBuffer {
  const encoded = encoder.encode(
    JSON.stringify([
      "mcpjam.context-compaction.record.v1",
      binding.projectId,
      binding.chatId,
      record.v,
      record.summary,
      record.covers,
      record.digest,
    ])
  );
  const payload = new ArrayBuffer(encoded.length);
  new Uint8Array(payload).set(encoded);
  return payload;
}

function base64Url(bytes: Uint8Array): string {
  const binary = Array.from(bytes, (value) => String.fromCharCode(value)).join(
    ""
  );
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function bytesFromBase64Url(value: string): ArrayBuffer | undefined {
  try {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const binary = atob(padded);
    const bytes = new ArrayBuffer(binary.length);
    const view = new Uint8Array(bytes);
    for (let index = 0; index < binary.length; index += 1) {
      view[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return undefined;
  }
}

function validKey(key: ContextCompactionSigningKey): boolean {
  return (
    /^[A-Za-z0-9_-]{1,64}$/.test(key.id) && key.secret.length > 0
  );
}

async function importHmacKey(
  key: ContextCompactionSigningKey,
  usage: KeyUsage[]
): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(key.secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    usage
  );
}

export async function signContextCompactionRecord(
  record: ContextCompactionRecord,
  key: ContextCompactionSigningKey,
  binding: ContextCompactionRecordBinding
): Promise<ContextCompactionRecord> {
  if (!isContextCompactionRecord(record) || !validKey(key)) {
    throw new Error("The context compaction record or signing key is invalid.");
  }
  const cryptoKey = await importHmacKey(key, ["sign"]);
  const signature = await crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    signaturePayload(record, binding)
  );
  return { ...record, sig: "v1." + key.id + "." + base64Url(new Uint8Array(signature)) };
}

export async function verifyContextCompactionRecord(
  record: ContextCompactionRecord,
  options: ContextCompactionRecordLookupOptions = {}
): Promise<boolean> {
  if (!isContextCompactionRecord(record)) return false;
  if (!record.sig) return options.requireSignature !== true;
  const [version, keyId, encodedSignature, extra] = record.sig.split(".");
  if (
    version !== "v1" ||
    !keyId ||
    !encodedSignature ||
    extra !== undefined ||
    !options.projectId ||
    !options.chatId
  ) {
    return false;
  }
  const key = options.keys?.find((candidate) => candidate.id === keyId);
  if (!key || !validKey(key)) return false;
  const signature = bytesFromBase64Url(encodedSignature);
  if (!signature) return false;
  try {
    const cryptoKey = await importHmacKey(key, ["verify"]);
    return await crypto.subtle.verify(
      "HMAC",
      cryptoKey,
      signature,
      signaturePayload(record, {
        projectId: options.projectId,
        chatId: options.chatId,
      })
    );
  } catch {
    return false;
  }
}

export async function findLatestRecord(
  messages: readonly ContextCompactionMessage[],
  options: ContextCompactionRecordLookupOptions = {}
): Promise<ContextCompactionRecord | undefined> {
  const candidates: ContextCompactionRecord[] = [];
  for (const message of messages) {
    for (const record of recordsInMessage(message)) {
      if (record.covers > messages.length) continue;
      if (await verifyContextCompactionRecord(record, options)) {
        candidates.push(record);
      }
    }
  }
  if (candidates.length === 0) return undefined;
  const { digests, unverifiableUserMedia } = await prefixDigests(messages);
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const record = candidates[index];
    if (unverifiableUserMedia[record.covers]) continue;
    if (digests[record.covers] === record.digest) return record;
  }
  return undefined;
}

function usageFromValue(value: unknown): ContextCompactionUsage | undefined {
  const candidate = metadataValue(value, "usage");
  return isContextCompactionUsage(candidate) ? candidate : undefined;
}

export function findLatestUsage(
  messages: readonly ContextCompactionMessage[]
): ContextCompactionUsage | undefined {
  for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex -= 1) {
    const message = messages[messageIndex];
    const parts = messageParts(message);
    for (let partIndex = parts.length - 1; partIndex >= 0; partIndex -= 1) {
      const usage = usageFromValue(parts[partIndex]);
      if (usage) return usage;
    }
    const usage = usageFromValue(message);
    if (usage) return usage;
  }
  return undefined;
}
