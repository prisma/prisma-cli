import type { AuthWorkspace } from "./auth";
import type { ProjectRef, ProjectResolution, ProjectSummary } from "./project";

export interface EnvResolvedContext {
  workspace: AuthWorkspace;
  project: ProjectSummary;
  resolution: ProjectResolution;
}

export type EnvScopeDescriptor =
  | { kind: "role"; role: "production" | "preview" }
  | { kind: "branch"; branchName: string; branchId: string }
  | { kind: "overview" };

export interface EnvListTarget {
  source: "explicit" | "overview";
  envMap: "production" | "preview" | "overview";
  branchName?: string;
  branchId?: string;
  branchRole?: "production" | "preview";
  branchExists?: boolean;
}

export interface EnvVariableMetadata {
  id: string;
  key: string;
  scope: EnvScopeDescriptor;
  source: string;
  isManagedBySystem: boolean;
  updatedAt: string;
}

export interface EnvFileMetadata {
  path: string;
  count: number;
}

export interface EnvSingleWriteResult {
  project: ProjectRef;
  scope: EnvScopeDescriptor;
  variable: EnvVariableMetadata;
  variables?: never;
  file?: never;
}

export interface EnvFileWriteResult {
  project: ProjectRef;
  scope: EnvScopeDescriptor;
  variable?: never;
  variables: EnvVariableMetadata[];
  file: EnvFileMetadata;
}

export type EnvAddResult = EnvSingleWriteResult | EnvFileWriteResult;

export type EnvUpdateResult = EnvSingleWriteResult | EnvFileWriteResult;

export interface EnvListResult {
  project: ProjectRef;
  scope: EnvScopeDescriptor;
  target: EnvListTarget;
  variables: EnvVariableMetadata[];
}

export interface EnvRmResult {
  project: ProjectRef;
  /** The variable deleted. */
  variable: { id: string; key: string; scope: EnvScopeDescriptor };
}
