export const CLIENT_REFUSAL_LABEL = "Refused by client";

export function ClientRefusalLabel() {
  return (
    <span className="shrink-0 text-[10px] font-medium uppercase tracking-wide text-warning">
      {CLIENT_REFUSAL_LABEL}
    </span>
  );
}
