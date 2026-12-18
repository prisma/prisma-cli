/**
 * The compatibility check of ADR 0008, run as `pnpm check:compat`:
 * compares what the current build of `prisma` promises scripts with what
 * the last release promised, and fails on a break that
 * `packages/cli/cli-breaks.json` does not record, or on an error code that
 * is gone and that `packages/cli/removed-error-codes.json` does not
 * record. The decisions are in
 * compat-check-core.ts; this file does the npm, file and process work.
 *
 * The current side is the built `packages/prisma/dist/prisma.js`, so
 * build it first (`pnpm exec turbo run build --filter=prisma`). The last
 * release is the newest published `prisma` at or below the root
 * package.json's version, installed into a scratch folder.
 *
 *   --baseline <file>       compare against a saved side instead of npm
 *   --write-current <file>  save the current side, to use as a baseline
 *   --record <file>         read the record from another file
 *
 * Exit codes: 0 passes, 1 an unrecorded break, 2 the check could not run.
 */
import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { JsonSchema } from "@repo/cli-conformance/cli-compat";
import { codesInBuiltText } from "../../../scripts/list-error-codes.mjs";
import {
  CheckCannotRun,
  type CompatIo,
  type HelpRun,
  type PackageSource,
  RECORD_FILE,
  runCompatCheck,
  type SavedSide,
  withRetries,
} from "./compat-check-core";
import { REMOVED_CODES_FILE } from "./error-code-check";

const run = promisify(execFile);

const CLI_DIR = fileURLToPath(new URL("..", import.meta.url));
const REPO_DIR = join(CLI_DIR, "..", "..");
const PRISMA_DIR = join(REPO_DIR, "packages", "prisma");
const SCRATCH_DIR = resolve(
  process.env.COMPAT_SCRATCH_DIR ?? join(REPO_DIR, "wip", "compat-check"),
);
const JAVASCRIPT_FILE = /\.[cm]?js$/;

/** pnpm runs the script in packages/cli; paths are as the caller typed them. */
function fromCaller(path: string | undefined): string | undefined {
  return path === undefined
    ? undefined
    : resolve(process.env.INIT_CWD ?? process.cwd(), path);
}

const io: CompatIo = {
  readRecord: (path) =>
    readJson(fromCaller(path) ?? join(REPO_DIR, RECORD_FILE)),
  readRemovedCodes: () => readJson(join(REPO_DIR, REMOVED_CODES_FILE)),
  rootVersion: () =>
    (readJson(join(REPO_DIR, "package.json")) as { version: string }).version,
  current: () =>
    installedSource(PRISMA_DIR, join(PRISMA_DIR, "dist", "prisma.js")),
  baseline: (path) =>
    path === undefined
      ? undefined
      : (readJson(fromCaller(path) as string) as SavedSide),
  publishedVersions: async () => {
    const { stdout } = await npm(["view", "prisma", "versions", "--json"], {
      cwd: scratch(),
    });
    return JSON.parse(stdout) as string[];
  },
  installRelease: async (version) => {
    const installDir = join(scratch(), "last-release");
    rmSync(installDir, { recursive: true, force: true });
    mkdirSync(installDir, { recursive: true });
    writeFileSync(
      join(installDir, "package.json"),
      `${JSON.stringify({ name: "compat-last-release", private: true, dependencies: { prisma: version } }, null, 2)}\n`,
    );
    await npm(["install", "--no-audit", "--no-fund", "--ignore-scripts"], {
      cwd: installDir,
      timeout: 10 * 60_000,
    });
    const packageDir = join(installDir, "node_modules", "prisma");
    const manifest = readJson(join(packageDir, "package.json")) as {
      bin?: string | Record<string, string>;
    };
    const bin =
      typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.prisma;
    if (bin === undefined) {
      throw new CheckCannotRun(`prisma@${version} declares no prisma bin`);
    }
    return installedSource(packageDir, join(packageDir, bin));
  },
  writeCurrent: (side, path) => {
    const target = fromCaller(path);
    if (target === undefined) return;
    writeFileSync(target, `${JSON.stringify(side, null, 2)}\n`);
    process.stdout.write(`compat: saved the current side to ${target}\n`);
  },
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
};

process.exitCode = await runCompatCheck(io, process.argv.slice(2));

function scratch(): string {
  mkdirSync(SCRATCH_DIR, { recursive: true });
  return SCRATCH_DIR;
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new CheckCannotRun(`could not read ${path}: ${String(error)}`);
  }
}

function installedSource(packageDir: string, binPath: string): PackageSource {
  const require = createRequire(join(packageDir, "package.json"));
  const readResolved = (specifier: string): unknown => {
    try {
      return JSON.parse(readFileSync(require.resolve(specifier), "utf8"));
    } catch {
      return undefined;
    }
  };
  const engine = readResolved("@prisma/cli-engine/package.json") as
    | { version?: string }
    | undefined;
  return {
    engineVersion: engine?.version,
    runHelpJson: () => helpJson(binPath),
    readSchema: (specifier) =>
      readResolved(specifier) as JsonSchema | undefined,
    errorCodes: () => {
      const engineDir = dirname(
        require.resolve("@prisma/cli-engine/package.json"),
      );
      const codes = new Set<string>();
      for (const dir of [packageDir, engineDir]) {
        const dist = join(dir, "dist");
        if (!existsSync(dist)) {
          throw new CheckCannotRun(`${dist} does not exist`);
        }
        for (const code of codesInJavaScript(dist)) codes.add(code);
      }
      return codes;
    },
  };
}

function* codesInJavaScript(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") yield* codesInJavaScript(path);
    } else if (JAVASCRIPT_FILE.test(entry.name)) {
      yield* codesInBuiltText(readFileSync(path, "utf8"));
    }
  }
}

async function helpJson(binPath: string): Promise<HelpRun> {
  const cwd = join(scratch(), "empty");
  mkdirSync(cwd, { recursive: true });
  try {
    const { stdout, stderr } = await run(
      process.execPath,
      [binPath, "--help", "--json"],
      {
        cwd,
        // The environment of a user with none of this repository's variables.
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          TMPDIR: process.env.TMPDIR,
        },
        timeout: 60_000,
        killSignal: "SIGKILL",
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    return { exitCode: 0, stdout, stderr, timedOut: false };
  } catch (error) {
    const failure = error as {
      code?: number | string;
      killed?: boolean;
      stdout?: string;
      stderr?: string;
    };
    return {
      exitCode: typeof failure.code === "number" ? failure.code : null,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? String(error),
      timedOut: failure.killed === true,
    };
  }
}

/** Retries, because one slow answer from the registry would otherwise
 *  fail the check on every open pull request. */
function npm(
  npmArgs: readonly string[],
  options: { cwd: string; timeout?: number },
): Promise<{ stdout: string }> {
  return withRetries(() =>
    run("npm", [...npmArgs], {
      cwd: options.cwd,
      // corepack's npm shim walks up to the repository root, sees pnpm,
      // and refuses.
      env: { ...process.env, COREPACK_ENABLE_STRICT: "0" },
      timeout: options.timeout ?? 120_000,
      maxBuffer: 64 * 1024 * 1024,
    }),
  ).catch((error: unknown) => {
    throw new CheckCannotRun(
      `npm could not fetch the last release of prisma from the registry (npm ${npmArgs.join(" ")} failed three times). This is not a break in this pull request; re-run the job.\n${String(error)}`,
    );
  });
}
