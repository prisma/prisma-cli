/** The `project variable group create` command. */
import {
  type Block,
  defineCommand,
  flag,
  type Presentations,
  positional,
} from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import {
  createVariableGroup,
  formatGroupRule,
  groupType,
  type VariableGroup,
  type VariableGroupRule,
  variableErrorToStructured,
} from "../../../lib/variable/api";
import { outputSchemaFor } from "../../../result-schemas";
import { projectRef } from "../../../types/project";
import { resolveActiveWorkspace } from "../../resources-shared/workspace";
import { resolvePinnedProject } from "../context";
import {
  projectFlag,
  requireValidGroupName,
  requireValidRuleValue,
  type VariableGroupJson,
  variableGroupOutput,
} from "./shared";

function createPresentations(
  result: VariableGroupJson,
  group: VariableGroup,
): Presentations {
  return {
    stdout: () => [[group.id]],
    json: (): VariableGroupJson => result,
    next: () => [],
    human: (): Block[] => [
      {
        kind: "summary",
        status: "info",
        text: "Variable group created.",
      },
      {
        kind: "fields",
        rows: [
          { label: "project", value: result.project.name },
          { label: "name", value: group.name },
          { label: "type", value: groupType(group) },
          { label: "rule", value: formatGroupRule(group) },
          { label: "id", value: group.id },
        ],
      },
    ],
  };
}

export const projectVariableGroupCreateCommand = defineCommand({
  maturity: "preview",
  outputSchema: outputSchemaFor("project variable group create"),
  args: {
    positionals: {
      name: positional.string({
        brief:
          "Group name: lowercase letters and digits, with - between them, at most 64 characters",
        placeholder: "name",
      }),
    },
    flags: {
      equals: flag.string({
        brief:
          "Match branches whose git name equals this value exactly. Cannot be used with --starts-with",
        placeholder: "branch-name",
      }),
      startsWith: flag.string({
        brief:
          "Match branches whose git name starts with this prefix. Cannot be used with --equals",
        placeholder: "prefix",
      }),
      project: projectFlag,
    },
  },
  help: {
    summary: "Create a custom variable group with a branch-matching rule",
    description:
      "Creates a custom group for the project. Pass exactly one of --equals or --starts-with: a preview branch whose git name equals the value, or starts with the prefix, receives this group's variables instead of the preview group's. Custom groups never apply to the production branch, which always receives the production group. When several groups match a branch, an --equals rule wins over a --starts-with rule, and of two prefixes the longest wins. A rule's value uses letters, digits, and . _ - / only.",
    examples: [
      "project variable group create staging --equals staging",
      "project variable group create features --starts-with feat/",
    ],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    if (
      args.flags.equals !== undefined &&
      args.flags.startsWith !== undefined
    ) {
      throw new CliStructuredError(
        "VARIABLE.CONFLICTING_FLAGS",
        "project variable group create accepts --equals or --starts-with, not both",
        {
          why: "A group has exactly one rule.",
          nextActions: [
            {
              kind: "user-choice",
              label: "Pass --equals <value> or --starts-with <prefix>.",
            },
          ],
        },
      );
    }

    if (
      args.flags.equals === undefined &&
      args.flags.startsWith === undefined
    ) {
      throw new CliStructuredError(
        "VARIABLE.GROUP_RULE_MISSING",
        "project variable group create requires --equals or --starts-with",
        {
          why: "Every custom group needs a rule so the platform knows which branches to route to it.",
          nextActions: [
            {
              kind: "user-choice",
              label: "Pass --equals <branch-name> or --starts-with <prefix>.",
            },
          ],
        },
      );
    }

    const name = args.positionals.name;
    requireValidGroupName(name);

    const rule: VariableGroupRule =
      args.flags.equals !== undefined
        ? { type: "equals", value: args.flags.equals }
        : { type: "startsWith", value: args.flags.startsWith ?? "" };
    requireValidRuleValue(rule.value);

    const workspace = await resolveActiveWorkspace(ctx);
    const resolved = await resolvePinnedProject(
      ctx,
      workspace,
      args.flags.project,
      "project variable group create",
    );
    const projectId = resolved.project.id;

    const groupResult = await createVariableGroup(
      ctx.api,
      { projectId, name, rule },
      ctx.signal,
    );
    if (groupResult.isErr()) {
      throw variableErrorToStructured(
        "Failed to create variable group",
        groupResult.error,
        args.flags.project,
      );
    }
    const group = groupResult.value;

    const data: VariableGroupJson = {
      project: projectRef(resolved.project),
      variableGroup: variableGroupOutput(group),
    };

    return ok(ctx.present({ data }, createPresentations(data, group)));
  },
});
