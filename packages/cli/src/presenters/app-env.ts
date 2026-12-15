import type {
  EnvAddResult,
  EnvListResult,
  EnvScopeDescriptor,
  EnvUpdateResult,
} from "../types/app-env";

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

/** `project env list --json`: a list, in the shape every list has. */
export function serializeEnvList(result: EnvListResult) {
  return {
    context: {
      project: result.project,
      scope: result.scope,
      target: result.target,
    },
    items: result.variables,
    count: result.variables.length,
  };
}

/** `project env add` and `update`: one shape, with or without `--file`.
 *  `file` is there only when the variables came from one. */
export function serializeEnvWrite(result: EnvAddResult | EnvUpdateResult) {
  return {
    project: result.project,
    scope: result.scope,
    variables:
      result.variables ??
      (result.variable === undefined ? [] : [result.variable]),
    file: result.file,
  };
}
