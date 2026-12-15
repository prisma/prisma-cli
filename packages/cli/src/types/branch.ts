export type BranchRole = "preview" | "production";
export type BranchKind = BranchRole;

export interface BranchSummary {
  id: string;
  name: string;
  role: BranchRole;
}

export interface BranchListResult {
  projectId: string;
  projectName: string;
  branches: BranchSummary[];
}
