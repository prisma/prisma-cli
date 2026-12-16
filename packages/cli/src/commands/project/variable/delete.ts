/** The `project variable delete` command. */
import {
  type Block,
  defineCommand,
  noDataLines,
  type Presentations,
  positional,
} from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import {
  deleteGroupVariable,
  getGroupVariable,
  variableErrorToStructured,
} from "../../../lib/variable/api";
import { targetFlags, validateKey } from "../../../lib/variable/assignment";
import { outputSchemaFor } from "../../../result-schemas";
import { type ProjectRef, projectRef } from "../../../types/project";
import { resolveActiveWorkspace } from "../../resources-shared/workspace";
import { resolvePinnedProject } from "../context";
import {
  groupFlag,
  projectFlag,
  requireGroup,
  requireGroupName,
} from "./shared";

/** What `project variable delete` prints under `--json`. */
export interface VariableDeleteJson {
  project: ProjectRef;
  /** The group the variable was deleted from. */
  variableGroup: { name: string };
  /** The variable deleted. */
  variable: { key: string };
}

function deletePresentations(result: VariableDeleteJson): Presentations {
  return {
    stdout: noDataLines("A delete has no data; its exit code is the result."),
    json: (): VariableDeleteJson => result,
    next: () => [],
    human: (): Block[] => [
      {
        kind: "summary",
        status: "info",
        text: "Deleting the variable from the group.",
      },
      {
        kind: "fields",
        rows: [
          { label: "project", value: result.project.id },
          { label: "group", value: result.variableGroup.name },
          { label: "key", value: result.variable.key },
        ],
      },
    ],
  };
}

export const projectVariableDeleteCommand = defineCommand({
  outputSchema: outputSchemaFor("project variable delete"),
  args: {
    positionals: {
      key: positional.string({
        brief: "Variable key to delete",
        placeholder: "key",
      }),
    },
    flags: {
      group: groupFlag,
      project: projectFlag,
    },
  },
  help: {
    summary: "Delete a variable from a group",
    description:
      "Removes the variable from the named group. The variable is gone from that group's deploys after the next deploy. The key is the consent token; pass it with --confirm to run non-interactively.",
    examples: [
      "project variable delete STRIPE_KEY --group production --confirm STRIPE_KEY",
      "project variable delete STRIPE_KEY --group preview --confirm STRIPE_KEY",
      "project variable delete STRIPE_KEY --group staging --confirm STRIPE_KEY",
    ],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const groupName = requireGroupName(args.flags.group, "delete");
    const target = { group: groupName, project: args.flags.project };
    const key = args.positionals.key;
    validateKey(key, "delete", target);

    const workspace = await resolveActiveWorkspace(ctx);
    const resolved = await resolvePinnedProject(
      ctx,
      workspace,
      args.flags.project,
      "project variable delete",
    );
    const projectId = resolved.project.id;

    // The key routes answer 404 for a missing group too; the group read
    // tells the two apart.
    const notFound = async (): Promise<CliStructuredError> => {
      await requireGroup(
        ctx,
        projectId,
        groupName,
        `Failed to delete ${key}`,
        args.flags.project,
      );
      return new CliStructuredError(
        "VARIABLE.NOT_FOUND",
        `Variable "${key}" not found in group "${groupName}"`,
        {
          why: "No variable with this key exists in the targeted group.",
          nextActions: [
            {
              kind: "user-choice",
              label: `Run \`prisma project variable list ${targetFlags(target)}\` to see the available variables.`,
            },
          ],
        },
      );
    };

    // Read the key first, so the prompt never asks about a key that does
    // not exist.
    const existing = await getGroupVariable(
      ctx.api,
      projectId,
      groupName,
      key,
      ctx.signal,
    );
    if (existing.isErr()) {
      throw variableErrorToStructured(
        `Failed to delete ${key}`,
        existing.error,
        args.flags.project,
      );
    }
    if (existing.value === null) {
      throw await notFound();
    }

    const granted = await ctx.prompt.consent(
      `Delete variable "${key}" from group "${groupName}"?`,
      { token: key },
    );
    // A token consent resolves to true or throws; never send the delete
    // on a falsy consent.
    if (!granted) {
      throw new CliStructuredError(
        "CLI.PROMPT_CANCELLED",
        "Variable deletion cancelled",
      );
    }

    const deleteResult = await deleteGroupVariable(
      ctx.api,
      projectId,
      groupName,
      key,
      ctx.signal,
    );
    if (deleteResult.isErr()) {
      throw variableErrorToStructured(
        `Failed to delete ${key}`,
        deleteResult.error,
        args.flags.project,
      );
    }
    if (!deleteResult.value) {
      throw await notFound();
    }

    const result: VariableDeleteJson = {
      project: projectRef(resolved.project),
      variableGroup: { name: groupName },
      variable: { key },
    };
    return ok(ctx.present({ data: result }, deletePresentations(result)));
  },
});
