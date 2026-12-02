#!/usr/bin/env node

// Points this repo's dependencies on the product CLI packages at what
// their repos last published on a given channel (operator ruling
// 2026-08-17): a non-dev CLI depends on the latest non-dev composer and
// ORM; a dev CLI depends on their latest dev builds.
//
// Two callers, one mechanism:
//   - `--channel release` (the default) runs from
//     `.github/workflows/update-product-versions.yml`, on a
//     repository_dispatch from a product repo's publish workflow, on a
//     daily schedule as the backstop for a missed dispatch, and by hand.
//     Its edits become a pull request, so CI tests the new versions
//     before they ship.
//   - `--channel dev` runs inside `publish.yml`'s dev stamp, alongside
//     the version stamp. Nothing is committed; the build and the
//     conformance checks that follow it in the same run are what stand
//     between a product's dev build and a dev CLI.
//
// Which dist-tag "last published" means is per package and per channel:
// see the table below for releases; both products publish dev builds
// under `dev`. A package absent from a manifest is skipped — the table
// names candidates, not requirements.
//
// Exit codes: 0 whether or not anything changed (callers read the
// summary), 1 on any error — including a registry lookup that fails for
// any reason other than the package or tag not existing. Treating an
// outage as "not published" would leave a dev publish pinned to the
// committed release versions while calling itself a dev build.

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Where each product publishes its releases, most-preferred tag first:
// the first tag that exists wins. From December 2026 the ORM, Composer
// and this CLI publish each release under `next` and move `latest` later,
// once the releases are checked together. Following `next` lets a product
// release reach the CLI when it publishes, and keeps this script from
// moving pins back to an older `latest` while a release waits to be
// promoted. `latest` remains the fallback for a product that does not
// publish `next` yet.
//
// A list rather than a single tag name because asking for one tag is
// what made an earlier version of this script silently never update the
// ORM: it asked for `next` before the ORM published that tag, and a
// missing tag was indistinguishable from a missing package.
const WATCHED = /** @type {const} */ ([
  { name: "@prisma/composer-cli", release: ["next", "latest"] },
  // The library. `deploy` builds a Composer config with it for a
  // repository that has none, and the startup probe imports it to prove
  // the eager-loading detector works. It must move with the CLI package
  // it ships beside, or the install resolves a second copy.
  { name: "@prisma/composer", release: ["next", "latest"] },
  // The Prisma Cloud target that the same `deploy` path loads. Composer
  // publishes it with the CLI package at one version.
  {
    name: "@prisma/composer-prisma-cloud",
    sameVersionAs: "@prisma/composer-cli",
  },
  { name: "@prisma/orm-toolchain", release: ["next", "latest"] },
  // The shell lists the framework so it does not rely on the toolchain
  // bringing it; from the ORM release after 8.0.0-rc.25 the toolchain
  // names it as an exact peer. It takes
  // the toolchain's version rather than reading its own tag, so a run
  // during the ORM's publish cannot pin the two apart.
  { name: "@prisma/orm-framework", sameVersionAs: "@prisma/orm-toolchain" },
  // A peer of @prisma/composer-prisma-cloud, which imports it when it loads.
  { name: "@prisma/orm-postgres", sameVersionAs: "@prisma/orm-toolchain" },
  // Peers of @prisma/orm-postgres from the ORM release after 8.0.0-rc.25.
  // Taking the toolchain's version holds while the ORM publishes all of
  // these packages together at one version. A package published apart
  // from the toolchain (an Early Access package, or a patch to one
  // package) would need its own entry.
  { name: "@prisma/orm-family-sql", sameVersionAs: "@prisma/orm-toolchain" },
  {
    name: "@prisma/orm-target-postgres",
    sameVersionAs: "@prisma/orm-toolchain",
  },
]);

const MANIFEST_PATHS = [
  "packages/cli/package.json",
  "packages/prisma/package.json",
];

/** Every field whose specifier names an exact published version. */
const FIELDS = ["dependencies", "devDependencies", "optionalDependencies"];

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));

/**
 * The dist-tags a package publishes this channel under, most-preferred
 * first.
 *
 * @param {{ release: readonly string[] }} entry
 * @param {"release" | "dev"} channel
 * @returns {readonly string[]}
 */
export function tagsFor(entry, channel) {
  return channel === "dev" ? ["dev"] : entry.release;
}

/**
 * Semver precedence of two versions: negative when `a` is older.
 * Build metadata is not used by any watched package. Pure; exported
 * for tests.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareVersions(a, b) {
  const [coreA, preA] = splitVersion(a);
  const [coreB, preB] = splitVersion(b);
  for (let i = 0; i < 3; i++) {
    if (coreA[i] !== coreB[i]) return coreA[i] - coreB[i];
  }
  // A release is newer than any pre-release of the same core.
  if (preA === undefined || preB === undefined) {
    return (preA === undefined ? 1 : 0) - (preB === undefined ? 1 : 0);
  }
  const length = Math.max(preA.length, preB.length);
  for (let i = 0; i < length; i++) {
    const order = compareIdentifiers(preA[i], preB[i]);
    if (order !== 0) return order;
  }
  return 0;
}

const NUMERIC = /^\d+$/;

/**
 * @param {string | undefined} a
 * @param {string | undefined} b
 */
function compareIdentifiers(a, b) {
  if (a === b) return 0;
  if (a === undefined) return -1;
  if (b === undefined) return 1;
  const numA = NUMERIC.test(a);
  const numB = NUMERIC.test(b);
  if (numA && numB) return Number(a) - Number(b);
  if (numA !== numB) return numA ? -1 : 1;
  return a < b ? -1 : 1;
}

/** @param {string} version */
function splitVersion(version) {
  const dash = version.indexOf("-");
  const core = (dash === -1 ? version : version.slice(0, dash))
    .split(".")
    .map(Number);
  const pre = dash === -1 ? undefined : version.slice(dash + 1).split(".");
  return /** @type {const} */ ([core, pre]);
}

/**
 * The newest version among the candidate tags the package publishes,
 * the earlier candidate winning a tie. Taking the newest rather than the
 * first tag that exists means a stale `next` behind `latest` never moves a
 * pin backwards. Pure; exported for tests.
 *
 * @param {Record<string, string>} distTags
 * @param {readonly string[]} candidates
 * @returns {{ tag: string; version: string } | undefined}
 */
export function selectTag(distTags, candidates) {
  let chosen;
  for (const tag of candidates) {
    const version = distTags[tag];
    if (version === undefined) continue;
    if (chosen === undefined || compareVersions(version, chosen.version) > 0) {
      chosen = { tag, version };
    }
  }
  return chosen;
}

/**
 * Each watched package's version on the channel. Pure apart from
 * `lookup`; exported for tests.
 *
 * @param {"release" | "dev"} channel
 * @param {(name: string, tags: readonly string[]) => string | undefined} lookup
 * @returns {Map<string, string | undefined>}
 */
export function publishedVersions(channel, lookup) {
  const published = new Map();
  for (const entry of WATCHED) {
    if ("release" in entry) {
      published.set(entry.name, lookup(entry.name, tagsFor(entry, channel)));
    }
  }
  for (const entry of WATCHED) {
    if ("sameVersionAs" in entry) {
      published.set(entry.name, published.get(entry.sameVersionAs));
    }
  }
  return published;
}

/**
 * @param {string} path
 * @param {string} field
 * @param {Record<string, string>} deps
 * @param {ReadonlyMap<string, string | undefined>} published
 */
function updatesForField(path, field, deps, published) {
  const updates = [];
  for (const { name } of WATCHED) {
    const from = deps[name];
    if (from === undefined) continue;
    const to = published.get(name);
    if (to === undefined || to === from) continue;
    updates.push({ path, field, name, from, to });
  }
  return updates;
}

/**
 * The edits that bring every manifest to the registry's versions. Pure;
 * exported for tests.
 *
 * @param {ReadonlyArray<{ path: string; manifest: Record<string, unknown> }>} manifests
 * @param {ReadonlyMap<string, string | undefined>} published name → version at its tag
 * @returns {Array<{ path: string; field: string; name: string; from: string; to: string }>}
 */
export function computeUpdates(manifests, published) {
  const updates = [];
  for (const { path, manifest } of manifests) {
    for (const field of FIELDS) {
      const deps = /** @type {Record<string, string> | undefined} */ (
        manifest[field]
      );
      if (deps === undefined) continue;
      updates.push(...updatesForField(path, field, deps, published));
    }
  }
  return updates;
}

/**
 * @param {ReadonlyArray<{ path: string; manifest: Record<string, unknown> }>} manifests
 * @param {ReadonlyArray<{ path: string; field: string; name: string; to: string }>} updates
 */
export function applyUpdates(manifests, updates) {
  for (const update of updates) {
    const target = manifests.find((entry) => entry.path === update.path);
    if (target === undefined) continue;
    const deps = /** @type {Record<string, string>} */ (
      target.manifest[update.field]
    );
    deps[update.name] = update.to;
  }
}

/**
 * Each watched pin that differs between two sets of manifests, once per
 * package. Pure; exported for tests.
 *
 * @param {ReadonlyArray<{ path: string; manifest: Record<string, unknown> }>} before
 * @param {ReadonlyArray<{ path: string; manifest: Record<string, unknown> }>} after
 * @returns {Array<{ name: string; from: string; to: string }>}
 */
export function pinChanges(before, after) {
  const published = new Map();
  for (const { manifest } of after) {
    for (const field of FIELDS) {
      for (const { name } of WATCHED) {
        const version = manifest[field]?.[name];
        if (version !== undefined) published.set(name, version);
      }
    }
  }
  const changes = new Map();
  for (const { name, from, to } of computeUpdates(before, published)) {
    if (!changes.has(name)) changes.set(name, { name, from, to });
  }
  return [...changes.values()];
}

/**
 * The manifests as the last release shipped them, read from its tag, or
 * undefined while that tag does not exist: publish.yml tags a release only
 * after it publishes, so a run in between, or after a failed publish, has
 * nothing to compare with.
 */
function releasedManifests() {
  const { version } = JSON.parse(
    readFileSync(join(rootDir, "package.json"), "utf-8"),
  );
  try {
    return MANIFEST_PATHS.map((path) => ({
      path,
      manifest: JSON.parse(
        execFileSync("git", ["show", `v${version}:${path}`], {
          cwd: rootDir,
          encoding: "utf-8",
          stdio: ["ignore", "pipe", "pipe"],
        }),
      ),
    }));
  } catch {
    console.warn(
      `::warning::No tag v${version} yet (its publish is still running, or failed), so only the registry's versions are compared.`,
    );
    return undefined;
  }
}

const PACKAGE_ABSENT = /E404|404 Not Found/;

/**
 * npm's answer for "no such package", the one lookup failure that means
 * "nothing to move to" — a product package this repo does not depend on
 * yet. Anything else — an outage, a proxy, no npm on PATH — must not be
 * read as absence, or a dev publish quietly keeps the committed release
 * versions and ships a dev build pinned to them.
 *
 * @param {string} stderr
 */
export function isPackageAbsent(stderr) {
  return PACKAGE_ABSENT.test(stderr);
}

/**
 * Every dist-tag a package publishes, or undefined if the package does
 * not exist. One call per package, not per tag, so a wrong tag name is
 * distinguishable from a missing package.
 *
 * @returns {Record<string, string> | undefined}
 */
function distTags(name) {
  try {
    const out = execFileSync("npm", ["view", name, "dist-tags", "--json"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    if (out.length === 0) throw new Error("npm printed nothing");
    return JSON.parse(out);
  } catch (error) {
    const stderr = typeof error?.stderr === "string" ? error.stderr : "";
    if (isPackageAbsent(stderr)) return undefined;
    throw new Error(
      `Could not read ${name}'s dist-tags from the registry: ${stderr.trim() || error.message}`,
    );
  }
}

/**
 * A package that exists but publishes none of its candidate tags is a
 * mistake in this script's table, or a product that moved where it
 * publishes. Either way it must fail rather than look like "nothing to
 * move to": a 2026 version of this script asked for `next` on the ORM
 * before the ORM published that tag, and silently never updated it.
 *
 * @param {readonly string[]} candidates
 */
function publishedVersion(name, candidates) {
  const tags = distTags(name);
  if (tags === undefined) return undefined;
  const chosen = selectTag(tags, candidates);
  if (chosen === undefined) {
    const available = Object.keys(tags).join(", ") || "none";
    throw new Error(
      `${name} publishes none of the dist-tags ${candidates.join(", ")} (it publishes: ${available}). Fix the table in this script, or the product moved where it publishes.`,
    );
  }
  return chosen.version;
}

function main() {
  const flag = process.argv.indexOf("--channel");
  const channel = flag === -1 ? "release" : process.argv[flag + 1];
  if (channel !== "release" && channel !== "dev") {
    console.error(`Usage: node ${process.argv[1]} [--channel release|dev]`);
    process.exit(1);
  }

  const manifests = MANIFEST_PATHS.map((path) => ({
    path,
    manifest: JSON.parse(readFileSync(join(rootDir, path), "utf-8")),
  }));
  const published = publishedVersions(channel, publishedVersion);
  const updates = computeUpdates(manifests, published);
  applyUpdates(manifests, updates);

  for (const { path, name, from, to } of updates) {
    console.log(`${path}: ${name} ${from} -> ${to}`);
  }
  if (updates.length === 0) {
    console.log(`All watched versions already match the ${channel} channel.`);
  }
  for (const path of new Set(updates.map((update) => update.path))) {
    const target = manifests.find((entry) => entry.path === path);
    writeFileSync(
      join(rootDir, path),
      `${JSON.stringify(target.manifest, null, 2)}\n`,
    );
  }

  const outputFile = process.env.GITHUB_OUTPUT;
  if (outputFile) {
    // A release ships what main moved since the last release, which
    // includes pins a follow pull request merged after a release that
    // already took its version number.
    const released = channel === "release" ? releasedManifests() : undefined;
    const changes =
      released === undefined
        ? [...new Map(updates.map((update) => [update.name, update])).values()]
        : pinChanges(released, manifests);
    const summary = changes
      .map(({ name, from, to }) => `${name} ${from} -> ${to}`)
      .join("; ");
    appendFileSync(
      outputFile,
      `changed<<EOF\n${String(changes.length > 0)}\nEOF\n`,
    );
    appendFileSync(outputFile, `summary<<EOF\n${summary}\nEOF\n`);
  }
}

const isDirectRun =
  process.argv[1] !== undefined &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isDirectRun) main();
