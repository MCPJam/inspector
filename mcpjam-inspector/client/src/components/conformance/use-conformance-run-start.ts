import { useEffect, useEffectEvent, useState } from "react";
import type { ServerWithName } from "@/hooks/use-app-state";
import { DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS } from "@/shared/conformance-timeout";
import { toast } from "@/lib/toast";
import { NO_SERVERS_MESSAGE, type ConformanceView } from "./ConformancePageChrome";
import type { ConformanceConnectServer } from "./connect-conformance-server";

type Connection =
  | { status: "idle" }
  | { status: "connecting" | "ready"; startedAt: number; endsAt: number }
  | { status: "failed"; needsSignIn: boolean };

/** Count a reconnect against the same deadline as version discovery and checks. */
export function useConformanceRunStart({
  server,
  runAll,
  canRun,
  onConnectServer,
  autoStart,
  onAutoStart,
  onConnectingChange,
  onViewChange,
  endsAt,
  runTimeoutSeconds = DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS,
}: {
  server: ServerWithName;
  runAll: (endsAt?: number) => Promise<void>;
  canRun: boolean;
  onConnectServer?: ConformanceConnectServer;
  autoStart?: boolean;
  onAutoStart?: () => void;
  onConnectingChange?: (connecting: boolean) => void;
  onViewChange: (view: ConformanceView) => void;
  endsAt?: number;
  runTimeoutSeconds?: number;
}) {
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [connect, setConnect] = useState<Connection>({ status: "idle" });
  const isConnected = server.connectionStatus === "connected";
  const isConnecting = connect.status === "connecting" || connect.status === "ready";
  const budget = runTimeoutSeconds * 1000;

  const connectAndRun = async (signIn = false) => {
    if (!onConnectServer) return;
    const end = endsAt ?? Date.now() + budget;
    const attempt = { status: "connecting" as const, startedAt: end - budget, endsAt: end };
    setConnect(attempt);
    if (end <= Date.now()) return;
    let outcome: Awaited<ReturnType<ConformanceConnectServer>>;
    try {
      outcome = await onConnectServer(server.name, { signIn });
    } catch {
      outcome = "failed";
    }
    setConnect((current) => {
      if (current !== attempt || Date.now() >= end) return current;
      return outcome === "ready"
        ? { ...attempt, status: "ready" }
        : { status: "failed", needsSignIn: outcome === "reauth" };
    });
  };

  // A successful connection may render after its promise resolves. A late
  // connection cannot start a second run or give the first one a fresh budget.
  useEffect(() => {
    if (connect.status === "failed" && isConnected) setConnect({ status: "idle" });
    if (connect.status !== "connecting" && connect.status !== "ready") return;
    const begin = () => {
      setConnect({ status: "idle" });
      setStartedAt(connect.startedAt);
      void runAll(connect.endsAt);
    };
    if (connect.status === "ready" && isConnected) {
      begin();
      return;
    }
    const timer = setTimeout(begin, Math.max(0, connect.endsAt - Date.now()));
    return () => clearTimeout(timer);
  }, [connect, isConnected, runAll]);

  const handleRun = () => {
    if (!canRun) {
      toast.info(NO_SERVERS_MESSAGE);
      return;
    }
    if (!isConnected && onConnectServer) {
      void connectAndRun();
      return;
    }
    setConnect({ status: "idle" });
    setStartedAt(endsAt === undefined ? Date.now() : endsAt - budget);
    onViewChange("overview");
    void runAll(endsAt);
  };

  // Defer until the mount survives StrictMode's trial unmount.
  const start = useEffectEvent(() => {
    onAutoStart?.();
    handleRun();
  });
  useEffect(() => {
    if (!autoStart) return;
    let mounted = true;
    queueMicrotask(() => {
      if (mounted) start();
    });
    return () => { mounted = false; };
  }, [autoStart]);
  const reportConnecting = useEffectEvent((busy: boolean) => onConnectingChange?.(busy));
  useEffect(() => {
    if (!isConnecting) return;
    reportConnecting(true);
    return () => reportConnecting(false);
  }, [isConnecting]);

  return { startedAt, connect, connectAndRun, isConnecting, isConnected, handleRun };
}
