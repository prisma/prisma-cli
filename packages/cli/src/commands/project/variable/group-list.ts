/** The `project variable group list` command. */
import {
  type Block,
  defineCommand,
  type Presentations,
} from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import {
  formatGroupRule,
  groupType,
  listVariableGroups,
  type VariableGroup,
  variableErrorToStructured,
} from "../../../lib/variable/api";
import { type ProjectRef, projectRef } from "../../../types/project";
import { resolveActiveWorkspace } from "../../resources-shared/workspace";
import { resolvePinnedProject } from "../context";
import {
  projectFlag,
  type VariableGroupOutput,
  variableGroupOutput,
} from "./shared";

interface GroupListResult {
  readonly context: { readonly project: ProjectRef };
  readonly items: readonly VariableGroupOutput[];
  readonly count: number;
}

function listPresentations(
  result: GroupListResult,
  groups: readonly VariableGroup[],
): Presentations {
  const tableRows = groups.map((g) => [
    g.name,
    groupType(g),
    formatGroupRule(g),
    String(g.matchedBranchIds.length),
  ]);

  return {
    json: () => result,
    next: () => [],
    stdout: () => tableRows,
    human: (): Block[] => [
      {
        kind: "summary",
        status: "info",
        text: "Listing variable groups.",
      },
      {
        kind: "fields",
        rows: [{ label: "project", value: result.context.project.id }],
      },
      tableRows.length === 0
        ? { kind: "summary", status: "info", text: "No variable groups found." }
        : {
            kind: "table",
            columns: ["name", "type", "rule", "branches"],
            rows: tableRows,
          },
    ],
  };
}

export const projectVariableGroupListCommand = defineCommand({
  args: {
    flags: {
      project: projectFlag,
    },
  },
  help: {
    summary: "List all variable groups for a project",
    description:
      "Shows the production and preview groups, then any custom groups ordered by name. Each row shows the group's name, whether it is built-in or custom, its rule, and how many branches receive it now.",
    examples: [
      "project variable group list",
      "project variable group list --project my-app",
    ],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const workspace = await resolveActiveWorkspace(ctx);
    const resolved = await resolvePinnedProject(
      ctx,
      workspace,
      args.flags.project,
      "project variable group list",
    );
    const projectId = resolved.project.id;

    const groupsResult = await listVariableGroups(
      ctx.api,
      projectId,
      ctx.signal,
    );
    if (groupsResult.isErr()) {
      throw variableErrorToStructured(
        "Failed to list variable groups",
        groupsResult.error,
        args.flags.project,
      );
    }
    const groups = groupsResult.value;

    const data: GroupListResult = {
      context: { project: projectRef(resolved.project) },
      items: groups.map(variableGroupOutput),
      count: groups.length,
    };

    return ok(ctx.present({ data }, listPresentations(data, groups)));
  },
});
