import { HARNESS_IDS, resolvePluginExtensions } from "@mcpjam/sdk/host-config/internal";
import { effectiveHarnessId, harnessSurfaceRefusal, usesMcpjamClient, type HarnessSurface } from "../harness-descriptors";
import { turnApprovalPolicy, type ApprovalOrigin } from "../tool-approval";
import type { Capability, CapabilityGroup, SessionView } from "./types";

type ClientProfile = NonNullable<Parameters<typeof resolvePluginExtensions>[0]> & {
  agentLoop?: string | null;
  harness?: string | null;
};

export function resolveClientSessionCapabilities(input: {
  profile: ClientProfile;
  surface: HarnessSurface;
  approvalOrigin: ApprovalOrigin;
  driverAdmitted: boolean;
  status: SessionView["status"];
  /** Each owner declares which controls it can serve for this particular session. */
  connected: Readonly<Partial<Record<CapabilityGroup, boolean>>>;
}): Pick<SessionView, "capabilities" | "answeredBy"> {
  const { profile, surface, approvalOrigin, driverAdmitted, connected, status } = input;
  const id = effectiveHarnessId(profile);
  const harness = HARNESS_IDS.find((known) => known === id);
  const refusal = harness ? harnessSurfaceRefusal(harness, surface) : id ? "Unknown harness" : undefined;
  const answeredBy = turnApprovalPolicy(approvalOrigin).answer === "person"
    ? "person"
    : !refusal && driverAdmitted ? "driver" : "nobody";
  const blocks = (group: CapabilityGroup): Capability => {
    if (refusal) return { available: false, reason: refusal };
    if (status === "ended") return { available: false, reason: "The session has ended." };
    return connected[group] ? { available: true } : { available: false, reason: "Unavailable in this session." };
  };
  const answer = (group: CapabilityGroup): Capability => answeredBy === "nobody"
    ? { available: false, reason: "This session has no responder." }
    : blocks(group);
  const plugins = usesMcpjamClient(profile) && resolvePluginExtensions(profile).enabled
    ? blocks("plugins")
    : { available: false as const, reason: "Plugin extensions are unavailable for this client." };
  return { answeredBy, capabilities: {
    conversation: blocks("conversation"), approvals: answer("approvals"), questions: answer("questions"),
    consents: answer("consents"), "sign-in": answer("sign-in"), apps: blocks("apps"), plugins,
    browser: blocks("browser"), skills: blocks("skills"), events: blocks("events"), tasks: answer("tasks"),
  } };
}
