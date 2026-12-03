/** The `build logs` command. */
import {
  type Block,
  defineCommand,
  flag,
  type Presentations,
  positional,
} from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import { buildApiError } from "./errors";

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

function logsPresentations(result: BuildLogsResult): Presentations {
  return {
    json: () => result,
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
  help: {
    summary: "Print the log of one build, to see why it failed",
    description:
      "Prints the lines of the CI job that ran the build, from the build's start to its end, without the job's setup and cleanup. Only builds that ran in GitHub Actions have a log here; a 'prisma deploy' from your machine printed its log where it ran. Build ids come from 'build list'.",
    examples: [
      "build logs bld_123",
      "build logs bld_123 --errors",
      "build logs bld_123 --tail 50",
    ],
  },
  args: {
    positionals: {
      build: positional.string({
        brief: "Build id, from 'build list'",
        placeholder: "build",
      }),
    },
    flags: {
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
        "BUILD.USAGE_ERROR",
        "--tail must be a whole number from 1 to 1000",
        {
          why: `--tail was ${tail}.`,
          nextActions: [
            {
              kind: "user-choice",
              label:
                "Pass a smaller --tail, or leave it out to print every line.",
            },
          ],
        },
      );
    }

    const { data, error, response } = await ctx.api.GET(
      "/v1/builds/{buildId}/logs",
      {
        params: {
          path: { buildId: args.positionals.build },
          query: tail !== undefined ? { tail } : {},
        },
        signal: ctx.signal,
      },
    );
    if (error || !data) {
      throw buildApiError("Failed to read the build's log", response, error);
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
