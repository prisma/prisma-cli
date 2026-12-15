/** Flags and utilities shared across the `prisma project variable` commands. */
import { flag } from "@prisma/cli-engine";
import { CliStructuredError } from "@prisma/cli-engine/protocol";
import {
  getGroupVariable,
  getVariableGroup,
  listGroupVariables,
  type VariableGroup,
  variableErrorToStructured,
} from "../../../lib/variable/api";
import type { VariableAssignment } from "../../../lib/variable/assignment";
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
 *  the project has no group with that name. */
export async function requireGroup(
  ctx: Pick<ProjectCommandContext, "api" | "signal">,
  projectId: string,
  groupName: string,
  summary: string,
): Promise<VariableGroup> {
  const result = await getVariableGroup(
    ctx.api,
    projectId,
    groupName,
    ctx.signal,
  );
  if (result.isErr()) {
    throw variableErrorToStructured(summary, result.error);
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
      throw variableErrorToStructured(`Failed to look up ${key}`, result.error);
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
    );
  }
  return new Set(result.value.map((variable) => variable.key));
}

/** Writes a dotenv file's assignments one at a time, in file order. When a
 *  write fails or is cancelled, the user is told which keys were already
 *  written, so they know what to remove from the file before running the
 *  command again. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the for/try/catch with contextual error construction is the whole point of this function; splitting it would scatter that context.
export async function writeFileAssignments<T>(
  filePath: string,
  command: "add" | "update",
  assignments: readonly VariableAssignment[],
  write: (assignment: VariableAssignment) => Promise<T>,
  ctx: Pick<ProjectCommandContext, "signal" | "report">,
): Promise<T[]> {
  const written: T[] = [];
  const writtenKeys: string[] = [];
  for (const assignment of assignments) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: the import stops at the first failed key, so writes run in order.
      written.push(await write(assignment));
      writtenKeys.push(assignment.key);
    } catch (error) {
      if (ctx.signal.aborted) {
        if (writtenKeys.length > 0) {
          ctx.report({
            kind: "message",
            severity: "warn",
            text: `Cancelled. These keys from "${filePath}" were written before the cancellation: ${writtenKeys.join(", ")}.`,
          });
        }
        throw error;
      }
      const structured = error instanceof CliStructuredError ? error : null;
      const cause =
        structured?.why ??
        (error instanceof Error ? error.message : "The API call failed.");
      throw new CliStructuredError(
        "VARIABLE.FILE_APPLY_FAILED",
        `Failed to ${command} "${assignment.key}" from "${filePath}"`,
        {
          why:
            writtenKeys.length === 0
              ? `No keys were written. ${cause}`
              : `These keys were written before the failure: ${writtenKeys.join(", ")}. ${cause}`,
          meta: {
            file: filePath,
            failedKey: assignment.key,
            writtenKeys,
            ...(structured?.meta as object | undefined),
          },
          nextActions: [
            {
              kind: "user-choice",
              label:
                writtenKeys.length === 0
                  ? "Fix the cause and run the command again."
                  : "Remove the written keys from the file, fix the cause, and run the command again.",
            },
          ],
        },
      );
    }
  }
  return written;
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
