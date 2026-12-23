import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const DISPATCH_PREFIX = /^gh workflow run publish\.yml /;
const FAILED_AT_COMPOSER =
  /prisma\/composer's promotion failed: https:\/\/run\/7\. It may have moved some tags before it failed; its log says which\./;
const ORM_PROMOTED = /Promoted:\n {2}the ORM 8\.4\.0: https:\/\/run\/7\n/;
const PRISMA_STILL_WAITS =
  /not stopped\. Once approved, each still waits for the versions it pins.*\n {2}prisma 8\.4\.1: https:\/\/run\/7\n/;
const COULD_NOT_START = /Could not start prisma\/composer's publish\.yml/;
const ORM_HAD_STARTED =
  /each moves latest if it is approved:\n {2}the ORM 8\.4\.0: https:\/\/run\/7/;
const STOPPED_FOLLOWING =
  /Could not read https:\/\/run\/7, so stopped following/;
const USAGE = /Usage: pnpm promote-together <prisma version> \[--no-dry-run\]/;
const NOT_ON_NPM = /prisma 8\.4\.1 is not on npm/;
const NOT_A_RELEASE = /not a release version/;
const TWO_RUNS = /found 2 new runs titled "Promote 8\.4\.0 to latest"/;
const NO_RUN = /could not find its run/;

const script = new URL("./promote-together.mjs", import.meta.url).pathname;

/**
 * Runs the script against stand-in `npm` and `gh` that log their calls.
 * Before any dispatch, `gh run list` reports one older run. After it,
 * `runs` decides what is new: "one" promotion, "two" promotions, "none",
 * or "publishFirst", an ordinary publish run listed before the one
 * promotion. `failing` names a repository whose promotion run fails, and
 * `refusing` one whose run cannot be started. A run reads as waiting for
 * approval first and as finished from the next read on; `unreadable`
 * makes that many reads fail before it.
 */
function promote(
  args,
  {
    failing = "none",
    missing = false,
    runs = "one",
    refusing = "none",
    unreadable = 0,
    printsUrl = "no",
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "promote-together-"));
  try {
    const calls = join(dir, "calls");
    writeFileSync(
      join(dir, "npm"),
      [
        "#!/usr/bin/env bash",
        `echo "npm $*" >> "${calls}"`,
        missing ? "exit 1" : "",
        'echo \'{"@prisma/orm-toolchain":"8.4.0","@prisma/composer-cli":"0.44.0"}\'',
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "gh"),
      [
        "#!/usr/bin/env bash",
        `echo "gh $*" >> "${calls}"`,
        `if [ "$1 $2 $5" = "workflow run ${refusing}" ]; then exit 1; fi`,
        'if [ "$1 $2" = "workflow run" ]; then',
        '  title="Promote $' + '{9#promote-version=} to latest"',
        '  [ "$' + '{11#dry-run=}" = true ] && title="$title (dry run)"',
        `  echo "$title" > "${dir}/dispatched-\${5////_}"`,
        "fi",
        'if [ "$1 $2" = "run list" ]; then',
        `  old='{"databaseId":6,"url":"https://run/6","displayTitle":"Publish to npm"}'`,
        `  if [ ! -f "${dir}/dispatched-\${4////_}" ]; then echo "[$old]"; exit 0; fi`,
        `  title="$(cat "${dir}/dispatched-\${4////_}")"`,
        `  run() { printf '{"databaseId":%s,"url":"https://run/%s","displayTitle":"%s"}' "$1" "$1" "$2"; }`,
        `  case "${runs}" in`,
        `    one) echo "[$(run 7 "$title"),$old]";;`,
        `    two) echo "[$(run 8 "$title"),$(run 7 "$title"),$old]";;`,
        `    publishFirst) echo "[$(run 9 "Publish to npm"),$(run 7 "$title"),$old]";;`,
        `    none) echo "[$old]";;`,
        "  esac",
        "  exit 0",
        "fi",
        `if [ "$1 $2" = "workflow run" ] && [ "${printsUrl}" = yes ]; then echo "https://github.com/$5/actions/runs/42"; fi`,
        'if [ "$1 $2" = "run view" ]; then',
        `  reads="${dir}/reads-\${5////_}"; echo >> "$reads"; n=$(wc -l < "$reads")`,
        `  [ "$n" -le ${unreadable} ] && exit 1`,
        `  if [ "$n" = ${unreadable + 1} ]; then echo '{"status":"waiting","conclusion":""}'; exit 0; fi`,
        `  if [ "$5" = "${failing}" ]; then conclusion=failure; else conclusion=success; fi`,
        `  printf '{"status":"completed","conclusion":"%s"}' "$conclusion"`,
        "  exit 0",
        "fi",
        "exit 0",
      ].join("\n"),
    );
    chmodSync(join(dir, "npm"), 0o755);
    chmodSync(join(dir, "gh"), 0o755);
    const result = spawnSync("node", [script, ...args], {
      encoding: "utf8",
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        POLL_ATTEMPTS: "2",
        POLL_INTERVAL_MS: "1",
        WATCH_INTERVAL_MS: "1",
      },
    });
    let logged = [];
    try {
      logged = readFileSync(calls, "utf8").trim().split("\n");
    } catch {}
    return { ...result, calls: logged };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const dispatches = (calls) =>
  calls
    .filter((call) => call.startsWith("gh workflow run"))
    .map((call) => call.replace(DISPATCH_PREFIX, ""));

const ALL_THREE = (dryRun) => [
  `--repo prisma/orm --ref main -f promote-version=8.4.0 -f dry-run=${dryRun}`,
  `--repo prisma/composer --ref main -f promote-version=0.44.0 -f dry-run=${dryRun}`,
  `--repo prisma/prisma-cli --ref main -f promote-version=8.4.1 -f dry-run=${dryRun}`,
];

const REAL = ["8.4.1", "--no-dry-run"];

describe("promote-together", () => {
  it("starts all three through their own publish.yml and prints the links together, before following any", () => {
    const result = promote(REAL);

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(dispatches(result.calls), ALL_THREE(false));
    const lastStart = result.calls.findLastIndex((call) =>
      call.startsWith("gh workflow run"),
    );
    const firstRead = result.calls.findIndex((call) =>
      call.startsWith("gh run view"),
    );
    assert.ok(lastStart < firstRead);
    assert.ok(
      result.stdout.includes(
        [
          "  the ORM 8.4.0: https://run/7",
          "  Composer 0.44.0: https://run/7",
          "  prisma 8.4.1: https://run/7",
        ].join("\n"),
      ),
      result.stdout,
    );
    assert.ok(
      result.stdout.endsWith(
        "Promoted the ORM 8.4.0, Composer 0.44.0, prisma 8.4.1.\n",
      ),
    );
  });

  it("follows the run the dispatch reports, without searching for it", () => {
    const result = promote(REAL, { printsUrl: "yes", runs: "two" });

    assert.equal(result.status, 0, result.stderr);
    assert.ok(
      result.calls.some((call) =>
        call.startsWith("gh run view 42 --repo prisma/composer"),
      ),
    );
  });

  it("a dry run, the default, starts all three dry runs", () => {
    const result = promote(["8.4.1"]);

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(dispatches(result.calls), ALL_THREE(true));
  });

  it("stops at a failed promotion, and says what moved and what still waits", () => {
    const result = promote(REAL, { failing: "prisma/composer" });

    assert.equal(result.status, 1);
    assert.match(result.stderr, FAILED_AT_COMPOSER);
    assert.match(result.stderr, ORM_PROMOTED);
    assert.match(result.stderr, PRISMA_STILL_WAITS);
  });

  it("when one cannot be started, names those that had, since they can still be approved", () => {
    const result = promote(REAL, { refusing: "prisma/composer" });

    assert.equal(result.status, 1);
    assert.equal(dispatches(result.calls).length, 2);
    assert.match(result.stderr, COULD_NOT_START);
    assert.match(result.stderr, ORM_HAD_STARTED);
  });

  it("reads a run again when GitHub does not answer, and gives up without calling it failed", () => {
    assert.equal(promote(REAL, { unreadable: 1 }).status, 0);

    const result = promote(REAL, { unreadable: 99 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, STOPPED_FOLLOWING);
  });

  it("follows its own promotion, not an ordinary publish run started meanwhile", () => {
    const result = promote(REAL, { runs: "publishFirst" });

    assert.equal(result.status, 0, result.stderr);
    assert.ok(
      result.calls.some((call) =>
        call.startsWith("gh run view 7 --repo prisma/orm"),
      ),
    );
    assert.ok(!result.calls.some((call) => call.startsWith("gh run view 9")));
  });

  it("finds a dry run by its dry-run title", () => {
    const result = promote(["8.4.1"]);

    assert.equal(result.status, 0, result.stderr);
    assert.ok(
      result.calls.some((call) =>
        call.startsWith("gh run view 7 --repo prisma/composer"),
      ),
    );
  });

  it("stops rather than guess between two runs started together", () => {
    const result = promote(REAL, { runs: "two" });

    assert.equal(result.status, 1);
    assert.match(result.stderr, TWO_RUNS);
    assert.ok(!result.calls.some((call) => call.includes("run view")));
  });

  it("stops when no new run appears, whatever ran before", () => {
    const result = promote(REAL, { runs: "none" });

    assert.equal(result.status, 1);
    assert.match(result.stderr, NO_RUN);
    assert.ok(!result.calls.some((call) => call.includes("run view")));
  });

  for (const args of [[], ["8.4.1", "--dry-run=false"], ["8.4.1", "8.4.2"]]) {
    it(`prints the usage for ${JSON.stringify(args)}, before anything starts`, () => {
      const result = promote(args);

      assert.equal(result.status, 1);
      assert.match(result.stderr, USAGE);
      assert.deepEqual(result.calls, []);
    });
  }

  it("refuses a release that is not on npm", () => {
    const result = promote(REAL, { missing: true });

    assert.equal(result.status, 1);
    assert.match(result.stderr, NOT_ON_NPM);
    assert.equal(dispatches(result.calls).length, 0);
  });

  it("refuses something that is not a release version", () => {
    const result = promote(["8.4.1-dev.3", "--no-dry-run"]);

    assert.equal(result.status, 1);
    assert.match(result.stderr, NOT_A_RELEASE);
  });
});
