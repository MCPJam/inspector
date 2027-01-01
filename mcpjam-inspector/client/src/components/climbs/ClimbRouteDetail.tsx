import { useAppNavigate, useCurrentLocationParts } from "@/lib/app-navigation";
import { ClimbPage } from "./ClimbPage";

/** Both Climb destinations accept the same agent sign-in links. */
export function ClimbRouteDetail(props: {
  projectId: string;
  climbId: string;
  preview?: boolean;
  suiteId?: string;
}) {
  const { pathname, search, hash } = useCurrentLocationParts();
  const navigate = useAppNavigate();
  const params = new URLSearchParams(search);

  function dropLink() {
    params.delete("signIn");
    navigate(`${pathname}${params.size ? `?${params}` : ""}${hash}`, {
      replace: true,
    });
  }

  return (
    <ClimbPage
      {...props}
      linkMockId={params.get("signIn") ?? undefined}
      onLinkDone={dropLink}
    />
  );
}
