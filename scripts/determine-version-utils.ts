// This module is intentionally pure. All npm/dist-tag I/O and filesystem
// reads live in the callers (`scripts/determine-version.ts`,
// `scripts/bump-version.ts`); this file is reserved for deterministic
// helpers exercised under `node --test` from `pnpm test:scripts`.

const NUM = "(0|[1-9]\\d*)";
const STABLE_BASE_PATTERN = new RegExp(`^${NUM}\\.${NUM}\\.${NUM}$`);
// The one supported RC line (docs/oss/versioning.md): `8.0.0-rc.N`,
// counting from rc.1. Deliberately not a general X.Y.Z-rc.N shape — this
// is a publish guard, and a base like `9.2.3-rc.1` or `8.0.0-rc.0`
// reaching the pipeline is a mistake to fail on, not a case to support.
// A future RC line widens this constant.
const RC_BASE_PATTERN = /^8\.0\.0-rc\.([1-9]\d*)$/;
const RUN_NUMBER_PATTERN = /^[1-9]\d*$/;

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
}

/**
 * Parses a semver-shaped version string into its numeric components.
 * Tolerant of pre-release suffixes (`0.7.0-foo` parses the same as
 * `0.7.0`); strict on the leading `major.minor.patch` shape — anything
 * else returns NaN-bearing components.
 */
export function parseVersion(version: string): ParsedVersion {
  const [major, minor, patch] = version.split("-")[0].split(".").map(Number);
  return { major, minor, patch };
}

/**
 * Given the current version, computes the next minor's zero-patch
 * form: `0.7.0` -> `0.8.0`, `1.2.5` -> `1.3.0`. Pure / deterministic.
 * Pre-release suffixes on the input are ignored (`0.7.0-foo` -> `0.8.0`).
 */
export function computeNextMinor(current: string): string {
  const { major, minor } = parseVersion(current);
  return `${major}.${minor + 1}.0`;
}

/**
 * Computes the next release version from the current base
 * (see docs/oss/versioning.md):
 *
 * - `8.0.0-rc.N` -> `8.0.0-rc.N+1` — the RC line advances its counter.
 * - pre-8 stable (`0.17.0`) -> `8.0.0-rc.1` — the one-time transition
 *   onto the Prisma 8 RC line; there are no further pre-8 minors.
 * - stable `>= 8` -> next minor.
 */
export function computeNextReleaseVersion(current: string): string {
  assertCanonicalBase(current);
  const rcMatch = current.match(RC_BASE_PATTERN);
  if (rcMatch) {
    return `8.0.0-rc.${Number(rcMatch[1]) + 1}`;
  }
  if (parseVersion(current).major < 8) {
    return "8.0.0-rc.1";
  }
  return computeNextMinor(current);
}

export interface VersionResult {
  version: string;
  tag: string;
}

/**
 * The version a routine main push publishes under the `dev` dist-tag:
 * a prerelease of the next patch, `8.0.0-rc.38` -> `8.0.1-dev.<run>`.
 * A semver range matches a prerelease only on the exact patch it names,
 * so no range a user writes for a release (`^8.0.0-rc.15`, `^8.0.0`)
 * matches a dev build. `8.0.0-rc.38-dev.N` would, and would rank above
 * every later rc. See docs/oss/versioning.md.
 */
export function devVersion(base: string, runNumber: string): string {
  assertCanonicalBase(base);
  if (!RUN_NUMBER_PATTERN.test(runNumber)) {
    throw new Error(
      `dev publishes derive their suffix from the workflow run number; got "${runNumber}"`,
    );
  }
  const { major, minor, patch } = parseVersion(base);
  return `${major}.${minor}.${patch + 1}-dev.${runNumber}`;
}

/**
 * Asserts that a base version is canonical: either a clean release
 * (`major.minor.patch`) or a version on the supported RC line
 * (`8.0.0-rc.N`, N ≥ 1). Used to fail-fast in the publish workflow if
 * root `package.json` was edited to something other than a release
 * shape — without this guard, a malformed root would compose nonsense
 * publish versions like `0.7.0-foo-dev.1`.
 */
export function assertCanonicalBase(base: string): void {
  if (!STABLE_BASE_PATTERN.test(base) && !RC_BASE_PATTERN.test(base)) {
    throw new Error(
      `Base version "${base}" is not canonical. ` +
        'The root package.json `version` must be a clean release shape ("0.7.0") ' +
        'or on the supported RC line ("8.0.0-rc.N", N >= 1); nothing else is permitted on `main`.',
    );
  }
}

const DIST_TAG_PATTERN = /^[a-z][a-z0-9-]*$/;

/**
 * Asserts that a dispatch-supplied dist-tag is a plain lowercase word.
 * The value ends up in `pnpm publish --tag` and in a GITHUB_OUTPUT
 * heredoc, so anything with whitespace, a newline, or a leading `-`
 * must be refused, not passed through.
 */
export function assertValidDistTag(tag: string): void {
  if (!DIST_TAG_PATTERN.test(tag)) {
    throw new Error(
      `"${tag}" is not a valid dist-tag: expected a plain lowercase word like "latest", "next", "beta" or "dev".`,
    );
  }
}

/**
 * The dist-tag a release publishes under: `next`. A release reaches npm
 * without moving `latest`, so it can be checked from the registry, with
 * the ORM and Composer releases it ships beside, before users get it.
 * promote.yml moves `latest` afterwards. From the 2026-08-25
 * cutover until December 2026, releases went straight to `latest`.
 */
export function releaseDistTag(base: string): "next" {
  assertCanonicalBase(base);
  return "next";
}

/**
 * Asserts that a dispatch's dist-tag is a plain word other than
 * `latest`: only promote.yml moves `latest`.
 */
export function assertDispatchDistTag(tag: string): void {
  assertValidDistTag(tag);
  if (tag === "latest") {
    throw new Error(
      'A publish dispatch cannot use "latest": a release publishes under "next", and promote.yml moves "latest" afterwards.',
    );
  }
}

/**
 * Whether a publish is a release — under the canonical tag for its BASE
 * version. Dev publishes never are, and their suffixed version must not
 * reach releaseDistTag, which asserts a canonical base.
 */
export function isReleasePublish(base: string, tag: string): boolean {
  if (tag === "dev") return false;
  return tag === releaseDistTag(base);
}
