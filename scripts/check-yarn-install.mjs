#!/usr/bin/env node

// Installs the packed `prisma` in a new Yarn 4 project with
// `nodeLinker: node-modules`, then runs `prisma orm init` and
// `prisma contract emit` there. Both stop with CLI.SECOND_PACKAGE_COPY
// when Yarn gives `prisma` and the project separate copies of a product
// package (ADR 0007).
//
// Usage: node scripts/check-yarn-install.mjs <tarball-directory>
//   The directory `pnpm check:conformance` packs into: artifacts/tarballs.

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const YARN = "yarn@4.19.0";
const STEP_TIMEOUT_MS = 300_000;
const PRISMA_TARBALL = /^prisma-\d.*\.tgz$/;
const ENGINE_TARBALL = /^prisma-cli-engine-\d.*\.tgz$/;

/** Packages of which Yarn has to install one copy. */
const SINGLE_COPY = [
  "@prisma/orm-toolchain",
  "@prisma/orm-framework",
  "@prisma/composer",
];

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const project = join(repoRoot, ".conformance", "yarn");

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

function createProject() {
  rmSync(project, { recursive: true, force: true });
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
        packageManager: YARN,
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
  const label = `yarn ${args.join(" ")}`;
  const result = spawnSync("corepack", [YARN, ...args], {
    cwd: project,
    encoding: "utf8",
    timeout: STEP_TIMEOUT_MS,
    env: {
      ...process.env,
      COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
      PRISMA_DISABLE_TELEMETRY: "1",
    },
  });
  if (result.status === 0) {
    process.stdout.write(`ok  ${label}\n`);
    return;
  }
  const duplicated = SINGLE_COPY.map((name) => ({
    name,
    copies: installedCopies(name),
  }))
    .filter(({ copies }) => copies.length > 1)
    .map(({ name, copies }) => `${name}:\n  ${copies.join("\n  ")}`);
  fail(
    [
      `\`${label}\` failed under ${YARN} (${result.error?.message ?? `exit ${result.status}`})`,
      result.stdout,
      result.stderr,
      ...(duplicated.length === 0
        ? []
        : [
            `Yarn installed more than one copy of:\n${duplicated.join("\n")}`,
            "This happens when prisma and a package it depends on resolve a shared peer to different versions. Compare the ranges they list, starting with @prisma/management-api-sdk (docs/architecture/adrs/0004-engine-version-pinning.md).",
          ]),
    ].join("\n"),
  );
}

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
