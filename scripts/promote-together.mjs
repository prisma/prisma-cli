#!/usr/bin/env node

/**
 * Moves `latest` for a `prisma` release and the ORM and Composer releases
 * it pins, in that order: the ORM, then Composer, then `prisma`. Each
 * move is that repository's own `promote.yml`, started here and waited
 * for, so each keeps its own checks and its own npm token. A failure
 * stops the run, naming what already moved; running again moves the
 * rest, because a promotion of a release already at `latest` changes
 * nothing.
 *
 * A dry run starts the ORM's and Composer's dry runs. It does not start
 * `prisma`'s, which refuses until the ORM and Composer releases are at
 * `latest`.
 *
 * Environment: VERSION (the `prisma` release), DRY_RUN ("true" or
 * "false"), PRODUCTS_TOKEN (Actions write on prisma/orm and
 * prisma/composer), SELF_TOKEN (this run's GITHUB_TOKEN),
 * GITHUB_REPOSITORY.
 */

import { execFileSync } from "node:child_process";

const ORM_REPOSITORY = "prisma/orm";
const COMPOSER_REPOSITORY = "prisma/composer";
const ORM_PACKAGE = "@prisma/orm-toolchain";
const COMPOSER_PACKAGE = "@prisma/composer-cli";
const FIND_RUN_ATTEMPTS = Number(process.env.FIND_RUN_ATTEMPTS ?? 24);
const FIND_RUN_INTERVAL_MS = Number(process.env.FIND_RUN_INTERVAL_MS ?? 5000);
const VERSION_PATTERN = /^\d+\.\d+\.\d+(-rc\.\d+)?$/;

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

function run(file, args, token) {
  return execFileSync(file, args, {
    encoding: "utf8",
    env:
      token === undefined ? process.env : { ...process.env, GH_TOKEN: token },
    stdio: ["ignore", "pipe", "inherit"],
  });
}

function pinnedVersions(version) {
  let dependencies;
  try {
    dependencies = JSON.parse(
      run("npm", ["view", `prisma@${version}`, "dependencies", "--json"]),
    );
  } catch {
    fail(`prisma ${version} is not on npm, so there is nothing to promote.`);
  }
  const orm = dependencies[ORM_PACKAGE];
  const composer = dependencies[COMPOSER_PACKAGE];
  if (orm === undefined || composer === undefined) {
    fail(
      `prisma ${version} does not pin both ${ORM_PACKAGE} and ${COMPOSER_PACKAGE}.`,
    );
  }
  return { orm, composer };
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function findRun(repository, startedAt, token) {
  for (let attempt = 0; attempt < FIND_RUN_ATTEMPTS; attempt++) {
    const runs = JSON.parse(
      run(
        "gh",
        [
          "run",
          "list",
          "--repo",
          repository,
          "--workflow",
          "promote.yml",
          "--event",
          "workflow_dispatch",
          "--json",
          "databaseId,createdAt,url",
          "--limit",
          "10",
        ],
        token,
      ),
    );
    const started = runs
      .filter((candidate) => candidate.createdAt >= startedAt)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    if (started.length > 0) {
      return started[0];
    }
    sleep(FIND_RUN_INTERVAL_MS);
  }
  return undefined;
}

function promote(step, dryRun, moved) {
  const startedAt = new Date(Date.now() - 1000).toISOString();
  console.log(
    `Promoting ${step.name} ${step.version} in ${step.repository}${dryRun ? " (dry run)" : ""}`,
  );
  run(
    "gh",
    [
      "workflow",
      "run",
      "promote.yml",
      "--repo",
      step.repository,
      "--ref",
      "main",
      "-f",
      `version=${step.version}`,
      "-f",
      `dry-run=${dryRun}`,
    ],
    step.token,
  );
  const started = findRun(step.repository, startedAt, step.token);
  if (started === undefined) {
    fail(
      `Started ${step.repository}'s promote.yml, but could not find its run. ${movedSoFar(moved)}`,
    );
  }
  try {
    run(
      "gh",
      [
        "run",
        "watch",
        String(started.databaseId),
        "--repo",
        step.repository,
        "--exit-status",
      ],
      step.token,
    );
  } catch {
    fail(
      `${step.repository}'s promote.yml failed: ${started.url}. ${movedSoFar(moved)}`,
    );
  }
  moved.push(`${step.name} ${step.version}`);
}

function movedSoFar(moved) {
  return moved.length === 0
    ? "Nothing was promoted."
    : `Already promoted: ${moved.join(", ")}. Run again to promote the rest.`;
}

const version = process.env.VERSION ?? "";
const dryRun = process.env.DRY_RUN !== "false";
const productsToken = process.env.PRODUCTS_TOKEN ?? "";
const selfToken = process.env.SELF_TOKEN ?? "";
const self = process.env.GITHUB_REPOSITORY ?? "prisma/prisma-cli";

if (!VERSION_PATTERN.test(version)) {
  fail(`"${version}" is not a release version, such as 8.0.0-rc.43 or 8.4.1.`);
}
if (productsToken === "") {
  fail(
    "PRODUCT_PROMOTE_TOKEN is not set. It is a fine-grained token with Actions write on prisma/orm and prisma/composer only, so this run can start their promote.yml; see docs/oss/versioning.md.",
  );
}

const { orm, composer } = pinnedVersions(version);
const steps = [
  {
    name: "the ORM",
    repository: ORM_REPOSITORY,
    version: orm,
    token: productsToken,
  },
  {
    name: "Composer",
    repository: COMPOSER_REPOSITORY,
    version: composer,
    token: productsToken,
  },
  ...(dryRun
    ? []
    : [{ name: "prisma", repository: self, version, token: selfToken }]),
];
const moved = [];
for (const step of steps) {
  promote(step, dryRun, moved);
}
console.log(
  dryRun
    ? `The ORM ${orm} and Composer ${composer} dry runs passed. prisma ${version} is checked in the real run, once they are at latest.`
    : `Promoted ${moved.join(", ")}.`,
);
