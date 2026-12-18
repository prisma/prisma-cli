import {
  type Block,
  defineCommand,
  flag,
  type Presentations,
  positional,
} from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import { outputSchemaFor } from "../../result-schemas";
import { resolvePinnedProject } from "../project/context";
import { resolveActiveWorkspace } from "../resources-shared/workspace";
import { buildApiError, buildLogsApiError } from "./errors";

const MAX_TAIL = 1000;

export interface BuildLogsResult {
  readonly buildId: string;
  readonly job: {
    readonly name: string;
    readonly url: string;
    readonly conclusion: string | null;
  };
  /** The lines asked for: every line of the build, the last --tail
   *  lines, or only the error lines with --errors. */
  readonly lines: readonly string[];
  readonly truncated: boolean;
  readonly errors: readonly string[];
}

/** What `build logs` prints under `--json`. */
export interface BuildLogsJson {
  build: { id: string };
  /** The CI job the log came from. */
  job: {
    name: string;
    url: string;
    /** The job's conclusion, such as `failure`, when it has one. GitHub
     *  owns the set. */
    conclusion?: string;
  };
  lines: readonly string[];
  /** Whether earlier lines are left out. */
  truncated: boolean;
  /** The lines the CI job marked as errors: the log's own content. */
  errorLines: readonly string[];
}

function logsPresentations(result: BuildLogsResult): Presentations {
  return {
    json: (): BuildLogsJson => ({
      build: { id: result.buildId },
      job: {
        name: result.job.name,
        url: result.job.url,
        conclusion: result.job.conclusion ?? undefined,
      },
      lines: result.lines,
      truncated: result.truncated,
      // The log lines the CI job marked as errors: the log's content,
      // not findings of this command, so not diagnostics.
      errorLines: result.errors,
    }),
    next: () => [],
    human: (): Block[] => [
      {
        kind: "fields",
        rows: [
          { label: "build", value: result.buildId },
          { label: "job", value: result.job.name },
          { label: "result", value: result.job.conclusion ?? "running" },
          { label: "url", value: result.job.url },
        ],
      },
      result.lines.length === 0
        ? { kind: "summary", status: "info", text: "No log lines." }
        : { kind: "drawing", lines: result.lines },
      ...(result.truncated
        ? [
            {
              kind: "summary" as const,
              status: "warn" as const,
              text: "Earlier lines are not shown. Open the job url for the full log.",
            },
          ]
        : []),
    ],
    stdout: () => [...result.lines],
  };
}

export const buildLogsCommand = defineCommand({
  maturity: "preview",
  outputSchema: outputSchemaFor("build logs"),
  printsDocument: true,
  help: {
    summary:
      "Print a build's log, to see why it failed (default: the newest build)",
    description:
      "Prints the lines of the CI job that ran the build, from the build's start to its end, without the job's setup and cleanup. Only builds that ran in GitHub Actions have a log here; a 'prisma deploy' from your machine printed its log where it ran. Without a build id, it reads the newest build of the project. Build ids come from 'build list'.",
    examples: [
      "build logs --errors",
      "build logs bld_123",
      "build logs bld_123 --tail 50",
    ],
  },
  args: {
    positionals: {
      build: positional.optionalString({
        brief:
          "Build id, from 'build list' (default: the project's newest build)",
        placeholder: "build",
      }),
    },
    flags: {
      project: flag.string({
        brief:
          "Project whose newest build to read when no build id is given (default: the project this directory is linked to)",
        placeholder: "id-or-name",
      }),
      tail: flag.number({
        brief: `Print only the last N lines, up to ${MAX_TAIL} (default: every line)`,
        placeholder: "n",
      }),
      errors: flag.boolean({
        brief: "Print only the lines the build reported as errors",
      }),
    },
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const { tail } = args.flags;
    if (
      tail !== undefined &&
      (!Number.isInteger(tail) || tail < 1 || tail > MAX_TAIL)
    ) {
      throw new CliStructuredError(
        "BUILD.TAIL_INVALID",
        "--tail must be a whole number from 1 to 1000",
        {
          why: `--tail was ${tail}.`,
          nextActions: [
            {
              kind: "user-choice",
              label:
                "Pass a --tail from 1 to 1000, or leave it out to print every line.",
            },
          ],
        },
      );
    }

    let buildId = args.positionals.build;
    if (buildId === undefined) {
      const workspace = await resolveActiveWorkspace(ctx);
      const target = await resolvePinnedProject(
        ctx,
        workspace,
        args.flags.project,
        "build logs",
      );
      const newest = await ctx.api.GET("/v1/builds", {
        params: { query: { projectId: target.project.id, limit: 1 } },
        signal: ctx.signal,
      });
      if (newest.error || !newest.data) {
        throw buildApiError(
          "Failed to find the newest build",
          newest.response,
          newest.error,
        );
      }
      buildId = newest.data.data[0]?.id;
      if (buildId === undefined) {
        throw new CliStructuredError(
          "BUILD.NONE",
          `Project ${target.project.name} has no builds yet`,
          {
            why: "A build is reported when a push is built, by Prisma Builds or by the deploy workflow, or when 'prisma deploy' runs.",
            nextActions: [
              {
                kind: "user-choice",
                label: "Push a commit to a connected branch, then try again.",
              },
            ],
          },
        );
      }
    }

    const { data, error, response } = await ctx.api.GET(
      "/v1/builds/{buildId}/logs",
      {
        params: {
          path: { buildId },
          query: tail !== undefined ? { tail } : {},
        },
        signal: ctx.signal,
      },
    );
    if (error || !data) {
      throw buildLogsApiError(
        "Failed to read the build's log",
        response,
        error,
      );
    }

    const log = data.data;
    const result: BuildLogsResult = {
      buildId: log.buildId,
      job: {
        name: log.job.name,
        url: log.job.url,
        conclusion: log.job.conclusion,
      },
      lines: args.flags.errors ? log.errors : log.lines,
      truncated: log.truncated,
      errors: log.errors,
    };
    return ok(ctx.present({ data: result }, logsPresentations(result)));
  },
});
