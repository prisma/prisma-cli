// biome-ignore-all lint/performance/noAwaitInLoops: Variable list pagination requests must run sequentially.
/** Calls to the variable group and variable endpoints, which return
 *  their expected failures as typed errors. */
import { CliStructuredError } from "@prisma/cli-engine/protocol";
import type { ManagementApiClient } from "@prisma/management-api-sdk";
import {
  matchError,
  Result,
  TaggedError,
  type UnhandledException,
} from "better-result";
import { projectArgument } from "../../command-arguments";
import type { BranchRecord } from "../branch/list";
import {
  type ApiErrorBody,
  apiErrorDetail,
  apiFailure,
} from "../management-api-error";

// ---------------------------------------------------------------------------
// Local types that mirror the OpenAPI shapes
// ---------------------------------------------------------------------------

/** The rule that picks a custom group's branches by their git name. */
export interface VariableGroupRule {
  type: "equals" | "startsWith";
  value: string;
}

/** A variable group as the API returns it.
 *
 *  The built-in groups, production and preview, are not stored: their `id`
 *  equals their name, `builtIn` is true, and they have no rule. Custom
 *  groups have a `vgrp_`-prefixed id.
 */
export interface VariableGroup {
  id: string;
  type: "variable-group";
  url: string;
  projectId: string;
  name: string;
  builtIn: boolean;
  rule: VariableGroupRule | null;
  matchedBranchIds: string[];
  createdAt: string | null;
  updatedAt: string | null;
}

/** A key in a variable group. The API never returns its value. */
export interface BranchVariable {
  type: "branch-variable";
  url: string;
  projectId: string;
  /** The name of the group that holds the key. */
  group: string;
  key: string;
  isManagedBySystem: boolean;
  createdAt: string;
  updatedAt: string;
}

/** A key that a branch's services, or one service, receive at their next
 *  deploy, and where its value comes from. */
export interface ReceivedVariable {
  key: string;
  isManagedBySystem: boolean;
  updatedAt: string;
  source:
    | { type: "group"; group: string }
    | { type: "override" }
    | { type: "service"; serviceId: string };
}

// ---------------------------------------------------------------------------
// Tagged error types for expected API failures
// ---------------------------------------------------------------------------

/** HTTP 404 from a route whose only 404 is a missing project or group. The
 *  command resolved the project first, so the group is the one missing. */
export class VariableApiGroupNotFound extends TaggedError(
  "VariableApiGroupNotFound",
)<{ groupName: string; status: number; apiCode: string | undefined }>() {}

/** HTTP 409 from a group mutation: another group has the same name. An API
 *  that does not say which part clashed answers a rule clash this way too. */
export class VariableApiGroupConflict extends TaggedError(
  "VariableApiGroupConflict",
)<{
  apiMessage: string | undefined;
  status: number;
  apiCode: string | undefined;
}>() {}

/** HTTP 409 `rule-taken` from a group mutation: another group has the
 *  same rule. */
export class VariableApiGroupRuleConflict extends TaggedError(
  "VariableApiGroupRuleConflict",
)<{
  apiMessage: string | undefined;
  status: number;
  apiCode: string | undefined;
}>() {}

/** HTTP 409 from a group creation: the project has reached the group quota. */
export class VariableApiGroupQuotaExceeded extends TaggedError(
  "VariableApiGroupQuotaExceeded",
)<{
  apiMessage: string | undefined;
  status: number;
  apiCode: string | undefined;
}>() {}

/** HTTP 403 permission-denied: variable groups are not enabled for this workspace. */
export class VariableApiGroupsNotEnabled extends TaggedError(
  "VariableApiGroupsNotEnabled",
)<{
  apiMessage: string | undefined;
  hint: string | undefined;
  status: number;
  apiCode: string | undefined;
}>() {}

/** Any other HTTP error from the variable API (including 401 and 403). */
export class VariableApiError extends TaggedError("VariableApiError")<{
  status: number;
  code: string | undefined;
  message: string | undefined;
  hint: string | undefined;
}>() {}

/** Union of all expected variable API failures plus unexpected exceptions. */
export type VariableApiErrors =
  | VariableApiGroupNotFound
  | VariableApiGroupConflict
  | VariableApiGroupRuleConflict
  | VariableApiGroupQuotaExceeded
  | VariableApiGroupsNotEnabled
  | VariableApiError
  | UnhandledException;

// ---------------------------------------------------------------------------
// Internal helpers that construct typed errors
// ---------------------------------------------------------------------------

export const GROUPS_NOT_ENABLED_MESSAGE =
  "Variable groups are not enabled for this workspace";

function apiError(
  response: Response | undefined,
  error: unknown,
): VariableApiGroupsNotEnabled | VariableApiError {
  const status = response?.status ?? 0;
  const { code, message, hint } = apiErrorDetail(error as ApiErrorBody);
  if (
    status === 403 &&
    code === "permission-denied" &&
    message === GROUPS_NOT_ENABLED_MESSAGE
  ) {
    return new VariableApiGroupsNotEnabled({
      apiMessage: message,
      hint,
      status,
      apiCode: code,
    });
  }
  return new VariableApiError({ status, code, message, hint });
}

function groupNotFound(
  groupName: string,
  response: Response,
  error: unknown,
): VariableApiGroupNotFound {
  return new VariableApiGroupNotFound({
    groupName,
    status: response.status,
    apiCode: apiErrorDetail(error as ApiErrorBody).code,
  });
}

export function groupRouteError(
  groupName: string,
  response: Response | undefined,
  error: unknown,
): VariableApiGroupNotFound | VariableApiGroupsNotEnabled | VariableApiError {
  if (response?.status === 404) {
    return groupNotFound(groupName, response, error);
  }
  return apiError(response, error);
}

export function groupWriteError(
  response: Response | undefined,
  error: unknown,
):
  | VariableApiGroupConflict
  | VariableApiGroupRuleConflict
  | VariableApiGroupQuotaExceeded
  | VariableApiGroupsNotEnabled
  | VariableApiError {
  if (response?.status === 409) {
    const { code, message } = apiErrorDetail(error as ApiErrorBody);
    const answer = { apiMessage: message, status: 409, apiCode: code };
    if (code === "quota-exceeded") {
      return new VariableApiGroupQuotaExceeded(answer);
    }
    if (code === "rule-taken") {
      return new VariableApiGroupRuleConflict(answer);
    }
    return new VariableApiGroupConflict(answer);
  }
  return apiError(response, error);
}

// ---------------------------------------------------------------------------
// Error converter: turns typed API errors into CLI structured errors.
// Called only at command-handler boundaries, never inside this module.
// ---------------------------------------------------------------------------

/** Convert a variable API error to a CLI structured error. `project` is
 *  the user's `--project`, which the suggested commands repeat.
 *  An UnhandledException is not a variable API error, so the value it wraps
 *  is re-thrown as it was thrown: the engine settles a cancellation, a
 *  structured error from the API client, or a bug only by that value.
 */
function answerMeta(answer: {
  readonly status: number;
  readonly apiCode: string | undefined;
}): { meta?: Record<string, unknown> } {
  const { meta } = apiFailure(answer.status, { code: answer.apiCode });
  return meta === undefined ? {} : { meta };
}

export function variableErrorToStructured(
  summary: string,
  error: VariableApiErrors,
  project: string | undefined,
): CliStructuredError {
  const groupList = `prisma project variable group list${projectArgument(project)}`;
  return matchError(error, {
    VariableApiGroupNotFound: (e) =>
      new CliStructuredError("VARIABLE.GROUP_NOT_FOUND", summary, {
        ...answerMeta(e),
        why: `The project has no variable group named "${e.groupName}".`,
        nextActions: [
          { kind: "run-command", label: groupList, command: groupList },
        ],
      }),
    VariableApiGroupConflict: (e) =>
      new CliStructuredError("VARIABLE.GROUP_ALREADY_EXISTS", summary, {
        ...answerMeta(e),
        why:
          e.apiMessage ??
          "Another variable group in the project has this name or rule.",
        nextActions: [
          {
            kind: "user-choice",
            label: `Run \`${groupList}\` to see existing groups.`,
          },
        ],
      }),
    VariableApiGroupRuleConflict: (e) =>
      new CliStructuredError("VARIABLE.GROUP_RULE_CONFLICT", summary, {
        ...answerMeta(e),
        why:
          e.apiMessage ??
          "Another variable group in the project has this rule.",
        nextActions: [
          {
            kind: "user-choice",
            label: `Run \`${groupList}\` to see the rules the groups have, then choose another rule.`,
          },
        ],
      }),
    VariableApiGroupQuotaExceeded: (e) =>
      new CliStructuredError("VARIABLE.GROUP_LIMIT", summary, {
        ...answerMeta(e),
        why:
          e.apiMessage ??
          "The project has reached the maximum number of custom variable groups.",
        nextActions: [
          {
            kind: "user-choice",
            label: `Delete an unused group with \`prisma project variable group delete <name>${projectArgument(project)}\` before creating a new one.`,
          },
        ],
      }),
    VariableApiGroupsNotEnabled: (e) =>
      new CliStructuredError("VARIABLE.GROUPS_NOT_ENABLED", summary, {
        ...answerMeta(e),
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
    VariableApiError: (e) => {
      if (e.status === 401) {
        return new CliStructuredError("VARIABLE.AUTH_ERROR", summary, {
          why: "The Management API rejected the request as unauthorized.",
          meta: {
            status: e.status,
            ...(e.code !== undefined ? { apiCode: e.code } : {}),
          },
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
          meta: {
            status: e.status,
            ...(e.code !== undefined ? { apiCode: e.code } : {}),
          },
          nextActions: [
            {
              kind: "user-choice",
              label:
                e.hint ?? "Check that your token has access to this project.",
            },
          ],
        });
      }
      const failure = apiFailure(e.status, {
        code: e.code,
        message: e.message,
        hint: e.hint,
      });
      return new CliStructuredError("VARIABLE.API_ERROR", summary, {
        why: failure.why,
        ...(failure.meta === undefined ? {} : { meta: failure.meta }),
        nextActions: [
          {
            kind: "user-choice",
            label:
              failure.hint ??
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

/** List the project's variable groups: production and preview, then the
 *  custom groups by name. */
export function listVariableGroups(
  client: ManagementApiClient,
  projectId: string,
  signal: AbortSignal,
): Promise<
  Result<
    VariableGroup[],
    VariableApiGroupsNotEnabled | VariableApiError | UnhandledException
  >
> {
  return Result.gen(async function* () {
    const { data, error, response } = yield* Result.await(
      Result.tryPromise(() =>
        client.GET("/v1/projects/{projectId}/variable-groups", {
          params: { path: { projectId } },
          signal,
        }),
      ),
    );
    if (error || !data) {
      return Result.err(apiError(response, error));
    }
    return Result.ok(data.data);
  });
}

/** Read one group by its name. */
export function getVariableGroup(
  client: ManagementApiClient,
  projectId: string,
  groupName: string,
  signal: AbortSignal,
): Promise<
  Result<
    VariableGroup,
    | VariableApiGroupNotFound
    | VariableApiGroupsNotEnabled
    | VariableApiError
    | UnhandledException
  >
> {
  return Result.gen(async function* () {
    const { data, error, response } = yield* Result.await(
      Result.tryPromise(() =>
        client.GET("/v1/projects/{projectId}/variable-groups/{groupName}", {
          params: { path: { projectId, groupName } },
          signal,
        }),
      ),
    );
    if (error || !data) {
      return Result.err(groupRouteError(groupName, response, error));
    }
    return Result.ok(data.data);
  });
}

/** Create a custom variable group. */
export function createVariableGroup(
  client: ManagementApiClient,
  input: {
    projectId: string;
    name: string;
    rule: VariableGroupRule;
  },
  signal: AbortSignal,
): Promise<
  Result<
    VariableGroup,
    | VariableApiGroupConflict
    | VariableApiGroupRuleConflict
    | VariableApiGroupQuotaExceeded
    | VariableApiGroupsNotEnabled
    | VariableApiError
    | UnhandledException
  >
> {
  return Result.gen(async function* () {
    const { data, error, response } = yield* Result.await(
      Result.tryPromise(() =>
        client.POST("/v1/projects/{projectId}/variable-groups", {
          params: { path: { projectId: input.projectId } },
          body: { name: input.name, rule: input.rule },
          signal,
        }),
      ),
    );
    if (error || !data) {
      return Result.err(groupWriteError(response, error));
    }
    return Result.ok(data.data);
  });
}

/** Rename a custom group, change its rule, or both. */
export function updateVariableGroup(
  client: ManagementApiClient,
  projectId: string,
  groupName: string,
  patch: {
    name?: string;
    rule?: VariableGroupRule;
  },
  signal: AbortSignal,
): Promise<
  Result<
    VariableGroup,
    | VariableApiGroupNotFound
    | VariableApiGroupConflict
    | VariableApiGroupRuleConflict
    | VariableApiGroupQuotaExceeded
    | VariableApiGroupsNotEnabled
    | VariableApiError
    | UnhandledException
  >
> {
  return Result.gen(async function* () {
    const { data, error, response } = yield* Result.await(
      Result.tryPromise(() =>
        client.PATCH("/v1/projects/{projectId}/variable-groups/{groupName}", {
          params: { path: { projectId, groupName } },
          body: patch,
          signal,
        }),
      ),
    );
    if (error || !data) {
      return Result.err(
        response?.status === 404
          ? groupNotFound(groupName, response, error)
          : groupWriteError(response, error),
      );
    }
    return Result.ok(data.data);
  });
}

/** Delete a custom variable group and all its variables. */
export function deleteVariableGroup(
  client: ManagementApiClient,
  projectId: string,
  groupName: string,
  signal: AbortSignal,
): Promise<
  Result<
    void,
    | VariableApiGroupNotFound
    | VariableApiGroupsNotEnabled
    | VariableApiError
    | UnhandledException
  >
> {
  return Result.gen(async function* () {
    const { error, response } = yield* Result.await(
      Result.tryPromise(() =>
        client.DELETE("/v1/projects/{projectId}/variable-groups/{groupName}", {
          params: { path: { projectId, groupName } },
          signal,
        }),
      ),
    );
    if (error || !response?.ok) {
      return Result.err(groupRouteError(groupName, response, error));
    }
    return Result.ok(undefined);
  });
}

// ---------------------------------------------------------------------------
// Presentation helpers
// ---------------------------------------------------------------------------

/** "built-in" for production and preview, "custom" for every other group. */
export function groupType(group: Pick<VariableGroup, "builtIn">): string {
  return group.builtIn ? "built-in" : "custom";
}

/** Format a group's rule for display. */
export function formatGroupRule(group: VariableGroup): string {
  if (group.builtIn) {
    return group.name === "production"
      ? "production branch"
      : "branches no custom group claims";
  }
  if (group.rule?.type === "equals") {
    return `= ${group.rule.value}`;
  }
  if (group.rule?.type === "startsWith") {
    return `starts-with ${group.rule.value}`;
  }
  // The API owns the set of rule types, so a new one shows as it comes.
  return group.rule === null ? "" : `${group.rule.type} ${group.rule.value}`;
}

// ---------------------------------------------------------------------------
// The variables of a group
// ---------------------------------------------------------------------------

/** List every key in a group, following the cursor through each page. */
export function listGroupVariables(
  client: ManagementApiClient,
  projectId: string,
  groupName: string,
  signal: AbortSignal,
): Promise<
  Result<
    BranchVariable[],
    | VariableApiGroupNotFound
    | VariableApiGroupsNotEnabled
    | VariableApiError
    | UnhandledException
  >
> {
  return Result.gen(async function* () {
    const collected: BranchVariable[] = [];
    let cursor: string | undefined;
    do {
      const query = cursor === undefined ? {} : { cursor };
      const { data, error, response } = yield* Result.await(
        Result.tryPromise(() =>
          client.GET(
            "/v1/projects/{projectId}/variable-groups/{groupName}/variables",
            {
              params: { path: { projectId, groupName }, query },
              signal,
            },
          ),
        ),
      );
      if (error || !data) {
        return Result.err(groupRouteError(groupName, response, error));
      }
      collected.push(...data.data);
      cursor = data.pagination.hasMore
        ? (data.pagination.nextCursor ?? undefined)
        : undefined;
    } while (cursor !== undefined);
    return Result.ok(collected);
  });
}

/** Read one key of a group. The result is null when the API answers 404,
 *  which it does both for a missing key and for a missing group. */
export function getGroupVariable(
  client: ManagementApiClient,
  projectId: string,
  groupName: string,
  key: string,
  signal: AbortSignal,
): Promise<
  Result<
    BranchVariable | null,
    VariableApiGroupsNotEnabled | VariableApiError | UnhandledException
  >
> {
  return Result.gen(async function* () {
    const { data, error, response } = yield* Result.await(
      Result.tryPromise(() =>
        client.GET(
          "/v1/projects/{projectId}/variable-groups/{groupName}/variables/{key}",
          { params: { path: { projectId, groupName, key } }, signal },
        ),
      ),
    );
    if (response?.status === 404) {
      return Result.ok(null);
    }
    if (error || !data) {
      return Result.err(apiError(response, error));
    }
    return Result.ok(data.data);
  });
}

/** Set a key in a group: the API creates the key, or replaces its value
 *  when the key exists. */
export function setGroupVariable(
  client: ManagementApiClient,
  projectId: string,
  groupName: string,
  key: string,
  value: string,
  signal: AbortSignal,
): Promise<
  Result<
    BranchVariable,
    | VariableApiGroupNotFound
    | VariableApiGroupsNotEnabled
    | VariableApiError
    | UnhandledException
  >
> {
  return Result.gen(async function* () {
    const { data, error, response } = yield* Result.await(
      Result.tryPromise(() =>
        client.PUT(
          "/v1/projects/{projectId}/variable-groups/{groupName}/variables/{key}",
          {
            params: { path: { projectId, groupName, key } },
            body: { value },
            signal,
          },
        ),
      ),
    );
    if (error || !data) {
      return Result.err(groupRouteError(groupName, response, error));
    }
    return Result.ok(data.data);
  });
}

/** Delete one key from a group. The result is false when the API answers
 *  404, which it does both for a missing key and for a missing group. */
export function deleteGroupVariable(
  client: ManagementApiClient,
  projectId: string,
  groupName: string,
  key: string,
  signal: AbortSignal,
): Promise<
  Result<
    boolean,
    VariableApiGroupsNotEnabled | VariableApiError | UnhandledException
  >
> {
  return Result.gen(async function* () {
    const { error, response } = yield* Result.await(
      Result.tryPromise(() =>
        client.DELETE(
          "/v1/projects/{projectId}/variable-groups/{groupName}/variables/{key}",
          { params: { path: { projectId, groupName, key } }, signal },
        ),
      ),
    );
    if (response?.status === 404) {
      return Result.ok(false);
    }
    if (error || !response?.ok) {
      return Result.err(apiError(response, error));
    }
    return Result.ok(true);
  });
}

/** The project's branch with this git name, or null when it has none. Its
 *  failures map as every other variable call's do, so a 401 is
 *  VARIABLE.AUTH_ERROR here too. */
export function getBranchByGitName(
  client: ManagementApiClient,
  projectId: string,
  gitName: string,
  signal: AbortSignal,
): Promise<
  Result<
    BranchRecord | null,
    VariableApiGroupsNotEnabled | VariableApiError | UnhandledException
  >
> {
  return Result.gen(async function* () {
    const { data, error, response } = yield* Result.await(
      Result.tryPromise(() =>
        client.GET("/v1/projects/{projectId}/branches", {
          params: { path: { projectId }, query: { gitName } },
          signal,
        }),
      ),
    );
    if (error || !data) {
      return Result.err(apiError(response, error));
    }
    const branch = data.data.find((b) => b.gitName === gitName);
    return Result.ok(
      branch === undefined
        ? null
        : {
            id: branch.id,
            gitName: branch.gitName,
            isDefault: branch.isDefault,
            role: branch.role,
            variableGroup: branch.variableGroup,
          },
    );
  });
}

/** A service on a branch, as `list --service` matches it by id or name. */
export interface BranchService {
  id: string;
  name: string;
}

/** List every service on a branch, following the cursor through each page. */
export function listBranchServices(
  client: ManagementApiClient,
  projectId: string,
  branchId: string,
  signal: AbortSignal,
): Promise<
  Result<
    BranchService[],
    VariableApiGroupsNotEnabled | VariableApiError | UnhandledException
  >
> {
  return Result.gen(async function* () {
    const collected: BranchService[] = [];
    let cursor: string | undefined;
    do {
      const query = {
        projectId,
        branchId,
        ...(cursor === undefined ? {} : { cursor }),
      };
      const { data, error, response } = yield* Result.await(
        Result.tryPromise(() =>
          client.GET("/v1/services", { params: { query }, signal }),
        ),
      );
      if (error || !data) {
        return Result.err(apiError(response, error));
      }
      collected.push(
        ...data.data.map((service) => ({ id: service.id, name: service.name })),
      );
      cursor = data.pagination.hasMore
        ? (data.pagination.nextCursor ?? undefined)
        : undefined;
    } while (cursor !== undefined);
    return Result.ok(collected);
  });
}

// ---------------------------------------------------------------------------
// The variables a branch or a service receives
// ---------------------------------------------------------------------------

/** List the keys every service on a branch receives at its next deploy, or,
 *  given a service, the keys that one service receives, with its own service
 *  variables. Each key says where its value comes from. */
export function listReceivedVariables(
  client: ManagementApiClient,
  target: { branchId: string } | { serviceId: string },
  signal: AbortSignal,
): Promise<
  Result<
    ReceivedVariable[],
    VariableApiGroupsNotEnabled | VariableApiError | UnhandledException
  >
> {
  return Result.gen(async function* () {
    const { data, error, response } = yield* Result.await(
      "serviceId" in target
        ? Result.tryPromise(() =>
            client.GET("/v1/services/{serviceId}/variables", {
              params: { path: { serviceId: target.serviceId } },
              signal,
            }),
          )
        : Result.tryPromise(() =>
            client.GET("/v1/branches/{branchId}/variables", {
              params: { path: { branchId: target.branchId } },
              signal,
            }),
          ),
    );
    if (error || !data) {
      return Result.err(apiError(response, error));
    }
    return Result.ok(data.data);
  });
}
