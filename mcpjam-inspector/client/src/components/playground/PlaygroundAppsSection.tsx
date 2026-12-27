import { ClientAppsSection } from "@/components/client-workspace/ClientAppsSection";
import { useExtensionApps } from "@/components/host-workspace/use-extension-apps";

export function PlaygroundAppsSection() {
  const extension = useExtensionApps();
  return <ClientAppsSection extension={extension} />;
}
