/**
 * The conformance entry for this repo's publish path: every check
 * against what would ship. Run as `pnpm check:conformance` (a turbo
 * task, so both dists are built first).
 *
 * Ordering is deliberate: check 1 reads dist/, and packing REBUILDS
 * dist/ (prepack runs the build, tsdown cleans), so the tarball check
 * goes last and reads only the extracted tarballs.
 *
 * PUBLISH_CHANNEL says which channel the run is for, and check 4 turns
 * on it: a dev publish may depend on the products' dev builds, a
 * release may not. Unset means `release`, so a workflow that forgets to
 * say blocks a release rather than waving it through.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  exitCodeFor,
  type Finding,
  renderHuman,
} from "@repo/cli-conformance/findings";
import {
  checkImportPurity,
  type PackageManifest,
} from "@repo/cli-conformance/import-purity";
import { sweepBuiltOutput } from "@repo/cli-conformance/module-graph";
import type { PublishChannel } from "@repo/cli-conformance/release-pins";
import { sectionsFrom } from "@repo/cli-conformance/subjects";
import { checkTarball } from "@repo/cli-conformance/tarball";
import { realTarballIo } from "@repo/cli-conformance/tarball-io";
import { checkValidatorNoThrow } from "@repo/cli-conformance/validator-no-throw";
import {
  composerCommandFamily,
  deployCommandFamily,
  mountedCommands,
  ormCommandFamily,
  platformCommandFamily,
} from "../src/cli";
import { SHELL_ALLOWED_UNIMPORTED } from "./shell-conformance-inputs";

const CLI_DIR = fileURLToPath(new URL("..", import.meta.url));
const ENGINE_DIR = join(CLI_DIR, "..", "cli-engine");
const PRISMA_DIR = join(CLI_DIR, "..", "prisma");
// At the REPO ROOT, not inside this package: a sandbox node_modules of
// ~440 packages inside packages/cli slows vitest's file crawl enough to
// time out unrelated tests.
const WORK_DIR = join(CLI_DIR, "..", "..", ".conformance", "cli");

const CHANNEL: PublishChannel =
  process.env.PUBLISH_CHANNEL === "dev" ? "dev" : "release";

async function manifest(dir: string): Promise<PackageManifest> {
  return JSON.parse(
    await readFile(join(dir, "package.json"), "utf8"),
  ) as PackageManifest;
}

async function importPurity(): Promise<readonly Finding[]> {
  const shell = checkImportPurity({
    label: "@prisma/cli",
    output: await sweepBuiltOutput(join(CLI_DIR, "dist")),
    manifest: await manifest(CLI_DIR),
    allowedUnimported: SHELL_ALLOWED_UNIMPORTED,
    requiredSpecifiers: ["@prisma/cli-engine", "@prisma/composer-cli/family"],
  });
  const unscoped = checkImportPurity({
    label: "prisma",
    output: await sweepBuiltOutput(join(PRISMA_DIR, "dist")),
    manifest: await manifest(PRISMA_DIR),
    allowedUnimported: SHELL_ALLOWED_UNIMPORTED,
    requiredSpecifiers: ["@prisma/cli-engine", "@prisma/composer-cli/family"],
  });
  const engine = checkImportPurity({
    label: "@prisma/cli-engine",
    output: await sweepBuiltOutput(join(ENGINE_DIR, "dist")),
    manifest: await manifest(ENGINE_DIR),
    // c12 is reached via import.meta.resolve plus a realpath'd dynamic
    // import (see config-loader.ts), which the lexer rightly does not
    // count as an import of the bare specifier.
    allowedUnimported: ["c12"],
    requiredSpecifiers: ["@stricli/core"],
  });
  return [...shell, ...unscoped, ...engine];
}

function validatorNoThrow(): readonly Finding[] {
  return checkValidatorNoThrow({
    sections: sectionsFrom({
      families: [
        platformCommandFamily,
        deployCommandFamily,
        composerCommandFamily,
        ormCommandFamily,
      ],
      commands: mountedCommands,
    }),
  });
}

async function tarball(): Promise<readonly Finding[]> {
  return checkTarball(
    {
      packages: [
        {
          name: "@prisma/cli",
          dir: CLI_DIR,
          allowedUnimported: SHELL_ALLOWED_UNIMPORTED,
          // Its dependencies are `prisma`'s, checked below.
          allowedBuildScripts: "not-checked",
        },
        {
          name: "prisma",
          dir: PRISMA_DIR,
          allowedUnimported: SHELL_ALLOWED_UNIMPORTED,
          // An ORM release after 8.0.0-rc.29 makes `prisma orm init` tell
          // pnpm to skip esbuild's script. Until the shell pins it, init
          // still fails on that script under pnpm 11 and later.
          allowedBuildScripts: ["esbuild"],
        },
        {
          name: "@prisma/cli-engine",
          dir: ENGINE_DIR,
          // Same excuse as check 1: c12 arrives via import.meta.resolve.
          allowedUnimported: ["c12"],
          allowedBuildScripts: "not-checked",
        },
      ],
      shellPackage: "@prisma/cli",
      enginePackage: "@prisma/cli-engine",
      familyPackages: ["@prisma/composer-cli", "@prisma/orm-toolchain"],
      exceptions: [
        {
          familyPackage: "@prisma/composer-cli",
          familyPin: "0.12.2",
          shellPin: "0.12.5",
          channel: "dev",
          reason:
            "engine 0.12.3 adds ctx.cli, 0.12.4 escapes telemetry status's data line and 0.12.5 publishes the telemetry commands' result schemas; composer-cli's release and dev build peer 0.12.2, and can peer 0.12.5 only once it is on npm",
          removeWhen:
            "the pull request that pins composer-cli and orm-toolchain releases peering 0.12.5 merges",
        },
        {
          familyPackage: "@prisma/orm-toolchain",
          familyPin: "0.12.2",
          shellPin: "0.12.5",
          channel: "dev",
          reason:
            "engine 0.12.3 adds ctx.cli, 0.12.4 escapes telemetry status's data line and 0.12.5 publishes the telemetry commands' result schemas; orm-toolchain's release and dev build peer 0.12.2, and can peer 0.12.5 only once it is on npm",
          removeWhen:
            "the pull request that pins composer-cli and orm-toolchain releases peering 0.12.5 merges",
        },
        {
          familyPackage: "@prisma/composer-cli",
          familyPin: "0.12.3",
          shellPin: "0.12.5",
          channel: "dev",
          reason:
            "a composer-cli dev build may peer 0.12.3, published before 0.12.4 and 0.12.5; those change only telemetry status's data line and add the telemetry commands' result schemas",
          removeWhen:
            "the pull request that pins composer-cli and orm-toolchain releases peering 0.12.5 merges",
        },
        {
          familyPackage: "@prisma/orm-toolchain",
          familyPin: "0.12.3",
          shellPin: "0.12.5",
          channel: "dev",
          reason:
            "orm-toolchain's dev build moves to 0.12.3 for ctx.cli, published before 0.12.4 and 0.12.5; those change only telemetry status's data line and add the telemetry commands' result schemas",
          removeWhen:
            "the pull request that pins composer-cli and orm-toolchain releases peering 0.12.5 merges",
        },
        {
          familyPackage: "@prisma/composer-cli",
          familyPin: "0.12.4",
          shellPin: "0.12.5",
          channel: "dev",
          reason:
            "a composer-cli dev build may peer 0.12.4, published before 0.12.5; 0.12.5 only adds the telemetry commands' result schemas",
          removeWhen:
            "the pull request that pins composer-cli and orm-toolchain releases peering 0.12.5 merges",
        },
        {
          familyPackage: "@prisma/orm-toolchain",
          familyPin: "0.12.4",
          shellPin: "0.12.5",
          channel: "dev",
          reason:
            "an orm-toolchain dev build may peer 0.12.4, published before 0.12.5; 0.12.5 only adds the telemetry commands' result schemas",
          removeWhen:
            "the pull request that pins composer-cli and orm-toolchain releases peering 0.12.5 merges",
        },
      ],
      channel: CHANNEL,
      sandboxDir: join(WORK_DIR, "sandbox"),
    },
    realTarballIo(WORK_DIR, {
      // The tarballs the checks verify are the ones publish CI uploads
      // and attaches to the GitHub Release: what was verified is what
      // ships. (This absorbed scripts/tarball-smoke.mjs, which S7 wrote
      // to this check's design as a placeholder for this move.)
      tarballDir: join(CLI_DIR, "..", "..", "artifacts", "tarballs"),
    }),
  );
}

const findings: Finding[] = [
  ...(await importPurity()),
  ...validatorNoThrow(),
  ...(await tarball()),
];
const report = { findings, subjectsChecked: 2 + 1 + 2 };
process.stdout.write(`conformance: publishing as a ${CHANNEL}\n`);
process.stdout.write(renderHuman(report));
process.exitCode = exitCodeFor(report);
