import type { AuthWorkspace } from "./auth";

/** A project named in a result beside the resource it holds. */
export interface ProjectRef {
  id: string;
  name: string;
}

export function projectRef(project: {
  readonly id: string;
  readonly name: string;
}): ProjectRef {
  return { id: project.id, name: project.name };
}

export interface ProjectSummary {
  id: string;
  name: string;
  url?: string;
  /** Where the project creates resources unless told otherwise: the
   *  Management API's `defaultRegion`. */
  defaultRegion?: string;
}

export type ProjectSource =
  | "explicit"
  | "local-pin"
  | "platform-mapping"
  | "created"
  | "prompt"
  | "unbound";

export interface ProjectResolution {
  projectSource: ProjectSource;
  targetName?: string | null;
  targetNameSource?:
    | "explicit"
    | "local-pin"
    | "package-name"
    | "directory-name"
    | "platform-mapping"
    | "prompt";
}

export interface ProjectLocalBindingState {
  status: "linked" | "not-linked" | "invalid";
}

export interface ProjectListResult {
  workspace: AuthWorkspace;
  projects: ProjectSummary[];
  localBinding?: ProjectLocalBindingState;
}

/** `project list --json`: a list, in the shape every list has. */
export interface ProjectListOutput {
  context: { workspace: AuthWorkspace };
  items: ProjectSummary[];
  count: number;
  /** This directory's link to a project; left out when it was not
   *  read. */
  link?: ProjectLink;
}

/**
 * This directory's link to a project: the file that holds it, its state
 * after the command, and whether the command changed it. One shape in
 * every command that reports it.
 */
export interface ProjectLink {
  /** The file that holds the link, relative to the directory. */
  path?: string;
  /** `linked`, `not-linked` or `invalid` (the file cannot be read).
   *  Left out when the command did not read it. */
  status?: "linked" | "not-linked" | "invalid";
  /** Whether this command wrote or removed the link. Left out by
   *  commands that only read it. */
  changed?: boolean;
}

export interface ProjectSetupSuggestion {
  suggestedProjectName: string;
  suggestedProjectNameSource: "package-name" | "directory-name";
  candidates: ProjectSummary[];
  recoveryCommands: string[];
}

export interface BoundProjectShowResult {
  workspace: AuthWorkspace;
  project: ProjectSummary;
  resolution: ProjectResolution;
}

export interface UnboundProjectShowResult extends ProjectSetupSuggestion {
  workspace: AuthWorkspace;
  project: null;
  localBinding: {
    status: "not-linked";
  };
  resolution: ProjectResolution & {
    projectSource: "unbound";
  };
}

export type ProjectShowResult =
  | BoundProjectShowResult
  | UnboundProjectShowResult;

export interface ProjectSetupResult {
  workspace: AuthWorkspace;
  project: ProjectSummary;
  directory: string;
  /** The file that now links the directory to the project. */
  localPin: {
    path: string;
  };
  action: "created" | "linked";
}

export interface ProjectRenameResult {
  workspace: AuthWorkspace;
  project: ProjectSummary;
  previousName: string;
}

export interface ProjectDeleteResult {
  workspace: AuthWorkspace;
  project: ProjectSummary;
  localPin: {
    cleared: boolean;
  };
}

export interface ProjectTransferResult {
  workspace: AuthWorkspace;
  project: ProjectSummary;
  recipient: {
    /** Left out when the recipient was named by a token, whose
     *  workspace this CLI cannot read. */
    workspace?: { id: string; name?: string };
    source: "workspace-session" | "recipient-token";
  };
  localPin: {
    action: "rewritten" | "cleared" | "none";
  };
}

export interface GitRepositoryConnection {
  id: string;
  provider: "github";
  repoId: number;
  repository: {
    owner: string;
    name: string;
    fullName: string;
    url: string;
  };
  defaultBranch: string;
  isPrivate: boolean;
  /** Known values: pending, active, archived. The Management API owns the
   *  set: a reader must expect new values. */
  status: string;
  /** Known values: prisma, github_actions. */
  builder: string;
  installation: {
    id: string;
    /** Known values: pending, connected. */
    status: string;
  };
  automation: {
    branches: boolean;
    pullRequests: boolean;
    comments: boolean;
  };
  connectedAt: string;
  updatedAt: string;
}

export interface ProjectRepositoryConnectionResult
  extends BoundProjectShowResult {
  repositoryConnection: GitRepositoryConnection;
}
