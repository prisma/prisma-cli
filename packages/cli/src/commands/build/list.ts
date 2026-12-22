import {
  type Block,
  defineCommand,
  flag,
  type Presentations,
} from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../../cli-name";
import { outputSchemaFor } from "../../result-schemas";
import { resolvePinnedProject } from "../project/context";
import { resolveActiveWorkspace } from "../resources-shared/workspace";
import { buildApiError } from "./errors";

const BUILD_STATES = [
  "pending",
  "running",
  "succeeded",
  "failed",
  "cancelled",
] as const;

const DEFAULT_LIMIT = 20;

export interface BuildSummary {
  readonly id: string;
  readonly state: (typeof BUILD_STATES)[number];
  /** `ci` is a GitHub Actions run, the only source 'build logs' reads. */
  readonly source:
    | "webhook"
    | "setup"
    | "manual"
    | "ci"
    | "cli"
    | "vercel"
    | "template";
  readonly branchName: string;
  readonly commitSha: string;
  readonly createdAt: string;
  readonly failingStep: string | null;
  readonly errorMessage: string | null;
}

export interface BuildOutput {
  readonly id: string;
  /** Known values: pending, running, succeeded, failed, cancelled. The
   *  Management API owns the set: a reader must expect new values. */
  readonly state: string;
  /** What started the build: the Management API's `source`. Known
   *  values: webhook, setup, manual, ci (a GitHub Actions run, the only
   *  kind 'build logs' reads), cli, vercel, template (an example app
   *  that Prisma builds with no linked repository). The Management API
   *  owns the set. */
  readonly trigger: string;
  readonly branch: { readonly name: string };
  readonly commitSha: string;
  readonly createdAt: string;
  readonly failingStep?: string;
  /** The platform's explanation of the failure, for people. Not
   *  promised: its wording may change in any release. */
  readonly errorMessage?: string;
}

/** What `build list` prints under `--json`. */
export interface BuildListJson {
  context: { project: { id: string; name: string } };
  items: BuildOutput[];
  count: number;
  hasMore: boolean;
}

function serializeBuildList(result: BuildListResult): BuildListJson {
  return {
    context: { project: { id: result.projectId, name: result.projectName } },
    items: result.builds.map(
      (build): BuildOutput => ({
        id: build.id,
        state: build.state,
        trigger: build.source,
        branch: { name: build.branchName },
        commitSha: build.commitSha,
        createdAt: build.createdAt,
        failingStep: build.failingStep ?? undefined,
        errorMessage: build.errorMessage ?? undefined,
      }),
    ),
    count: result.builds.length,
    hasMore: result.hasMore,
  };
}

export interface BuildListResult {
  readonly projectId: string;
  readonly projectName: string;
  readonly builds: readonly BuildSummary[];
  readonly hasMore: boolean;
}

function listPresentations(result: BuildListResult): Presentations {
  const rows = result.builds.map((build) => [
    build.id,
    build.state,
    build.source,
    build.branchName,
    build.commitSha.slice(0, 7),
    build.createdAt,
  ]);
  const logged = result.builds.find((build) => build.source === "ci");
  return {
    json: () => serializeBuildList(result),
    next: () =>
      logged === undefined
        ? []
        : [
            {
              kind: "run-command",
              label: "Read a build's log",
              command: `${CLI_NAME} build logs ${logged.id}`,
            },
          ],
    human: (): Block[] => [
      {
        kind: "fields",
        rows: [{ label: "project", value: result.projectName }],
      },
      rows.length === 0
        ? { kind: "summary", status: "info", text: "No builds found." }
        : {
            kind: "table",
            columns: ["Id", "State", "Source", "Branch", "Commit", "Created"],
            rows,
          },
      ...(result.hasMore
        ? [
            {
              kind: "summary" as const,
              status: "info" as const,
              text: "More builds exist. Pass a larger --limit to list them.",
            },
          ]
        : []),
    ],
    stdout: () =>
      result.builds.map((build) => [
        build.id,
        build.state,
        build.branchName,
        build.commitSha,
        build.createdAt,
        build.source,
      ]),
  };
}

export const buildListCommand = defineCommand({
  maturity: "preview",
  outputSchema: outputSchemaFor("build list"),
  help: {
    summary: "List a project's recent builds, newest first",
    description:
      "A build is one run that built and deployed your app from a Git commit, such as a Prisma Builds run on push, a GitHub Actions run of the deploy workflow, or a 'prisma deploy' from this machine. Use the id of a build whose source is ci, a GitHub Actions run, with 'build logs'.",
    examples: ["build list", "build list --state failed"],
  },
  args: {
    flags: {
      project: flag.string({
        brief:
          "Project id or name (default: the project this directory is linked to)",
        placeholder: "id-or-name",
      }),
      state: flag.enum({
        brief: "Only list builds in this state, such as failed",
        values: BUILD_STATES,
      }),
      limit: flag.number({
        brief: `How many builds to list (default ${DEFAULT_LIMIT})`,
        placeholder: "n",
      }),
    },
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const workspace = await resolveActiveWorkspace(ctx);
    const target = await resolvePinnedProject(
      ctx,
      workspace,
      args.flags.project,
      "build list",
    );
    const { data, error, response } = await ctx.api.GET("/v1/builds", {
      params: {
        query: {
          projectId: target.project.id,
          limit: args.flags.limit ?? DEFAULT_LIMIT,
          ...(args.flags.state !== undefined
            ? { state: args.flags.state }
            : {}),
        },
      },
      signal: ctx.signal,
    });
    if (error || !data) {
      throw buildApiError("Failed to list builds", response, error);
    }

    const result: BuildListResult = {
      projectId: target.project.id,
      projectName: target.project.name,
      builds: data.data.map((build) => ({
        id: build.id,
        state: build.state,
        source: build.source,
        branchName: build.branchName,
        commitSha: build.commitSha,
        createdAt: build.createdAt,
        failingStep: build.failingStep,
        errorMessage: build.errorMessage,
      })),
      hasMore: data.pagination.hasMore,
    };
    return ok(ctx.present({ data: result }, listPresentations(result)));
  },
});
