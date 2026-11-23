import { Button } from "@mcpjam/design-system/button";
import { buildProjectSwitchTarget, useAppNavigate } from "@/lib/app-navigation";

/** The organization's projects on Home, in the server's order; none, no section. */
export function OrganizationProjects({
  projects,
}: {
  projects: { _id: string; name: string }[] | undefined;
}) {
  const navigate = useAppNavigate();
  if (!projects?.length) return null;
  return (
    <section className="grid gap-2" aria-labelledby="home-projects-heading">
      <h2 id="home-projects-heading" className="text-lg font-medium">
        Your projects
      </h2>
      <div className="border-t border-border">
        {projects.map((project) => (
          <div
            key={project._id}
            className="flex items-center gap-3 border-b border-border py-2.5"
          >
            <p className="min-w-0 flex-1 truncate text-sm font-medium">
              {project.name}
            </p>
            <Button
              variant="outline"
              size="sm"
              aria-label={`Open ${project.name}`}
              onClick={() => navigate(buildProjectSwitchTarget(project._id))}
            >
              Open project
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}
