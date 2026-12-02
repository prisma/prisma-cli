#!/usr/bin/env node

// What must hold before promote.yml moves `latest` to a version: both CLI
// packages are on npm at it, it is not older than their current `latest`
// unless the promoter asked for that, and the ORM and Composer versions it
// pins are exactly `latest`, so `npm install prisma` gets a CLI that
// matches the products users install. A rollback (--allow-older) may pin
// older products, never newer ones.
//
// Usage: node scripts/check-promotion.mjs <version> [--allow-older]

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import {
  compareVersions,
  isPackageAbsent,
} from "./update-product-versions.mjs";

export const PROMOTED = ["prisma", "@prisma/cli"];

const RELEASE_VERSION = /^\d+\.\d+\.\d+(-rc\.[1-9]\d*)?$/;
const PRODUCT_PIN = /^@prisma\/(orm|composer)/;

/**
 * Every reason not to promote. Pure; exported for tests.
 *
 * @param {{
 *   version: string;
 *   allowOlder: boolean;
 *   cli: Record<string, { published: boolean; latest: string | undefined }>;
 *   pins: Record<string, { pinned: string; latest: string | undefined }>;
 * }} state
 * @returns {string[]}
 */
export function promotionProblems({ version, allowOlder, cli, pins }) {
  if (!RELEASE_VERSION.test(version)) {
    return [
      `"${version}" is not a release version such as 8.0.0-rc.37 or 8.0.0.`,
    ];
  }
  const problems = [];
  for (const [name, { published, latest }] of Object.entries(cli)) {
    if (!published) {
      problems.push(`${name}@${version} is not on npm.`);
    } else if (
      !allowOlder &&
      latest !== undefined &&
      compareVersions(version, latest) < 0
    ) {
      problems.push(
        `${name}@${version} is older than its latest, ${latest}. Run again with allow-older to roll back.`,
      );
    }
  }
  for (const [name, { pinned, latest }] of Object.entries(pins)) {
    if (latest === undefined || compareVersions(pinned, latest) > 0) {
      problems.push(
        `${version} pins ${name}@${pinned}, but its latest is ${latest ?? "unset"}. Promote the ORM and Composer releases first.`,
      );
    } else if (!allowOlder && compareVersions(pinned, latest) < 0) {
      problems.push(
        `${version} pins ${name}@${pinned}, older than its latest, ${latest}. Promote a CLI release that pins ${latest}, or run with allow-older to roll back.`,
      );
    }
  }
  return problems;
}

/** `npm view <spec> <field>`, or undefined when the package or version does not exist. */
function npmView(spec, field) {
  try {
    const out = execFileSync("npm", ["view", spec, field, "--json"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    return out.length === 0 ? undefined : JSON.parse(out);
  } catch (error) {
    const stderr = typeof error?.stderr === "string" ? error.stderr : "";
    if (isPackageAbsent(stderr)) return undefined;
    throw error;
  }
}

/**
 * What promotionProblems needs, read through `view`. Exported for tests.
 *
 * @param {string} version
 * @param {boolean} allowOlder
 * @param {(spec: string, field: string) => unknown} view
 */
export function readState(version, allowOlder, view) {
  const cli = {};
  for (const name of PROMOTED) {
    cli[name] = {
      published: view(`${name}@${version}`, "version") === version,
      latest: view(name, "dist-tags.latest"),
    };
  }
  const pins = {};
  const dependencies = view(`@prisma/cli@${version}`, "dependencies") ?? {};
  for (const [name, pinned] of Object.entries(dependencies)) {
    if (PRODUCT_PIN.test(name)) {
      pins[name] = { pinned, latest: view(name, "dist-tags.latest") };
    }
  }
  return { version, allowOlder, cli, pins };
}

function main() {
  const [version, ...flags] = process.argv.slice(2);
  if (version === undefined) {
    console.error(
      "Usage: node scripts/check-promotion.mjs <version> [--allow-older]",
    );
    process.exit(1);
  }
  const allowOlder = flags.includes("--allow-older");
  const problems = RELEASE_VERSION.test(version)
    ? promotionProblems(readState(version, allowOlder, npmView))
    : promotionProblems({ version, allowOlder, cli: {}, pins: {} });
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) {
    console.error("Nothing was changed.");
    process.exit(1);
  }
  console.log(`${PROMOTED.join(" and ")} can be promoted to ${version}.`);
}

const isDirectRun =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) main();
