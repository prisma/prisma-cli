/** Flags and utilities shared across the `prisma project variable` commands. */
import { flag } from "@prisma/cli-engine";
import { CliStructuredError } from "@prisma/cli-engine/protocol";
import {
  type BranchVariable,
  getGroupVariable,
  getVariableGroup,
  listGroupVariables,
  type VariableGroup,
  variableErrorToStructured,
} from "../../../lib/variable/api";
import type { VariableAssignment } from "../../../lib/variable/assignment";
import type { ProjectRef } from "../../../types/project";
import type { ProjectCommandContext } from "../context";

export const projectFlag = flag.string({
  brief:
    "Project id or name (default: the project this directory is linked to)",
  placeholder: "id-or-name",
});

export const groupFlag = flag.string({
  brief: "Variable group name: production, preview, or a custom group",
  placeholder: "name",
});

export const fileFlag = flag.string({
  brief:
    "Read KEY=VALUE assignments from a dotenv file; use to import many variables at once",
  placeholder: "path",
});

export const serviceFlag = flag.string({
  brief:
    "Service name or id; with --branch, also show that service's own service variables",
  placeholder: "id-or-name",
});

/** The groups every project has. They cannot be renamed, given a rule, or
 *  deleted, and no custom group can take their names. */
export const BUILT_IN_GROUP_NAMES: ReadonlySet<string> = new Set([
  "production",
  "preview",
]);

const GROUP_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_GROUP_NAME_LENGTH = 64;

/** Fails with VARIABLE.GROUP_INVALID_NAME unless `name` can name a custom
 *  group. The API applies the same rule. */
export function requireValidGroupName(name: string): void {
  if (
    GROUP_NAME_RE.test(name) &&
    name.length <= MAX_GROUP_NAME_LENGTH &&
    !BUILT_IN_GROUP_NAMES.has(name)
  ) {
    return;
  }

  throw new CliStructuredError(
    "VARIABLE.GROUP_INVALID_NAME",
    `"${name}" is not a valid group name`,
    {
      why: `Group names use lowercase letters and digits, with a single - between segments. They are at most ${MAX_GROUP_NAME_LENGTH} characters long and are not production or preview.`,
      nextActions: [
        {
          kind: "user-choice",
          label: "Examples: staging, feat-eu, preview-v2.",
        },
      ],
    },
  );
}

const RULE_VALUE_RE = /^[A-Za-z0-9._\-/]+$/;
const MAX_RULE_VALUE_LENGTH = 255;

/** Whether `value` can be the value of a group's rule. The API applies
 *  the same rule. */
export function isValidRuleValue(value: string): boolean {
  return (
    RULE_VALUE_RE.test(value) &&
    !value.includes("..") &&
    value.length <= MAX_RULE_VALUE_LENGTH
  );
}

/** Fails with VARIABLE.GROUP_RULE_INVALID unless `value` can be the value
 *  of a group's rule. */
export function requireValidRuleValue(value: string): void {
  if (isValidRuleValue(value)) {
    return;
  }

  throw new CliStructuredError(
    "VARIABLE.GROUP_RULE_INVALID",
    `"${value}" is not a valid rule value`,
    {
      why: `A rule's value uses letters, digits, and . _ - / only, does not contain .., and is at most ${MAX_RULE_VALUE_LENGTH} characters long.`,
      nextActions: [
        {
          kind: "user-choice",
          label: "Examples: --equals staging, --starts-with feature/.",
        },
      ],
    },
  );
}

/** The group a write targets. A write never picks a group by default, so a
 *  value cannot reach production by accident. */
export function requireGroupName(
  groupName: string | undefined,
  command: "add" | "update" | "delete",
): string {
  if (groupName !== undefined) {
    return groupName;
  }

  throw new CliStructuredError(
    "VARIABLE.MISSING_GROUP",
    `prisma project variable ${command} requires --group`,
    {
      why: "Writing without an explicit group is rejected so the command never silently targets production.",
      nextActions: [
        {
          kind: "user-choice",
          label:
            "Pass --group production, --group preview, or --group <name> for a custom group.",
        },
      ],
    },
  );
}

/** Reads the group that `groupName` names, by its name or its `vgrp_` id,
 *  and fails with VARIABLE.GROUP_NOT_FOUND when the project has none. `project` is the user's
 *  `--project`, which a suggested command repeats. */
export async function requireGroup(
  ctx: Pick<ProjectCommandContext, "api" | "signal">,
  projectId: string,
  groupName: string,
  summary: string,
  project: string | undefined,
): Promise<VariableGroup> {
  const result = await getVariableGroup(
    ctx.api,
    projectId,
    groupName,
    ctx.signal,
  );
  if (result.isErr()) {
    throw variableErrorToStructured(summary, result.error, project);
  }
  return result.value;
}

/** The keys among `keys` that the group has. Without a file there is one
 *  key, and it is read on its own; the keys of a file are checked against
 *  one listing of the group. The group was read before, so the calls name
 *  it by its id. */
export async function findExistingKeys(
  ctx: Pick<ProjectCommandContext, "api" | "signal">,
  projectId: string,
  group: Pick<VariableGroup, "id" | "name">,
  keys: readonly string[],
  file: string | undefined,
  project: string | undefined,
): Promise<Set<string>> {
  if (file === undefined) {
    const [key] = keys;
    const result = await getGroupVariable(
      ctx.api,
      projectId,
      group.id,
      key,
      ctx.signal,
    );
    if (result.isErr()) {
      throw variableErrorToStructured(
        `Failed to look up ${key}`,
        result.error,
        project,
      );
    }
    return new Set(result.value === null ? [] : [key]);
  }

  const result = await listGroupVariables(
    ctx.api,
    projectId,
    group.id,
    ctx.signal,
  );
  if (result.isErr()) {
    throw variableErrorToStructured(
      `Failed to list the variables in group "${group.name}"`,
      result.error,
      project,
    );
  }
  return new Set(result.value.map((variable) => variable.key));
}

/** Writes a dotenv file's assignments one at a time, in file order, and
 *  stops at the first failure or cancellation. The error it stops with
 *  carries a VARIABLE.FILE_IMPORT_STOPPED warning that names the keys
 *  already written, so the user knows what to remove from the file before
 *  running the command again. A failed write keeps its own error. */
export async function writeFileAssignments<T>(
  filePath: string,
  command: "add" | "update",
  assignments: readonly VariableAssignment[],
  write: (assignment: VariableAssignment) => Promise<T>,
  ctx: Pick<ProjectCommandContext, "signal">,
): Promise<T[]> {
  const written: T[] = [];
  const writtenKeys: string[] = [];
  for (const assignment of assignments) {
    if (ctx.signal.aborted) {
      break;
    }
    try {
      // biome-ignore lint/performance/noAwaitInLoops: the import stops at the first failed key, so writes run in order.
      written.push(await settleOrCancel(write(assignment), ctx.signal));
      writtenKeys.push(assignment.key);
    } catch (error) {
      if (ctx.signal.aborted) {
        throw fileImportStopped(
          command,
          filePath,
          writtenKeys,
          "cancellation",
          {
            unconfirmedKey: assignment.key,
          },
        );
      }
      throw withFileImportStopped(
        error,
        command,
        filePath,
        writtenKeys,
        assignment.key,
      );
    }
  }
  // A write can finish after the cancellation; the engine then reports
  // only the cancellation, so the written keys must travel with it.
  if (ctx.signal.aborted) {
    throw fileImportStopped(command, filePath, writtenKeys, "cancellation", {});
  }
  return written;
}

/** The write's result, or a rejection as soon as the run is cancelled. A
 *  request can go on after the cancellation, such as a token refresh that
 *  gets no answer, and the import must still stop and report. */
function settleOrCancel<T>(
  pending: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    pending
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", cancel));
  });
}

/** The warning that names what a stopped `--file` import wrote. A
 *  cancellation throws it, and the engine reports it beside CLI.ABORTED;
 *  a failure carries it beside the failure's own error. A key whose write
 *  got no answer is unconfirmed: it may have been written. An `update` can
 *  run again with the same file, because every key in it already existed
 *  and writing a key again sets the same value. */
function fileImportStopped(
  command: "add" | "update",
  file: string,
  writtenKeys: readonly string[],
  cause: "cancellation" | "failure",
  stop: { readonly failedKey?: string; readonly unconfirmedKey?: string },
): CliStructuredError {
  const written =
    writtenKeys.length === 0
      ? `No keys from "${file}" were written before the ${cause}.`
      : `These keys from "${file}" were written before the ${cause}: ${writtenKeys.join(", ")}.`;
  const unconfirmed =
    stop.unconfirmedKey === undefined
      ? ""
      : ` ${stop.unconfirmedKey} may have been written.`;
  const nextStep = retryAdvice(
    command,
    cause,
    writtenKeys.length > 0,
    stop.unconfirmedKey !== undefined,
  );

  return new CliStructuredError(
    "VARIABLE.FILE_IMPORT_STOPPED",
    `${cause === "cancellation" ? "Cancelled. " : ""}${written}${unconfirmed}`,
    {
      severity: "warn",
      ...(stop.unconfirmedKey === undefined
        ? {}
        : {
            why: `${stop.unconfirmedKey} was being written when ${cause === "cancellation" ? "the command was cancelled" : "the request failed without an answer from the API"}, so the CLI cannot tell whether that write finished.`,
          }),
      meta: { file, writtenKeys: [...writtenKeys], ...stop },
      nextActions: [{ kind: "user-choice", label: nextStep }],
    },
  );
}

/** What to do before running a stopped `--file` import again. Only the
 *  group can say whether an unconfirmed key was written, so an `add` with
 *  one asks for the keys the group now has. */
function retryAdvice(
  command: "add" | "update",
  cause: "cancellation" | "failure",
  anyWritten: boolean,
  unconfirmed: boolean,
): string {
  if (command === "update") {
    return cause === "failure"
      ? "Fix the cause, then run the command again with the same file: writing a key again sets the same value."
      : "Run the command again with the same file: writing a key again sets the same value.";
  }
  if (cause === "cancellation") {
    return anyWritten || unconfirmed
      ? "Remove the keys the group now has from the file, and run the command again."
      : "Run the command again.";
  }
  if (unconfirmed) {
    return "Remove the keys the group now has from the file, fix the cause, and run the command again.";
  }
  return anyWritten
    ? "Remove the written keys from the file, fix the cause, and run the command again."
    : "Fix the cause and run the command again.";
}

/** The statuses a gateway answers with when the API gave it no answer, or
 *  a broken one: the API may still have written the key. */
const GATEWAY_STATUSES: ReadonlySet<number> = new Set([502, 504]);

/** The error a failed write stopped the import with, plus the warning
 *  that names the keys written before it. A structured error keeps its
 *  code and next actions, such as CLI.CREDENTIALS_REQUIRED and its
 *  `prisma auth login`. It answers the write, except a gateway's 502 or 504,
 *  which leaves the key unconfirmed. Any other error, such as a network
 *  failure, has no code of its own and no answer, so it becomes
 *  VARIABLE.FILE_APPLY_FAILED and leaves the key unconfirmed. */
function withFileImportStopped(
  error: unknown,
  command: "add" | "update",
  file: string,
  writtenKeys: readonly string[],
  failedKey: string,
): CliStructuredError {
  if (CliStructuredError.is(error)) {
    const status = error.meta?.status;
    const stopped = fileImportStopped(
      command,
      file,
      writtenKeys,
      "failure",
      typeof status === "number" && GATEWAY_STATUSES.has(status)
        ? { unconfirmedKey: failedKey }
        : { failedKey },
    ).toDiagnostic();
    return new CliStructuredError(error.code, error.message, {
      severity: error.severity,
      why: error.why,
      nextActions: error.nextActions,
      diagnostics: [...error.diagnostics, stopped],
      where: error.where,
      meta: error.meta,
      docsUrl: error.docsUrl,
      cause: error,
    });
  }
  const stopped = fileImportStopped(command, file, writtenKeys, "failure", {
    unconfirmedKey: failedKey,
  }).toDiagnostic();
  return new CliStructuredError(
    "VARIABLE.FILE_APPLY_FAILED",
    `Failed to ${command} "${failedKey}" from "${file}"`,
    {
      why: error instanceof Error ? error.message : "The API call failed.",
      meta: { file, failedKey },
      nextActions: [
        {
          kind: "user-choice",
          label: "Fix the cause and run the command again.",
        },
      ],
      diagnostics: [stopped],
      cause: error,
    },
  );
}

/** A variable group in a `--json` result. An absent value is left out. */
export interface VariableGroupOutput {
  id: string;
  name: string;
  /** Whether the group is one every project has: production or preview. */
  builtIn: boolean;
  /** A custom group's rule. A built-in group has none. */
  rule?: {
    /** How the rule matches a branch's git name. Known values: equals,
     *  startsWith. The Management API owns the set: a reader must expect
     *  new values. */
    type: string;
    value: string;
  };
  /** The branches that receive the group's variables now. */
  branches: { id: string }[];
  /** A custom group's times. A built-in group has none. */
  createdAt?: string;
  updatedAt?: string;
}

export function variableGroupOutput(group: VariableGroup): VariableGroupOutput {
  return {
    id: group.id,
    name: group.name,
    builtIn: group.builtIn,
    ...(group.rule === null ? {} : { rule: group.rule }),
    branches: group.matchedBranchIds.map((id) => ({ id })),
    ...(group.createdAt === null ? {} : { createdAt: group.createdAt }),
    ...(group.updatedAt === null ? {} : { updatedAt: group.updatedAt }),
  };
}

/** A variable in a group, in a `--json` result. Its value is never shown. */
export interface VariableOutput {
  key: string;
  /** Whether Prisma sets the variable, as the Management API reports it. */
  isManagedBySystem: boolean;
  createdAt: string;
  updatedAt: string;
}

export function variableOutput(variable: BranchVariable): VariableOutput {
  return {
    key: variable.key,
    isManagedBySystem: variable.isManagedBySystem,
    createdAt: variable.createdAt,
    updatedAt: variable.updatedAt,
  };
}

/** What `project variable add` and `update` print under `--json`: one
 *  shape with or without `--file`. */
export interface VariableWriteJson {
  project: ProjectRef;
  /** The group the variables were written to. */
  variableGroup: { id: string; name: string };
  /** The variables written: one without `--file`. */
  variables: VariableOutput[];
  /** The dotenv file the variables came from; only with `--file`. */
  file?: { path: string; count: number };
}

/** What `project variable group create` and `update` print under
 *  `--json`: the group as it is now. */
export interface VariableGroupJson {
  project: ProjectRef;
  variableGroup: VariableGroupOutput;
}

export function variableFieldRows(
  projectName: string,
  groupName: string,
  key: string,
  updatedAt: string,
): Array<{ label: string; value: string }> {
  return [
    { label: "project", value: projectName },
    { label: "group", value: groupName },
    { label: "key", value: key },
    { label: "last updated", value: updatedAt },
  ];
}
