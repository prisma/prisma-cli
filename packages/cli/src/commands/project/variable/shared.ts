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

/** Reads the group by its name, and fails with VARIABLE.GROUP_NOT_FOUND when
 *  the project has no group with that name. `project` is the user's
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
 *  key, and it is read on its own: the API answers 404 for it both when the
 *  key and when the group is missing, so a missing group looks like a
 *  missing key. The keys of a file are checked against one listing of the
 *  group, which fails with VARIABLE.GROUP_NOT_FOUND before anything is
 *  written when the group is missing. */
export async function findExistingKeys(
  ctx: Pick<ProjectCommandContext, "api" | "signal">,
  projectId: string,
  groupName: string,
  keys: readonly string[],
  file: string | undefined,
  project: string | undefined,
): Promise<Set<string>> {
  if (file === undefined) {
    const [key] = keys;
    const result = await getGroupVariable(
      ctx.api,
      projectId,
      groupName,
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
    groupName,
    ctx.signal,
  );
  if (result.isErr()) {
    throw variableErrorToStructured(
      `Failed to list the variables in group "${groupName}"`,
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
      written.push(await write(assignment));
      writtenKeys.push(assignment.key);
    } catch (error) {
      if (ctx.signal.aborted) {
        throw fileImportStopped(command, filePath, writtenKeys, {
          unconfirmedKey: assignment.key,
        });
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
    throw fileImportStopped(command, filePath, writtenKeys, {});
  }
  return written;
}

/** The warning that names what a stopped `--file` import wrote. A
 *  cancellation throws it, and the engine reports it beside CLI.ABORTED;
 *  a failure carries it beside the failure's own error. An `update` can
 *  run again with the same file, because every key in it already existed
 *  and writing a key again sets the same value. */
function fileImportStopped(
  command: "add" | "update",
  file: string,
  writtenKeys: readonly string[],
  stop: { readonly failedKey?: string; readonly unconfirmedKey?: string },
): CliStructuredError {
  const cause = stop.failedKey === undefined ? "cancellation" : "failure";
  const written =
    writtenKeys.length === 0
      ? `No keys from "${file}" were written before the ${cause}.`
      : `These keys from "${file}" were written before the ${cause}: ${writtenKeys.join(", ")}.`;
  const unconfirmed =
    stop.unconfirmedKey === undefined
      ? ""
      : ` ${stop.unconfirmedKey} may have been written.`;
  const somethingWritten =
    writtenKeys.length > 0 || stop.unconfirmedKey !== undefined;
  let nextStep: string;
  if (command === "update") {
    nextStep =
      cause === "failure"
        ? "Fix the cause, then run the command again with the same file: writing a key again sets the same value."
        : "Run the command again with the same file: writing a key again sets the same value.";
  } else if (cause === "failure") {
    nextStep = somethingWritten
      ? "Remove the written keys from the file, fix the cause, and run the command again."
      : "Fix the cause and run the command again.";
  } else {
    nextStep = somethingWritten
      ? "Remove the keys the group now has from the file, and run the command again."
      : "Run the command again.";
  }

  return new CliStructuredError(
    "VARIABLE.FILE_IMPORT_STOPPED",
    `${cause === "cancellation" ? "Cancelled. " : ""}${written}${unconfirmed}`,
    {
      severity: "warn",
      ...(stop.unconfirmedKey === undefined
        ? {}
        : {
            why: `${stop.unconfirmedKey} was being written when the command was cancelled, so the CLI cannot tell whether that write finished.`,
          }),
      meta: { file, writtenKeys: [...writtenKeys], ...stop },
      nextActions: [{ kind: "user-choice", label: nextStep }],
    },
  );
}

/** The error a failed write stopped the import with, plus the warning
 *  that names the keys written before it. A structured error keeps its
 *  code and next actions, such as CLI.CREDENTIALS_REQUIRED and its
 *  `prisma auth login`. Any other error has no code of its own, so it
 *  becomes VARIABLE.FILE_APPLY_FAILED. */
function withFileImportStopped(
  error: unknown,
  command: "add" | "update",
  file: string,
  writtenKeys: readonly string[],
  failedKey: string,
): CliStructuredError {
  const stopped = fileImportStopped(command, file, writtenKeys, {
    failedKey,
  }).toDiagnostic();
  if (CliStructuredError.is(error)) {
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

/** A branch variable in a `--json` result. Its value is never shown. */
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
  variableGroup: { name: string };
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
  projectId: string,
  groupName: string,
  key: string,
  updatedAt: string,
): Array<{ label: string; value: string }> {
  return [
    { label: "project", value: projectId },
    { label: "group", value: groupName },
    { label: "key", value: key },
    { label: "last updated", value: updatedAt },
  ];
}
