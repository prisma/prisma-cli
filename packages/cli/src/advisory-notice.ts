/**
 * What the notices printed after a command have in common. They go to
 * stderr, except under `--format markdown`, which promises that
 * everything a run produces arrives on stdout as one Markdown document;
 * there a notice is a trailing `### Notice` section on stdout instead.
 */
import { detectCI } from "@prisma/cli-engine";
import { flagTokens, isFormat } from "./lib/argv";

interface NoticeStream {
  write(text: string): unknown;
  on?(event: "error", listener: (error: Error) => void): unknown;
}

export interface NoticeRuntime {
  readonly env: NodeJS.ProcessEnv;
  readonly argv: readonly string[];
  readonly stdout: NoticeStream;
  readonly stderr: NoticeStream;
}

export function noticesAreOff({
  env,
  argv,
}: Pick<NoticeRuntime, "env" | "argv">): boolean {
  const tokens = flagTokens(argv);
  return (
    detectCI(env) ||
    ["--json", "--quiet", "-q", "--version"].some((flag) =>
      tokens.includes(flag),
    ) ||
    isFormat(tokens, "json")
  );
}

/** Windows can report a write to a closed pipe as EOF. */
const CLOSED_PIPE_CODES = new Set<string | undefined>(["EPIPE", "EOF"]);

export function writeNotice(
  runtime: Pick<NoticeRuntime, "argv" | "stdout" | "stderr">,
  notice: { readonly text: string; readonly markdown: string },
): void {
  const [stream, text] = isFormat(flagTokens(runtime.argv), "markdown")
    ? [runtime.stdout, `\n### Notice\n${notice.markdown}\n`]
    : [runtime.stderr, `${notice.text}\n`];
  // A reader such as `head` may have closed the pipe once it had the
  // command's output. Unhandled, that error would end the process and
  // replace the command's exit code.
  stream.on?.("error", (error) => {
    if (!CLOSED_PIPE_CODES.has((error as NodeJS.ErrnoException).code)) {
      throw error;
    }
  });
  stream.write(text);
}
