#!/usr/bin/env node

/**
 * Moves `latest` for a `prisma` release and the ORM and Composer releases
 * it pins. Each move is that repository's own `publish.yml`, dispatched
 * with `promote-version`, so each keeps its own checks and its own
 * `npm-promote` approval. All three start at once, so a maintainer can
 * approve them together, in any order. `latest` still moves for the ORM,
 * then Composer, then `prisma`, because Composer's and `prisma`'s runs
 * wait, after their approval, until the versions they pin are `latest`.
 *
 * This prints the three links, says when all three have passed their
 * checks and can be approved, and follows them until all have finished or
 * one has failed. Rerunning a failed run's failed jobs moves the rest,
 * because a promotion of a release already at `latest` changes nothing.
 *
 * A maintainer runs this on their own machine, signed in with `gh`: a
 * workflow's GITHUB_TOKEN cannot start workflows in another repository,
 * and a stored token that could would outlive the promotion. Each
 * dispatched run is logged in its own repository.
 *
 * A dry run (the default) starts the three dry runs, which move nothing
 * and say which moves would wait.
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
const WATCH_INTERVAL_MS = Number(process.env.WATCH_INTERVAL_MS ?? 10_000);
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

/** For a search that goes on: a failed listing is one that shows nothing new. */
function newestRuns(repository) {
  try {
    return listRuns(repository);
  } catch {
    return [];
  }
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
function findRun(repository, before, title, started, dryRun) {
  for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
    const added = newestRuns(repository).filter(
      (candidate) =>
        !before.has(candidate.databaseId) && candidate.displayTitle === title,
    );
    if (added.length === 1) {
      return added[0];
    }
    if (added.length > 1) {
      fail(
        `Started ${repository}'s ${WORKFLOW}, and found ${added.length} new runs titled "${title}": ${added.map((candidate) => candidate.url).join(", ")}. Check them by hand${dryRun ? "" : ": each moves latest if it is approved"}. ${alreadyStarted(started, dryRun)}`,
      );
    }
    sleep(POLL_INTERVAL_MS);
  }
  return undefined;
}

/** A repository runs one real promotion at a time, so a new one queues behind an old one. */
const BEFORE_RUNNING_AGAIN =
  "Before running this command again, approve, reject or cancel every one that has not finished, since a new run cannot start behind it:";

const describe = ({ name, version, url }) => `  ${name} ${version}: ${url}`;

/** What a failure to start leaves behind: earlier runs, which can still be approved. */
function alreadyStarted(started, dryRun) {
  if (started.length === 0) return "";
  return [
    dryRun
      ? "These dry runs had started, and move nothing:"
      : `These had started, and each moves latest if it is approved. ${BEFORE_RUNNING_AGAIN}`,
    ...started.map(describe),
  ].join("\n");
}

const workflowPage = (repository) =>
  `https://github.com/${repository}/actions/workflows/${WORKFLOW}`;

function start(step, dryRun, started) {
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
      `Could not start ${step.repository}'s ${WORKFLOW}. Check that \`gh auth status\` shows a login that can run workflows there, and at ${workflowPage(step.repository)} that no run did start. ${alreadyStarted(started, dryRun)}`,
    );
  }
  const run =
    startedRun(dispatched) ??
    findRun(
      step.repository,
      before,
      promotionTitle(step.version, dryRun),
      started,
      dryRun,
    );
  if (run === undefined) {
    fail(
      `Started ${step.repository}'s ${WORKFLOW}, but could not find its run${dryRun ? "" : ", which moves latest if it is approved"}. Look for it at ${workflowPage(step.repository)}. ${alreadyStarted(started, dryRun)}`,
    );
  }
  return { ...step, ...run };
}

function readRun({ databaseId, repository }) {
  try {
    return JSON.parse(
      capture("gh", [
        "run",
        "view",
        String(databaseId),
        "--repo",
        repository,
        "--json",
        "status,conclusion,jobs",
      ]),
    );
  } catch {
    return undefined;
  }
}

/** Reads a run again when GitHub does not answer, so that is not taken for a failure. */
function stateOf(run, runs) {
  for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
    const state = readRun(run);
    if (state !== undefined) return state;
    sleep(POLL_INTERVAL_MS);
  }
  return fail(
    `Could not read ${run.url}, so stopped following. The runs go on without this command:\n${runs.map(describe).join("\n")}`,
  );
}

/** The job that runs before the approval. prisma/orm and prisma/composer must keep the same name. */
const CHECK_JOB = "Check the promotion";

/** Read from the job too, since an approval can come between two reads of a run. */
const passedCheck = ({ status, jobs }) =>
  status === "waiting" ||
  jobs.some(
    ({ name, conclusion }) => name === CHECK_JOB && conclusion === "success",
  );
const succeeded = ({ status, conclusion }) =>
  status === "completed" && conclusion === "success";
const failed = ({ status, conclusion }) =>
  status === "completed" && conclusion !== "success";

function section(title, runs) {
  return runs.length === 0 ? [] : [title, ...runs.map(describe)];
}

/** Reads every run once more, since the others went on while one failed. */
function reportFailure(runs) {
  const states = new Map(runs.map((run) => [run, stateOf(run, runs)]));
  const those = (matches) => runs.filter((run) => matches(states.get(run)));
  const failures = those(failed);
  const unfinished = those(({ status }) => status !== "completed");
  const orm = unfinished.find(
    ({ repository }) => repository === ORM_REPOSITORY,
  );
  fail(
    [
      ...section(
        "Failed. Each may have moved some tags first; its log says which:",
        failures,
      ),
      ...section("Promoted:", those(succeeded)),
      ...section(
        "Not finished, and not stopped. Once approved, Composer and prisma wait for the versions they pin, and fail without moving anything if those do not become latest within an hour:",
        unfinished,
      ),
      ...(orm === undefined
        ? []
        : [
            "Do not approve the ORM until the failure is fixed: it waits for nothing, and moves latest at once.",
          ]),
      "To finish, fix the cause and rerun the failed jobs; packages already at latest are left alone:",
      ...failures.map(
        ({ databaseId, repository }) =>
          `  gh run rerun ${databaseId} --failed --repo ${repository}`,
      ),
      "Or run this command again, once every run above has finished or been cancelled: a new run cannot start behind an old one.",
    ].join("\n"),
  );
}

function progressOf({ status, conclusion }, dryRun) {
  if (status === "completed") {
    if (conclusion !== "success") return `failed (${conclusion})`;
    return dryRun ? "dry run passed" : "promoted";
  }
  if (status === "waiting") return "checked, waiting for approval";
  if (status === "pending") {
    return "queued; if an earlier promotion in its repository has not finished, approve, reject or cancel that one";
  }
  return status.replaceAll("_", " ");
}

const APPROVE =
  "All three have passed their checks. Approve the npm-promote deployment of each, in any order:";

/** Follows every run at once, so a failure shows whichever run it is in. */
function follow(runs, dryRun) {
  const states = new Map();
  const read = (run) => {
    const state = stateOf(run, runs);
    const news = progressOf(state, dryRun);
    if (!states.has(run) || news !== progressOf(states.get(run), dryRun)) {
      console.log(`${run.name} ${run.version}: ${news}`);
    }
    states.set(run, state);
  };
  const unfinished = () =>
    runs.filter((run) => states.get(run)?.status !== "completed");
  let announced = false;
  while (unfinished().length > 0) {
    for (const run of unfinished()) read(run);
    if (!dryRun && [...states.values()].some(failed)) reportFailure(runs);
    if (!dryRun && !announced && [...states.values()].every(passedCheck)) {
      announced = true;
      console.log(["", ...section(APPROVE, runs), ""].join("\n"));
    }
    if (unfinished().length > 0) sleep(WATCH_INTERVAL_MS);
  }
  const failures = runs.filter((run) => failed(states.get(run)));
  if (failures.length > 0) {
    fail(
      section("These dry runs failed. A dry run moves nothing:", failures).join(
        "\n",
      ),
    );
  }
}

const { version, dryRun } = parseArgs(process.argv.slice(2));

if (!VERSION_PATTERN.test(version)) {
  fail(`"${version}" is not a release version, such as 8.0.0-rc.43 or 8.4.1.`);
}

const { orm, composer } = pinnedVersions(version);
const steps = [
  { name: "the ORM", repository: ORM_REPOSITORY, version: orm },
  { name: "Composer", repository: COMPOSER_REPOSITORY, version: composer },
  { name: "prisma", repository: SELF_REPOSITORY, version },
];
const runs = [];
for (const step of steps) {
  console.log(
    `Starting ${step.repository}'s promotion of ${step.version}${dryRun ? " (dry run)" : ""}`,
  );
  runs.push(start(step, dryRun, runs));
}
console.log(
  [
    "",
    dryRun
      ? "Started three dry runs:"
      : "Started all three. Approve none until this says that all have passed their checks:",
    ...runs.map(describe),
    "",
  ].join("\n"),
);
follow(runs, dryRun);
console.log(
  dryRun
    ? "All three dry runs passed. Their logs say which moves would wait, and for what."
    : `Promoted ${runs.map((run) => `${run.name} ${run.version}`).join(", ")}.`,
);
