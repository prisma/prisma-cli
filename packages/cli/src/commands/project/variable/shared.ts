/** Flags and utilities shared across the `prisma project variable` commands. */
import { flag } from "@prisma/cli-engine";
import { CliStructuredError } from "@prisma/cli-engine/protocol";
import {
  isBuiltInGroup,
  type RawVariableGroup,
} from "../../../lib/variable/api";
import type { VariableAssignment } from "../../../lib/variable/assignment";

export const projectFlag = flag.string({
  brief:
    "Project id or name (default: the project this directory is linked to)",
  placeholder: "id-or-name",
});

export const groupFlag = flag.string({
  brief:
    "Variable group name: production, preview, or a custom group. Cannot be used with --role",
  placeholder: "name",
});

export const roleFlag = flag.enum({
  brief:
    "Built-in group by role: production or preview. Cannot be used with --group",
  values: ["production", "preview"],
});

export const fileFlag = flag.string({
  brief:
    "Read KEY=VALUE assignments from a dotenv file; use to import many variables at once",
  placeholder: "path",
});

export const branchFlag = flag.string({
  brief: "Branch git name",
  placeholder: "git-name",
});

export const serviceFlag = flag.string({
  brief:
    "Service name or id; with --branch, also show that service's own service variables",
  placeholder: "id-or-name",
});

export type VariableGroupTarget =
  | { kind: "group-name"; name: string }
  | { kind: "role"; role: "production" | "preview" };

/** Resolve --group and --role into one target, enforcing mutual exclusion. */
export function resolveGroupTarget(
  groupName: string | undefined,
  roleName: string | undefined,
  command: "add" | "update" | "delete",
): VariableGroupTarget {
  if (groupName !== undefined && roleName !== undefined) {
    throw new CliStructuredError(
      "VARIABLE.CONFLICTING_FLAGS",
      `prisma project variable ${command} accepts --group or --role, not both`,
      {
        why: "--group names any group including built-in ones; --role is a shorthand for production or preview.",
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Pass --group production, --group preview, or --group <custom-name>.",
          },
        ],
      },
    );
  }

  if (groupName !== undefined) {
    return { kind: "group-name", name: groupName };
  }

  if (roleName !== undefined) {
    return { kind: "role", role: roleName as "production" | "preview" };
  }

  throw new CliStructuredError(
    "VARIABLE.MISSING_GROUP",
    `prisma project variable ${command} requires --group or --role`,
    {
      why: "Writing without an explicit target is rejected so the command never silently targets production.",
      nextActions: [
        {
          kind: "user-choice",
          label:
            "Pass --role production, --role preview, or --group <name> for a custom group.",
        },
      ],
    },
  );
}

/** Check if a project has any custom groups, and fail if --role preview was
 *  used in such a project: those branches would not all receive the preview group. */
export function enforceRolePreviewCheck(
  target: VariableGroupTarget,
  groups: RawVariableGroup[],
): void {
  if (target.kind !== "role" || target.role !== "preview") {
    return;
  }

  const hasCustomGroups = groups.some((g) => !isBuiltInGroup(g));

  if (hasCustomGroups) {
    throw new CliStructuredError(
      "VARIABLE.CUSTOM_GROUP_CONFLICT",
      "This project has custom variable groups, so --role preview does not reach every preview branch",
      {
        why: "With custom groups, some preview branches receive a custom group instead of the preview group.",
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Use --group preview for the preview group only, or --group <name> for a specific custom group.",
          },
        ],
      },
    );
  }
}

/** Resolve the group name to a RawVariableGroup object. */
export function resolveGroupByTarget(
  target: VariableGroupTarget,
  groups: RawVariableGroup[],
): RawVariableGroup {
  const name = target.kind === "role" ? target.role : target.name;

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

/** Shared error handler for --branch writes, which are not supported. */
export function rejectBranchWrite(
  branchName: string | undefined,
  command: "add" | "update" | "delete",
): void {
  if (branchName === undefined) {
    return;
  }

  throw new CliStructuredError(
    "VARIABLE.NO_BRANCH_WRITE",
    "`prisma project variable` does not write overrides. Use --group or --role to target a variable group.",
    {
      why: "Overrides (values set on one branch) are deprecated. Each branch receives the variables of one group, and a service can replace a value with its own service variable.",
      nextActions: [
        {
          kind: "user-choice",
          label: `Create a custom group for this branch with \`prisma project variable group create <name> --equals ${branchName}\`, then add the value with \`prisma project variable ${command} KEY=value --group <name>\`.`,
        },
        {
          kind: "user-choice",
          label: `To change or delete an existing override, run \`prisma project env update KEY=value --branch ${branchName}\` or \`prisma project env delete KEY --branch ${branchName}\`.`,
        },
      ],
    },
  );
}

/** Writes a dotenv file's assignments one at a time, in file order. When a
 *  write fails, the error names the keys already written, so the user knows
 *  what to remove from the file before running the command again. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the for/try/catch with contextual error construction is the whole point of this function; splitting it would scatter that context.
export async function writeFileAssignments<T>(
  filePath: string,
  command: "add" | "update",
  assignments: readonly VariableAssignment[],
  write: (assignment: VariableAssignment) => Promise<T>,
  signal?: AbortSignal,
): Promise<T[]> {
  const written: T[] = [];
  const writtenKeys: string[] = [];
  for (const assignment of assignments) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: the import stops at the first failed key, so writes run in order.
      written.push(await write(assignment));
      writtenKeys.push(assignment.key);
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      const cause =
        error instanceof Error ? error.message : "The API call failed.";
      const structured = error instanceof CliStructuredError ? error : null;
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
