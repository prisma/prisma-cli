import type { AuthWorkspace } from "./auth";
import type { ProjectResolution, ProjectSummary } from "./project";

export type BranchRole = "preview" | "production";
export type BranchKind = BranchRole;

export interface BranchSummary {
  id: string;
  name: string;
  role: BranchRole;
  envMap: BranchRole;
  variableGroup: { id: string; name: string; class: string } | null;
}

export interface BranchListResult {
  projectId: string;
  projectName: string;
  verboseContext?: {
    workspace: AuthWorkspace;
    project: ProjectSummary;
    resolution: ProjectResolution;
  };
  branches: BranchSummary[];
}
