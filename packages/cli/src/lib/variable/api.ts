// biome-ignore-all lint/performance/noAwaitInLoops: Variable list pagination requests must run sequentially.
/** Typed wrappers for variable-group endpoints not yet in the published SDK.
 *
 *  The @prisma/management-api-sdk v1.101.0 predates these endpoints.
 *  Rather than cast at every call site, this module holds one typed
 *  boundary: local interfaces match the OpenAPI contract, and each
 *  function casts once to call the raw client.
 */
import { CliStructuredError } from "@prisma/cli-engine/protocol";
import type { ManagementApiClient } from "@prisma/management-api-sdk";
import {
  matchError,
  Result,
  TaggedError,
  UnhandledException,
} from "better-result";
import { type ApiErrorBody, apiErrorDetail } from "../management-api-error";

// ---------------------------------------------------------------------------
// Local types that mirror the OpenAPI shapes
// ---------------------------------------------------------------------------

export type VariableGroupClass = "production" | "preview" | "custom";
export type VariableGroupRule = "equals" | "startsWith";

/** A variable group as the API returns it.
 *
 *  The built-in groups, production and preview, are not stored: their `id`
 *  equals their name, `builtIn` is true, and they have no rule. Custom
 *  groups have a `vgrp_`-prefixed id.
 */
export interface RawVariableGroup {
  id: string;
  type: "variable-group";
  url: string;
  projectId: string;
  name: string;
  class: VariableGroupClass;
  builtIn: boolean;
  rule: VariableGroupRule | null;
  ruleValue: string | null;
  matchedBranchIds: string[];
  createdAt: string | null;
  updatedAt: string | null;
}

export type ResolvedVariableSource =
  | {
      type: "group";
      groupId: string;
      groupName: string;
      groupClass: VariableGroupClass;
    }
  | { type: "service"; serviceId: string }
  | { type: "override" };

/** An environment variable row in a variable group. */
export interface RawGroupVariable {
  id: string;
  key: string;
  groupId: string;
  isManagedBySystem?: boolean;
  updatedAt: string;
}

export interface ResolvedVariable {
  key: string;
  updatedAt: string;
  isManagedBySystem: boolean;
  source: ResolvedVariableSource;
}

export interface ResolvedVariablesResult {
  data: {
    group: { id: string; name: string; class: VariableGroupClass };
    variables: ResolvedVariable[];
  };
}

// ---------------------------------------------------------------------------
// Tagged error types for expected API failures
// ---------------------------------------------------------------------------

/** HTTP 409 from a group mutation: a group with the same name or rule exists. */
export class VariableApiGroupConflict extends TaggedError(
  "VariableApiGroupConflict",
)<{ apiMessage: string | undefined }>() {}

/** HTTP 409 from a group creation: the project has reached the group quota. */
export class VariableApiGroupQuotaExceeded extends TaggedError(
  "VariableApiGroupQuotaExceeded",
)<{ apiMessage: string | undefined }>() {}

/** HTTP 409 from a variable mutation: the key already exists in the group. */
export class VariableApiVariableConflict extends TaggedError(
  "VariableApiVariableConflict",
)<{ key: string; apiMessage: string | undefined }>() {}

/** HTTP 403 permission-denied: variable groups are not enabled for this workspace. */
export class VariableApiGroupsNotEnabled extends TaggedError(
  "VariableApiGroupsNotEnabled",
)<{ apiMessage: string | undefined; hint: string | undefined }>() {}

/** Any other HTTP error from the variable API (including 401 and 403). */
export class VariableApiError extends TaggedError("VariableApiError")<{
  status: number;
  code: string | undefined;
  message: string | undefined;
  hint: string | undefined;
}>() {}

/** Union of all expected variable API failures plus unexpected exceptions. */
export type VariableApiErrors =
  | VariableApiGroupConflict
  | VariableApiGroupQuotaExceeded
  | VariableApiGroupsNotEnabled
  | VariableApiVariableConflict
  | VariableApiError
  | UnhandledException;

// ---------------------------------------------------------------------------
// Internal helpers for constructing typed errors
// ---------------------------------------------------------------------------

const GROUPS_NOT_ENABLED_MESSAGE =
  "Variable groups are not enabled for this workspace";

function makeApiError(
  status: number,
  code: string | undefined,
  message: string | undefined,
  hint: string | undefined,
): VariableApiGroupsNotEnabled | VariableApiError {
  if (
    status === 403 &&
    code === "permission-denied" &&
    message === GROUPS_NOT_ENABLED_MESSAGE
  ) {
    return new VariableApiGroupsNotEnabled({ apiMessage: message, hint });
  }
  return new VariableApiError({ status, code, message, hint });
}

function makeGroupOpError(
  status: number,
  code: string | undefined,
  message: string | undefined,
  hint: string | undefined,
):
  | VariableApiGroupConflict
  | VariableApiGroupQuotaExceeded
  | VariableApiGroupsNotEnabled
  | VariableApiError {
  if (status === 409) {
    if (code === "quota-exceeded") {
      return new VariableApiGroupQuotaExceeded({ apiMessage: message });
    }
    return new VariableApiGroupConflict({ apiMessage: message });
  }
  return makeApiError(status, code, message, hint);
}

function makeVariableOpError(
  status: number,
  code: string | undefined,
  message: string | undefined,
  hint: string | undefined,
  key: string,
):
  | VariableApiVariableConflict
  | VariableApiGroupsNotEnabled
  | VariableApiError {
  if (status === 409 && code === "client-error") {
    return new VariableApiVariableConflict({ key, apiMessage: message });
  }
  return makeApiError(status, code, message, hint);
}

// ---------------------------------------------------------------------------
// Error converter: turns typed API errors into CLI structured errors.
// Called only at command-handler boundaries, never inside this module.
// ---------------------------------------------------------------------------

/** Convert a variable API error to a CLI structured error.
 *  An UnhandledException is not a variable API error, so the value it wraps
 *  is re-thrown as it was thrown: the engine settles a cancellation, a
 *  structured error from the API client, or a bug only by that value.
 */
export function variableErrorToStructured(
  summary: string,
  error: VariableApiErrors,
): CliStructuredError {
  return matchError(error, {
    VariableApiGroupConflict: (e) =>
      new CliStructuredError("VARIABLE.GROUP_ALREADY_EXISTS", summary, {
        why:
          e.apiMessage ??
          "A variable group with this name already exists in the project.",
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Run `prisma project variable group list` to see existing groups.",
          },
        ],
      }),
    VariableApiGroupQuotaExceeded: (e) =>
      new CliStructuredError("VARIABLE.GROUP_LIMIT", summary, {
        why:
          e.apiMessage ??
          "The project has reached the maximum number of custom variable groups.",
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Delete an unused group with `prisma project variable group delete` before creating a new one.",
          },
        ],
      }),
    VariableApiGroupsNotEnabled: (e) =>
      new CliStructuredError("VARIABLE.GROUPS_NOT_ENABLED", summary, {
        why:
          e.apiMessage ?? "Variable groups are not enabled for this workspace.",
        nextActions: [
          {
            kind: "user-choice",
            label:
              e.hint ??
              "Variable groups are in early access. Contact Prisma support to request access.",
          },
        ],
      }),
    VariableApiVariableConflict: (e) =>
      new CliStructuredError("VARIABLE.ALREADY_EXISTS", summary, {
        why:
          e.apiMessage ??
          `Variable "${e.key}" already exists in the target group.`,
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Use `prisma project variable update` to change an existing variable's value.",
          },
        ],
      }),
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: status/code dispatch requires several branches; extracting each handler would not reduce total complexity.
    VariableApiError: (e) => {
      if (e.status === 401) {
        return new CliStructuredError("VARIABLE.AUTH_ERROR", summary, {
          why: "The Management API rejected the request as unauthorized.",
          meta: { status: e.status },
          nextActions: [
            {
              kind: "run-command",
              label: "prisma auth login",
              command: "prisma auth login",
            },
          ],
        });
      }
      if (e.status === 403) {
        return new CliStructuredError("VARIABLE.FORBIDDEN", summary, {
          why:
            e.message ??
            "The Management API rejected the request as forbidden.",
          meta: { status: e.status },
          nextActions: [
            {
              kind: "user-choice",
              label:
                e.hint ?? "Check that your token has access to this project.",
            },
          ],
        });
      }
      return new CliStructuredError("VARIABLE.API_ERROR", summary, {
        why:
          e.message ??
          `The Management API returned status ${e.status || "unknown"}.`,
        ...(e.status || e.code !== undefined
          ? {
              meta: {
                ...(e.status ? { status: e.status } : {}),
                ...(e.code !== undefined ? { apiCode: e.code } : {}),
              },
            }
          : {}),
        nextActions: [
          {
            kind: "user-choice",
            label:
              e.hint ??
              "Re-run with --log-level verbose for the underlying API response details.",
          },
        ],
      });
    },
    UnhandledException: (e) => {
      throw e.cause ?? e;
    },
  });
}

// ---------------------------------------------------------------------------
// Variable group API calls
// ---------------------------------------------------------------------------

/** List all variable groups for a project. */
export async function listVariableGroups(
  client: ManagementApiClient,
  projectId: string,
  signal: AbortSignal,
): Promise<
  Result<
    RawVariableGroup[],
    VariableApiGroupsNotEnabled | VariableApiError | UnhandledException
  >
> {
  return Result.tryPromise({
    try: async () => {
      // biome-ignore lint/suspicious/noExplicitAny: these API paths and fields are not in the published SDK yet
      const { data, error, response } = await (client as any).GET(
        "/v1/variable-groups",
        {
          params: { query: { projectId } },
          signal,
        },
      );
      if (error || !data) {
        const detail = apiErrorDetail(error as ApiErrorBody);
        throw makeApiError(
          response?.status ?? 0,
          detail.code,
          detail.message,
          detail.hint,
        );
      }
      return (data.data as RawVariableGroup[]) ?? [];
    },
    catch: (e) =>
      e instanceof VariableApiGroupsNotEnabled || e instanceof VariableApiError
        ? e
        : new UnhandledException({ cause: e }),
  });
}

/** Create a custom variable group. */
export async function createVariableGroup(
  client: ManagementApiClient,
  input: {
    projectId: string;
    name: string;
    rule: { type: "equals" | "startsWith"; value: string };
  },
  signal: AbortSignal,
): Promise<
  Result<
    RawVariableGroup,
    | VariableApiGroupConflict
    | VariableApiGroupQuotaExceeded
    | VariableApiGroupsNotEnabled
    | VariableApiError
    | UnhandledException
  >
> {
  return Result.tryPromise({
    try: async () => {
      // biome-ignore lint/suspicious/noExplicitAny: these API paths and fields are not in the published SDK yet
      const { data, error, response } = await (client as any).POST(
        "/v1/variable-groups",
        {
          body: {
            projectId: input.projectId,
            name: input.name,
            rule: input.rule,
          },
          signal,
        },
      );
      if (error || !data) {
        const detail = apiErrorDetail(error as ApiErrorBody);
        throw makeGroupOpError(
          response?.status ?? 0,
          detail.code,
          detail.message,
          detail.hint,
        );
      }
      return data.data as RawVariableGroup;
    },
    catch: (e) =>
      e instanceof VariableApiGroupConflict ||
      e instanceof VariableApiGroupQuotaExceeded ||
      e instanceof VariableApiGroupsNotEnabled ||
      e instanceof VariableApiError
        ? e
        : new UnhandledException({ cause: e }),
  });
}

/** Update a variable group's name and/or rule. */
export async function updateVariableGroup(
  client: ManagementApiClient,
  groupId: string,
  patch: {
    name?: string;
    rule?: { type: "equals" | "startsWith"; value: string };
  },
  signal: AbortSignal,
): Promise<
  Result<
    RawVariableGroup,
    | VariableApiGroupConflict
    | VariableApiGroupsNotEnabled
    | VariableApiError
    | UnhandledException
  >
> {
  return Result.tryPromise({
    try: async () => {
      // biome-ignore lint/suspicious/noExplicitAny: these API paths and fields are not in the published SDK yet
      const { data, error, response } = await (client as any).PATCH(
        "/v1/variable-groups/{groupId}",
        {
          params: { path: { groupId } },
          body: patch,
          signal,
        },
      );
      if (error || !data) {
        const detail = apiErrorDetail(error as ApiErrorBody);
        throw makeGroupOpError(
          response?.status ?? 0,
          detail.code,
          detail.message,
          detail.hint,
        );
      }
      return data.data as RawVariableGroup;
    },
    catch: (e) =>
      e instanceof VariableApiGroupConflict ||
      e instanceof VariableApiGroupsNotEnabled ||
      e instanceof VariableApiError
        ? e
        : new UnhandledException({ cause: e }),
  });
}

// ---------------------------------------------------------------------------
// Presentation helpers
// ---------------------------------------------------------------------------

/** True for the production and preview groups. */
export function isBuiltInGroup(group: RawVariableGroup): boolean {
  return group.builtIn === true;
}

/** Format a group's rule for display. */
export function formatGroupRule(group: RawVariableGroup): string {
  if (isBuiltInGroup(group)) {
    return group.class === "production"
      ? "production branch"
      : "branches no custom group claims";
  }
  if (group.rule === "equals") {
    return `= ${group.ruleValue}`;
  }
  if (group.rule === "startsWith") {
    return `starts-with ${group.ruleValue}`;
  }
  return "";
}

/** Delete a custom variable group and all its variables. */
export async function deleteVariableGroup(
  client: ManagementApiClient,
  groupId: string,
  signal: AbortSignal,
): Promise<
  Result<
    void,
    VariableApiGroupsNotEnabled | VariableApiError | UnhandledException
  >
> {
  return Result.tryPromise({
    try: async () => {
      // biome-ignore lint/suspicious/noExplicitAny: these API paths and fields are not in the published SDK yet
      const { error, response } = await (client as any).DELETE(
        "/v1/variable-groups/{groupId}",
        {
          params: { path: { groupId } },
          signal,
        },
      );
      if (error || !response?.ok) {
        const detail = apiErrorDetail(error as ApiErrorBody);
        throw makeApiError(
          response?.status ?? 0,
          detail.code,
          detail.message,
          detail.hint,
        );
      }
    },
    catch: (e) =>
      e instanceof VariableApiGroupsNotEnabled || e instanceof VariableApiError
        ? e
        : new UnhandledException({ cause: e }),
  });
}

// ---------------------------------------------------------------------------
// Resolved variables
// ---------------------------------------------------------------------------

/** Get the resolved variable set a branch receives at deploy time. */
export async function getResolvedVariables(
  client: ManagementApiClient,
  projectId: string,
  options: {
    branchId?: string;
    serviceId?: string;
    signal: AbortSignal;
  },
): Promise<
  Result<
    ResolvedVariablesResult,
    VariableApiGroupsNotEnabled | VariableApiError | UnhandledException
  >
> {
  return Result.tryPromise({
    try: async () => {
      const query: Record<string, string | undefined> = {};
      if (options.branchId !== undefined) {
        query.branchId = options.branchId;
      }
      if (options.serviceId !== undefined) {
        query.serviceId = options.serviceId;
      }

      // biome-ignore lint/suspicious/noExplicitAny: these API paths and fields are not in the published SDK yet
      const { data, error, response } = await (client as any).GET(
        "/v1/projects/{projectId}/resolved-variables",
        {
          params: { path: { projectId }, query },
          signal: options.signal,
        },
      );
      if (error || !data) {
        const detail = apiErrorDetail(error as ApiErrorBody);
        throw makeApiError(
          response?.status ?? 0,
          detail.code,
          detail.message,
          detail.hint,
        );
      }
      return data as ResolvedVariablesResult;
    },
    catch: (e) =>
      e instanceof VariableApiGroupsNotEnabled || e instanceof VariableApiError
        ? e
        : new UnhandledException({ cause: e }),
  });
}

// ---------------------------------------------------------------------------
// Env var creation with groupId
// ---------------------------------------------------------------------------

export interface CreateEnvVarWithGroupInput {
  projectId: string;
  key: string;
  value: string;
  groupId: string;
}

/** Create an env var in a named group. */
export async function createEnvVarInGroup(
  client: ManagementApiClient,
  input: CreateEnvVarWithGroupInput,
  signal: AbortSignal,
): Promise<
  Result<
    RawGroupVariable,
    | VariableApiVariableConflict
    | VariableApiGroupsNotEnabled
    | VariableApiError
    | UnhandledException
  >
> {
  return Result.tryPromise({
    try: async () => {
      // biome-ignore lint/suspicious/noExplicitAny: these API paths and fields are not in the published SDK yet
      const { data, error, response } = await (client as any).POST(
        "/v1/variable-groups/{groupId}/variables",
        {
          params: { path: { groupId: input.groupId } },
          body: {
            projectId: input.projectId,
            key: input.key,
            value: input.value,
          },
          signal,
        },
      );
      if (error || !data) {
        const detail = apiErrorDetail(error as ApiErrorBody);
        throw makeVariableOpError(
          response?.status ?? 0,
          detail.code,
          detail.message,
          detail.hint,
          input.key,
        );
      }
      return data.data as RawGroupVariable;
    },
    catch: (e) =>
      e instanceof VariableApiVariableConflict ||
      e instanceof VariableApiGroupsNotEnabled ||
      e instanceof VariableApiError
        ? e
        : new UnhandledException({ cause: e }),
  });
}

/** Find one variable by key in one group, or null when the group has no such key. */
export async function findEnvVarInGroup(
  client: ManagementApiClient,
  input: { projectId: string; groupId: string; key: string },
  signal: AbortSignal,
): Promise<
  Result<
    RawGroupVariable | null,
    VariableApiGroupsNotEnabled | VariableApiError | UnhandledException
  >
> {
  return Result.tryPromise({
    try: async () => {
      // biome-ignore lint/suspicious/noExplicitAny: these API paths and fields are not in the published SDK yet
      const { data, error, response } = await (client as any).GET(
        "/v1/variable-groups/{groupId}/variables",
        {
          params: {
            path: { groupId: input.groupId },
            query: {
              projectId: input.projectId,
              key: input.key,
            },
          },
          signal,
        },
      );
      if (error || !data) {
        const detail = apiErrorDetail(error as ApiErrorBody);
        throw makeApiError(
          response?.status ?? 0,
          detail.code,
          detail.message,
          detail.hint,
        );
      }
      return (data.data as RawGroupVariable[])[0] ?? null;
    },
    catch: (e) =>
      e instanceof VariableApiGroupsNotEnabled || e instanceof VariableApiError
        ? e
        : new UnhandledException({ cause: e }),
  });
}

/** List env vars in one group by groupId. */
export async function listEnvVarsInGroup(
  client: ManagementApiClient,
  projectId: string,
  groupId: string,
  signal: AbortSignal,
): Promise<
  Result<
    RawGroupVariable[],
    VariableApiGroupsNotEnabled | VariableApiError | UnhandledException
  >
> {
  return Result.tryPromise({
    try: async () => {
      const collected: RawGroupVariable[] = [];
      let cursor: string | undefined;

      while (true) {
        const query: Record<string, string | undefined> = { projectId };
        if (cursor !== undefined) {
          query.cursor = cursor;
        }

        // biome-ignore lint/suspicious/noExplicitAny: these API paths and fields are not in the published SDK yet
        const { data, error, response } = await (client as any).GET(
          "/v1/variable-groups/{groupId}/variables",
          {
            params: { path: { groupId }, query },
            signal,
          },
        );
        if (error || !data) {
          const detail = apiErrorDetail(error as ApiErrorBody);
          throw makeApiError(
            response?.status ?? 0,
            detail.code,
            detail.message,
            detail.hint,
          );
        }

        collected.push(...(data.data as RawGroupVariable[]));

        if (!data.pagination.hasMore || !data.pagination.nextCursor) {
          break;
        }
        cursor = data.pagination.nextCursor;
      }

      return collected;
    },
    catch: (e) =>
      e instanceof VariableApiGroupsNotEnabled || e instanceof VariableApiError
        ? e
        : new UnhandledException({ cause: e }),
  });
}

/** Update a variable's value in a group. */
export async function updateGroupVariable(
  client: ManagementApiClient,
  groupId: string,
  variableId: string,
  projectId: string,
  value: string,
  signal: AbortSignal,
): Promise<
  Result<
    RawGroupVariable,
    VariableApiGroupsNotEnabled | VariableApiError | UnhandledException
  >
> {
  return Result.tryPromise({
    try: async () => {
      // biome-ignore lint/suspicious/noExplicitAny: these API paths and fields are not in the published SDK yet
      const { data, error, response } = await (client as any).PATCH(
        "/v1/variable-groups/{groupId}/variables/{variableId}",
        {
          params: { path: { groupId, variableId }, query: { projectId } },
          body: { value },
          signal,
        },
      );
      if (error || !data) {
        const detail = apiErrorDetail(error as ApiErrorBody);
        throw makeApiError(
          response?.status ?? 0,
          detail.code,
          detail.message,
          detail.hint,
        );
      }
      return data.data as RawGroupVariable;
    },
    catch: (e) =>
      e instanceof VariableApiGroupsNotEnabled || e instanceof VariableApiError
        ? e
        : new UnhandledException({ cause: e }),
  });
}

/** Delete a variable from a group. */
export async function deleteGroupVariable(
  client: ManagementApiClient,
  groupId: string,
  variableId: string,
  projectId: string,
  signal: AbortSignal,
): Promise<
  Result<
    void,
    VariableApiGroupsNotEnabled | VariableApiError | UnhandledException
  >
> {
  return Result.tryPromise({
    try: async () => {
      // biome-ignore lint/suspicious/noExplicitAny: these API paths and fields are not in the published SDK yet
      const { error, response } = await (client as any).DELETE(
        "/v1/variable-groups/{groupId}/variables/{variableId}",
        {
          params: { path: { groupId, variableId }, query: { projectId } },
          signal,
        },
      );
      if (error || !response?.ok) {
        const detail = apiErrorDetail(error as ApiErrorBody);
        throw makeApiError(
          response?.status ?? 0,
          detail.code,
          detail.message,
          detail.hint,
        );
      }
    },
    catch: (e) =>
      e instanceof VariableApiGroupsNotEnabled || e instanceof VariableApiError
        ? e
        : new UnhandledException({ cause: e }),
  });
}
