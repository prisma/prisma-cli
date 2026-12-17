export type BranchRole = "preview" | "production";

export interface BranchSummary {
  id: string;
  name: string;
  role: BranchRole;
  /** The group whose variables the branch receives. Absent when the API does not report it. */
  variableGroup?: { id: string; name: string };
}

export interface BranchListResult {
  projectId: string;
  projectName: string;
  branches: BranchSummary[];
}
