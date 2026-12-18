#!/usr/bin/env node

/**
 * Moves `latest` for a `prisma` release and the ORM and Composer releases
 * it pins, in that order: the ORM, then Composer, then `prisma`. Each
 * move is that repository's own `publish.yml`, dispatched with
 * `promote-version` and waited for, so each keeps its own checks and its
 * own `npm-promote` approval. A failure stops the run, naming what
 * already moved; running again moves the rest, because a promotion of a
 * release already at `latest` changes nothing.
 *
 * A maintainer runs this on their own machine, signed in with `gh`: a
 * workflow's GITHUB_TOKEN cannot start workflows in another repository,
 * and a stored token that could would outlive the promotion. Each
 * dispatched run is logged in its own repository.
 *
 * A dry run (the default) starts the ORM's and Composer's dry runs. It
 * does not start `prisma`'s, which refuses until the ORM and Composer
 * releases are at `latest`.
 *
 * The ORM's promotion takes the ORM's release version, and Composer's
 * Composer's. This passes the versions `prisma` pins of
 * `@prisma/orm-toolchain` and `@prisma/composer-cli`, which are those
 * release versions while the toolchain is GA and has no patch release
 * of its own, and while Composer's packages share one version. If they
 * differ, that repository's promotion finds no such release and fails.
 *
 * Usage: pnpm promote-together <prisma version> [--no-dry-run]
 */

import { execFileSync } from "node:child_process";

const ORM_REPOSITORY = "prisma/orm";
const COMPOSER_REPOSITORY = "prisma/composer";
const SELF_REPOSITORY = "prisma/prisma-cli";
const WORKFLOW = "publish.yml";
const ORM_PACKAGE = "@prisma/orm-toolchain";
const COMPOSER_PACKAGE = "@prisma/composer-cli";
const POLL_ATTEMPTS = Number(process.env.POLL_ATTEMPTS ?? 24);
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS ?? 5000);
const RUN_URL = /https:\/\/github\.com\/[^\s]+\/actions\/runs\/(\d+)/;
/** The registry has taken six minutes to show a new version. */
const LATEST_ATTEMPTS = Number(process.env.LATEST_ATTEMPTS ?? 120);
const VERSION_PATTERN = /^\d+\.\d+\.\d+(-rc\.\d+)?$/;
const USAGE = "Usage: pnpm promote-together <prisma version> [--no-dry-run]";

function fail(message) {
  console.error(message);
  process.exit(1);
}

function capture(file, args) {
  return execFileSync(file, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
}

function show(file, args) {
  execFileSync(file, args, { stdio: "inherit" });
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function parseArgs(args) {
  const positional = args.filter((arg) => !arg.startsWith("--"));
  const flags = args.filter((arg) => arg.startsWith("--"));
  const unknown = flags.filter((flag) => flag !== "--no-dry-run");
  if (positional.length !== 1 || unknown.length > 0) {
    fail(USAGE);
  }
  return { version: positional[0], dryRun: !flags.includes("--no-dry-run") };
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

function listRuns(repository) {
  return JSON.parse(
    capture("gh", [
      "run",
      "list",
      "--repo",
      repository,
      "--workflow",
      WORKFLOW,
      "--event",
      "workflow_dispatch",
      "--branch",
      "main",
      "--json",
      "databaseId,url,displayTitle",
      "--limit",
      "20",
    ]),
  );
}

/** The title publish.yml's run-name gives a promotion. */
function promotionTitle(version, dryRun) {
  return `Promote ${version} to latest${dryRun ? " (dry run)" : ""}`;
}

/**
 * When gh prints no URL, the run the dispatch started: the one new run
 * titled as this promotion. Ordinary publish dispatches of the same
 * workflow have other titles. Another new promotion of the same version
 * could be someone else's, so two stop the promotion rather than guess.
 */
function findRun(repository, before, title) {
  for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
    const added = listRuns(repository).filter(
      (candidate) =>
        !before.has(candidate.databaseId) && candidate.displayTitle === title,
    );
    if (added.length === 1) {
      return added[0];
    }
    if (added.length > 1) {
      fail(
        `Started ${repository}'s ${WORKFLOW}, and found ${added.length} new runs titled "${title}": ${added.map((candidate) => candidate.url).join(", ")}. Check them by hand.`,
      );
    }
    sleep(POLL_INTERVAL_MS);
  }
  return undefined;
}

/** `prisma`'s promotion refuses until the registry reports the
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
      listRuns(step.repository).map((existing) => existing.databaseId),
    );
    dispatched = capture("gh", [
      "workflow",
      "run",
      WORKFLOW,
      "--repo",
      step.repository,
      "--ref",
      "main",
      "-f",
      `promote-version=${step.version}`,
      "-f",
      `dry-run=${dryRun}`,
    ]);
  } catch {
    fail(
      `Could not start ${step.repository}'s ${WORKFLOW}. Check that \`gh auth status\` shows a login that can run workflows there. ${movedSoFar(moved, dryRun)}`,
    );
  }
  const started =
    startedRun(dispatched) ??
    findRun(step.repository, before, promotionTitle(step.version, dryRun));
  if (started === undefined) {
    fail(
      `Started ${step.repository}'s ${WORKFLOW}, but could not find its run. ${movedSoFar(moved, dryRun)}`,
    );
  }
  console.log(
    dryRun
      ? `Waiting for ${started.url}`
      : `Waiting for ${started.url}. Approve its npm-promote deployment there when GitHub asks.`,
  );
  try {
    show("gh", [
      "run",
      "watch",
      String(started.databaseId),
      "--repo",
      step.repository,
      "--exit-status",
    ]);
  } catch {
    fail(
      dryRun
        ? `${step.repository}'s dry run failed: ${started.url}. A dry run moves nothing.`
        : `${step.repository}'s promotion failed: ${started.url}. It may have moved some tags before it failed; its log says which. ${moved.length === 0 ? "" : `Promoted before it: ${moved.join(", ")}. `}Run the command again to finish; promoting a release already at latest changes nothing.`,
    );
  }
  moved.push(`${step.name} ${step.version}`);
}

const { version, dryRun } = parseArgs(process.argv.slice(2));

if (!VERSION_PATTERN.test(version)) {
  fail(`"${version}" is not a release version, such as 8.0.0-rc.43 or 8.4.1.`);
}

const { orm, composer } = pinnedVersions(version);
const moved = [];
promote(
  { name: "the ORM", repository: ORM_REPOSITORY, version: orm },
  dryRun,
  moved,
);
promote(
  { name: "Composer", repository: COMPOSER_REPOSITORY, version: composer },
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
    { name: "prisma", repository: SELF_REPOSITORY, version },
    dryRun,
    moved,
  );
  console.log(`Promoted ${moved.join(", ")}.`);
}
