// biome-ignore-all lint/performance/noAwaitInLoops: Environment variable mutations and lookups are intentionally sequential.

import {
  CliStructuredError,
  type NextAction,
} from "@prisma/cli-engine/protocol";
import type { ManagementApiClient } from "@prisma/management-api-sdk";
import { projectArgument } from "../command-arguments";
import { type EnvScope, formatScopeLabel } from "../lib/app/env-config";
import { runCommand, userChoice } from "../lib/app/env-errors";
import type { EnvFileAssignment } from "../lib/app/env-file";
import type {
  EnvAddResult,
  EnvResolvedContext,
  EnvUpdateResult,
  EnvVariableMetadata,
} from "../types/app-env";
import { projectRef } from "../types/project";
import { listScopeCommand } from "./app-env";
import {
  apiCallError,
  findVariableByNaturalKey,
  type RawEnvironmentVariable,
  type ResolvedEnvApiScope,
  toMetadata,
} from "./app-env-api";
import type { CommandContext } from "./context";

export interface ResolvedEnvFileScope extends ResolvedEnvApiScope {
  scope: EnvScope;
}

/** What an env-file controller returns: the result plus the findings it
 *  collected along the way, which the command turns into diagnostics. */
export interface CommandSuccess<T> {
  command: string;
  result: T;
  warnings: string[];
}

export async function runEnvAddFile(
  context: CommandContext,
  client: ManagementApiClient,
  projectId: string,
  resolved: ResolvedEnvFileScope,
  filePath: string,
  assignments: EnvFileAssignment[],
  verboseContext: EnvResolvedContext,
  project: string | undefined,
): Promise<CommandSuccess<EnvAddResult>> {
  const existing = await findVariablesByNaturalKey(
    client,
    projectId,
    assignments.map((assignment) => assignment.key),
    resolved,
    context.runtime.signal,
  );
  const existingKeys = assignments
    .map((assignment) => assignment.key)
    .filter((key) => existing.has(key));

  if (existingKeys.length > 0) {
    throw new CliStructuredError(
      "PROJECT.ENV_VARIABLE_ALREADY_EXISTS",
      `${existingKeys.length} environment variable(s) already exist in ${formatScopeLabel(resolved.scope)}`,
      {
        why: `Existing keys: ${formatKeyList(existingKeys)}.`,
        meta: { keys: existingKeys },
        nextActions: [
          userChoice(
            "Split the input file by key state: update existing keys and add new keys separately.",
          ),
          ...splitFileActions(
            filePath,
            resolved.scope,
            { existingKeys, first: "update-existing" },
            project,
          ),
        ],
      },
    );
  }

  const warnings =
    resolved.variableGroup?.class === "custom"
      ? []
      : await missingPreviewDefaultWarnings(
          client,
          projectId,
          resolved.scope,
          assignments.map((assignment) => assignment.key),
          context.runtime.signal,
        );

  const variables: EnvVariableMetadata[] = [];
  for (const assignment of assignments) {
    try {
      const { data, error, response } = await client.POST(
        "/v1/environment-variables",
        {
          body: {
            projectId,
            class: resolved.apiTarget.class,
            ...(resolved.apiTarget.branchId !== null
              ? { branchId: resolved.apiTarget.branchId }
              : {}),
            key: assignment.key,
            value: assignment.value,
          },
          signal: context.runtime.signal,
        },
      );
      if (error || !data) {
        throw apiCallError(`Failed to add ${assignment.key}`, response, error);
      }
      variables.push(
        toMetadata(data.data as RawEnvironmentVariable, resolved.descriptor),
      );
    } catch (error) {
      throw envFileApplyFailedError(
        "add",
        filePath,
        resolved.scope,
        resolved.variableGroup,
        assignment.key,
        variables,
        error,
        project,
      );
    }
  }

  return {
    command: "project.env.add",
    result: {
      project: projectRef(verboseContext.project),
      scope: resolved.descriptor,
      variables,
      file: {
        path: filePath,
        count: variables.length,
      },
    },
    warnings,
  };
}

export async function runEnvUpdateFile(
  context: CommandContext,
  client: ManagementApiClient,
  projectId: string,
  resolved: ResolvedEnvFileScope,
  filePath: string,
  assignments: EnvFileAssignment[],
  verboseContext: EnvResolvedContext,
  project: string | undefined,
): Promise<CommandSuccess<EnvUpdateResult>> {
  const existing = await findVariablesByNaturalKey(
    client,
    projectId,
    assignments.map((assignment) => assignment.key),
    resolved,
    context.runtime.signal,
  );
  const missingKeys = assignments
    .map((assignment) => assignment.key)
    .filter((key) => !existing.has(key));

  if (missingKeys.length > 0) {
    throw new CliStructuredError(
      "PROJECT.ENV_VARIABLE_NOT_FOUND",
      `${missingKeys.length} environment variable(s) not found in ${formatScopeLabel(resolved.scope)}`,
      {
        why: `Missing keys: ${formatKeyList(missingKeys)}.`,
        meta: { keys: missingKeys },
        nextActions: [
          userChoice(
            "Split the input file by key state: add missing keys and update existing keys separately.",
          ),
          ...splitFileActions(
            filePath,
            resolved.scope,
            { missingKeys, first: "add-missing" },
            project,
          ),
        ],
      },
    );
  }

  const variables: EnvVariableMetadata[] = [];
  for (const assignment of assignments) {
    const existingVariable = existing.get(assignment.key);
    if (!existingVariable) {
      continue;
    }

    try {
      const { data, error, response } = await client.PATCH(
        "/v1/environment-variables/{envVarId}",
        {
          params: { path: { envVarId: existingVariable.id } },
          body: { value: assignment.value },
          signal: context.runtime.signal,
        },
      );
      if (error || !data) {
        throw apiCallError(
          `Failed to update value for ${assignment.key}`,
          response,
          error,
        );
      }
      variables.push(
        toMetadata(data.data as RawEnvironmentVariable, resolved.descriptor),
      );
    } catch (error) {
      throw envFileApplyFailedError(
        "update",
        filePath,
        resolved.scope,
        resolved.variableGroup,
        assignment.key,
        variables,
        error,
        project,
      );
    }
  }

  return {
    command: "project.env.update",
    result: {
      project: projectRef(verboseContext.project),
      scope: resolved.descriptor,
      variables,
      file: {
        path: filePath,
        count: variables.length,
      },
    },
    warnings: [],
  };
}

async function findVariablesByNaturalKey(
  client: ManagementApiClient,
  projectId: string,
  keys: string[],
  resolved: ResolvedEnvFileScope,
  signal: AbortSignal,
): Promise<Map<string, RawEnvironmentVariable>> {
  const found = new Map<string, RawEnvironmentVariable>();

  for (const key of keys) {
    const row = await findVariableByNaturalKey(
      client,
      projectId,
      key,
      resolved,
      signal,
    );
    if (row) {
      found.set(key, row);
    }
  }

  return found;
}

async function missingPreviewDefaultWarnings(
  client: ManagementApiClient,
  projectId: string,
  scope: EnvScope,
  keys: string[],
  signal: AbortSignal,
): Promise<string[]> {
  if (scope.kind !== "branch") {
    return [];
  }

  const previewScope: ResolvedEnvFileScope = {
    scope: { kind: "role", role: "preview" },
    descriptor: { kind: "role", role: "preview" },
    apiTarget: { class: "preview", branchId: null },
  };
  const missing: string[] = [];

  for (const key of keys) {
    if (
      !(await findVariableByNaturalKey(
        client,
        projectId,
        key,
        previewScope,
        signal,
      ))
    ) {
      missing.push(key);
    }
  }

  if (missing.length === 0) {
    return [];
  }

  if (missing.length === 1) {
    return [
      `Variable "${missing[0]}" does not exist in preview. It will only exist on ${formatScopeLabel(scope)}.`,
    ];
  }

  return [
    `Variables ${formatKeyList(missing)} do not exist in preview. They will only exist on ${formatScopeLabel(scope)}.`,
  ];
}

/** The failed answer's `status` and `apiCode`, when the write failed on
 *  one. */
function apiAnswerMeta(error: unknown): Record<string, unknown> {
  if (!CliStructuredError.is(error) || error.meta === undefined) {
    return {};
  }
  const { status, apiCode } = error.meta;
  return {
    ...(status === undefined ? {} : { status }),
    ...(apiCode === undefined ? {} : { apiCode }),
  };
}

export function envFileApplyFailedError(
  command: "add" | "update",
  filePath: string,
  scope: EnvScope,
  variableGroup: { readonly class: string } | undefined,
  failedKey: string,
  writtenVariables: EnvVariableMetadata[],
  error: unknown,
  project: string | undefined,
): CliStructuredError {
  const writtenKeys = writtenVariables.map((variable) => variable.key);
  const cause = error instanceof Error ? error.message : "Unknown error.";

  return new CliStructuredError(
    "PROJECT.ENV_FILE_APPLY_FAILED",
    `Failed to ${command} "${failedKey}" from "${filePath}"`,
    {
      why:
        writtenKeys.length === 0
          ? `No variables were written before ${failedKey} failed. Cause: ${cause}`
          : `Written keys before failure: ${formatKeyList(writtenKeys)}. Cause: ${cause}`,
      meta: {
        file: filePath,
        failedKey,
        writtenKeys,
        ...apiAnswerMeta(error),
      },
      cause: error,
      nextActions: [
        userChoice(
          "Inspect the target scope, then retry the remaining keys once the API issue is resolved.",
        ),
        runCommand(listScopeCommand(scope, variableGroup, project)),
        runCommand(
          retryStepForApplyFailure(
            command,
            filePath,
            scope,
            writtenKeys,
            project,
          ),
        ),
      ],
    },
  );
}

function retryStepForApplyFailure(
  command: "add" | "update",
  filePath: string,
  scope: EnvScope,
  writtenKeys: string[],
  project: string | undefined,
): string {
  const scopeArguments = `${formatScopeFlag(scope)}${projectArgument(project)}`;
  if (command === "update") {
    return `prisma project env update --file ${filePath} ${scopeArguments}`;
  }

  if (writtenKeys.length === 0) {
    return `prisma project env add --file ${filePath} ${scopeArguments}`;
  }

  return `prisma project env add --file <remaining.env> ${scopeArguments}`;
}

/** Each command carries the key list it applies to as its reason. */
function splitFileActions(
  filePath: string,
  scope: EnvScope,
  options:
    | { first: "update-existing"; existingKeys: string[] }
    | { first: "add-missing"; missingKeys: string[] },
  project: string | undefined,
): NextAction[] {
  const scopeFlag = `${formatScopeFlag(scope)}${projectArgument(project)}`;
  const existingFile = `${filePath}.existing`;
  const newFile = `${filePath}.new`;

  if (options.first === "update-existing") {
    return [
      runCommand(
        `prisma project env update --file ${existingFile} ${scopeFlag}`,
        `existing keys: ${formatKeyList(options.existingKeys)}`,
      ),
      runCommand(
        `prisma project env add --file ${newFile} ${scopeFlag}`,
        "new keys only",
      ),
    ];
  }

  return [
    runCommand(
      `prisma project env add --file ${newFile} ${scopeFlag}`,
      `missing keys: ${formatKeyList(options.missingKeys)}`,
    ),
    runCommand(
      `prisma project env update --file ${existingFile} ${scopeFlag}`,
      "existing keys only",
    ),
  ];
}

function formatKeyList(keys: string[]): string {
  return keys.map((key) => `"${key}"`).join(", ");
}

function formatScopeFlag(scope: EnvScope): string {
  if (scope.kind === "role") {
    return `--role ${scope.role}`;
  }
  return `--branch ${scope.branchName}`;
}
