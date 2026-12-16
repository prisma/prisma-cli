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

const script = new URL("./promote-together.mjs", import.meta.url).pathname;

// Runs the script against stand-in `npm` and `gh` that log their calls.
// `failing` names a repository whose promote run fails.
function promote(env, { failing, missing = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "promote-together-"));
  try {
    const calls = join(dir, "calls");
    writeFileSync(
      join(dir, "npm"),
      [
        "#!/bin/bash",
        `echo "npm $*" >> "${calls}"`,
        missing ? "exit 1" : "",
        'echo \'{"@prisma/orm-toolchain":"8.4.0","@prisma/composer-cli":"0.44.0"}\'',
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "gh"),
      [
        "#!/bin/bash",
        `echo "gh $* token=$GH_TOKEN" >> "${calls}"`,
        'if [ "$1 $2" = "run list" ]; then',
        '  echo \'[{"databaseId":7,"createdAt":"2999-01-01T00:00:00Z","url":"https://run/7"}]\'',
        "fi",
        `if [ "$1 $2" = "run watch" ] && [ "$5" = "${failing ?? "none"}" ]; then exit 1; fi`,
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
        FIND_RUN_INTERVAL_MS: "1",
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
  PRODUCTS_TOKEN: "products",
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

  it("refuses without the products token, before anything starts", () => {
    const result = promote({ ...REAL, PRODUCTS_TOKEN: "" });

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
