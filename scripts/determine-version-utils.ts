// This module is intentionally pure. All npm/dist-tag I/O and filesystem
// reads live in the callers (`scripts/determine-version.ts`,
// `scripts/bump-version.ts`); this file is reserved for deterministic
// helpers exercised under `node --test` from `pnpm test:scripts`.

const NUM = "(0|[1-9]\\d*)";
const STABLE_BASE_PATTERN = new RegExp(`^${NUM}\\.${NUM}\\.${NUM}$`);
// The versions before release 8.0: `8.0.0-rc.N`, counting from rc.1, for
// `prisma` and for the ORM it pins. Deliberately not a general
// X.Y.Z-rc.N shape: from release 8.0, `-rc.N` on an ORM package is the
// Release Candidate maturity level, which `prisma` never pins on the
// toolchain, and widening this would treat such a pin as pre-8.0.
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
 * Asserts that the ORM version `prisma` pins is one release of the ORM:
 * `8.0.0-rc.N` before release 8.0, or a plain `X.Y.Z` after it.
 * `@prisma/orm-toolchain` is GA, so a level suffix or a range means the
 * pin is wrong.
 */
export function assertOrmRelease(ormVersion: string): void {
  if (
    !STABLE_BASE_PATTERN.test(ormVersion) &&
    !RC_BASE_PATTERN.test(ormVersion)
  ) {
    throw new Error(
      `The ORM version prisma pins, "${ormVersion}", is not one release: expected 8.0.0-rc.N before release 8.0, or a plain version such as 8.4.0 after it`,
    );
  }
}

/**
 * Computes the next release version from the current base and the
 * version of `@prisma/orm-toolchain` the release pins
 * (see docs/oss/versioning.md):
 *
 * - Before release 8.0, while the ORM is at `8.0.0-rc.N`, `prisma`
 *   keeps its own counter: `8.0.0-rc.N` -> `8.0.0-rc.N+1`.
 * - From release 8.0, `prisma` takes the ORM's major and minor, and its
 *   patch counts its own releases: the first `prisma` carrying ORM
 *   8.4.0 is 8.4.0, the next is 8.4.1. The first carrying ORM 8.0.1,
 *   release 8.0, is 8.0.1.
 */
export function computeNextReleaseVersion(
  current: string,
  ormVersion: string,
): string {
  assertCanonicalBase(current);
  assertOrmRelease(ormVersion);
  const rcMatch = current.match(RC_BASE_PATTERN);
  if (RC_BASE_PATTERN.test(ormVersion)) {
    if (rcMatch) {
      return `8.0.0-rc.${Number(rcMatch[1]) + 1}`;
    }
    throw new Error(
      `prisma is at ${current}, not at 8.0.0-rc.N, while the ORM it pins is ${ormVersion}, from before release 8.0`,
    );
  }
  const orm = parseVersion(ormVersion);
  if (!rcMatch) {
    const prisma = parseVersion(current);
    if (prisma.major === orm.major && prisma.minor === orm.minor) {
      return `${prisma.major}.${prisma.minor}.${prisma.patch + 1}`;
    }
    if (
      prisma.major > orm.major ||
      (prisma.major === orm.major && prisma.minor > orm.minor)
    ) {
      throw new Error(
        `prisma is at ${current}, ahead of the ORM it pins, ${ormVersion}. To roll back, promote the earlier releases with allow-downgrade (docs/oss/versioning.md); do not bump`,
      );
    }
  }
  return ormVersion;
}

/**
 * Refuses a release whose version does not follow the ORM it pins:
 * from release 8.0, the same major and minor; before it, both at
 * `8.0.0-rc.N`.
 */
export function assertFollowsOrm(
  prismaVersion: string,
  ormVersion: string,
): void {
  assertOrmRelease(ormVersion);
  const ormBefore8 = RC_BASE_PATTERN.test(ormVersion);
  const prismaBefore8 = RC_BASE_PATTERN.test(prismaVersion);
  if (ormBefore8 || prismaBefore8) {
    if (ormBefore8 !== prismaBefore8) {
      throw new Error(
        `prisma ${prismaVersion} and the ORM it pins, ${ormVersion}, must both be from before release 8.0 (8.0.0-rc.N) or both from after it`,
      );
    }
    return;
  }
  const prisma = parseVersion(prismaVersion);
  const orm = parseVersion(ormVersion);
  if (prisma.major !== orm.major || prisma.minor !== orm.minor) {
    throw new Error(
      `prisma ${prismaVersion} must have the same major and minor version as the ORM it pins, ${ormVersion}: run \`pnpm bump-version\` after moving the pin`,
    );
  }
}

export interface VersionResult {
  version: string;
  tag: string;
}

/**
 * The version a routine main push publishes under the `dev` dist-tag
 * (operator ruling 2026-08-13). The run number makes the suffix monotonic
 * per workflow run without reading the registry.
 */
export function devVersion(base: string, runNumber: string): string {
  assertCanonicalBase(base);
  if (!RUN_NUMBER_PATTERN.test(runNumber)) {
    throw new Error(
      `dev publishes derive their suffix from the workflow run number; got "${runNumber}"`,
    );
  }
  return `${base}-dev.${runNumber}`;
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
 * A dispatch of publish.yml with `promote-version` moves `latest`
 * afterwards. From the 2026-08-25 cutover until December 2026, releases
 * went straight to `latest`.
 */
export function releaseDistTag(base: string): "next" {
  assertCanonicalBase(base);
  return "next";
}

/**
 * Asserts that a dispatch's dist-tag is a plain word other than
 * `latest`: only a dispatch with `promote-version` moves `latest`.
 */
export function assertDispatchDistTag(tag: string): void {
  assertValidDistTag(tag);
  if (tag === "latest") {
    throw new Error(
      'A publish dispatch cannot use "latest": a release publishes under "next", and a dispatch with promote-version moves "latest" afterwards.',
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
