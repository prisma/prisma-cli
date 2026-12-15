/** The `project variable group update` command. */
import {
  type Block,
  defineCommand,
  flag,
  type Presentations,
  positional,
} from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import {
  formatGroupRule,
  groupType,
  updateVariableGroup,
  type VariableGroupRule,
  variableErrorToStructured,
} from "../../../lib/variable/api";
import { resolveActiveWorkspace } from "../../resources-shared/workspace";
import { resolvePinnedProject } from "../context";
import {
  BUILT_IN_GROUP_NAMES,
  projectFlag,
  requireValidGroupName,
  requireValidRuleValue,
} from "./shared";

function updatePresentations(result: {
  projectId: string;
  group: {
    id: string;
    name: string;
    builtIn: boolean;
    rule: VariableGroupRule | null;
    displayRule: string;
  };
}): Presentations {
  return {
    stdout: () => [[result.group.id]],
    json: () => ({
      projectId: result.projectId,
      group: {
        id: result.group.id,
        name: result.group.name,
        builtIn: result.group.builtIn,
        rule: result.group.rule,
      },
    }),
    next: () => [],
    human: (): Block[] => [
      {
        kind: "summary",
        status: "info",
        text: "Variable group updated.",
      },
      {
        kind: "fields",
        rows: [
          { label: "project", value: result.projectId },
          { label: "name", value: result.group.name },
          { label: "type", value: groupType(result.group) },
          { label: "rule", value: result.group.displayRule },
          { label: "id", value: result.group.id },
        ],
      },
    ],
  };
}

export const projectVariableGroupUpdateCommand = defineCommand({
  args: {
    positionals: {
      currentName: positional.string({
        brief: "Current group name",
        placeholder: "current-name",
      }),
    },
    flags: {
      name: flag.string({
        brief: "New name for the group",
        placeholder: "new-name",
      }),
      equals: flag.string({
        brief: "New equals rule; cannot be combined with --starts-with",
        placeholder: "branch-name",
      }),
      startsWith: flag.string({
        brief: "New startsWith rule; cannot be combined with --equals",
        placeholder: "prefix",
      }),
      project: projectFlag,
    },
  },
  help: {
    summary: "Rename a group or change its rule",
    description:
      "Updates a variable group: rename it with --name, replace its rule with --equals or --starts-with, or do both at once. The built-in groups, production and preview, cannot be changed.",
    examples: [
      "project variable group update staging --name staging-eu",
      "project variable group update staging --equals staging-branch",
      "project variable group update features --starts-with feature/",
      "project variable group update staging --name staging-new --equals staging-new",
    ],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    if (
      args.flags.equals !== undefined &&
      args.flags.startsWith !== undefined
    ) {
      throw new CliStructuredError(
        "VARIABLE.GROUP_RULE_CONFLICT",
        "project variable group update accepts --equals or --starts-with, not both",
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

    if (args.flags.name !== undefined) {
      requireValidGroupName(args.flags.name);
    }
    const ruleValue = args.flags.equals ?? args.flags.startsWith;
    if (ruleValue !== undefined) {
      requireValidRuleValue(ruleValue);
    }

    if (
      args.flags.name === undefined &&
      args.flags.equals === undefined &&
      args.flags.startsWith === undefined
    ) {
      throw new CliStructuredError(
        "VARIABLE.GROUP_NOTHING_TO_UPDATE",
        "project variable group update requires at least one of --name, --equals, or --starts-with",
        {
          why: "Nothing to update.",
          nextActions: [
            {
              kind: "user-choice",
              label:
                "Pass --name <new-name> to rename, or --equals/--starts-with to change the rule.",
            },
          ],
        },
      );
    }

    const currentName = args.positionals.currentName;
    if (BUILT_IN_GROUP_NAMES.has(currentName)) {
      throw new CliStructuredError(
        "VARIABLE.BUILTIN_GROUP_UPDATE",
        `Built-in group "${currentName}" cannot be changed`,
        {
          why: "Every project has the production and preview groups. They are part of the platform, so they cannot be renamed, given a rule, or deleted.",
          nextActions: [
            {
              kind: "user-choice",
              label:
                "Create a custom group with `prisma project variable group create`, or run `prisma project variable group list` to see the custom groups.",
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
      "project variable group update",
    );
    const projectId = resolved.project.id;

    const patch: { name?: string; rule?: VariableGroupRule } = {};

    if (args.flags.name !== undefined) {
      patch.name = args.flags.name;
    }

    if (args.flags.equals !== undefined) {
      patch.rule = { type: "equals", value: args.flags.equals };
    } else if (args.flags.startsWith !== undefined) {
      patch.rule = { type: "startsWith", value: args.flags.startsWith };
    }

    const updateResult = await updateVariableGroup(
      ctx.api,
      projectId,
      currentName,
      patch,
      ctx.signal,
    );
    if (updateResult.isErr()) {
      throw variableErrorToStructured(
        "Failed to update variable group",
        updateResult.error,
      );
    }
    const updated = updateResult.value;

    const data = {
      projectId,
      group: {
        id: updated.id,
        name: updated.name,
        builtIn: updated.builtIn,
        rule: updated.rule,
        displayRule: formatGroupRule(updated),
      },
    };

    return ok(ctx.present({ data }, updatePresentations(data)));
  },
});
