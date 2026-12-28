import { activationOpen } from "../activation-replacement.js";
import { describe, expect, it, vi } from "vitest";
import { LocalPluginControlStore, pluginLocalStoresEnabled } from "../local-store.js";
import { createPluginInstanceControlPort } from "../instance-store.js";
import {
  PluginInstanceRegistry,
  type PluginInstanceBinding,
} from "../instances.js";
import { PLUGIN_INSTANCE_CONTROL_PATH } from "../../../../shared/plugin-invocation-receipts.js";

const identity = {
  actorId: "local-actor",
  projectId: "local-project",
  workspaceId: "local-workspace",
  subject: "local-subject",
};
const binding: PluginInstanceBinding = {
  runtime: "chatgpt",
  hostId: "host",
  hostRevision: "rev",
  serverId: "server",
  bindingId: "binding",
  resourceUri: "ui://app",
  serverIdentity: { kind: "standalone", serverId: "server" },
  contextEnabled: true,
  activation: {
    selector: { kind: "global" },
    toolName: "library",
    revision: "tool-rev",
  },
};
const signal = () => AbortSignal.timeout(5000);

describe("local installs keep App controls in-process", () => {
  it("is on only for local installs without a service token", () => {
    expect(pluginLocalStoresEnabled({}, false)).toBe(true);
    expect(pluginLocalStoresEnabled({ INSPECTOR_SERVICE_TOKEN: "t" }, false)).toBe(
      false,
    );
    expect(pluginLocalStoresEnabled({}, true)).toBe(false);
  });

  it("opens, restores, renews, updates context and closes an App without the backend", async () => {
    const fetchImpl = vi.fn();
    const port = createPluginInstanceControlPort(identity, {
      env: {},
      hosted: false,
      fetchImpl,
    })!;
    const registry = new PluginInstanceRegistry();
    const opened = await registry.openActivationPersistent(
      identity,
      binding,
      signal(),
      port,
    );
    // Same activation on reopen, including from a cold registry.
    const again = await new PluginInstanceRegistry().openActivationPersistent(
      identity,
      binding,
      signal(),
      port,
    );
    expect(again.token).toBe(opened.token);
    expect(again.instance.activation.operationId).toBe(
      opened.instance.activation.operationId,
    );
    const changed = await registry.changeContextPersistent(
      opened.token,
      identity,
      {
        kind: "update",
        request: {
          operationId: "op-1",
          sequence: 1,
          params: { content: [{ type: "text", text: "local" }] },
        },
      },
      signal(),
      async () => {},
      port,
    );
    expect(changed.snapshot.state?.content).toEqual([
      { type: "text", text: "local" },
    ]);
    // Foreign identities never see this App.
    const foreign = createPluginInstanceControlPort(
      { ...identity, subject: "other" },
      { env: {}, hosted: false },
    )!;
    await expect(foreign.read(opened.token, signal())).resolves.toBeNull();
    await registry.closePersistent(opened.token, identity, signal(), port);
    await expect(
      new PluginInstanceRegistry().getPersistent(
        opened.token,
        identity,
        signal(),
        port,
      ),
    ).rejects.toThrow("INSTANCE_UNAVAILABLE");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("replaces a retained App once and fences its context and stale requests", async () => {
    const actor = { ...identity, workspaceId: crypto.randomUUID() };
    const port = createPluginInstanceControlPort(actor, { env: {}, hosted: false })!;
    const registry = new PluginInstanceRegistry();
    const open = (hostRevision: string) =>
      activationOpen((attempt) =>
        registry.openActivationPersistent(
          actor,
          { ...binding, hostRevision },
          signal(),
          port,
          attempt,
        ),
      )();
    const first = await open("codex");
    const lifetime = registry.signal(first.token, actor);
    const [winner, concurrent] = await Promise.all([open("mcpjam"), open("mcpjam")]);
    expect(winner.token).toBe(concurrent.token);
    expect(winner.replacedInstanceId).toBe(first.instance.owner.instanceId);
    expect(winner.instance.activation.operationId).not.toBe(
      first.instance.activation.operationId,
    );
    expect(lifetime.aborted).toBe(true);
    await expect(port.read(first.token, signal())).rejects.toThrow(
      "INSTANCE_UNAVAILABLE",
    );
    await expect(
      port.renew!(first.token, { expiresAt: Date.now() + 60000 }, signal()),
    ).rejects.toThrow("INSTANCE_UNAVAILABLE");
    expect(await port.contexts!(signal())).toEqual([winner.token]);
    await port.close(first.token, signal());
    expect((await open("mcpjam")).token).toBe(winner.token);
  });

  it("re-admits a losing tab and reads the winner without replacing it again", async () => {
    const actor = { ...identity, workspaceId: crypto.randomUUID() };
    const port = createPluginInstanceControlPort(actor, { env: {}, hosted: false })!;
    const registry = new PluginInstanceRegistry();
    await registry.openActivationPersistent(actor, binding, signal(), port);
    const latest = { ...binding, hostRevision: "latest" };
    const other = new PluginInstanceRegistry();
    let winner: string | undefined;
    const opened = await activationOpen(async (attempt) => {
      if (attempt.mode === "replace") {
        winner = (
          await activationOpen((race) =>
            other.openActivationPersistent(actor, latest, signal(), port, race),
          )()
        ).token;
      }
      return registry.openActivationPersistent(
        actor,
        attempt.mode === "read" ? latest : { ...binding, hostRevision: "stale" },
        signal(),
        port,
        attempt,
      );
    })();
    expect(winner).toBeDefined();
    expect(opened.token).toBe(winner);
  });

  it("opens afresh when the original disappears before replacement", async () => {
    const actor = { ...identity, workspaceId: crypto.randomUUID() };
    const port = createPluginInstanceControlPort(actor, { env: {}, hosted: false })!;
    const registry = new PluginInstanceRegistry();
    const original = await registry.openActivationPersistent(actor, binding, signal(), port);
    const latest = { ...binding, hostRevision: "new" };
    const modes: string[] = [];
    const opened = await activationOpen(async (attempt) => {
      modes.push(attempt.mode);
      if (attempt.mode === "replace")
        await registry.closePersistent(original.token, actor, signal(), port);
      return registry.openActivationPersistent(actor, latest, signal(), port, attempt);
    })();
    expect(modes).toEqual(["open", "replace", "open"]);
    expect(opened.token).not.toBe(original.token);
    expect(opened.instance.hostRevision).toBe("new");
  });

  it("leaves the winner live after a lost replacement response", async () => {
    const actor = { ...identity, workspaceId: crypto.randomUUID() };
    const port = createPluginInstanceControlPort(actor, { env: {}, hosted: false })!;
    const registry = new PluginInstanceRegistry();
    await registry.openActivationPersistent(actor, binding, signal(), port);
    const latest = { ...binding, hostRevision: "new" };
    let committed: string | undefined;
    await expect(
      activationOpen(async (attempt) => {
        const opened = await registry.openActivationPersistent(
          actor,
          latest,
          signal(),
          port,
          attempt,
        );
        committed = opened.token;
        throw new Error("lost reply");
      })(),
    ).rejects.toThrow("lost reply");
    const retry = await new PluginInstanceRegistry().openActivationPersistent(
      actor,
      latest,
      signal(),
      port,
    );
    expect(retry.token).toBe(committed);
  });

  it("a close on one replica ends the copy on every replica, and the next open is fresh", async () => {
    const port = createPluginInstanceControlPort(identity, {
      env: {},
      hosted: false,
    })!;
    const closing = new PluginInstanceRegistry();
    const other = new PluginInstanceRegistry();
    const opened = await closing.openActivationPersistent(
      identity,
      { ...binding, hostRevision: "replicas" },
      signal(),
      port,
    );
    await other.getPersistent(opened.token, identity, signal(), port);
    const retained = other.signal(opened.token, identity);
    await closing.closePersistent(opened.token, identity, signal(), port);
    await expect(
      other.getPersistent(opened.token, identity, signal(), port),
    ).rejects.toThrow("INSTANCE_UNAVAILABLE");
    expect(retained.aborted).toBe(true);
    const reopened = await other.openActivationPersistent(
      identity,
      { ...binding, hostRevision: "replicas" },
      signal(),
      port,
    );
    expect(reopened.token).not.toBe(opened.token);
    expect(reopened.instance.activation.operationId).not.toBe(
      opened.instance.activation.operationId,
    );
  });

  it("enforces expiry, renewal limits and the context version contract", async () => {
    let now = 1_000_000;
    const store = new LocalPluginControlStore(() => now);
    const request = store.handler(PLUGIN_INSTANCE_CONTROL_PATH, "UNAVAILABLE");
    const identityHash = "a".repeat(64);
    const controlHash = "b".repeat(64);
    const token = "t".repeat(43);
    const issued = await request(
      {
        action: "issue",
        identityHash,
        controlHash,
        ownerHash: "c".repeat(64),
        snapshotJson: JSON.stringify({ instance: { activation: {} } }),
        expiresAt: now + 1000,
        contextToken: token,
        activation: {
          token,
          anchorHash: "d".repeat(64),
          bindingHash: "e".repeat(64),
          renewable: true,
        },
      },
      signal(),
    );
    expect(issued).toMatchObject({ token, control: { contextVersion: 0 } });
    await expect(
      request(
        { action: "context", identityHash, controlHash, expectedVersion: 1, contextJson: "{}" },
        signal(),
      ),
    ).rejects.toThrow("INSTANCE_CONTEXT_CONFLICT");
    await expect(
      request(
        { action: "renew", identityHash, controlHash, expiresAt: now + 31 * 60_000 },
        signal(),
      ),
    ).rejects.toThrow("INVALID_INSTANCE_CONTROL");
    await request(
      { action: "renew", identityHash, controlHash, expiresAt: now + 5000 },
      signal(),
    );
    now += 2000;
    await expect(
      request({ action: "read", identityHash, controlHash }, signal()),
    ).resolves.toMatchObject({ control: { expiresAt: 1_005_000 } });
    now += 4000;
    await expect(
      request({ action: "read", identityHash, controlHash }, signal()),
    ).rejects.toThrow("INSTANCE_UNAVAILABLE");
  });
  it("leaves out context the caller holds, as the backend does", async () => {
    const store = new LocalPluginControlStore(() => 1_000_000);
    const request = store.handler(PLUGIN_INSTANCE_CONTROL_PATH, "UNAVAILABLE");
    const key = { identityHash: "a".repeat(64), controlHash: "b".repeat(64) };
    const token = "t".repeat(43);
    const sent = async (command: Record<string, unknown>) => {
      try {
        const { control } = await request({ ...key, ...command }, signal());
        return "contextJson" in control;
      } catch (error) {
        return (error as Error).message;
      }
    };
    const outcomes = [];
    for (const command of [
      {
        action: "issue",
        ownerHash: "c".repeat(64),
        snapshotJson: JSON.stringify({ instance: { activation: {} } }),
        expiresAt: 1_001_000,
        contextToken: token,
        activation: {
          token,
          anchorHash: "d".repeat(64),
          bindingHash: "e".repeat(64),
          renewable: true,
        },
      },
      {
        action: "context",
        expectedVersion: 0,
        contextJson: '{"a":1}',
        knownContextVersion: 1,
      },
      { action: "read", knownContextVersion: 1 },
      { action: "read", knownContextVersion: 0 },
      { action: "read" },
      { action: "renew", expiresAt: 1_002_000, knownContextVersion: 1 },
      { action: "renew", expiresAt: 1_003_000 },
      { action: "read", knownContextVersion: 1.5 },
    ])
      outcomes.push(await sent(command));
    // The same answers as the backend's parity scenario.
    expect(outcomes).toEqual([
      false,
      false,
      false,
      true,
      true,
      false,
      true,
      "INVALID_INSTANCE_CONTROL",
    ]);
  });
  it("refuses to renew unattended runs and past host-selected file bytes", async () => {
    let now = 1_000_000;
    const store = new LocalPluginControlStore(() => now);
    const request = store.handler(PLUGIN_INSTANCE_CONTROL_PATH, "UNAVAILABLE");
    const identityHash = "a".repeat(64);
    let seed = 0;
    const issue = async (snapshot: unknown) => {
      seed++;
      const controlHash = seed.toString(16).padStart(64, "0");
      const token = String.fromCharCode(96 + seed).repeat(43);
      await request(
        {
          action: "issue",
          identityHash,
          controlHash,
          ownerHash: (seed + 10).toString(16).padStart(64, "0"),
          snapshotJson: JSON.stringify(snapshot),
          expiresAt: now + 1000,
          activation: {
            token,
            anchorHash: (seed + 20).toString(16).padStart(64, "0"),
            bindingHash: "e".repeat(64),
            renewable: false,
          },
        },
        signal(),
      );
      return (expiresAt: number) =>
        request({ action: "renew", identityHash, controlHash, expiresAt }, signal());
    };
    const unattended = await issue({ kind: "unattended-run", activation: {} });
    await expect(unattended(now + 2000)).rejects.toThrow(
      "INVALID_INSTANCE_CONTROL",
    );
    const owned = {
      name: "upload.stl",
      mimeType: "model/stl",
      size: 1,
      sha256: "f".repeat(64),
      relativePath: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/upload.stl",
      resourceId: "f".repeat(64),
      ownership: {
        version: 1,
        name: `mcpjam-form-${"f".repeat(64)}`,
        identity: { dev: "1", ino: "2" },
        createdAt: now,
        expiresAt: now + 30 * 60_000,
        bindingDigest: "f".repeat(64),
        bytes: 1,
      },
    };
    const viewer = await issue({ instance: { activation: { file: owned } } });
    // Within the file's ownership the lease extends; past it, it never does.
    await expect(viewer(now + 20 * 60_000)).resolves.toBeDefined();
    now += 15 * 60_000;
    await expect(viewer(now + 30 * 60_000)).rejects.toThrow(
      "INVALID_INSTANCE_CONTROL",
    );
  });
  it("renews a writable saved-file viewer past its first 30 minutes, like the backend", async () => {
    let now = 1_000_000;
    const store = new LocalPluginControlStore(() => now);
    const request = store.handler(PLUGIN_INSTANCE_CONTROL_PATH, "UNAVAILABLE");
    const identityHash = "a".repeat(64);
    const controlHash = "9".repeat(64);
    const token = "v".repeat(43);
    // A writable viewer is a saved resource with a local target; only
    // host-selected bytes carry an ownership deadline a lease can't pass.
    const file = {
      kind: "saved-resource",
      version: 1,
      uri: "cad://part",
      name: "part.stl",
      localTarget: {
        root: "/fixture",
        relativePath: "part.stl",
        uri: "cad://part",
        exclusiveWrites: true,
      },
    };
    await request(
      {
        action: "issue",
        identityHash,
        controlHash,
        ownerHash: "8".repeat(64),
        snapshotJson: JSON.stringify({
          instance: {
            activation: {
              selector: { kind: "file", requestId: crypto.randomUUID() },
              file,
            },
          },
        }),
        expiresAt: now + 30 * 60_000,
        activation: {
          token,
          anchorHash: "7".repeat(64),
          bindingHash: "e".repeat(64),
          renewable: false,
        },
      },
      signal(),
    );
    for (let round = 0; round < 6; round++) {
      now += 10 * 60_000;
      await expect(
        request(
          { action: "renew", identityHash, controlHash, expiresAt: now + 30 * 60_000 },
          signal(),
        ),
      ).resolves.toMatchObject({ control: { expiresAt: now + 30 * 60_000 } });
    }
    // An hour in, the same activation is still live.
    await expect(
      request({ action: "read", identityHash, controlHash }, signal()),
    ).resolves.toMatchObject({ control: { expiresAt: now + 30 * 60_000 } });
  });
  it("keeps a suspended model form above the backend's limit only on a local install", async () => {
    const { localPluginControls } = await import("../local-store.js");
    let seed = 0;
    const issue = (
      request: ReturnType<LocalPluginControlStore["handler"]>,
      snapshot: unknown,
    ) => {
      seed++;
      return request(
        {
          action: "issue",
          identityHash: "a".repeat(64),
          controlHash: seed.toString(16).padStart(64, "0"),
          ownerHash: (seed + 100).toString(16).padStart(64, "0"),
          snapshotJson: JSON.stringify(snapshot),
          expiresAt: Date.now() + 60_000,
        },
        signal(),
      );
    };
    const drawing = "x".repeat(200 * 1024);
    const local = localPluginControls.handler(
      PLUGIN_INSTANCE_CONTROL_PATH,
      "UNAVAILABLE",
    );
    await issue(local, { kind: "model-form", params: { drawing } });
    // Only model forms get the room; any other row keeps the backend's limit.
    await expect(issue(local, { kind: "form-source", drawing })).rejects.toThrow(
      "INVALID_INSTANCE_CONTROL",
    );
    // A store under the backend's rules refuses the same form.
    const backendRules = new LocalPluginControlStore().handler(
      PLUGIN_INSTANCE_CONTROL_PATH,
      "UNAVAILABLE",
    );
    await expect(
      issue(backendRules, { kind: "model-form", params: { drawing } }),
    ).rejects.toThrow("INVALID_INSTANCE_CONTROL");
  });
  it("keeps, discovers, renews and closes model Apps like the backend", async () => {
    let now = 1_000_000;
    const store = new LocalPluginControlStore(() => now);
    const request = store.handler(PLUGIN_INSTANCE_CONTROL_PATH, "UNAVAILABLE");
    const identityHash = "a".repeat(64);
    const controlHash = "b".repeat(64);
    const threadHash = "c".repeat(64);
    const token = "m".repeat(43);
    const model = {
      action: "issue",
      identityHash,
      controlHash,
      ownerHash: "d".repeat(64),
      snapshotJson: JSON.stringify({ version: 1, kind: "model-app" }),
      expiresAt: now + 60_000,
      contextToken: token,
      modelToken: token,
      modelThreadHash: threadHash,
    };
    const list = () =>
      request({ action: "list-models", identityHash, threadHash }, signal());
    // Discovery fields come together, well formed, and never with an activation.
    await expect(
      request({ ...model, modelThreadHash: undefined }, signal()),
    ).rejects.toThrow("INVALID_INSTANCE_CONTROL");
    await expect(
      request({ ...model, modelToken: "short" }, signal()),
    ).rejects.toThrow("INVALID_INSTANCE_CONTROL");
    await expect(
      request(
        {
          ...model,
          activation: {
            token,
            anchorHash: "e".repeat(64),
            bindingHash: "f".repeat(64),
            renewable: true,
          },
        },
        signal(),
      ),
    ).rejects.toThrow("INVALID_INSTANCE_CONTROL");
    await request(model, signal());
    await expect(
      request({ ...model, modelThreadHash: "e".repeat(64) }, signal()),
    ).rejects.toThrow("INSTANCE_CONTROL_CHANGED");
    expect(await list()).toEqual({ tokens: [token] });
    // Renewal extends the same row past its original deadline.
    now += 50_000;
    await request(
      { action: "renew", identityHash, controlHash, expiresAt: now + 60_000 },
      signal(),
    );
    now += 50_000;
    await expect(
      request({ action: "read", identityHash, controlHash }, signal()),
    ).resolves.toMatchObject({ control: { expiresAt: now + 10_000 } });
    await request({ action: "close", identityHash, controlHash }, signal());
    expect(await list()).toEqual({ tokens: [] });
    await expect(
      request(
        { action: "renew", identityHash, controlHash, expiresAt: now + 60_000 },
        signal(),
      ),
    ).rejects.toThrow("INSTANCE_UNAVAILABLE");
    // A model row whose snapshot is not a model App's has no lease to renew.
    await request(
      {
        ...model,
        controlHash: "9".repeat(64),
        ownerHash: "8".repeat(64),
        snapshotJson: JSON.stringify({ exact: true }),
        expiresAt: now + 30_000,
      },
      signal(),
    );
    await expect(
      request(
        {
          action: "renew",
          identityHash,
          controlHash: "9".repeat(64),
          expiresAt: now + 60_000,
        },
        signal(),
      ),
    ).rejects.toThrow("INVALID_INSTANCE_CONTROL");
  });
});
