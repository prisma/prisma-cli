import { LOCAL_RESOLUTION_PIN_RELATIVE_PATH } from "../lib/project/local-pin";
import type { AuthWorkspace } from "../types/auth";
import type {
  GitRepositoryConnection,
  ProjectDeleteResult,
  ProjectLink,
  ProjectListJson,
  ProjectListResult,
  ProjectRenameResult,
  ProjectRepositoryConnectionResult,
  ProjectResolution,
  ProjectSetupResult,
  ProjectShowResult,
  ProjectSummary,
  ProjectTransferResult,
} from "../types/project";

/** `project show`. `project` is `null` when the directory is not linked:
 *  create-prisma reads `null` there until it accepts an absent field. */
export interface ProjectShowJson {
  workspace: AuthWorkspace;
  project: ProjectSummary | null;
  resolution: ProjectResolution;
  /** What `project create` or `project link` would use; only when the
   *  directory is not linked. */
  setup?: {
    suggestedProjectName: string;
    /** `package-name` or `directory-name`. */
    suggestedProjectNameSource: "package-name" | "directory-name";
    candidates: ProjectSummary[];
  };
}

/** `project create` and `project link`. */
export interface ProjectSetupJson {
  workspace: AuthWorkspace;
  project: ProjectSummary;
  /** The directory the command linked. */
  directory: string;
  link: ProjectLink;
  /** What the command did: `created` or `linked`. */
  action: "created" | "linked";
}

export interface ProjectDeleteJson {
  workspace: AuthWorkspace;
  project: ProjectSummary;
  link: ProjectLink;
}

export interface ProjectTransferJson {
  workspace: AuthWorkspace;
  project: ProjectSummary;
  recipient: ProjectTransferResult["recipient"];
  link: ProjectLink;
}

/** `project rename`. */
export type ProjectRenameJson = ProjectRenameResult;

/** `git connect` and `git disconnect`. */
export type GitConnectionJson = ProjectRepositoryConnectionResult;

export function serializeProjectList(
  result: ProjectListResult,
): ProjectListJson {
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
export function serializeProjectShow(
  result: ProjectShowResult,
): ProjectShowJson {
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

export function serializeProjectSetup(
  result: ProjectSetupResult,
): ProjectSetupJson {
  return {
    workspace: result.workspace,
    project: result.project,
    directory: result.directory,
    link: { path: result.localPin.path, status: "linked", changed: true },
    action: result.action,
  };
}

export function serializeProjectDelete(
  result: ProjectDeleteResult,
): ProjectDeleteJson {
  return {
    workspace: result.workspace,
    project: result.project,
    link: result.localPin.cleared ? linkCleared() : { changed: false },
  };
}

export function serializeProjectTransfer(
  result: ProjectTransferResult,
): ProjectTransferJson {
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
