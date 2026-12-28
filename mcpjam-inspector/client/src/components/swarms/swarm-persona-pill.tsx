import { Badge } from "@mcpjam/design-system/badge";
import { PersonaPixelAvatar } from "./persona-pixel-avatar";

export type SwarmPersonaIdentity = {
  _id: string;
  name: string;
  avatarShape?: number;
  avatarPalette?: number;
};

export function SwarmPersonaPill({
  name,
  persona,
}: {
  name: string;
  persona?: SwarmPersonaIdentity;
}) {
  return (
    <Badge
      variant="outline"
      title={name}
      className="h-6 min-w-0 shrink justify-start gap-1 rounded-full bg-popover py-0 pr-2 pl-1 font-normal text-popover-foreground"
    >
      <PersonaPixelAvatar
        seed={persona?._id ?? name}
        shapeIndex={persona?.avatarShape}
        paletteIndex={persona?.avatarPalette}
        size="sm"
        className="size-5! animate-none [&>svg]:size-5"
      />
      <span className="min-w-0 truncate">{name}</span>
    </Badge>
  );
}
