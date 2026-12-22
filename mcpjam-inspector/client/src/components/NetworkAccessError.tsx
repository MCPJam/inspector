import { useEffect, useRef, useState } from "react";

/**
 * Shown when the session-token bootstrap is denied with a 403 because the
 * inspector is being reached over the network (a non-localhost host that isn't
 * in `MCPJAM_ALLOWED_HOSTS`) — the self-hosted-over-the-network case (raw IP /
 * Docker on a remote box).
 *
 * Rendered from the bootstrap catch in `app-bootstrap.tsx` BEFORE the
 * app/providers mount, so it is intentionally self-contained: inline styles
 * and no router/provider context.
 */
export function NetworkAccessError() {
  const hostname = window.location.hostname || "";
  const port =
    window.location.port ||
    (window.location.host?.includes(":")
      ? window.location.host.split(":").pop()
      : "") ||
    "";
  const localhostLabel = port ? `localhost:${port}` : "localhost";
  const localhostUrl = `http://${localhostLabel}${window.location.pathname ?? ""}${window.location.search ?? ""}${window.location.hash ?? ""}`;
  const envValue = `MCPJAM_ALLOWED_HOSTS=${hostname}`;

  const [copied, setCopied] = useState(false);
  const copyResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copyResetTimer.current) clearTimeout(copyResetTimer.current);
    },
    [],
  );
  const flashCopied = () => {
    setCopied(true);
    if (copyResetTimer.current) clearTimeout(copyResetTimer.current);
    copyResetTimer.current = setTimeout(() => setCopied(false), 2000);
  };
  const copyEnvValue = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(envValue);
        flashCopied();
        return;
      }
    } catch {
      // fall through to the execCommand fallback
    }
    try {
      const textarea = document.createElement("textarea");
      textarea.value = envValue;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      try {
        textarea.focus();
        textarea.select();
        if (document.execCommand("copy")) flashCopied();
      } finally {
        document.body.removeChild(textarea);
      }
    } catch {
      // Give up silently; the value is visible above for a manual copy.
    }
  };

  const codeBoxStyle: React.CSSProperties = {
    fontFamily:
      "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace",
    fontSize: "0.8125rem",
    background: "var(--muted)",
    color: "var(--foreground)",
    border: "1px solid var(--border)",
    borderRadius: "0.5rem",
    padding: "0.5rem 0.75rem",
    textAlign: "left",
    wordBreak: "break-all",
  };

  return (
    <div
      style={{
        boxSizing: "border-box",
        padding: "2rem",
        fontFamily: "system-ui, sans-serif",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        minHeight: "100vh",
        maxHeight: "100vh",
        overflowY: "auto",
        backgroundColor: "var(--background)",
        color: "var(--foreground)",
      }}
    >
      <div
        style={{
          margin: "auto 0",
          maxWidth: "440px",
          width: "100%",
          textAlign: "center",
        }}
      >
        <img
          src="/mcp_jam.svg"
          alt="MCPJam Logo"
          style={{
            width: "80px",
            height: "auto",
            display: "block",
            margin: "0 auto 1.25rem",
          }}
        />
        <h1
          style={{
            fontSize: "1.375rem",
            fontWeight: 600,
            marginBottom: "0.5rem",
          }}
        >
          Open MCPJam on localhost.
        </h1>
        <p
          style={{
            color: "var(--muted-foreground)",
            fontSize: "0.9375rem",
            marginBottom: "1.5rem",
            lineHeight: 1.5,
          }}
        >
          For security, MCPJam only runs on localhost or hosts you allow.
        </p>

        <div
          style={{
            display: "flex",
            gap: "0.625rem",
            justifyContent: "center",
            flexWrap: "wrap",
            marginBottom: "1.5rem",
          }}
        >
          <a
            href={localhostUrl}
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "0.625rem 1.25rem",
              backgroundColor: "var(--primary)",
              color: "var(--primary-foreground)",
              borderRadius: "0.5rem",
              fontSize: "0.9375rem",
              fontWeight: 500,
              textDecoration: "none",
            }}
          >
            Open {localhostLabel}
          </a>
          <button
            type="button"
            onClick={() => location.reload()}
            style={{
              padding: "0.625rem 1.125rem",
              cursor: "pointer",
              backgroundColor: "var(--background)",
              color: "var(--foreground)",
              border: "1px solid var(--border)",
              borderRadius: "0.5rem",
              fontSize: "0.9375rem",
              fontWeight: 500,
            }}
          >
            Retry
          </button>
        </div>

        <details
          style={{
            textAlign: "left",
            border: "1px solid var(--border)",
            borderRadius: "0.625rem",
            padding: "0.75rem 1rem",
            backgroundColor: "var(--card)",
          }}
        >
          <summary
            style={{
              cursor: "pointer",
              fontSize: "0.875rem",
              fontWeight: 500,
              color: "var(--foreground)",
            }}
          >
            Use a different host
          </summary>
          <div style={{ marginTop: "0.75rem" }}>
            <p
              style={{
                color: "var(--muted-foreground)",
                fontSize: "0.8125rem",
                marginBottom: "0.625rem",
                lineHeight: 1.5,
              }}
            >
              Add <strong>{hostname}</strong> to{" "}
              <code>MCPJAM_ALLOWED_HOSTS</code>, then restart MCPJam:
            </p>
            <div
              style={{
                display: "flex",
                gap: "0.5rem",
                alignItems: "stretch",
                marginBottom: "0.625rem",
              }}
            >
              <code style={{ ...codeBoxStyle, flex: 1 }}>{envValue}</code>
              <button
                type="button"
                onClick={() => void copyEnvValue()}
                style={{
                  padding: "0 0.75rem",
                  cursor: "pointer",
                  background: "var(--primary)",
                  color: "var(--primary-foreground)",
                  border: "none",
                  borderRadius: "0.5rem",
                  fontSize: "0.8125rem",
                  fontWeight: 500,
                  whiteSpace: "nowrap",
                }}
              >
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
            <p
              style={{
                color: "var(--muted-foreground)",
                fontSize: "0.8125rem",
                margin: 0,
                lineHeight: 1.5,
              }}
            >
              Running in Docker? Pass{" "}
              <code>-e MCPJAM_ALLOWED_HOSTS={hostname}</code> to the container.
              Comma-separate multiple hosts, or use a wildcard like{" "}
              <code>*.example.com</code>.
            </p>
          </div>
        </details>
      </div>
    </div>
  );
}
