/** The `project variable group delete` command. */
import {
  type Block,
  defineCommand,
  noDataLines,
  type Presentations,
  positional,
} from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import { projectArgument } from "../../../command-arguments";
import {
  deleteVariableGroup,
  variableErrorToStructured,
} from "../../../lib/variable/api";
import { outputSchemaFor } from "../../../result-schemas";
import { type ProjectRef, projectRef } from "../../../types/project";
import { resolveActiveWorkspace } from "../../resources-shared/workspace";
import { resolvePinnedProject } from "../context";
import { BUILT_IN_GROUP_NAMES, projectFlag, requireGroup } from "./shared";

/** What `project variable group delete` prints under `--json`. */
export interface VariableGroupDeleteJson {
  project: ProjectRef;
  /** The group deleted, with every variable it held. */
  variableGroup: { id: string; name: string };
}

function deletePresentations(result: VariableGroupDeleteJson): Presentations {
  return {
    stdout: noDataLines("A delete has no data; its exit code is the result."),
    json: (): VariableGroupDeleteJson => result,
    next: () => [],
    human: (): Block[] => [
      {
        kind: "summary",
        status: "info",
        text: `Variable group "${result.variableGroup.name}" and all its branch variables deleted.`,
      },
      {
        kind: "fields",
        rows: [
          { label: "project", value: result.project.name },
          { label: "name", value: result.variableGroup.name },
        ],
      },
    ],
  };
}

export const projectVariableGroupDeleteCommand = defineCommand({
  maturity: "preview",
  outputSchema: outputSchemaFor("project variable group delete"),
  args: {
    positionals: {
      name: positional.string({
        brief: "Group name to delete",
        placeholder: "name",
      }),
    },
    flags: {
      project: projectFlag,
    },
  },
  help: {
    summary: "Delete a custom variable group and all its branch variables",
    description:
      "Permanently deletes the custom group and every variable in it. This cannot be undone. The confirmation token is the group name; pass it with --confirm to run non-interactively. Built-in groups (production, preview) cannot be deleted.",
    examples: [
      "project variable group delete staging",
      "project variable group delete staging --confirm staging",
    ],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const groupName = args.positionals.name;

    if (BUILT_IN_GROUP_NAMES.has(groupName)) {
      throw new CliStructuredError(
        "VARIABLE.BUILTIN_GROUP_DELETE",
        `Built-in group "${groupName}" cannot be deleted`,
        {
          why: "Every project has the production and preview groups. They are part of the platform, so they cannot be renamed, given a rule, or deleted.",
          nextActions: [
            {
              kind: "user-choice",
              label: `Create a custom group with \`prisma project variable group create\`, or run \`prisma project variable group list${projectArgument(args.flags.project)}\` to see the custom groups.`,
            },
          ],
        },
      );
    }

    const workspace = await resolveActiveWorkspace(ctx);
    const resolved = await resolvePinnedProject(
      ctx,
      workspace,
      args.flags.project,
      "project variable group delete",
    );
    const projectId = resolved.project.id;

    // Read the group first, so the prompt never asks about a group that
    // does not exist, and names the group when it was given by its id.
    const group = await requireGroup(
      ctx,
      projectId,
      groupName,
      "Failed to delete variable group",
      args.flags.project,
    );

    const granted = await ctx.prompt.consent(
      `Delete variable group "${group.name}" and all its branch variables?`,
      { token: group.name },
    );
    // A token consent resolves to true or throws, so this guard only fires if
    // that contract ever loosens — never proceed with a destructive call on a
    // falsy consent.
    if (!granted) {
      throw new CliStructuredError(
        "CLI.PROMPT_CANCELLED",
        "Group deletion cancelled",
      );
    }

    // By id, so a rename after the consent cannot point the name at
    // another group.
    const deleteResult = await deleteVariableGroup(
      ctx.api,
      projectId,
      group.id,
      ctx.signal,
    );
    if (deleteResult.isErr()) {
      throw variableErrorToStructured(
        "Failed to delete variable group",
        deleteResult.error,
        args.flags.project,
      );
    }

    const result: VariableGroupDeleteJson = {
      project: projectRef(resolved.project),
      variableGroup: { id: group.id, name: group.name },
    };
    return ok(ctx.present({ data: result }, deletePresentations(result)));
  },
});
