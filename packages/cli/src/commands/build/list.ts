import {
  type Block,
  defineCommand,
  flag,
  type Presentations,
} from "@prisma/cli-engine";
import { type NextAction, ok } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../../cli-name";
import { outputSchemaFor } from "../../result-schemas";
import { resolvePinnedProject } from "../project/context";
import { resolveActiveWorkspace } from "../resources-shared/workspace";
import { buildApiError } from "./errors";
import {
  atFailingStep,
  buildAgainActions,
  failureReason,
  NO_RECORDED_REASON,
} from "./failure";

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
  /** `ci` is a GitHub Actions run, the only source that can have a log. */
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
   *  kind that can have a log), cli, vercel, template (an example app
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

/** The failed builds that are the newest listed build of their branch. */
function currentFailures(
  builds: readonly BuildSummary[],
): readonly BuildSummary[] {
  const newestOfBranch = new Map<string, BuildSummary>();
  for (const build of builds) {
    if (!newestOfBranch.has(build.branchName)) {
      newestOfBranch.set(build.branchName, build);
    }
  }
  return [...newestOfBranch.values()].filter(
    (build) => build.state === "failed",
  );
}

function failureBlocks(build: BuildSummary): Block[] {
  const headline = `Build ${build.id} of branch ${build.branchName} failed${atFailingStep(build)}`;
  const reason = failureReason(build);
  return reason === undefined
    ? [
        {
          kind: "summary",
          status: "error",
          text: `${headline}. ${NO_RECORDED_REASON}${build.source === "ci" ? " Its log may say why." : ""}`,
        },
      ]
    : [
        { kind: "summary", status: "error", text: `${headline}:` },
        { kind: "drawing", lines: reason.split("\n") },
      ];
}

function readLogAction(build: BuildSummary): NextAction {
  return {
    kind: "run-command",
    label: `Read the log of build ${build.id}`,
    command: `${CLI_NAME} build logs ${build.id}`,
  };
}

function listNextActions(
  builds: readonly BuildSummary[],
  [shown, ...otherFailures]: readonly BuildSummary[],
): NextAction[] {
  const otherFailure = otherFailures.find(
    (build) => build.source === "ci" || failureReason(build) !== undefined,
  );
  const shownHasLog = shown?.source === "ci";
  const newestLogged = builds.find((build) => build.source === "ci");
  return [
    ...(shown === undefined ? [] : buildAgainActions(shown)),
    ...(shownHasLog ? [readLogAction(shown)] : []),
    ...(otherFailure === undefined
      ? []
      : [
          {
            kind: "run-command" as const,
            label: `See why build ${otherFailure.id} of branch ${otherFailure.branchName} failed`,
            command: `${CLI_NAME} build logs ${otherFailure.id}`,
          },
        ]),
    ...(shownHasLog ||
    newestLogged === undefined ||
    newestLogged === otherFailure
      ? []
      : [readLogAction(newestLogged)]),
  ];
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
  const failures = currentFailures(result.builds);
  const [shown] = failures;
  return {
    json: () => serializeBuildList(result),
    next: () => listNextActions(result.builds, failures),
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
      ...(shown === undefined ? [] : failureBlocks(shown)),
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
    summary:
      "List a project's recent builds, newest first, with the reason the newest failed build failed",
    description:
      "A build is one run that built and deployed your app from a Git commit, such as a Prisma Builds run on push, a GitHub Actions run of the deploy workflow, or a 'prisma deploy' from this machine. Under the list is the reason the newest failed build failed, skipping builds that a newer listed build of the same branch replaced. With --state failed, a newer build that fixed the branch isn't in the list. For any other failed build, pass its id to 'build logs'.",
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
