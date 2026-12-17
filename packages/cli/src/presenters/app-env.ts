import type {
  EnvAddResult,
  EnvListResult,
  EnvRmResult,
  EnvScopeDescriptor,
  EnvUpdateResult,
  EnvVariableMetadata,
} from "../types/app-env";
import type { ProjectRef } from "../types/project";

export function scopeLabel(scope: EnvScopeDescriptor): string {
  if (scope.kind === "role") {
    return scope.role ?? "unknown";
  }
  if (scope.kind === "overview") {
    return "overview";
  }
  return `branch:${scope.branchName ?? scope.branchId ?? "unknown"}`;
}

export function listTargetLabel(result: EnvListResult): string {
  const target = result.target;
  if (target.source === "overview") {
    return "overview";
  }

  if (target.branchName) {
    const suffix = target.branchExists === false ? " (not created yet)" : "";
    return `branch:${target.branchName} -> ${target.envMap}${suffix}`;
  }

  return scopeLabel(result.scope);
}

/** Which variables an env command acted on: a role's, one branch's, or
 *  every role's (`overview`). A branch is the object it is everywhere. */
export type EnvScopeOutput =
  | { kind: "role"; role: "production" | "preview" }
  | {
      kind: "branch";
      branch: { id: string; name: string; role: "preview" };
    }
  | { kind: "overview" };

export interface EnvVariableOutput {
  id: string;
  key: string;
  scope: EnvScopeOutput;
  /** Where the value applies: the Management API's class of the
   *  variable. */
  source: string;
  isManagedBySystem: boolean;
  updatedAt: string;
}

export function envScopeOutput(scope: EnvScopeDescriptor): EnvScopeOutput {
  if (scope.kind === "branch") {
    return {
      kind: "branch",
      branch: { id: scope.branchId, name: scope.branchName, role: "preview" },
    };
  }
  return scope;
}

function variableOutput(variable: EnvVariableMetadata): EnvVariableOutput {
  return { ...variable, scope: envScopeOutput(variable.scope) };
}

export interface EnvListJson {
  context: { project: ProjectRef; scope: EnvScopeOutput };
  items: EnvVariableOutput[];
  count: number;
}

/** `project env add` and `update`. */
export interface EnvWriteJson {
  project: ProjectRef;
  scope: EnvScopeOutput;
  /** The variables written: one without `--file`. */
  variables: EnvVariableOutput[];
  /** The dotenv file the variables came from; only with `--file`. */
  file?: { path: string; count: number };
}

export interface EnvDeleteJson {
  project: ProjectRef;
  /** The variable deleted. */
  variable: { id: string; key: string; scope: EnvScopeOutput };
}

/** `project env list --json`: a list, in the shape every list has. Its
 *  `context` is the project and the scope the variables were listed
 *  from. */
export function serializeEnvList(result: EnvListResult): EnvListJson {
  return {
    context: {
      project: result.project,
      scope: envScopeOutput(result.scope),
    },
    items: result.variables.map(variableOutput),
    count: result.variables.length,
  };
}

/** `project env add` and `update`: one shape, with or without `--file`.
 *  `file` is there only when the variables came from one. */
export function serializeEnvWrite(
  result: EnvAddResult | EnvUpdateResult,
): EnvWriteJson {
  const variables =
    result.variables ??
    (result.variable === undefined ? [] : [result.variable]);
  return {
    project: result.project,
    scope: envScopeOutput(result.scope),
    variables: variables.map(variableOutput),
    file: result.file,
  };
}

export function serializeEnvDelete(result: EnvRmResult): EnvDeleteJson {
  return {
    project: result.project,
    variable: {
      ...result.variable,
      scope: envScopeOutput(result.variable.scope),
    },
  };
}
