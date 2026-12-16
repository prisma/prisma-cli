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
 * The ORM's promote.yml takes the ORM's release version, and Composer's
 * Composer's. This passes the versions `prisma` pins of
 * `@prisma/orm-toolchain` and `@prisma/composer-cli`, which are those
 * release versions while the toolchain is GA and has no patch release
 * of its own, and while Composer's packages share one version. If they
 * differ, that repository's promote.yml finds no such release and fails.
 *
 * Environment: VERSION (the `prisma` release), DRY_RUN ("true" or
 * "false"), PRODUCT_PROMOTE_TOKEN (Actions write on prisma/orm and
 * prisma/composer), SELF_TOKEN (this run's GITHUB_TOKEN),
 * GITHUB_REPOSITORY.
 */

import { execFileSync } from "node:child_process";

const ORM_REPOSITORY = "prisma/orm";
const COMPOSER_REPOSITORY = "prisma/composer";
const ORM_PACKAGE = "@prisma/orm-toolchain";
const COMPOSER_PACKAGE = "@prisma/composer-cli";
const POLL_ATTEMPTS = Number(process.env.POLL_ATTEMPTS ?? 24);
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS ?? 5000);
const RUN_URL = /https:\/\/github\.com\/[^\s]+\/actions\/runs\/(\d+)/;
/** The registry has taken six minutes to show a new version. */
const LATEST_ATTEMPTS = Number(process.env.LATEST_ATTEMPTS ?? 120);
const VERSION_PATTERN = /^\d+\.\d+\.\d+(-rc\.\d+)?$/;

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

/** Neither token reaches a child, except as GH_TOKEN to `gh`. */
function childEnv(token) {
  const { PRODUCT_PROMOTE_TOKEN, SELF_TOKEN, GH_TOKEN, ...rest } = process.env;
  return token === undefined ? rest : { ...rest, GH_TOKEN: token };
}

function capture(file, args, token) {
  return execFileSync(file, args, {
    encoding: "utf8",
    env: childEnv(token),
    stdio: ["ignore", "pipe", "inherit"],
  });
}

function show(file, args, token) {
  execFileSync(file, args, { env: childEnv(token), stdio: "inherit" });
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function pinnedVersions(version) {
  let dependencies;
  try {
    dependencies = JSON.parse(
      capture("npm", ["view", `prisma@${version}`, "dependencies", "--json"]),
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

/** Recent versions of `gh workflow run` print the URL of the run they
 *  started, when GitHub returns it. */
function startedRun(output) {
  const match = output.match(RUN_URL);
  return match === null
    ? undefined
    : { databaseId: Number(match[1]), url: match[0] };
}

function listRuns(repository, token) {
  return JSON.parse(
    capture(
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
        "--branch",
        "main",
        "--json",
        "databaseId,url",
        "--limit",
        "20",
      ],
      token,
    ),
  );
}

/**
 * When gh prints no URL, the run the dispatch started: the one run that
 * was not listed before it. Another new run could be someone else's,
 * so two stop the promotion rather than guess.
 */
function findRun(repository, before, token) {
  for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
    const added = listRuns(repository, token).filter(
      (candidate) => !before.has(candidate.databaseId),
    );
    if (added.length === 1) {
      return added[0];
    }
    if (added.length > 1) {
      fail(
        `Started ${repository}'s promote.yml, and found ${added.length} new promote.yml runs: ${added.map((candidate) => candidate.url).join(", ")}. Check them by hand.`,
      );
    }
    sleep(POLL_INTERVAL_MS);
  }
  return undefined;
}

/** `prisma`'s promote.yml refuses until the registry reports the
 *  ORM and Composer releases at `latest`. */
function waitForLatest(name, version, moved) {
  for (let attempt = 0; attempt < LATEST_ATTEMPTS; attempt++) {
    try {
      if (
        capture("npm", ["view", name, "dist-tags.latest"]).trim() === version
      ) {
        return;
      }
    } catch {
      // The registry failed to answer; ask again.
    }
    sleep(POLL_INTERVAL_MS);
  }
  fail(
    `npm does not report ${name}@${version} at latest yet. ${movedSoFar(moved, false)}`,
  );
}

function movedSoFar(moved, dryRun) {
  if (dryRun) {
    return "A dry run moves nothing.";
  }
  return moved.length === 0
    ? "Nothing was promoted."
    : `Already promoted: ${moved.join(", ")}. Run again to promote the rest.`;
}

function promote(step, dryRun, moved) {
  console.log(
    `Promoting ${step.name} ${step.version} in ${step.repository}${dryRun ? " (dry run)" : ""}`,
  );
  let before;
  let dispatched;
  try {
    before = new Set(
      listRuns(step.repository, step.token).map(
        (existing) => existing.databaseId,
      ),
    );
    dispatched = capture(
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
  } catch {
    fail(
      `Could not start ${step.repository}'s promote.yml. Check that PRODUCT_PROMOTE_TOKEN has not expired. ${movedSoFar(moved, dryRun)}`,
    );
  }
  const started =
    startedRun(dispatched) ?? findRun(step.repository, before, step.token);
  if (started === undefined) {
    fail(
      `Started ${step.repository}'s promote.yml, but could not find its run. ${movedSoFar(moved, dryRun)}`,
    );
  }
  console.log(`Waiting for ${started.url}`);
  try {
    show(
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
      `${step.repository}'s promote.yml failed: ${started.url}. ${movedSoFar(moved, dryRun)}`,
    );
  }
  moved.push(`${step.name} ${step.version}`);
}

const version = process.env.VERSION ?? "";
const dryRun = process.env.DRY_RUN !== "false";
const productsToken = process.env.PRODUCT_PROMOTE_TOKEN ?? "";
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
const moved = [];
promote(
  {
    name: "the ORM",
    repository: ORM_REPOSITORY,
    version: orm,
    token: productsToken,
  },
  dryRun,
  moved,
);
promote(
  {
    name: "Composer",
    repository: COMPOSER_REPOSITORY,
    version: composer,
    token: productsToken,
  },
  dryRun,
  moved,
);
if (dryRun) {
  console.log(
    `The ORM ${orm} and Composer ${composer} dry runs passed. prisma ${version} is checked in the real run, once they are at latest.`,
  );
} else {
  waitForLatest(ORM_PACKAGE, orm, moved);
  waitForLatest(COMPOSER_PACKAGE, composer, moved);
  promote(
    { name: "prisma", repository: self, version, token: selfToken },
    dryRun,
    moved,
  );
  console.log(`Promoted ${moved.join(", ")}.`);
}
