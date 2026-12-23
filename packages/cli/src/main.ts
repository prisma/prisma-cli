import type { Cli } from "@prisma/cli-engine";
import { type BuildCliOptions, buildCli } from "./cli";
import { maybeWritePrisma7ClientNotice } from "./prisma7-client-check";
import { assembleRuntime, type HostProcess } from "./runtime";
import { refusedCommandsFor } from "./second-copy";
import { maybeWriteSkillsStaleNotice } from "./skills-check";
import { maybeWriteCachedUpdateNotification } from "./update-check";

/** The bin body: build, run, return the exit code. Signal policy lives
 *  in the engine; the bin only forwards signals and provides
 *  process.exit. A construction error prints one line to stderr and
 *  exits 1. Telemetry is the engine's: it decides and composes at
 *  command start, and the runtime's spawnTelemetry seam forks the
 *  sender. */
export async function main(
  proc: HostProcess,
  buildCliForRun: (options?: BuildCliOptions) => Cli = buildCli,
): Promise<number> {
  // Before the CLI is built, so a refused command never reaches the
  // engine's config loading, which evaluates the project's config with
  // the project's packages.
  // A check that fails refuses nothing.
  const refusedCommands = await refusedCommandsFor({
    argv: proc.argv.slice(2),
    cwd: proc.cwd(),
    platform: proc.platform,
  }).catch(() => []);
  let cli: Cli;
  try {
    cli = buildCliForRun(
      refusedCommands.length === 0 ? undefined : { refusedCommands },
    );
  } catch (cause) {
    proc.stderr.write(
      `${cause instanceof Error ? cause.message : String(cause)}\n`,
    );
    return 1;
  }
  // Legacy sequencing: the cached update notification (and its detached
  // refresh spawn) runs before the command dispatches, so the notice
  // precedes all command output on stderr.
  await maybeWriteCachedUpdateNotification({
    env: proc.env,
    argv: proc.argv.slice(2),
    stderr: proc.stderr,
  });
  const runtime = await assembleRuntime(proc);
  const exitCode = await cli.run(proc.argv.slice(2), runtime);
  // The notices come after the command, so they do not push its output
  // down, and without touching the exit code: neither is a failure of
  // the command that reported it. They live here rather than in the
  // engine because every mounted family dispatches through this one
  // call, so one check covers all of them.
  const noticeRuntime = {
    env: proc.env,
    argv: proc.argv.slice(2),
    cwd: proc.cwd(),
    stdout: proc.stdout,
    stderr: proc.stderr,
  };
  await maybeWritePrisma7ClientNotice(noticeRuntime);
  // Not after a run with refused commands: the skills notice can
  // evaluate the project's config, loading the project's second copy
  // into this process.
  if (refusedCommands.length > 0) {
    return exitCode;
  }
  await maybeWriteSkillsStaleNotice({
    ...noticeRuntime,
    loadConfig: runtime.loadConfig,
  });
  return exitCode;
}
