/** Flags and utilities shared across the `prisma project variable` commands. */
import { flag } from "@prisma/cli-engine";
import { CliStructuredError } from "@prisma/cli-engine/protocol";
import type { RawVariableGroup } from "../../../lib/variable/api";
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

export function findGroupByName(
  name: string,
  groups: RawVariableGroup[],
): RawVariableGroup {
  const found = groups.find((g) => g.name === name);
  if (!found) {
    throw new CliStructuredError(
      "VARIABLE.GROUP_NOT_FOUND",
      `Variable group "${name}" not found in this project`,
      {
        why: "No group with this name exists.",
        nextActions: [
          {
            kind: "user-choice",
            label: "Run prisma project variable group list to see all groups.",
          },
        ],
      },
    );
  }

  return found;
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
  id: string,
  updatedAt: string,
): Array<{ label: string; value: string }> {
  return [
    { label: "project", value: projectId },
    { label: "group", value: groupName },
    { label: "key", value: key },
    { label: "id", value: id },
    { label: "last updated", value: updatedAt },
  ];
}
