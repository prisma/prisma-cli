/**
 * What the notices printed after a command have in common. They go to
 * stderr, except under `--format markdown`, which promises that
 * everything a run produces arrives on stdout as one Markdown document;
 * there a notice is a trailing `### Notice` section on stdout instead.
 */
import { detectCI } from "@prisma/cli-engine";
import { flagTokens, isFormat } from "./lib/argv";

export interface NoticeRuntime {
  readonly env: NodeJS.ProcessEnv;
  readonly argv: readonly string[];
  readonly stdout: { write(text: string): unknown };
  readonly stderr: { write(text: string): unknown };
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

export function writeNotice(
  runtime: Pick<NoticeRuntime, "argv" | "stdout" | "stderr">,
  notice: { readonly text: string; readonly markdown: string },
): void {
  if (isFormat(flagTokens(runtime.argv), "markdown")) {
    runtime.stdout.write(`\n### Notice\n${notice.markdown}\n`);
  } else {
    runtime.stderr.write(`${notice.text}\n`);
  }
}
