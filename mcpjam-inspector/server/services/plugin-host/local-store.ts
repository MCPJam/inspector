import { HOSTED_MODE } from "../../config.js";
import { hasServiceCredential } from "../service-credential.js";
import { PluginInvocationError } from "./invocation.js";
import {
  isDurableInteractiveFileDescriptor,
  INVOCATION_RECEIPT_RETENTION_MS,
  INVOCATION_RECEIPT_TTL_MS,
  PLUGIN_INSTANCE_CONTEXT_BYTES,
  PLUGIN_INSTANCE_CONTROL_BYTES,
  PLUGIN_INSTANCE_CONTROL_PATH,
  PLUGIN_SETTINGS_CONTROL_BYTES,
} from "../../../shared/plugin-invocation-receipts.js";

/**
 * Single-user local installs (not hosted, no INSPECTOR_SERVICE_TOKEN) keep App
 * instance controls in this process instead of the backend service, with the
 * same request contract and rules (expiry, ownership, activation anchors and
 * renewal, model Apps and their discovery, context versions, settings
 * documents and Settings App children, close tombstones). Invocation receipts stay in the live invoker, as before.
 * Nothing survives a restart: Apps reopen.
 */
export function pluginLocalStoresEnabled(
  env: NodeJS.ProcessEnv = process.env,
  hosted: boolean = HOSTED_MODE,
) {
  return !hosted && !hasServiceCredential(env);
}

const fail = (code: string): never => {
  throw new PluginInvocationError(code);
};
const hash = (value: unknown) => {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value))
    fail("INVALID_INSTANCE_CONTROL");
};
const bytes = (value: string) => Buffer.byteLength(value);
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** As the backend: only an interactive activation opened for Settings keeps a
 * settings document on its row. */
const isSettingsActivation = (snapshotJson: string | undefined) => {
  try {
    const snapshot = JSON.parse(snapshotJson ?? "null");
    return (
      !!snapshot &&
      typeof snapshot === "object" &&
      snapshot.kind === undefined &&
      snapshot.instance?.activation?.selector?.kind === "settings"
    );
  } catch {
    // A snapshot that is not JSON is no Settings App.
    return false;
  }
};

const isModelForm = (snapshotJson: string) => {
  try {
    return JSON.parse(snapshotJson)?.kind === "model-form";
  } catch {
    // A snapshot that is not JSON is no model form.
    return false;
  }
};

type ControlRow = {
  controlHash: string;
  identityHash: string;
  ownerHash?: string;
  snapshotJson?: string;
  expiresAt: number;
  pruneAt: number;
  closed: boolean;
  activationToken?: string;
  activationAnchorHash?: string;
  activationBindingHash?: string;
  activationRenewable?: boolean;
  contextToken?: string;
  contextVersion?: number;
  contextJson?: string;
  modelToken?: string;
  modelThreadHash?: string;
  settingsVersion?: number;
  settingsJson?: string;
  childToken?: string;
  childAnchorHash?: string;
  childParentOwnerHash?: string;
  childParentScopeHash?: string;
  childSourceHash?: string;
  childBindingHash?: string;
  childSettingsAction?: { name: string; revision: string };
};
export class LocalPluginControlStore {
  private readonly controls = new Map<string, ControlRow>();
  private readonly anchors = new Map<string, string>();

  constructor(
    private readonly now: () => number = () => Date.now(),
    /** The largest suspended model form this store keeps. The backend's
     * ceiling by default; a single-user install keeps any form the invoker
     * accepts, since nothing leaves its process. */
    private readonly modelFormBytes = PLUGIN_INSTANCE_CONTROL_BYTES,
  ) {}

  /** A `createPluginServiceStore`-compatible request handler for `path`. */
  handler(path: string, unavailable: string) {
    return async (body: unknown, signal: AbortSignal): Promise<any> => {
      signal.throwIfAborted();
      this.prune();
      // Same envelope as the HTTP service: plain JSON in and out.
      const command = JSON.parse(JSON.stringify(body)) as Record<
        string,
        any
      >;
      if (path === PLUGIN_INSTANCE_CONTROL_PATH) return this.control(command);
      return fail(unavailable);
    };
  }

  /** As the backend: no `contextJson` unless it is newer than `known`. */
  private view(row: ControlRow, known?: number) {
    const omit = known !== undefined && (row.contextVersion ?? 0) <= known;
    return {
      snapshotJson: row.snapshotJson!,
      expiresAt: row.expiresAt,
      ...(row.contextToken ? { contextVersion: row.contextVersion ?? 0 } : {}),
      ...(row.contextJson && !omit ? { contextJson: row.contextJson } : {}),
      ...(row.settingsVersion !== undefined
        ? { settingsVersion: row.settingsVersion }
        : {}),
      ...(row.settingsJson ? { settingsJson: row.settingsJson } : {}),
    };
  }

  /** As the backend: a Settings App child lives only while its live Settings
   * App's stored document lists the App action it was opened for. */
  private assertSettingsParent(row: ControlRow) {
    if (!row.childParentOwnerHash) return;
    const parent = [...this.controls.values()].find(
      (other) => other.ownerHash === row.childParentOwnerHash,
    );
    if (
      !parent ||
      parent.closed ||
      parent.childParentOwnerHash ||
      parent.identityHash !== row.identityHash ||
      parent.expiresAt <= this.now() ||
      row.expiresAt > parent.expiresAt ||
      parent.settingsVersion === undefined ||
      !isSettingsActivation(parent.snapshotJson)
    )
      fail("INSTANCE_PRIVATE_PARENT_UNAVAILABLE");
    let state: {
      schemaChanged?: unknown;
      actions?: { kind?: unknown; name?: unknown; revision?: unknown }[];
    } | null;
    try {
      state = parent!.settingsJson ? JSON.parse(parent!.settingsJson) : null;
    } catch {
      // The parent's document is the only thing that can admit a child.
      state = null;
    }
    if (
      !state ||
      state.schemaChanged ||
      !Array.isArray(state.actions) ||
      !state.actions.some(
        (action) =>
          action?.kind === "app" &&
          action.name === row.childSettingsAction?.name &&
          action.revision === row.childSettingsAction?.revision,
      )
    )
      fail("INSTANCE_PRIVATE_PARENT_UNAVAILABLE");
  }

  private liveFor(identityHash: string, now: number) {
    return [...this.controls.values()].filter(
      (other) =>
        other.identityHash === identityHash &&
        !other.closed &&
        other.expiresAt > now,
    ).length;
  }

  /** A Settings App child: anchored, so a retry gets the original handle.
   * This process keeps no receipts, so an operation's children are not
   * accepted here. */
  private issueChild(c: Record<string, any>, row: ControlRow | undefined, now: number) {
    for (const value of [
      c.ownerHash,
      c.childAnchorHash,
      c.childParentOwnerHash,
      c.childParentScopeHash,
      c.childSourceHash,
      c.childBindingHash,
    ])
      hash(value);
    const action = c.childSettingsAction as
      | { name?: unknown; revision?: unknown }
      | undefined;
    let snapshot: { kind?: unknown } | null = null;
    try {
      snapshot = JSON.parse(String(c.snapshotJson));
    } catch {
      fail("INVALID_INSTANCE_CONTROL");
    }
    if (
      typeof c.childToken !== "string" ||
      !TOKEN.test(c.childToken) ||
      !Number.isSafeInteger(c.expiresAt) ||
      c.expiresAt <= now ||
      c.expiresAt > now + INVOCATION_RECEIPT_TTL_MS ||
      typeof c.snapshotJson !== "string" ||
      bytes(c.snapshotJson) > PLUGIN_INSTANCE_CONTROL_BYTES ||
      typeof action?.name !== "string" ||
      !action.name ||
      action.name.length > 4096 ||
      typeof action.revision !== "string" ||
      !action.revision ||
      action.revision.length > 4096 ||
      snapshot?.kind !== "settings-child"
    )
      fail("INVALID_INSTANCE_CONTROL");
    const candidate: ControlRow = {
      controlHash: c.controlHash,
      identityHash: c.identityHash,
      ownerHash: c.ownerHash,
      snapshotJson: c.snapshotJson,
      expiresAt: c.expiresAt,
      pruneAt: now + INVOCATION_RECEIPT_RETENTION_MS,
      closed: false,
      childToken: c.childToken,
      childAnchorHash: c.childAnchorHash,
      childParentOwnerHash: c.childParentOwnerHash,
      childParentScopeHash: c.childParentScopeHash,
      childSourceHash: c.childSourceHash,
      childBindingHash: c.childBindingHash,
      childSettingsAction: {
        name: action!.name as string,
        revision: action!.revision as string,
      },
    };
    this.assertSettingsParent(candidate);
    const original = [...this.controls.values()].find(
      (other) => other.childAnchorHash === c.childAnchorHash,
    );
    if (original) {
      if (
        original.closed ||
        original.expiresAt <= now ||
        original.identityHash !== c.identityHash ||
        original.childParentOwnerHash !== c.childParentOwnerHash ||
        original.childParentScopeHash !== c.childParentScopeHash ||
        original.childSourceHash !== c.childSourceHash ||
        original.childBindingHash !== c.childBindingHash ||
        JSON.stringify(original.childSettingsAction) !==
          JSON.stringify(candidate.childSettingsAction) ||
        original.expiresAt !== c.expiresAt
      )
        fail("INSTANCE_CONTROL_CHANGED");
      return { token: original.childToken!, control: this.view(original) };
    }
    if (row) fail("INSTANCE_CONTROL_CHANGED");
    if (
      [...this.controls.values()].some(
        (other) => other.ownerHash === c.ownerHash,
      )
    )
      fail("INSTANCE_CONTROL_CHANGED");
    const siblings = [...this.controls.values()].filter(
      (other) => other.childSourceHash === c.childSourceHash,
    ).length;
    if (siblings >= 64 || this.liveFor(c.identityHash, now) >= 512)
      fail("INSTANCE_LIMIT");
    this.controls.set(c.controlHash, candidate);
    return { token: candidate.childToken!, control: this.view(candidate) };
  }

  private retire(row: ControlRow) {
    Object.assign(row, {
      closed: true,
      snapshotJson: undefined,
      activationToken: undefined,
      contextToken: undefined,
      contextJson: undefined,
      contextVersion: undefined,
      settingsVersion: undefined,
      settingsJson: undefined,
      childToken: undefined,
      modelToken: undefined,
      modelThreadHash: undefined,
    });
  }

  private live(row: ControlRow | undefined, identityHash: string) {
    if (!row) return undefined;
    if (row.identityHash !== identityHash) fail("INSTANCE_DENIED");
    if (row.closed || row.expiresAt <= this.now()) fail("INSTANCE_UNAVAILABLE");
    return row;
  }

  private control(c: Record<string, any>) {
    hash(c.identityHash);
    const known = c.knownContextVersion;
    if (known !== undefined && (!Number.isSafeInteger(known) || known < 0))
      fail("INVALID_INSTANCE_CONTROL");
    const now = this.now();
    if (c.action === "read-activation") {
      hash(c.activationAnchorHash);
      const controlHash = this.anchors.get(c.activationAnchorHash);
      const row = controlHash ? this.controls.get(controlHash) : undefined;
      if (!row) return { activation: null };
      if (row.identityHash !== c.identityHash) fail("INSTANCE_DENIED");
      if (row.closed || row.expiresAt <= now) {
        if (!row.activationRenewable) fail("INSTANCE_UNAVAILABLE");
        return { activation: null };
      }
      if (row.activationBindingHash !== c.activationBindingHash)
        fail("ACTIVATION_BINDING_CHANGED");
      return {
        activation: { token: row.activationToken!, control: this.view(row) },
      };
    }
    if (c.action === "list-contexts")
      return {
        tokens: [...this.controls.values()]
          .filter(
            (row) =>
              row.identityHash === c.identityHash &&
              !row.closed &&
              row.expiresAt > now &&
              row.contextToken,
          )
          .slice(0, 64)
          .map((row) => row.contextToken!),
      };
    if (c.action === "list-models") {
      hash(c.threadHash);
      const tokens = [...this.controls.values()]
        .filter(
          (row) =>
            row.identityHash === c.identityHash &&
            !row.closed &&
            row.expiresAt > now &&
            row.modelThreadHash === c.threadHash &&
            row.modelToken,
        )
        .map((row) => row.modelToken!);
      if (tokens.length > 64) fail("INSTANCE_LIMIT");
      return { tokens };
    }
    hash(c.controlHash);
    const row = this.controls.get(c.controlHash);
    if (row && row.identityHash !== c.identityHash) fail("INSTANCE_DENIED");
    if (c.action === "read") {
      if (!row) return { control: null };
      this.live(row, c.identityHash);
      this.assertSettingsParent(row);
      return { control: this.view(row, known) };
    }
    if (c.action === "close") {
      if (row) {
        this.retire(row);
      } else if (c.reserveUnknown) {
        this.controls.set(c.controlHash, {
          controlHash: c.controlHash,
          identityHash: c.identityHash,
          closed: true,
          expiresAt: now + INVOCATION_RECEIPT_TTL_MS,
          pruneAt: now + INVOCATION_RECEIPT_RETENTION_MS,
        });
      }
      return { closed: true, ...(row?.ownerHash ? { ownerHash: row.ownerHash } : {}) };
    }
    if (c.action === "context") {
      if (!row || row.closed || row.expiresAt <= now || !row.contextToken)
        fail("INSTANCE_UNAVAILABLE");
      if (
        !Number.isSafeInteger(c.expectedVersion) ||
        c.expectedVersion < 0 ||
        typeof c.contextJson !== "string" ||
        bytes(c.contextJson) > PLUGIN_INSTANCE_CONTEXT_BYTES
      )
        fail("INVALID_INSTANCE_CONTEXT");
      const version = row!.contextVersion ?? 0;
      if (version === c.expectedVersion + 1 && row!.contextJson === c.contextJson)
        return { control: this.view(row!, known) };
      if (version !== c.expectedVersion) fail("INSTANCE_CONTEXT_CONFLICT");
      // No lifetime ceiling: versions only need to stay monotonic.
      row!.contextVersion = version + 1;
      row!.contextJson = c.contextJson;
      return { control: this.view(row!, known) };
    }
    if (c.action === "settings") {
      if (
        !row ||
        row.closed ||
        row.expiresAt <= now ||
        row.settingsVersion === undefined
      )
        fail("INSTANCE_UNAVAILABLE");
      if (
        !Number.isSafeInteger(c.expectedVersion) ||
        c.expectedVersion < 0 ||
        typeof c.settingsJson !== "string" ||
        bytes(c.settingsJson) > PLUGIN_SETTINGS_CONTROL_BYTES
      )
        fail("INVALID_SETTINGS_CONTROL");
      try {
        JSON.parse(c.settingsJson);
      } catch {
        fail("INVALID_SETTINGS_CONTROL");
      }
      const version = row!.settingsVersion!;
      // An identical committed write can be retried after a lost reply.
      if (version === c.expectedVersion + 1 && row!.settingsJson === c.settingsJson)
        return { control: this.view(row!) };
      if (version !== c.expectedVersion) fail("SETTINGS_CONTROL_CONFLICT");
      if (version >= 4096) fail("SETTINGS_CONTROL_LIMIT");
      row!.settingsVersion = version + 1;
      row!.settingsJson = c.settingsJson;
      return { control: this.view(row!) };
    }
    if (c.action === "issue-child") return this.issueChild(c, row, now);
    if (c.action === "renew") {
      if (
        !row ||
        row.closed ||
        row.expiresAt <= now ||
        !(row.activationAnchorHash || row.modelToken)
      )
        fail("INSTANCE_UNAVAILABLE");
      if (
        !Number.isSafeInteger(c.expiresAt) ||
        c.expiresAt <= row!.expiresAt ||
        c.expiresAt > now + INVOCATION_RECEIPT_TTL_MS
      )
        fail("INVALID_INSTANCE_CONTROL");
      // Same rules as the backend: unattended runs keep their fixed deadline,
      // and a lease never outlives the host-selected bytes an interactive file
      // viewer was opened with.
      let snapshot: { kind?: unknown; instance?: { activation?: { file?: unknown } } };
      try {
        snapshot = JSON.parse(row!.snapshotJson ?? "null") ?? {};
      } catch {
        return fail("INVALID_INSTANCE_CONTROL");
      }
      const declaration = snapshot.instance?.activation;
      // A model App's row has no activation; its snapshot says what it is.
      if (
        row!.modelToken
          ? snapshot.kind !== "model-app" || declaration
          : snapshot.kind ||
            !declaration ||
            (isDurableInteractiveFileDescriptor(declaration.file) &&
              c.expiresAt > declaration.file.ownership.expiresAt)
      )
        fail("INVALID_INSTANCE_CONTROL");
      row!.expiresAt = c.expiresAt;
      row!.pruneAt = Math.max(
        row!.pruneAt,
        c.expiresAt + INVOCATION_RECEIPT_RETENTION_MS,
      );
      return { control: this.view(row!, known) };
    }
    if (c.action !== "issue") return fail("INSTANCE_STORE_UNAVAILABLE");
    hash(c.ownerHash);
    if (
      !Number.isSafeInteger(c.expiresAt) ||
      c.expiresAt <= now ||
      c.expiresAt > now + INVOCATION_RECEIPT_TTL_MS ||
      typeof c.snapshotJson !== "string" ||
      bytes(c.snapshotJson) >
        (isModelForm(c.snapshotJson)
          ? this.modelFormBytes
          : PLUGIN_INSTANCE_CONTROL_BYTES)
    )
      fail("INVALID_INSTANCE_CONTROL");
    if (c.contextToken !== undefined && !/^[A-Za-z0-9_-]{43}$/.test(c.contextToken))
      fail("INVALID_INSTANCE_CONTROL");
    // Model discovery is all or nothing, and never part of an activation.
    if ((c.modelToken === undefined) !== (c.modelThreadHash === undefined))
      fail("INVALID_INSTANCE_CONTROL");
    if (c.modelToken !== undefined) {
      if (typeof c.modelToken !== "string" || !TOKEN.test(c.modelToken))
        fail("INVALID_INSTANCE_CONTROL");
      hash(c.modelThreadHash);
    }
    const activation = c.activation as
      | {
          token: string;
          anchorHash: string;
          bindingHash: string;
          renewable: boolean;
          expectedControlHash?: string | null;
        }
      | undefined;
    if (
      c.settings &&
      (!activation ||
        !isSettingsActivation(c.snapshotJson) ||
        c.contextToken ||
        c.modelToken)
    )
      fail("INVALID_SETTINGS_CONTROL");
    let detach: ControlRow | undefined;
    let replacing = false;
    if (activation) {
      if (row) this.live(row, c.identityHash);
      hash(activation.anchorHash);
      hash(activation.bindingHash);
      if (
        !/^[A-Za-z0-9_-]{43}$/.test(activation.token) ||
        c.modelToken ||
        (c.contextToken && c.contextToken !== activation.token)
      )
        fail("INVALID_INSTANCE_CONTROL");
      const originalHash = this.anchors.get(activation.anchorHash);
      const original = originalHash
        ? this.controls.get(originalHash)
        : undefined;
      const expected = activation.expectedControlHash;
      if (typeof expected === "string") hash(expected);
      if (original && original.identityHash !== c.identityHash) fail("INSTANCE_DENIED");
      if (original && !original.closed && original.expiresAt > now) {
        if (original.activationRenewable !== activation.renewable)
          fail("ACTIVATION_BINDING_CHANGED");
        if (original.activationBindingHash === activation.bindingHash) {
          // A Settings App opened before its row kept settings gains the
          // slot, when a fresh settings issue would accept its row.
          if (
            c.settings &&
            original.settingsVersion === undefined &&
            original.contextToken === undefined &&
            isSettingsActivation(original.snapshotJson)
          )
            original.settingsVersion = 0;
          return {
            token: original.activationToken!,
            control: this.view(original),
          };
        }
        if (!original.activationRenewable || expected === undefined)
          fail("ACTIVATION_BINDING_CHANGED");
        const previous = JSON.parse(original.snapshotJson!);
        const next = JSON.parse(c.snapshotJson);
        const kind = next.instance?.activation?.selector?.kind;
        const instanceId = previous.instance?.owner?.instanceId;
        if (
          previous.kind !== undefined ||
          next.kind !== undefined ||
          !["thread", "global", "settings"].includes(kind) ||
          previous.instance?.activation?.selector?.kind !== kind ||
          typeof instanceId !== "string"
        )
          fail("INVALID_INSTANCE_CONTROL");
        if (original.controlHash !== expected)
          return { conflict: { controlHash: original.controlHash, instanceId } };
        replacing = true;
      } else if (typeof expected === "string") {
        fail("INSTANCE_UNAVAILABLE");
      } else if (original && (!original.activationRenewable || !activation.renewable)) {
        fail("INSTANCE_UNAVAILABLE");
      }
      if (original && row) fail("INSTANCE_CONTROL_CHANGED");
      detach = original;
    }
    if (row) {
      this.live(row, c.identityHash);
      if (
        row.ownerHash !== c.ownerHash ||
        row.snapshotJson !== c.snapshotJson ||
        row.expiresAt !== c.expiresAt ||
        row.contextToken !== c.contextToken ||
        row.modelToken !== c.modelToken ||
        row.modelThreadHash !== c.modelThreadHash ||
        (row.settingsVersion !== undefined) !== !!c.settings
      )
        fail("INSTANCE_CONTROL_CHANGED");
    } else {
      if (
        [...this.controls.values()].some((other) => other.ownerHash === c.ownerHash)
      )
        fail("INSTANCE_CONTROL_CHANGED");
      if (!replacing && this.liveFor(c.identityHash, now) >= 512)
        fail("INSTANCE_LIMIT");
      const inserted: ControlRow = {
        controlHash: c.controlHash,
        identityHash: c.identityHash,
        ownerHash: c.ownerHash,
        snapshotJson: c.snapshotJson,
        expiresAt: c.expiresAt,
        pruneAt: now + INVOCATION_RECEIPT_RETENTION_MS,
        closed: false,
        ...(activation
          ? {
              activationToken: activation.token,
              activationAnchorHash: activation.anchorHash,
              activationBindingHash: activation.bindingHash,
              activationRenewable: activation.renewable,
            }
          : {}),
        ...(c.contextToken
          ? { contextToken: c.contextToken, contextVersion: 0 }
          : {}),
        ...(c.modelToken
          ? { modelToken: c.modelToken, modelThreadHash: c.modelThreadHash }
          : {}),
        ...(c.settings ? { settingsVersion: 0 } : {}),
      };
      // All checks must pass before either map changes. A failed issue leaves
      // the original activation reachable, including at the live-row limit.
      if (detach) {
        if (replacing) this.retire(detach);
        detach.activationAnchorHash = undefined;
        detach.activationToken = undefined;
      }
      this.controls.set(c.controlHash, inserted);
      if (activation) this.anchors.set(activation.anchorHash, c.controlHash);
    }
    const current = this.controls.get(c.controlHash)!;
    return {
      ...(activation ? { token: activation.token } : {}),
      control: this.view(current),
    };
  }

  private lastPrune = 0;
  private prune() {
    const now = this.now();
    if (now - this.lastPrune < 60_000) return;
    this.lastPrune = now;
    for (const [key, row] of this.controls)
      if (row.pruneAt <= now) {
        this.controls.delete(key);
        if (row.activationAnchorHash) this.anchors.delete(row.activationAnchorHash);
      }
  }
}

/** A local install keeps model forms up to the invoker's own params limit
 * (512 KiB) with room for the record around them. */
export const localPluginControls = new LocalPluginControlStore(
  undefined,
  576 * 1024,
);
