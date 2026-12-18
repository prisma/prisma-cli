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
const FAILED_AT_COMPOSER = /prisma\/composer's promotion failed/;
const ORM_ALREADY_MOVED = /Promoted before it: the ORM 8\.4\.0\./;
const FAILED_AT_ORM =
  /prisma\/orm's promotion failed: https:\/\/run\/7\. It may have moved some tags before it failed; its log says which\. Run the command again to finish/;
const NOTHING_PROMOTED = /Nothing was promoted/;
const USAGE = /Usage: pnpm promote-together <prisma version> \[--no-dry-run\]/;
const NOT_ON_NPM = /prisma 8\.4\.1 is not on npm/;
const NOT_A_RELEASE = /not a release version/;
const TWO_RUNS = /found 2 new runs titled "Promote 8\.4\.0 to latest"/;
const NO_RUN = /could not find its run/;
const BOTH_ALREADY_MOVED =
  /Already promoted: the ORM 8\.4\.0, Composer 0\.44\.0/;
const ORM_NOT_LATEST = /@prisma\/orm-toolchain@8\.4\.0 at latest yet/;

const script = new URL("./promote-together.mjs", import.meta.url).pathname;

/**
 * Runs the script against stand-in `npm` and `gh` that log their calls.
 * Before any dispatch, `gh run list` reports one older run. After it,
 * `runs` decides what is new: "one" promotion, "two" promotions, "none",
 * or "publishFirst", an ordinary publish run listed before the one
 * promotion. `failing` names a repository whose promotion run fails.
 * `latest` is what npm reports at `latest` for every package.
 */
function promote(
  args,
  {
    failing = "none",
    missing = false,
    runs = "one",
    latest,
    printsUrl = "no",
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "promote-together-"));
  try {
    const calls = join(dir, "calls");
    writeFileSync(
      join(dir, "npm"),
      [
        "#!/bin/bash",
        `echo "npm $*" >> "${calls}"`,
        'if [ "$3" = dist-tags.latest ]; then',
        `  case "$2" in @prisma/orm-toolchain) echo "${latest ?? "8.4.0"}";; *) echo "${latest ?? "0.44.0"}";; esac`,
        "  exit 0",
        "fi",
        missing ? "exit 1" : "",
        'echo \'{"@prisma/orm-toolchain":"8.4.0","@prisma/composer-cli":"0.44.0"}\'',
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "gh"),
      [
        "#!/bin/bash",
        `echo "gh $*" >> "${calls}"`,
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
        `if [ "$1 $2" = "run watch" ] && [ "$5" = "${failing}" ]; then exit 1; fi`,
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
        LATEST_ATTEMPTS: "2",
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

const REAL = ["8.4.1", "--no-dry-run"];

describe("promote-together", () => {
  it("promotes the ORM, then Composer, then prisma, each through its own publish.yml", () => {
    const result = promote(REAL);

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(dispatches(result.calls), [
      "--repo prisma/orm --ref main -f promote-version=8.4.0 -f dry-run=false",
      "--repo prisma/composer --ref main -f promote-version=0.44.0 -f dry-run=false",
      "--repo prisma/prisma-cli --ref main -f promote-version=8.4.1 -f dry-run=false",
    ]);
    assert.ok(
      result.calls.some((call) =>
        call.startsWith("gh run watch 7 --repo prisma/orm"),
      ),
    );
  });

  it("watches the run the dispatch reports, without searching for it", () => {
    const result = promote(REAL, { printsUrl: "yes", runs: "two" });

    assert.equal(result.status, 0, result.stderr);
    assert.ok(
      result.calls.some((call) =>
        call.startsWith("gh run watch 42 --repo prisma/composer"),
      ),
    );
  });

  it("a dry run, the default, checks the ORM and Composer and starts no prisma promotion", () => {
    const result = promote(["8.4.1"]);

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(dispatches(result.calls), [
      "--repo prisma/orm --ref main -f promote-version=8.4.0 -f dry-run=true",
      "--repo prisma/composer --ref main -f promote-version=0.44.0 -f dry-run=true",
    ]);
  });

  it("stops at a failed promotion and names what already moved", () => {
    const result = promote(REAL, { failing: "prisma/composer" });

    assert.equal(result.status, 1);
    assert.equal(dispatches(result.calls).length, 2);
    assert.match(result.stderr, FAILED_AT_COMPOSER);
    assert.match(result.stderr, ORM_ALREADY_MOVED);
  });

  it("says a failed first promotion may have moved tags, links its run, and does not claim nothing moved", () => {
    const result = promote(REAL, { failing: "prisma/orm" });

    assert.equal(result.status, 1);
    assert.equal(dispatches(result.calls).length, 1);
    assert.match(result.stderr, FAILED_AT_ORM);
    assert.doesNotMatch(result.stderr, NOTHING_PROMOTED);
  });

  it("does not start prisma's until npm reports the others at latest", () => {
    const result = promote(REAL, { latest: "0.43.0" });

    assert.equal(result.status, 1);
    assert.equal(dispatches(result.calls).length, 2);
    assert.match(result.stderr, ORM_NOT_LATEST);
    assert.match(result.stderr, BOTH_ALREADY_MOVED);
  });

  it("follows its own promotion, not an ordinary publish run started meanwhile", () => {
    const result = promote(REAL, { runs: "publishFirst" });

    assert.equal(result.status, 0, result.stderr);
    assert.ok(
      result.calls.some((call) =>
        call.startsWith("gh run watch 7 --repo prisma/orm"),
      ),
    );
    assert.ok(!result.calls.some((call) => call.startsWith("gh run watch 9")));
  });

  it("finds a dry run by its dry-run title", () => {
    const result = promote(["8.4.1"]);

    assert.equal(result.status, 0, result.stderr);
    assert.ok(
      result.calls.some((call) =>
        call.startsWith("gh run watch 7 --repo prisma/composer"),
      ),
    );
  });

  it("stops rather than guess between two runs started together", () => {
    const result = promote(REAL, { runs: "two" });

    assert.equal(result.status, 1);
    assert.match(result.stderr, TWO_RUNS);
    assert.ok(!result.calls.some((call) => call.includes("run watch")));
  });

  it("stops when no new run appears, whatever ran before", () => {
    const result = promote(REAL, { runs: "none" });

    assert.equal(result.status, 1);
    assert.match(result.stderr, NO_RUN);
    assert.ok(!result.calls.some((call) => call.includes("run watch")));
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
