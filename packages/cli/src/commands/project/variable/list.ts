/** The `project variable list` command. */
import {
  type Block,
  defineCommand,
  flag,
  type Presentations,
} from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import { listBranches } from "../../../controllers/branch";
import {
  type ApiErrorBody,
  apiErrorDetail,
} from "../../../lib/management-api-error";
import {
  type BranchVariable,
  groupType,
  listGroupVariables,
  listReceivedVariables,
  listVariableGroups,
  type ReceivedVariable,
  type VariableGroup,
  variableErrorToStructured,
} from "../../../lib/variable/api";
import { targetFlags } from "../../../lib/variable/assignment";
import type { BranchRole } from "../../../types/branch";
import { type ProjectRef, projectRef } from "../../../types/project";
import { resolveActiveWorkspace } from "../../resources-shared/workspace";
import { resolvePinnedProject } from "../context";
import { projectFlag, requireGroup, serviceFlag } from "./shared";

const MANAGED_NOTE = "Managed by Prisma";
const OVERRIDE_NOTE = "Override";

/** Whether the human output marks a key "Managed by Prisma": the API's
 *  `isManagedBySystem`, or a `COMPOSER_` key, which Composer sets. The
 *  JSON keeps the API's value. */
function isManaged(
  isManagedBySystem: boolean | undefined,
  key: string,
): boolean {
  return isManagedBySystem === true || key.startsWith("COMPOSER_");
}

interface BranchKey {
  key: string;
  source: string;
  note: string | null;
}

function toBranchKey(item: ReceivedVariable): BranchKey {
  const note = isManaged(item.isManagedBySystem, item.key)
    ? MANAGED_NOTE
    : null;
  if (item.source.type === "group") {
    return { key: item.key, source: `group:${item.source.group}`, note };
  }
  if (item.source.type === "override") {
    return { key: item.key, source: "override", note: OVERRIDE_NOTE };
  }
  return { key: item.key, source: `service:${item.source.serviceId}`, note };
}

interface GroupWithVariables {
  group: VariableGroup;
  variables: BranchVariable[];
}

interface BranchResolved {
  branchName: string;
  groupName: string;
  keys: BranchKey[];
}

/** One key in `list --json`: where its value comes from, and the group or
 *  service that holds it. */
interface ListedVariable {
  readonly key: string;
  readonly source: "group" | "override" | "service";
  readonly variableGroup?: { readonly id?: string; readonly name: string };
  readonly service?: { readonly id: string };
  readonly isManagedBySystem: boolean;
  readonly createdAt?: string;
  readonly updatedAt: string;
}

/** `list --json`: the keys, with what they are a list of. `--group`
 *  narrows it to one group, and `--branch` to what one branch, or with
 *  `--service` one service, receives. */
interface VariableListResult {
  readonly context: {
    readonly project: ProjectRef;
    readonly variableGroup?: { readonly id: string; readonly name: string };
    readonly branch?: {
      readonly id: string;
      readonly name: string;
      readonly role: BranchRole;
      readonly variableGroup?: { readonly id: string; readonly name: string };
    };
    readonly service?: { readonly id: string; readonly name: string };
  };
  readonly items: readonly ListedVariable[];
  readonly count: number;
}

function receivedOutput(item: ReceivedVariable): ListedVariable {
  return {
    key: item.key,
    source: item.source.type,
    ...(item.source.type === "group"
      ? { variableGroup: { name: item.source.group } }
      : {}),
    ...(item.source.type === "service"
      ? { service: { id: item.source.serviceId } }
      : {}),
    isManagedBySystem: item.isManagedBySystem,
    updatedAt: item.updatedAt,
  };
}

function branchPresentations(
  result: VariableListResult,
  branch: BranchResolved,
): Presentations {
  const rows = branch.keys.map((item) => [
    item.key,
    item.source,
    item.note ?? "",
  ]);
  return {
    json: () => result,
    next: () => [],
    stdout: () => rows.map((row) => row.slice(0, 2)),
    human: (): Block[] => [
      {
        kind: "summary",
        status: "info",
        text: `Variables for branch ${branch.branchName}.`,
      },
      {
        kind: "fields",
        rows: [
          { label: "project", value: result.context.project.id },
          { label: "branch", value: branch.branchName },
          { label: "project variable group", value: branch.groupName },
        ],
      },
      rows.length === 0
        ? { kind: "summary", status: "info", text: "No variables." }
        : {
            kind: "table",
            columns: ["key", "source", "note"],
            rows,
          },
    ],
  };
}

function groupsPresentations(
  result: VariableListResult,
  groups: GroupWithVariables[],
  singleGroup: boolean,
  projectFlagValue: string | undefined,
): Presentations {
  const humanBlocks: Block[] = [
    {
      kind: "summary",
      status: "info",
      text: "Listing variables by group.",
    },
    {
      kind: "fields",
      rows: [{ label: "project", value: result.context.project.id }],
    },
  ];

  if (groups.length === 0) {
    humanBlocks.push({
      kind: "summary",
      status: "info",
      text: "No variable groups found.",
    });
  }
  for (const { group, variables } of groups) {
    humanBlocks.push({
      kind: "summary",
      status: "info",
      text: `Group: ${group.name} (${groupType(group)})`,
    });
    humanBlocks.push(
      variables.length === 0
        ? {
            kind: "summary",
            status: "info",
            text: "  No variables in this group.",
          }
        : {
            kind: "table",
            columns: ["key", "note"],
            rows: variables.map((v) => [
              v.key,
              isManaged(v.isManagedBySystem, v.key) ? MANAGED_NOTE : "",
            ]),
          },
    );
  }

  const only = singleGroup ? groups[0] : undefined;
  return {
    json: () => result,
    next: () =>
      only !== undefined && only.variables.length === 0
        ? [
            {
              kind: "user-choice",
              label: `Add a variable with \`prisma project variable add KEY=<value> ${targetFlags({ group: only.group.name, project: projectFlagValue })}\`.`,
            },
          ]
        : [],
    stdout: () =>
      groups.flatMap(({ group, variables }) =>
        variables.map((v) => `${group.name}\t${v.key}`),
      ),
    human: () => humanBlocks,
  };
}

export const projectVariableListCommand = defineCommand({
  args: {
    flags: {
      group: flag.string({
        brief: "Show one group by name: production, preview, or a custom group",
        placeholder: "name",
      }),
      branch: flag.string({
        brief:
          "Show what one branch receives: its group and every key with its source",
        placeholder: "git-name",
      }),
      service: serviceFlag,
      project: projectFlag,
    },
  },
  help: {
    summary: "List branch variables by group, or what a branch receives",
    description:
      "Lists keys, never values. Without flags, shows every group with its keys, one section per group. --group shows one group only. --branch shows what one branch receives at its next deploy: the group it gets and where each key comes from. A key marked 'Override' was set for that one branch with 'prisma project env --branch'. A key marked 'Managed by Prisma' is set by Prisma. Add --service to include that service's service variables: values stored on that one service, which win over branch variables for it.",
    examples: [
      "project variable list",
      "project variable list --group production",
      "project variable list --group staging",
      "project variable list --branch feature/foo",
      "project variable list --branch feature/foo --service api",
    ],
  },
  needs: { credentials: true },
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the handler covers three distinct list modes (group listing, branch-resolved, and single-group) each requiring validation and a separate API call sequence; splitting them would leave three functions that cannot be tested individually.
  handler: async (args, ctx) => {
    if (args.flags.branch !== undefined && args.flags.group !== undefined) {
      throw new CliStructuredError(
        "VARIABLE.CONFLICTING_FLAGS",
        "prisma project variable list accepts --branch or --group, not both",
        {
          why: "--branch shows what one branch receives; --group shows one group's variables.",
          nextActions: [
            {
              kind: "user-choice",
              label:
                "Use --branch to see what a branch receives, or --group to see a group's variables.",
            },
          ],
        },
      );
    }

    if (args.flags.service !== undefined && args.flags.branch === undefined) {
      throw new CliStructuredError(
        "VARIABLE.USAGE_ERROR",
        "--service requires --branch",
        {
          why: "--service adds the named service's variables to the branch resolved view.",
          nextActions: [
            {
              kind: "user-choice",
              label:
                "Pass --branch <git-name> alongside --service to see the resolved view for that branch and service.",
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
      "project variable list",
    );
    const projectId = resolved.project.id;
    const project = projectRef(resolved.project);

    if (args.flags.branch !== undefined) {
      const branchName = args.flags.branch;
      const branches = await listBranches(ctx.api, projectId, ctx.signal);
      const branch = branches.find((b) => b.gitName === branchName);
      if (!branch) {
        throw new CliStructuredError(
          "VARIABLE.BRANCH_NOT_FOUND",
          `Branch "${branchName}" not found in this project`,
          {
            why: "No branch with this git name exists. A branch exists once it has been deployed.",
            nextActions: [
              {
                kind: "run-command",
                label: "prisma branch list",
                command: "prisma branch list",
              },
            ],
          },
        );
      }

      let serviceId = args.flags.service;
      let service: { id: string; name: string } | undefined;
      if (serviceId !== undefined) {
        const serviceName = serviceId;
        const allServices: { id: string; name: string }[] = [];
        let cursor: string | undefined;

        while (true) {
          const query: Record<string, string | undefined> = {
            projectId,
            branchId: branch.id,
          };
          if (cursor !== undefined) {
            query.cursor = cursor;
          }
          // biome-ignore lint/performance/noAwaitInLoops: service pagination must run sequentially.
          const svcRaw = await ctx.api.GET("/v1/services", {
            params: { query },
            signal: ctx.signal,
          });
          const svcData = svcRaw.data;
          const svcErr = svcRaw.error;
          const svcResponse = svcRaw.response;
          if (svcErr || !svcData) {
            const detail = apiErrorDetail(svcErr as ApiErrorBody);
            throw new CliStructuredError(
              "VARIABLE.API_ERROR",
              `Failed to list services on branch "${branchName}"`,
              {
                why:
                  detail.message ??
                  `The Management API returned status ${svcResponse?.status ?? "unknown"}.`,
                ...(svcResponse?.status !== undefined
                  ? { meta: { status: svcResponse.status } }
                  : {}),
                nextActions: [
                  {
                    kind: "run-command",
                    label: "prisma service list",
                    command: "prisma service list",
                  },
                ],
              },
            );
          }
          allServices.push(...svcData.data);
          if (!svcData.pagination.hasMore || !svcData.pagination.nextCursor) {
            break;
          }
          cursor = svcData.pagination.nextCursor;
        }

        const byId = allServices.find((s) => s.id === serviceName);
        const byName = allServices.filter((s) => s.name === serviceName);

        if (byId !== undefined) {
          serviceId = byId.id;
          service = byId;
        } else if (byName.length > 1) {
          throw new CliStructuredError(
            "VARIABLE.USAGE_ERROR",
            `"${serviceName}" matches ${byName.length} services on branch "${branchName}"`,
            {
              why: "Service names are not guaranteed to be unique. Use the service id to target one precisely.",
              nextActions: [
                {
                  kind: "run-command",
                  label: "prisma service list",
                  command: "prisma service list",
                },
              ],
            },
          );
        } else if (byName.length === 1) {
          // biome-ignore lint/style/noNonNullAssertion: byName.length === 1 guarantees the element exists.
          service = byName[0]!;
          serviceId = service.id;
        } else {
          throw new CliStructuredError(
            "VARIABLE.SERVICE_NOT_FOUND",
            `Service "${serviceName}" not found on branch "${branchName}"`,
            {
              why: "No service with this name or id exists on the branch.",
              nextActions: [
                {
                  kind: "run-command",
                  label: "prisma service list",
                  command: "prisma service list",
                },
              ],
            },
          );
        }
      }

      const receivedResult = await listReceivedVariables(
        ctx.api,
        serviceId === undefined ? { branchId: branch.id } : { serviceId },
        ctx.signal,
      );
      if (receivedResult.isErr()) {
        throw variableErrorToStructured(
          `Failed to list the variables branch "${branchName}" receives`,
          receivedResult.error,
        );
      }
      const branchResolved: BranchResolved = {
        branchName,
        groupName: branch.variableGroup?.name ?? branch.role,
        keys: receivedResult.value.map(toBranchKey),
      };
      const items = receivedResult.value.map(receivedOutput);
      const result: VariableListResult = {
        context: {
          project,
          branch: {
            id: branch.id,
            name: branch.gitName,
            role: branch.role,
            ...(branch.variableGroup
              ? {
                  variableGroup: {
                    id: branch.variableGroup.id,
                    name: branch.variableGroup.name,
                  },
                }
              : {}),
          },
          ...(service === undefined
            ? {}
            : { service: { id: service.id, name: service.name } }),
        },
        items,
        count: items.length,
      };
      return ok(
        ctx.present(
          { data: result },
          branchPresentations(result, branchResolved),
        ),
      );
    }

    const groupName = args.flags.group;
    let targetGroups: VariableGroup[];
    if (groupName === undefined) {
      const allGroupsResult = await listVariableGroups(
        ctx.api,
        projectId,
        ctx.signal,
      );
      if (allGroupsResult.isErr()) {
        throw variableErrorToStructured(
          "Failed to list variable groups",
          allGroupsResult.error,
        );
      }
      targetGroups = allGroupsResult.value;
    } else {
      targetGroups = [
        await requireGroup(
          ctx,
          projectId,
          groupName,
          `Failed to list variables for group "${groupName}"`,
        ),
      ];
    }

    const groups: GroupWithVariables[] = [];
    for (const group of targetGroups) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential group fetches are acceptable for a list command.
      const rowsResult = await listGroupVariables(
        ctx.api,
        projectId,
        group.name,
        ctx.signal,
      );
      if (rowsResult.isErr()) {
        throw variableErrorToStructured(
          `Failed to list variables for group "${group.name}"`,
          rowsResult.error,
        );
      }
      groups.push({
        group,
        variables: [...rowsResult.value].sort((a, b) =>
          a.key.localeCompare(b.key),
        ),
      });
    }

    const items = groups.flatMap(({ group, variables }) =>
      variables.map(
        (variable): ListedVariable => ({
          key: variable.key,
          source: "group",
          variableGroup: { id: group.id, name: group.name },
          isManagedBySystem: variable.isManagedBySystem,
          createdAt: variable.createdAt,
          updatedAt: variable.updatedAt,
        }),
      ),
    );
    const only = groupName === undefined ? undefined : targetGroups[0];
    const result: VariableListResult = {
      context: {
        project,
        ...(only === undefined
          ? {}
          : { variableGroup: { id: only.id, name: only.name } }),
      },
      items,
      count: items.length,
    };
    return ok(
      ctx.present(
        { data: result },
        groupsPresentations(
          result,
          groups,
          groupName !== undefined,
          args.flags.project,
        ),
      ),
    );
  },
});
