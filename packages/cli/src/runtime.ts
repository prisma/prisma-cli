import { fstatSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type HostProcess,
  type InputStream,
  type LoadedConfig,
  loadConfig,
  type Runtime,
} from "@prisma/cli-engine";
import { composerSection } from "@prisma/composer-cli/family";
import { runTelemetry } from "@repo/cli-telemetry";
import open from "open";
import {
  CLIENT_ID,
  DEFAULT_REDIRECT_URI,
  getApiBaseUrl,
  getAuthBaseUrl,
} from "./auth/client";
import { FileCredentialManager } from "./auth/credential-manager";
import { makeCredentialRefresher } from "./auth/refresh";
import { fetchSessionMetadata } from "./auth/session-metadata";
import {
  DEPRECATED_STATE_FILE_ENV_VAR,
  resolveStateFilePath,
  STATE_FILE_ENV_VAR,
} from "./auth/state-file";
import { getCliVersion } from "./lib/version";
import { runPackageManager } from "./package-manager-runner";
import { makeSpawnChild } from "./spawn";

export type SignalProcess = Pick<HostProcess, "on" | "off" | "exit">;

export type { HostProcess };

/** Dumb wiring: forwards process signals to the engine's subscribers.
 *  The signal policy (first aborts, second force-exits) is the engine's. */
export function makeOnSignal(proc: SignalProcess): Runtime["onSignal"] {
  return (cb) => {
    const onInt = (): void => cb("SIGINT");
    const onTerm = (): void => cb("SIGTERM");
    proc.on("SIGINT", onInt);
    proc.on("SIGTERM", onTerm);
    return () => {
      proc.off("SIGINT", onInt);
      proc.off("SIGTERM", onTerm);
    };
  };
}

/** Bun and Deno both announce themselves in process.versions; nothing
 *  else does, so an absent marker means Node. */
export function describeHost(proc: HostProcess): Runtime["host"] {
  const name =
    (["bun", "deno"] as const).find((candidate) => proc.versions[candidate]) ??
    "node";
  return {
    runtime: { name, version: proc.versions[name] ?? proc.version },
    platform: proc.platform,
    arch: proc.arch,
  };
}

/**
 * Path to the compiled sender entry. In the workspace (dev runs and the
 * monorepo dist) the package specifier resolves to
 * `packages/cli-telemetry/dist/sender.js`; in the published cli the
 * telemetry package is bundled away, so the fallback resolves the copy
 * tsdown emits next to the CLI entry (`dist/sender.js`).
 */
function resolveSenderPath(): string {
  try {
    return fileURLToPath(import.meta.resolve("@repo/cli-telemetry/sender"));
  } catch {
    return fileURLToPath(new URL("./sender.js", import.meta.url));
  }
}

/** PRISMA_COMPUTE_AUTH_FILE still names the credentials file, but
 *  PRISMA_AUTH_FILE is the supported name. Warned once per process. */
function warnOnDeprecatedStateFileEnvVar(proc: HostProcess): void {
  if (!resolveStateFilePath(proc.env).fromDeprecatedEnvVar) return;
  proc.stderr.write(
    `${DEPRECATED_STATE_FILE_ENV_VAR} is deprecated; use ${STATE_FILE_ENV_VAR} instead.\n`,
  );
}

/** Whether fd 1 and fd 2 are the same open device. Distinguishes one
 *  terminal (mirror suppressed) from a harness that allocated separate
 *  PTYs for the two streams (mirror kept). */
function outputStreamsShareDevice(): boolean {
  try {
    const out = fstatSync(1);
    const err = fstatSync(2);
    return out.dev === err.dev && out.ino === err.ino && out.rdev === err.rdev;
  } catch {
    // Cannot tell: answer "one terminal", which two TTYs are far more
    // often than not. Same behaviour the engine used to apply to an
    // absent field, now stated here rather than defaulted out of sight.
    return true;
  }
}

/** One chain discovery and transpile per config path per process: a
 *  command's needs check and the skills staleness check both load the
 *  config, and the process is single-shot, so nothing invalidates. The
 *  promise is cached, not the value, so concurrent calls coalesce. */
function memoizedConfigLoader(
  proc: HostProcess,
): (configPath?: string) => Promise<LoadedConfig> {
  const loads = new Map<string | undefined, Promise<LoadedConfig>>();
  return (configPath) => {
    let load = loads.get(configPath);
    if (load === undefined) {
      load = loadConfig(proc.cwd(), configPath, getCliVersion()).then(
        (loaded) => presentComposerSection(loaded, composerSection.name),
      );
      loads.set(configPath, load);
    }
    return load;
  };
}

/**
 * Composer releases that name their section token `deploy` read
 * prisma.config.ts's section under `deploy`, and `composer` is its
 * former name. With such a Composer, a file's `composer` key is handed on
 * as `deploy`, and a file that sets both keys is refused, because using
 * one would silently ignore the other. An older Composer reads only
 * `composer`, including in `prisma dev`'s worker, which imports the file
 * itself, so its config is left as loaded and `deploy` stays an unknown
 * section.
 */
export function presentComposerSection(
  loaded: LoadedConfig,
  name: string,
): LoadedConfig {
  if (name !== "deploy") {
    return loaded;
  }

  const twice: LoadedConfig["diagnostics"][number][] = [];
  const files = loaded.files.map((file) => {
    if (!("composer" in file.sections)) {
      return file;
    }

    const { deploy: _, composer, ...rest } = file.sections;
    if ("deploy" in file.sections) {
      twice.push({
        section: null,
        diagnostic: {
          code: "CONFIG.SECTION_TWICE",
          severity: "error",
          summary: `${file.path} sets both \`deploy\` and \`composer\`, so it declares the deploy section twice.`,
          why: "`composer` is the former name of the `deploy` section.",
          nextActions: [
            {
              kind: "user-choice",
              label: "Keep `deploy` and delete `composer`.",
            },
          ],
          where: { path: file.path },
        },
      });
      return { path: file.path, sections: rest };
    }

    return { path: file.path, sections: { ...rest, deploy: composer } };
  });
  return { files, diagnostics: [...loaded.diagnostics, ...twice] };
}

/**
 * The engine returns the iterator when it has finished prompting. Node's
 * stdin iterator cannot honour that while it is awaiting a keystroke,
 * and a terminal being read keeps the process alive, so the adapter
 * unrefs stdin itself and settles at once. The underlying return is
 * left to complete whenever it can, and the next run refs stdin again
 * before it reads.
 */
export function makeStdin(proc: HostProcess): InputStream {
  return {
    setRawMode:
      proc.stdin.isTTY === true && proc.stdin.setRawMode !== undefined
        ? (enabled) => {
            proc.stdin.setRawMode?.(enabled);
          }
        : undefined,
    [Symbol.asyncIterator]: () => {
      proc.stdin.ref?.();
      const chunks = proc.stdin[Symbol.asyncIterator]();
      return {
        next: () => chunks.next(),
        return: async () => {
          proc.stdin.unref?.();
          void chunks.return?.()?.catch(() => {});
          return { done: true, value: undefined };
        },
      };
    },
  };
}

export async function assembleRuntime(proc: HostProcess): Promise<Runtime> {
  const stdin = makeStdin(proc);
  warnOnDeprecatedStateFileEnvVar(proc);
  const apiBaseUrl = getApiBaseUrl(proc.env);
  const authBaseUrl = getAuthBaseUrl(proc.env);
  return {
    stdout: {
      write: (text) => {
        proc.stdout.write(text);
      },
    },
    stderr: {
      write: (text) => {
        proc.stderr.write(text);
      },
      get columns() {
        return proc.stderr.columns;
      },
    },
    stdin,
    cwd: proc.cwd(),
    env: proc.env,
    isTty: {
      stdin: proc.stdin.isTTY === true,
      stdout: proc.stdout.isTTY === true,
      stderr: proc.stderr.isTTY === true,
    },
    outputStreamsShareDevice: outputStreamsShareDevice(),
    exit: (code) => proc.exit(code),
    onSignal: makeOnSignal(proc),
    loadConfig: memoizedConfigLoader(proc),
    credentialManager: new FileCredentialManager({
      env: proc.env,
      fetchSessionMetadata: fetchSessionMetadata(apiBaseUrl),
      refreshCredential: makeCredentialRefresher(authBaseUrl),
    }),
    managementApiClientConfig: {
      clientId: CLIENT_ID,
      redirectUri: DEFAULT_REDIRECT_URI,
      apiBaseUrl,
      authBaseUrl,
    },
    spawn: makeSpawnChild(proc.stderr),
    /** The engine has already decided and composed; the bin only forks
     *  the detached sender and hands the payload over. Every failure is
     *  swallowed inside runTelemetry. */
    spawnTelemetry: (payload) => {
      runTelemetry({ payload, senderPath: resolveSenderPath() });
    },
    openUrl: async (url) => {
      await open(url);
    },
    managementApi: { baseUrl: apiBaseUrl },
    runPackageManager,
    host: describeHost(proc),
  };
}
