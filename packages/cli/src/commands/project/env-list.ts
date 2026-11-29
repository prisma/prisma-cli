/** The `project env list` command. */
import {
  type Block,
  defineCommand,
  flag,
  type Presentations,
} from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../../cli-name";
import {
  formatScopeFlag,
  listOverviewVariables,
  listVariables,
  resolveListScopeToApi,
} from "../../controllers/app-env";
import {
  apiCallError,
  type RawEnvironmentVariable,
  toMetadata,
} from "../../controllers/app-env-api";
import { resolveEnvScope } from "../../lib/app/env-config";
import {
  getResolvedVariables,
  isBuiltInGroup,
  listEnvVarsInGroup,
  listVariableGroups,
  VariableApiError,
  variableErrorToStructured,
} from "../../lib/variable/api";
import { listTargetLabel, serializeEnvList } from "../../presenters/app-env";
import type { EnvListResult, EnvVariableMetadata } from "../../types/app-env";
import { resolveActiveWorkspace } from "../resources-shared/workspace";
import { resolvePinnedProject } from "./context";
import {
  projectFlag,
  roleFlag,
  variableRows,
  variableStdoutRows,
} from "./env-shared";

const TITLE = "Listing environment variables for the selected scope.";

function listPresentations(
  result: EnvListResult,
  addScopeFlag: string,
): Presentations {
  const rows = variableRows(result.variables);
  const stdoutRows = variableStdoutRows(result.variables);
  return {
    human: (): Block[] => [
      { kind: "summary", status: "info", text: TITLE },
      {
        kind: "fields",
        rows: [{ label: "target", value: listTargetLabel(result) }],
      },
      ...(rows.length === 0
        ? [
            {
              kind: "summary" as const,
              status: "info" as const,
              text: "No environment variables defined in this scope.",
            },
          ]
        : [
            {
              kind: "table" as const,
              columns: ["variable", "id", "status"],
              rows,
            },
          ]),
    ],
    stdout: () => stdoutRows.map((row) => row.join("\t")),
    json: () => serializeEnvList(result),
    next: () =>
      result.variables.length === 0
        ? [
            {
              kind: "run-command",
              label: `${CLI_NAME} project env add KEY=value ${addScopeFlag}`,
              command: `${CLI_NAME} project env add KEY=value ${addScopeFlag}`,
            },
          ]
        : [],
  };
}

export const projectEnvListCommand = defineCommand({
  args: {
    flags: {
      role: roleFlag,
      branch: flag.string({
        brief:
          "Show what one preview branch resolves: the preview scope plus its overrides",
        placeholder: "git-name",
      }),
      project: projectFlag,
    },
  },
  help: {
    summary: "List environment variables in a scope",
    description:
      "Values are write-only through the CLI: listing shows names, ids, and status, never values. Without a scope flag it shows an overview of every scope; --role narrows to the production or preview scope, and --branch shows what one preview branch resolves.",
    examples: [
      "project env list",
      "project env list --role production",
      "project env list --role preview",
      "project env list --branch feature/foo",
    ],
  },
  needs: { credentials: true },
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the handler covers three list modes (overview, role, branch) with the branch mode further branching on the group class and the 404 fallback; splitting them would leave three functions that cannot share the common resolution steps.
  handler: async (args, ctx) => {
    const explicit = resolveEnvScope(
      { roleName: args.flags.role, branchName: args.flags.branch },
      { requireExplicit: false, command: "list" },
    );
    const workspace = await resolveActiveWorkspace(ctx);
    const target = await resolvePinnedProject(
      ctx,
      workspace,
      args.flags.project,
      "project env list",
    );
    const projectId = target.project.id;
    const resolved = await resolveListScopeToApi(
      ctx.api,
      projectId,
      explicit ?? undefined,
      { signal: ctx.signal },
    );

    // For --branch, check which group the branch belongs to. When it is a
    // custom group, build the variable list from what the branch actually
    // receives rather than the preview-plus-overrides merge.
    if (
      args.flags.branch !== undefined &&
      resolved.kind === "scoped" &&
      resolved.descriptor.kind === "branch"
    ) {
      const branchId = resolved.descriptor.branchId;
      const branchName = resolved.descriptor.branchName;

      const resolvedVarsResult = await getResolvedVariables(
        ctx.api,
        projectId,
        {
          branchId,
          signal: ctx.signal,
        },
      );

      if (resolvedVarsResult.isErr()) {
        const e = resolvedVarsResult.error;
        if (e instanceof VariableApiError && e.status === 404) {
          // Server predates the resolved-variables endpoint: fall through to
          // the existing preview-plus-overrides path below.
        } else {
          throw variableErrorToStructured(
            "Failed to get resolved variables",
            e,
          );
        }
      } else if (resolvedVarsResult.value.data.group.class === "custom") {
        const { group, variables: resolvedVars } =
          resolvedVarsResult.value.data;

        const groupVarsResult = await listEnvVarsInGroup(
          ctx.api,
          projectId,
          group.id,
          ctx.signal,
        );
        if (groupVarsResult.isErr()) {
          throw variableErrorToStructured(
            "Failed to list variables in group",
            groupVarsResult.error,
          );
        }
        const groupIdByKey = new Map(
          groupVarsResult.value.map((v) => [v.key, v.id]),
        );

        const {
          data: overrideData,
          error: overrideErr,
          response: overrideResp,
        } = await ctx.api.GET("/v1/environment-variables", {
          params: { query: { projectId, class: "preview", branchId } },
          signal: ctx.signal,
        });
        if (overrideErr || !overrideData) {
          throw apiCallError(
            "Failed to list branch overrides",
            overrideResp,
            overrideErr,
          );
        }
        const overrideIdByKey = new Map(
          (overrideData.data as RawEnvironmentVariable[])
            .filter((r) => r.branchId !== null)
            .map((r) => [r.key, r.id]),
        );

        const variables: EnvVariableMetadata[] = resolvedVars.map((rv) => {
          const isOverride = rv.source.type === "override";
          return {
            id:
              (isOverride
                ? overrideIdByKey.get(rv.key)
                : groupIdByKey.get(rv.key)) ?? "",
            key: rv.key,
            scope: isOverride
              ? ({ kind: "branch", branchName, branchId } as const)
              : ({ kind: "role", role: "preview" } as const),
            source: isOverride ? `branch:${branchName}` : `group:${group.name}`,
            isManagedBySystem: rv.isManagedBySystem,
            updatedAt: rv.updatedAt,
          };
        });

        const customGroupResult: EnvListResult = {
          projectId,
          scope: resolved.descriptor,
          target: resolved.target,
          variables,
        };

        return ok(
          ctx.present(
            { data: customGroupResult },
            listPresentations(
              customGroupResult,
              formatScopeFlag(resolved.addScope),
            ),
          ),
        );
      }
      // group.class === "preview" or "production": fall through to the
      // existing preview-plus-overrides path.
    }

    const rows =
      resolved.kind === "scoped"
        ? await listVariables(
            ctx.api,
            projectId,
            {
              scope: resolved.addScope,
              descriptor: resolved.descriptor,
              apiTarget: resolved.apiTarget,
            },
            ctx.signal,
          )
        : await listOverviewVariables(ctx.api, projectId, ctx.signal);

    const result: EnvListResult = {
      projectId,
      scope: resolved.descriptor,
      target: resolved.target,
      variables: rows.map((row) => toMetadata(row, resolved.descriptor)),
    };

    const presentations = listPresentations(
      result,
      formatScopeFlag(resolved.addScope),
    );

    if (args.flags.branch !== undefined) {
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
      const hasCustomGroups = groupsResult.value.some(
        (g) => !isBuiltInGroup(g),
      );
      if (hasCustomGroups) {
        const branchName = args.flags.branch;
        const innerHuman = presentations.human;
        const withNote: typeof presentations = {
          ...presentations,
          human: (ui) => [
            ...innerHuman(ui),
            {
              kind: "summary",
              status: "info",
              text: `This project has custom variable groups. Run \`prisma project variable list --branch ${branchName}\` to see all variables for this branch.`,
            },
          ],
        };
        return ok(ctx.present({ data: result }, withNote));
      }
    }

    return ok(ctx.present({ data: result }, presentations));
  },
});
