import { CliStructuredError } from "@prisma/cli-engine/protocol";
import type { ManagementApiClient } from "@prisma/management-api-sdk";
import type { EnvVarRole } from "../lib/app/env-config";
import { runCommand, userChoice } from "../lib/app/env-errors";
import { type ApiErrorBody, apiErrorDetail } from "../lib/management-api-error";
import type { EnvScopeDescriptor, EnvVariableMetadata } from "../types/app-env";

export interface ResolvedEnvApiScope {
  descriptor: EnvScopeDescriptor;
  apiTarget: { class: EnvVarRole; branchId: string | null };
  /** For a branch scope, the variable group the branch receives. A branch
   *  in a custom group does not receive the preview variables. */
  variableGroup?: { name: string; class: string };
}

export interface RawEnvironmentVariable {
  id: string;
  key: string;
  branchId: string | null;
  class: "production" | "preview";
  isManagedBySystem: boolean;
  updatedAt: string;
}

export async function findVariableByNaturalKey(
  client: ManagementApiClient,
  projectId: string,
  key: string,
  resolved: ResolvedEnvApiScope,
  signal: AbortSignal,
): Promise<RawEnvironmentVariable | null> {
  // Filter by branchId server-side — the list pages at 100, so client-side-only filtering drops branch rows past page 1.
  const { data, error, response } = await client.GET(
    "/v1/environment-variables",
    {
      params: {
        query: {
          projectId,
          class: resolved.apiTarget.class,
          key,
          ...(resolved.apiTarget.branchId !== null
            ? { branchId: resolved.apiTarget.branchId }
            : {}),
        },
      },
      signal,
    },
  );
  if (error || !data) {
    throw apiCallError(`Failed to look up ${key}`, response, error);
  }

  const matches = (data.data as RawEnvironmentVariable[]).filter((row) =>
    rowMatchesExactScope(row, resolved),
  );
  return matches[0] ?? null;
}

export function toMetadata(
  row: RawEnvironmentVariable,
  requestedScope: EnvScopeDescriptor,
): EnvVariableMetadata {
  const rowScope =
    row.branchId === null
      ? ({ kind: "role", role: row.class } satisfies EnvScopeDescriptor)
      : requestedScope;

  return {
    id: row.id,
    key: row.key,
    scope: rowScope,
    source: formatDescriptorLabel(rowScope),
    isManagedBySystem: row.isManagedBySystem,
    updatedAt: row.updatedAt,
  };
}

export function rowMatchesExactScope(
  row: RawEnvironmentVariable,
  resolved: ResolvedEnvApiScope,
): boolean {
  return (
    row.class === resolved.apiTarget.class &&
    row.branchId === resolved.apiTarget.branchId
  );
}

export function apiCallError(
  summary: string,
  response: Response | undefined,
  error: ApiErrorBody | undefined,
): CliStructuredError {
  const status = response?.status ?? 0;
  const apiCode = apiErrorDetail(error).code;
  const apiMessage = apiErrorDetail(error).message;
  const apiHint = apiErrorDetail(error).hint;

  if (status === 401 || status === 403) {
    return new CliStructuredError("PROJECT.ENV_API_ERROR", summary, {
      why: "The Management API rejected the request as unauthorized or forbidden.",
      meta: { status, ...(apiCode !== undefined ? { apiCode } : {}) },
      nextActions: [runCommand("prisma auth login")],
    });
  }

  return new CliStructuredError("PROJECT.ENV_API_ERROR", summary, {
    why:
      apiMessage ??
      `The Management API returned status ${status || "unknown"}.`,
    ...(status || apiCode !== undefined
      ? {
          meta: {
            ...(status ? { status } : {}),
            ...(apiCode !== undefined ? { apiCode } : {}),
          },
        }
      : {}),
    nextActions: [
      userChoice(
        apiHint ??
          "Re-run with --log-level verbose for the underlying API response details.",
      ),
    ],
  });
}

function formatDescriptorLabel(scope: EnvScopeDescriptor): string {
  if (scope.kind === "role") {
    return scope.role ?? "unknown";
  }
  if (scope.kind === "overview") {
    return "overview";
  }
  return `branch:${scope.branchName ?? scope.branchId ?? "unknown"}`;
}
