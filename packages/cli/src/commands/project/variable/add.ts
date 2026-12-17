/** The `project variable add` command. */
import {
  type Block,
  defineCommand,
  type Presentations,
  positional,
} from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import {
  setGroupVariable,
  variableErrorToStructured,
} from "../../../lib/variable/api";
import {
  parseAssignment,
  readDotenvFile,
  targetFlags,
} from "../../../lib/variable/assignment";
import { outputSchemaFor } from "../../../result-schemas";
import { projectRef } from "../../../types/project";
import { resolveActiveWorkspace } from "../../resources-shared/workspace";
import { resolvePinnedProject } from "../context";
import {
  fileFlag,
  findExistingKeys,
  groupFlag,
  projectFlag,
  requireGroup,
  requireGroupName,
  type VariableOutput,
  type VariableWriteJson,
  variableFieldRows,
  variableOutput,
  writeFileAssignments,
} from "./shared";

function addPresentations(
  result: VariableWriteJson,
  variable: VariableOutput,
): Presentations {
  return {
    stdout: () => [[variable.key]],
    json: (): VariableWriteJson => result,
    next: () => [],
    human: (): Block[] => [
      {
        kind: "summary",
        status: "info",
        text: "Setting a new variable.",
      },
      {
        kind: "fields",
        rows: variableFieldRows(
          result.project.name,
          result.variableGroup.name,
          variable.key,
          variable.updatedAt,
        ),
      },
    ],
  };
}

function addFilePresentations(
  result: VariableWriteJson,
  filePath: string,
): Presentations {
  return {
    stdout: () => result.variables.map((v) => [v.key]),
    json: (): VariableWriteJson => result,
    next: () => [],
    human: (): Block[] => [
      {
        kind: "summary",
        status: "info",
        text: "Setting new variables from file.",
      },
      {
        kind: "fields",
        rows: [
          { label: "project", value: result.project.name },
          { label: "group", value: result.variableGroup.name },
          { label: "file", value: filePath },
        ],
      },
      {
        kind: "table",
        columns: ["key"],
        rows: result.variables.map((v) => [v.key]),
      },
    ],
  };
}

export const projectVariableAddCommand = defineCommand({
  maturity: "preview",
  outputSchema: outputSchemaFor("project variable add"),
  args: {
    positionals: {
      assignment: positional.optionalString({
        brief:
          "Variable assignment as KEY=VALUE, or KEY to read the value from the current environment",
        placeholder: "assignment",
      }),
    },
    flags: {
      group: groupFlag,
      file: fileFlag,
      project: projectFlag,
    },
  },
  help: {
    summary: "Add a variable to a group",
    description:
      "Creates a branch variable in the group that --group names: production, preview, or a custom group. The value comes from KEY=VALUE, from the current shell environment when only KEY is given, or from a dotenv file with --file. The key must not exist in the group yet; use 'prisma project variable update' to change a value.",
    examples: [
      "project variable add STRIPE_KEY=sk_test_xxx --group production",
      "project variable add STRIPE_KEY=sk_test_xxx --group staging",
      "project variable add --file .env --group preview",
      "IFS= read -rs API_URL && export API_URL && {bin} project variable add API_URL --group production",
    ],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    if (
      args.positionals.assignment !== undefined &&
      args.flags.file !== undefined
    ) {
      throw new CliStructuredError(
        "VARIABLE.CONFLICTING_FLAGS",
        "prisma project variable add accepts KEY=VALUE or --file, not both",
        {
          why: "Pass a single assignment as KEY=VALUE, or a dotenv file with --file.",
          nextActions: [
            {
              kind: "user-choice",
              label:
                "Remove either the positional argument or the --file flag.",
            },
          ],
        },
      );
    }

    const groupName = requireGroupName(args.flags.group, "add");
    const target = { group: groupName, project: args.flags.project };
    const assignments =
      args.flags.file === undefined
        ? [parseAssignment(args.positionals.assignment, "add", ctx.env, target)]
        : await readDotenvFile(ctx.cwd, args.flags.file, "add", target);

    const workspace = await resolveActiveWorkspace(ctx);
    const resolved = await resolvePinnedProject(
      ctx,
      workspace,
      args.flags.project,
      "project variable add",
    );
    const projectId = resolved.project.id;
    const group = await requireGroup(
      ctx,
      projectId,
      groupName,
      `Failed to add variables to group "${groupName}"`,
      args.flags.project,
    );

    const keys = assignments.map((a) => a.key);
    const existing = await findExistingKeys(
      ctx,
      projectId,
      group,
      keys,
      args.flags.file,
      args.flags.project,
    );
    const conflicts = keys.filter((key) => existing.has(key));
    if (conflicts.length > 0) {
      throw new CliStructuredError(
        "VARIABLE.ALREADY_EXISTS",
        conflicts.length === 1
          ? `Variable "${conflicts[0]}" already exists in group "${group.name}"`
          : `${conflicts.length} variables already exist in group "${group.name}"`,
        {
          why: `Existing keys: ${conflicts.join(", ")}. Nothing was written.`,
          meta: { keys: conflicts },
          nextActions: [
            {
              kind: "user-choice",
              label:
                args.flags.file === undefined
                  ? `Change the value with \`prisma project variable update ${conflicts[0]}=<value> ${targetFlags(target)}\`.`
                  : `Move the existing keys into a separate file and import it with \`prisma project variable update --file <path> ${targetFlags(target)}\`.`,
            },
          ],
        },
      );
    }

    const create = async ({
      key,
      value,
    }: {
      key: string;
      value: string;
    }): Promise<VariableOutput> => {
      const result = await setGroupVariable(
        ctx.api,
        projectId,
        group.id,
        key,
        value,
        ctx.signal,
      );
      if (result.isErr()) {
        throw variableErrorToStructured(
          `Failed to add ${key}`,
          result.error,
          args.flags.project,
        );
      }
      return variableOutput(result.value);
    };

    const project = projectRef(resolved.project);
    if (args.flags.file !== undefined) {
      const variables = await writeFileAssignments(
        args.flags.file,
        "add",
        assignments,
        create,
        ctx,
      );
      const result: VariableWriteJson = {
        project,
        variableGroup: { id: group.id, name: group.name },
        variables,
        file: { path: args.flags.file, count: variables.length },
      };
      return ok(
        ctx.present(
          { data: result },
          addFilePresentations(result, args.flags.file),
        ),
      );
    }

    const variable = await create(assignments[0]);
    const result: VariableWriteJson = {
      project,
      variableGroup: { id: group.id, name: group.name },
      variables: [variable],
    };
    return ok(
      ctx.present({ data: result }, addPresentations(result, variable)),
    );
  },
});
