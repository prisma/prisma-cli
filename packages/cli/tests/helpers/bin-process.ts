/** A process and a stand-in CLI for running main() on a fixture project. */
import type { HostProcess } from "../../src/runtime";

export function makeProcess(overrides: {
  cwd: string;
  argv?: string[];
  env?: NodeJS.ProcessEnv;
  exitCode?: number;
}): HostProcess & { stdoutText: string; stderrText: string } {
  const proc = {
    argv: ["node", "bin.js", ...(overrides.argv ?? ["auth", "whoami"])],
    env: {
      PRISMA_DISABLE_TELEMETRY: "1",
      // The update check has its own suite; keep it out of this stderr.
      NO_UPDATE_NOTIFIER: "1",
      ...overrides.env,
    },
    cwd: () => overrides.cwd,
    version: "v22.12.0",
    versions: { node: "22.12.0" },
    platform: "linux",
    arch: "x64",
    stdoutText: "",
    stderrText: "",
    stdout: {
      isTTY: false,
      write(text: string) {
        proc.stdoutText += text;
      },
    },
    stderr: {
      isTTY: false,
      write(text: string) {
        proc.stderrText += text;
      },
    },
    stdin: {
      isTTY: false,
      async *[Symbol.asyncIterator]() {},
    } as unknown as HostProcess["stdin"],
    on: () => proc,
    off: () => proc,
    exit(code: number): never {
      throw new Error(`process.exit(${code})`);
    },
  };
  return proc;
}

export function stubCli(exitCode = 0, marker?: string) {
  return () => ({
    run: async (
      _argv: readonly string[],
      runtime: { stderr: { write(text: string): void } },
    ) => {
      if (marker !== undefined) {
        runtime.stderr.write(`${marker}\n`);
      }
      return exitCode;
    },
  });
}

/** What a command writes under --format markdown: its document on
 *  stdout and nothing on stderr. */
export function stubMarkdownCli(document: string, exitCode = 0) {
  return () => ({
    run: async (
      _argv: readonly string[],
      runtime: { stdout: { write(text: string): void } },
    ) => {
      runtime.stdout.write(document);
      return exitCode;
    },
  });
}
