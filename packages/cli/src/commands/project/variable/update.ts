/** The `project variable update` command. */
import {
  type Block,
  defineCommand,
  noDataLines,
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

function updatePresentations(
  result: VariableWriteJson,
  variable: VariableOutput,
): Presentations {
  return {
    stdout: noDataLines(
      "Replacing a value has no data; the variable keeps its key.",
    ),
    json: (): VariableWriteJson => result,
    next: () => [],
    human: (): Block[] => [
      {
        kind: "summary",
        status: "info",
        text: "Replacing the variable's value.",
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

function updateFilePresentations(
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
        text: "Replacing variable values from file.",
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

export const projectVariableUpdateCommand = defineCommand({
  outputSchema: outputSchemaFor("project variable update"),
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
    summary: "Replace an existing variable's value in a group",
    description:
      "Replaces one variable's value in the named group; the variable must already exist (use 'prisma project variable add' to create it). With --file, replaces every variable the dotenv file lists; every key in the file must already exist in the group. Deploy to apply the new value. If your app defines its services in code, for example in a module.ts, a service that the code doesn't pass the variable to can keep the old value after that deploy.",
    examples: [
      "project variable update STRIPE_KEY=sk_new_xxx --group production",
      "project variable update STRIPE_KEY=sk_new_xxx --group preview",
      "project variable update --file .env --group staging",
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
        "prisma project variable update accepts KEY=VALUE or --file, not both",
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

    const groupName = requireGroupName(args.flags.group, "update");
    const target = { group: groupName, project: args.flags.project };
    const assignments =
      args.flags.file === undefined
        ? [
            parseAssignment(
              args.positionals.assignment,
              "update",
              ctx.env,
              target,
            ),
          ]
        : await readDotenvFile(ctx.cwd, args.flags.file, "update", target);

    const workspace = await resolveActiveWorkspace(ctx);
    const resolved = await resolvePinnedProject(
      ctx,
      workspace,
      args.flags.project,
      "project variable update",
    );
    const projectId = resolved.project.id;
    const group = await requireGroup(
      ctx,
      projectId,
      groupName,
      `Failed to update variables in group "${groupName}"`,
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
    const missing = keys.filter((key) => !existing.has(key));
    if (missing.length > 0) {
      if (args.flags.file === undefined) {
        // The key read answers 404 for a group deleted since it was read, too.
        await requireGroup(
          ctx,
          projectId,
          group.id,
          `Failed to update ${missing[0]}`,
          args.flags.project,
        );
      }
      throw new CliStructuredError(
        "VARIABLE.NOT_FOUND",
        missing.length === 1
          ? `Variable "${missing[0]}" not found in group "${group.name}"`
          : `${missing.length} variables not found in group "${group.name}"`,
        {
          why: `Missing keys: ${missing.join(", ")}. Nothing was written.`,
          meta: { keys: missing },
          nextActions: [
            {
              kind: "user-choice",
              label:
                args.flags.file === undefined
                  ? `Use \`prisma project variable add ${missing[0]}=<value> ${targetFlags(target)}\` to create it.`
                  : `Move the missing keys into a separate file and import it with \`prisma project variable add --file <path> ${targetFlags(target)}\`.`,
            },
          ],
        },
      );
    }

    const replace = async ({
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
          `Failed to update ${key}`,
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
        "update",
        assignments,
        replace,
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
          updateFilePresentations(result, args.flags.file),
        ),
      );
    }

    const variable = await replace(assignments[0]);
    const result: VariableWriteJson = {
      project,
      variableGroup: { id: group.id, name: group.name },
      variables: [variable],
    };
    return ok(
      ctx.present({ data: result }, updatePresentations(result, variable)),
    );
  },
});
