import type {
  GitRepositoryConnection,
  ProjectListOutput,
  ProjectListResult,
  ProjectSetupResult,
} from "../types/project";

export function serializeProjectList(
  result: ProjectListResult,
): ProjectListOutput {
  return {
    context: { workspace: result.workspace },
    items: result.projects,
    count: result.projects.length,
    localBinding: result.localBinding,
  };
}

export function serializeProjectSetup(result: ProjectSetupResult) {
  return result;
}

export function formatGitConnectionDetail(
  status: GitRepositoryConnection["status"],
): string {
  switch (status) {
    case "active":
      return "GitHub branch automation is active for this project.";
    case "pending":
      return "GitHub branch automation is pending GitHub App installation.";
    case "archived":
      return "GitHub branch automation has been archived for this project.";
    default:
      return "GitHub repository is connected, but branch automation is not active.";
  }
}
