#!/usr/bin/env node

// Installs the packed `prisma` in a new Yarn 4 project with
// `nodeLinker: node-modules`, then runs `prisma orm init` and
// `prisma contract emit` there, and counts the installed copies of the
// product packages. Commands stop with CLI.SECOND_PACKAGE_COPY when Yarn
// gives `prisma` and the project separate copies of one (ADR 0007).
//
// Usage: node scripts/check-yarn-install.mjs <tarball-directory>
//   The directory `pnpm check:conformance` packs into: artifacts/tarballs.

import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const YARN_VERSION = "4.19.0";
const STEP_TIMEOUT_MS = 300_000;
const PRISMA_TARBALL = /^prisma-\d.*\.tgz$/;
const ENGINE_TARBALL = /^prisma-cli-engine-\d.*\.tgz$/;

/**
 * Packages of which Yarn has to install one copy: the ones in
 * COMPOSER_COMMAND_PACKAGES (packages/cli/src/lib/package-copies.ts), the
 * list `prisma` compares before a command runs.
 */
const SINGLE_COPY = [
  "@prisma/orm-toolchain",
  "@prisma/orm-framework",
  "@prisma/composer",
];

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workDir = join(repoRoot, ".conformance", "yarn");
const project = join(workDir, "project");
const yarnCli = join(workDir, "cli");
const outputFile = join(workDir, "output.log");

const [tarballArg] = process.argv.slice(2);
if (tarballArg === undefined) {
  fail("usage: node scripts/check-yarn-install.mjs <tarball-directory>");
}
const tarballDir = resolve(tarballArg);

/** @param {string} message @returns {never} */
function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

/** @param {RegExp} pattern */
function tarball(pattern) {
  const matches = existsSync(tarballDir)
    ? readdirSync(tarballDir).filter((name) => pattern.test(name))
    : [];
  if (matches.length !== 1) {
    fail(
      `expected one tarball matching ${pattern} in ${tarballDir}, found ${matches.length}; run \`pnpm check:conformance\` first`,
    );
  }
  return `file:${join(tarballDir, matches[0])}`;
}

/** Yarn from npm, because Node 25 and later do not include corepack. */
function installYarn() {
  mkdirSync(yarnCli, { recursive: true });
  writeFileSync(join(yarnCli, "package.json"), '{ "private": true }\n');
  run({
    label: `npm install @yarnpkg/cli-dist@${YARN_VERSION}`,
    command: "npm",
    args: [
      "install",
      "--no-audit",
      "--no-fund",
      "--ignore-scripts",
      `@yarnpkg/cli-dist@${YARN_VERSION}`,
    ],
    cwd: yarnCli,
    // Where corepack does manage npm, it refuses inside a pnpm repository.
    env: { COREPACK_ENABLE_STRICT: "0" },
  });
}

function createProject() {
  // `.git` stops prisma, and yarn.lock stops Yarn, from treating this
  // repository as the project.
  mkdirSync(join(project, ".git"), { recursive: true });
  writeFileSync(join(project, "yarn.lock"), "");
  // No age limit: a pull request that moves a product pin runs this
  // minutes after that product published.
  writeFileSync(
    join(project, ".yarnrc.yml"),
    "nodeLinker: node-modules\nenableScripts: false\nenableImmutableInstalls: false\nenableTelemetry: false\nnpmMinimalAgeGate: 0\n",
  );
  const prisma = tarball(PRISMA_TARBALL);
  writeFileSync(
    join(project, "package.json"),
    `${JSON.stringify(
      {
        name: "yarn-install-check",
        private: true,
        type: "module",
        packageManager: `yarn@${YARN_VERSION}`,
        devDependencies: { prisma },
        // `orm init` adds `prisma@latest`, which must stay the packed one.
        // The packed engine may not be on npm yet.
        resolutions: {
          prisma,
          "@prisma/cli-engine": tarball(ENGINE_TARBALL),
        },
      },
      null,
      2,
    )}\n`,
  );
}

/** @param {string} name */
function installedCopies(name) {
  const suffix = join("node_modules", name, "package.json");
  return readdirSync(project, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(suffix))
    .map((path) => {
      const { version } = JSON.parse(readFileSync(join(project, path), "utf8"));
      return `${version}  ${dirname(path)}`;
    });
}

/** @param {readonly string[]} args */
function yarn(args) {
  run({
    label: `yarn ${args.join(" ")}`,
    command: process.execPath,
    args: [
      join(yarnCli, "node_modules", "@yarnpkg", "cli-dist", "bin", "yarn.js"),
      ...args,
    ],
    cwd: project,
    env: { PRISMA_DISABLE_TELEMETRY: "1" },
  });
}

/**
 * @param {{
 *   label: string,
 *   command: string,
 *   args: readonly string[],
 *   cwd: string,
 *   env: Readonly<Record<string, string>>,
 * }} step
 */
function run({ label, command, args, cwd, env }) {
  // A file, not a pipe: after a timeout, spawnSync would wait for every
  // descendant that still holds the pipe.
  const output = openSync(outputFile, "w");
  const result = spawnSync(command, args, {
    cwd,
    stdio: ["ignore", output, output],
    timeout: STEP_TIMEOUT_MS,
    killSignal: "SIGKILL",
    env: { ...process.env, ...env },
  });
  closeSync(output);
  if (result.error === undefined && result.status === 0) {
    process.stdout.write(`ok  ${label}\n`);
    return;
  }
  fail(
    [
      `\`${label}\` failed with Yarn ${YARN_VERSION} (${result.error?.message ?? `exit ${result.status ?? result.signal}`})`,
      readFileSync(outputFile, "utf8"),
      ...wrongCopyCounts(),
    ].join("\n"),
  );
}

/** What to report about the SINGLE_COPY packages; empty when each has one. */
function wrongCopyCounts() {
  if (!existsSync(join(project, "node_modules"))) return [];
  const wrong = SINGLE_COPY.map((name) => ({
    name,
    copies: installedCopies(name),
  })).filter(({ copies }) => copies.length !== 1);
  if (wrong.length === 0) return [];
  return [
    "Yarn should install exactly one copy of each of these packages:",
    ...wrong.map(({ name, copies }) =>
      [`${name}: ${copies.length} installed`, ...copies].join("\n  "),
    ),
    "Two copies mean that prisma and a package it depends on ask for different versions of the package, or of a peer they share. Compare the versions they list, starting with @prisma/management-api-sdk (docs/architecture/adrs/0004-engine-version-pinning.md). No copy means the package was renamed or dropped: update SINGLE_COPY in this script.",
  ];
}

rmSync(workDir, { recursive: true, force: true });
installYarn();
createProject();
yarn(["install"]);
yarn([
  "prisma",
  "orm",
  "init",
  "--yes",
  "--target",
  "postgres",
  "--authoring",
  "psl",
]);
yarn(["prisma", "contract", "emit"]);

// `orm init` and `contract emit` do not compare @prisma/composer, so a
// second copy of it would pass until someone ran a Composer command.
const wrong = wrongCopyCounts();
if (wrong.length > 0) fail(wrong.join("\n"));
process.stdout.write(`ok  one copy each of ${SINGLE_COPY.join(", ")}\n`);
