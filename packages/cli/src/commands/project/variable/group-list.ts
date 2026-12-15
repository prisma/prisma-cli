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
  type VariableGroupRule,
  variableErrorToStructured,
} from "../../../lib/variable/api";
import { resolveActiveWorkspace } from "../../resources-shared/workspace";
import { resolvePinnedProject } from "../context";
import { projectFlag } from "./shared";

interface GroupListRow {
  id: string;
  name: string;
  builtIn: boolean;
  rule: VariableGroupRule | null;
  displayRule: string;
  matchedBranchIds: string[];
}

function listPresentations(result: {
  projectId: string;
  groups: GroupListRow[];
}): Presentations {
  const tableRows = result.groups.map((g) => [
    g.name,
    groupType(g),
    g.displayRule,
    String(g.matchedBranchIds.length),
  ]);

  return {
    json: () => ({
      projectId: result.projectId,
      groups: result.groups.map((g) => ({
        id: g.id,
        name: g.name,
        builtIn: g.builtIn,
        rule: g.rule,
        matchedBranchIds: g.matchedBranchIds,
      })),
    }),
    next: () => [],
    stdout: () => tableRows.map((row) => row.join("\t")),
    human: (): Block[] => [
      {
        kind: "summary",
        status: "info",
        text: "Listing variable groups.",
      },
      {
        kind: "fields",
        rows: [{ label: "project", value: result.projectId }],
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
      );
    }
    const groups = groupsResult.value;

    const data = {
      projectId,
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        builtIn: g.builtIn,
        rule: g.rule,
        displayRule: formatGroupRule(g),
        matchedBranchIds: g.matchedBranchIds,
      })),
    };

    return ok(ctx.present({ data }, listPresentations(data)));
  },
});
