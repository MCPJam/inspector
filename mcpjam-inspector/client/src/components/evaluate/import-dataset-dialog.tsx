import { useEffect, useRef, useState } from "react";
import {
  AuthoringRequestError,
  authoringRequest,
} from "@/lib/apis/eval-authoring-api";
import {
  clearImportDialogResume,
  saveImportDialogResume,
  type ImportDialogResume,
} from "@/lib/import-dialog-resume";
import type { ConnectionStatus } from "@/state/app-types";
import { followAuthoringJob } from "@/lib/mcpjam-agent/eval-workspace";
import { describeMCPJamLimitMessage } from "@/lib/mcpjam-limit";
import { Button } from "@mcpjam/design-system/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import { MAX_MARKDOWN_BYTES } from "@/shared/markdown-case-import";
import type { EvalSuiteEnvironmentTarget } from "../evals/types";
import { isDeletedServerError } from "../evals/deleted-server-helpers";
import { EnvironmentTargetPicker } from "../evals/environment-target-picker";
import { ImportDialogSignIn } from "./import-dialog-sign-in";

interface ImportDatasetDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  suiteId: string;
  /**
   * An environment suite whose environments connect different servers: the
   * environments to pick from. The drafts are written for its tools.
   */
  environmentChoices?: EvalSuiteEnvironmentTarget[] | null;
  /**
   * The environment to author against when there is nothing to pick: the
   * only runnable one, or any of several that connect the same servers.
   */
  environmentId?: string;
  /** The project's servers, to name the one whose sign-in is gone. */
  servers?: ReadonlyArray<{ _id: string; name: string }>;
  serverStatus?: (serverName: string) => ConnectionStatus | undefined;
  /** Starts the server's sign-in; resolves `reauth` when it leaves the page. */
  onReconnectServer?: (
    serverName: string,
  ) => Promise<{ status: string; error?: string }>;
  /** Set when the dialog reopens after the user left to sign in. */
  returnedFrom?: ImportDialogResume | null;
  /** Set when the suite's server group references a deleted server. */
  deletedServerReason?: string;
  /** Open suite settings so the user can pick another server group. */
  onOpenSettings?: () => void;
}

function signInServerIdOf(error: unknown): string | null {
  const details =
    error instanceof AuthoringRequestError ? error.details : undefined;
  return details?.oauthRequired === true &&
    typeof details.serverId === "string"
    ? details.serverId
    : null;
}

export function ImportDatasetDialog({
  open,
  onOpenChange,
  projectId,
  suiteId,
  environmentChoices,
  environmentId: defaultEnvironmentId,
  servers,
  serverStatus,
  onReconnectServer,
  returnedFrom,
  deletedServerReason,
  onOpenSettings,
}: ImportDatasetDialogProps) {
  const [file, setFile] = useState<File | null>(null);
  const [environmentId, setEnvironmentId] = useState(
    () => returnedFrom?.environmentId,
  );
  const needsEnvironment = Boolean(environmentChoices?.length);
  const pickedEnvironmentId = environmentChoices?.some(
    (target) => target.environmentId === environmentId,
  )
    ? environmentId
    : undefined;
  const startEnvironmentId = pickedEnvironmentId ?? defaultEnvironmentId;
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<"idle" | "extracting" | "reconnecting">(
    "idle",
  );
  const [signInServerId, setSignInServerId] = useState<string | null>(null);
  const activeSignInServerId = signInServerId ?? returnedFrom?.serverId;
  const signInServerName = servers?.find(
    (server) => server._id === activeSignInServerId,
  )?.name;
  // The limit dialog already opened on the refusal; the inline line only has
  // to say why the import stopped. The wire sentence ("… Use BYOK or try
  // again tomorrow.") is authored by a Convex backend outside this repo, so
  // matching the other two case-creation surfaces has to happen here.
  const errorText = error ? describeMCPJamLimitMessage(error) ?? error : null;
  const controller = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const startIdentity = useRef({ file: null as File | null, key: "" });
  const busy = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    generation.current++;
    controller.current?.abort();
    busy.current = false;
    setFile(null);
    setError(null);
    setSignInServerId(null);
    setPhase("idle");
    // Opened from the record: it has done its job.
    if (open && returnedFrom) clearImportDialogResume();
    return () => {
      generation.current++;
      controller.current?.abort();
    };
  }, [open, projectId, suiteId, returnedFrom]);

  const close = () => {
    generation.current++;
    controller.current?.abort();
    // Closing drops a pending reopen: a reconnect still in flight would
    // otherwise leave the record behind and reopen the dialog unasked.
    clearImportDialogResume();
    onOpenChange(false);
  };
  const selectFile = (files: FileList | null) => {
    setFile(null);
    setError(null);
    if (!files?.length) return;
    if (files.length !== 1) {
      setError("Choose one file.");
      return;
    }
    const candidate = files[0];
    // No extension rule: the model reads the document's shape itself, so a
    // `.csv` or a `.json` is as importable as a `.md`. What a file has to be
    // is TEXT, and only decoding it can decide that — the UTF-8 decode below
    // is the real gate, and a name proves nothing either way.
    if (!candidate.size) {
      setError("The file is empty.");
      return;
    }
    if (candidate.size > MAX_MARKDOWN_BYTES) {
      setError("Split the file into documents of at most 100 KB.");
      return;
    }
    setFile(candidate);
  };
  const extract = async () => {
    if (!file || busy.current) return;
    if (needsEnvironment && !pickedEnvironmentId) return;
    busy.current = true;
    setPhase("extracting");
    setError(null);
    setSignInServerId(null);
    const current = ++generation.current;
    const abort = new AbortController();
    controller.current = abort;
    try {
      let markdown: string;
      try {
        markdown = new TextDecoder("utf-8", { fatal: true }).decode(
          await file.arrayBuffer(),
        );
      } catch {
        // A PDF, an image, a zip: readable as bytes, meaningless as a
        // document. Say so plainly rather than letting the decoder's own
        // message reach the reader.
        throw new Error("This file is not text. Choose a text document.");
      }
      if (!markdown.trim()) throw new Error("The file is empty.");
      if (current !== generation.current) return;
      const result = await authoringRequest(
        {
          operation: "start",
          input: {
            source: "markdown",
            markdown,
            fileName: file.name,
            projectId,
            suiteId,
            ...(startEnvironmentId
              ? { environmentId: startEnvironmentId }
              : {}),
            requestKey: (() => {
              if (startIdentity.current.file !== file)
                startIdentity.current = { file, key: crypto.randomUUID() };
              return startIdentity.current.key;
            })(),
          },
        },
        abort.signal,
      );
      // The job is started either way, but a response that lost its race
      // must not close a dialog the user already reopened on another suite.
      if (current !== generation.current) return;
      void followAuthoringJob({ projectId, suiteId }, result.jobId, {
        takeOver: true,
        // The dialog knows what it started, so the import surface can open on
        // the wait rather than after the first poll answers.
        source: "import",
      });
      onOpenChange(false);
    } catch (e) {
      if (current === generation.current) {
        setError(
          e instanceof Error
            ? e.message
            : "Could not read or extract this file.",
        );
        setSignInServerId(signInServerIdOf(e));
      }
    } finally {
      if (current === generation.current) {
        busy.current = false;
        setPhase("idle");
      }
    }
  };
  const reconnect = async () => {
    if (!onReconnectServer || !signInServerName || !activeSignInServerId)
      return;
    if (busy.current) return;
    busy.current = true;
    saveImportDialogResume({
      suiteId,
      serverId: activeSignInServerId,
      ...(file ? { fileName: file.name } : returnedFrom?.fileName ? { fileName: returnedFrom.fileName } : {}),
      ...(startEnvironmentId ? { environmentId: startEnvironmentId } : {}),
    });
    setPhase("reconnecting");
    const current = generation.current;
    const result = await onReconnectServer(signInServerName).catch(
      (e: unknown) => ({
        status: "failed",
        error: e instanceof Error ? e.message : undefined,
      }),
    );
    // `reauth` means the page is leaving for sign-in: keep the record.
    if (result.status === "reauth" || current !== generation.current) return;
    clearImportDialogResume();
    busy.current = false;
    setPhase("idle");
    if (result.status === "connected") {
      setError(null);
      setSignInServerId(null);
    } else {
      setError(
        result.error ?? `Could not reconnect "${signInServerName}". Try again.`,
      );
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        onOpenAutoFocus={() => {
          returnFocus.current =
            document.activeElement instanceof HTMLElement
              ? document.activeElement
              : null;
        }}
        onCloseAutoFocus={(event) => {
          if (returnFocus.current?.isConnected) {
            event.preventDefault();
            returnFocus.current.focus();
          }
        }}
        className="max-h-[85vh] gap-6 overflow-y-auto p-6 sm:max-w-2xl"
      >
        <DialogHeader className="gap-3">
          <DialogTitle className="text-xl font-semibold">
            Import test cases
          </DialogTitle>
          <DialogDescription>
            AI reads your test plan, however you wrote it, and drafts the
            cases. Review them before saving.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <input
            ref={input}
            tabIndex={-1}
            aria-label="Document file"
            type="file"
            className="sr-only"
            disabled={phase !== "idle"}
            onChange={(event) => {
              selectFile(event.target.files);
              event.target.value = "";
            }}
          />
          <button
            type="button"
            disabled={phase !== "idle"}
            className="min-h-24 w-full rounded-lg border border-dashed border-border px-6 py-8 text-sm transition-colors hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            data-testid="import-dataset-dropzone"
            onClick={() => input.current?.click()}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              if (phase === "idle") selectFile(event.dataTransfer.files);
            }}
          >
            Drop one document here or click to select. Up to 100 KB.
          </button>
          {file && (
            <div className="flex items-center justify-between gap-2 text-sm">
              <span>
                {file.name} · {(file.size / 1024).toFixed(1)} KB
              </span>
              <Button
                variant="ghost"
                disabled={phase !== "idle"}
                onClick={() => {
                  setFile(null);
                  setError(null);
                }}
              >
                Remove file
              </Button>
            </div>
          )}
        </div>
        {environmentChoices?.length ? (
          <EnvironmentTargetPicker
            idPrefix="import"
            legend="Write cases for"
            targets={environmentChoices}
            value={pickedEnvironmentId}
            onChange={setEnvironmentId}
            disabled={phase !== "idle"}
          />
        ) : null}
        {(deletedServerReason || errorText) && (
          <div
            role="alert"
            className="space-y-2 rounded bg-destructive/10 p-3 text-sm text-destructive"
          >
            <p>{errorText ?? deletedServerReason}</p>
            {onOpenSettings &&
              (deletedServerReason || isDeletedServerError(errorText ?? undefined)) && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    close();
                    onOpenSettings();
                  }}
                >
                  Open suite settings
                </Button>
              )}
          </div>
        )}
        {signInServerName && (
          <ImportDialogSignIn
            serverName={signInServerName}
            status={serverStatus?.(signInServerName)}
            returnedFileName={
              !signInServerId && returnedFrom
                ? (returnedFrom.fileName ?? "")
                : undefined
            }
            reconnecting={phase === "reconnecting"}
            onReconnect={
              onReconnectServer && phase === "idle"
                ? () => void reconnect()
                : undefined
            }
          />
        )}
        {phase === "extracting" && <p role="status">Extracting cases…</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button
            onClick={extract}
            disabled={
              Boolean(deletedServerReason) ||
              !file ||
              phase !== "idle" ||
              (needsEnvironment && !pickedEnvironmentId)
            }
          >
            Extract cases
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
