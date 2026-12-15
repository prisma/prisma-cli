import { LOCAL_RESOLUTION_PIN_RELATIVE_PATH } from "../lib/project/local-pin";
import type {
  GitRepositoryConnection,
  ProjectDeleteResult,
  ProjectLink,
  ProjectListOutput,
  ProjectListResult,
  ProjectSetupResult,
  ProjectShowResult,
  ProjectTransferResult,
} from "../types/project";

export function serializeProjectList(
  result: ProjectListResult,
): ProjectListOutput {
  return {
    context: { workspace: result.workspace },
    items: result.projects,
    count: result.projects.length,
    link: result.localBinding,
  };
}

/**
 * `project show --json`: one shape whether or not the directory is
 * linked. `project` is `null` when it is not (create-prisma reads `null`
 * there until it accepts an absent field), and only then is `setup`
 * there, with what `project create` or `project link` would use.
 */
export function serializeProjectShow(result: ProjectShowResult) {
  if (result.project !== null) {
    return {
      workspace: result.workspace,
      project: result.project,
      resolution: result.resolution,
    };
  }
  return {
    workspace: result.workspace,
    project: null,
    resolution: result.resolution,
    setup: {
      suggestedProjectName: result.suggestedProjectName,
      suggestedProjectNameSource: result.suggestedProjectNameSource,
      candidates: result.candidates,
    },
  };
}

export function serializeProjectSetup(result: ProjectSetupResult) {
  return {
    workspace: result.workspace,
    project: result.project,
    directory: result.directory,
    link: {
      path: result.localPin.path,
      status: "linked",
      changed: true,
    } satisfies ProjectLink,
    action: result.action,
  };
}

export function serializeProjectDelete(result: ProjectDeleteResult) {
  return {
    workspace: result.workspace,
    project: result.project,
    link: result.localPin.cleared
      ? linkCleared()
      : ({ changed: false } satisfies ProjectLink),
  };
}

export function serializeProjectTransfer(result: ProjectTransferResult) {
  const links: Record<
    ProjectTransferResult["localPin"]["action"],
    ProjectLink
  > = {
    rewritten: {
      path: LOCAL_RESOLUTION_PIN_RELATIVE_PATH,
      status: "linked",
      changed: true,
    },
    cleared: linkCleared(),
    none: { changed: false },
  };
  return {
    workspace: result.workspace,
    project: result.project,
    recipient: result.recipient,
    link: links[result.localPin.action],
  };
}

function linkCleared(): ProjectLink {
  return {
    path: LOCAL_RESOLUTION_PIN_RELATIVE_PATH,
    status: "not-linked",
    changed: true,
  };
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
