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

const DISPATCH_PREFIX = /^gh workflow run promote.yml /;
const FAILED_AT_COMPOSER = /prisma\/composer's promote.yml failed/;
const ORM_ALREADY_MOVED = /Already promoted: the ORM 8\.4\.0/;
const NO_TOKEN = /PRODUCT_PROMOTE_TOKEN is not set/;
const NOT_ON_NPM = /prisma 8\.4\.1 is not on npm/;
const NOT_A_RELEASE = /not a release version/;
const TWO_RUNS = /found 2 new promote.yml runs/;
const NO_RUN = /could not find its run/;
const BOTH_ALREADY_MOVED =
  /Already promoted: the ORM 8\.4\.0, Composer 0\.44\.0/;
const ORM_NOT_LATEST = /@prisma\/orm-toolchain@8\.4\.0 at latest yet/;

const script = new URL("./promote-together.mjs", import.meta.url).pathname;

/**
 * Runs the script against stand-in `npm` and `gh` that log their calls.
 * Before any dispatch, `gh run list` reports one older run. After it,
 * `runs` decides what is new: "one", "two" or "none". `failing` names a repository whose promote run fails.
 * `latest` is what npm reports at `latest` for every package.
 */
function promote(
  env,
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
        `echo "npm $* tokens=$PRODUCT_PROMOTE_TOKEN$SELF_TOKEN$GH_TOKEN" >> "${calls}"`,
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
        `echo "gh $* token=$GH_TOKEN" >> "${calls}"`,
        `if [ "$1 $2" = "workflow run" ]; then touch "${dir}/dispatched-\${5////_}"; fi`,
        'if [ "$1 $2" = "run list" ]; then',
        `  if [ ! -f "${dir}/dispatched-\${4////_}" ]; then echo '[{"databaseId":6,"url":"https://run/6"}]'; exit 0; fi`,
        `  case "${runs}" in`,
        `    one) echo '[{"databaseId":7,"url":"https://run/7"},{"databaseId":6,"url":"https://run/6"}]';;`,
        `    two) echo '[{"databaseId":8,"url":"https://run/8"},{"databaseId":7,"url":"https://run/7"},{"databaseId":6,"url":"https://run/6"}]';;`,
        `    none) echo '[{"databaseId":6,"url":"https://run/6"}]';;`,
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
    const result = spawnSync("node", [script], {
      encoding: "utf8",
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        GITHUB_REPOSITORY: "prisma/prisma-cli",
        POLL_ATTEMPTS: "2",
        POLL_INTERVAL_MS: "1",
        LATEST_ATTEMPTS: "2",
        ...env,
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

const REAL = {
  VERSION: "8.4.1",
  DRY_RUN: "false",
  PRODUCT_PROMOTE_TOKEN: "products",
  SELF_TOKEN: "self",
};

describe("promote-together", () => {
  it("promotes the ORM, then Composer, then prisma, each with its own token", () => {
    const result = promote(REAL);

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(dispatches(result.calls), [
      "--repo prisma/orm --ref main -f version=8.4.0 -f dry-run=false token=products",
      "--repo prisma/composer --ref main -f version=0.44.0 -f dry-run=false token=products",
      "--repo prisma/prisma-cli --ref main -f version=8.4.1 -f dry-run=false token=self",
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

  it("gives npm neither token", () => {
    const result = promote(REAL);

    const npm = result.calls.filter((call) => call.startsWith("npm "));
    assert.ok(npm.length > 0);
    assert.ok(npm.every((call) => call.endsWith("tokens=")));
  });

  it("a dry run checks the ORM and Composer and starts no prisma promotion", () => {
    const result = promote({ ...REAL, DRY_RUN: "true" });

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(dispatches(result.calls), [
      "--repo prisma/orm --ref main -f version=8.4.0 -f dry-run=true token=products",
      "--repo prisma/composer --ref main -f version=0.44.0 -f dry-run=true token=products",
    ]);
  });

  it("stops at a failed promotion and names what already moved", () => {
    const result = promote(REAL, { failing: "prisma/composer" });

    assert.equal(result.status, 1);
    assert.equal(dispatches(result.calls).length, 2);
    assert.match(result.stderr, FAILED_AT_COMPOSER);
    assert.match(result.stderr, ORM_ALREADY_MOVED);
  });

  it("does not start prisma's until npm reports the others at latest", () => {
    const result = promote(REAL, { latest: "0.43.0" });

    assert.equal(result.status, 1);
    assert.equal(dispatches(result.calls).length, 2);
    assert.match(result.stderr, ORM_NOT_LATEST);
    assert.match(result.stderr, BOTH_ALREADY_MOVED);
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

  it("refuses without the products token, before anything starts", () => {
    const result = promote({ ...REAL, PRODUCT_PROMOTE_TOKEN: "" });

    assert.equal(result.status, 1);
    assert.match(result.stderr, NO_TOKEN);
    assert.deepEqual(result.calls, []);
  });

  it("refuses a release that is not on npm", () => {
    const result = promote(REAL, { missing: true });

    assert.equal(result.status, 1);
    assert.match(result.stderr, NOT_ON_NPM);
    assert.equal(dispatches(result.calls).length, 0);
  });

  it("refuses something that is not a release version", () => {
    const result = promote({ ...REAL, VERSION: "8.4.1-dev.3" });

    assert.equal(result.status, 1);
    assert.match(result.stderr, NOT_A_RELEASE);
  });
});
