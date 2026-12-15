import type { EnvListResult, EnvScopeDescriptor } from "../types/app-env";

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
