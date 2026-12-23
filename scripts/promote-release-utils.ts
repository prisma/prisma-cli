// Pure helpers for `scripts/promote-release.ts`, which checks a release before the promotion
// workflow moves `latest` to it. All registry and file I/O lives in that script. The same shape
// as prisma/orm's scripts/promote-release-utils.ts, plus the ORM and Composer versions a CLI
// release pins, which must be `latest` before the CLI is.

import { compareVersions } from "./update-product-versions.mjs";

export interface PackageVersion {
  readonly name: string;
  readonly version: string;
}

export interface RegistryState {
  readonly versions: readonly string[];
  readonly latest: string | undefined;
}

/** An ORM or Composer package the release pins, and that package's current `latest`. */
export interface ProductPin {
  readonly name: string;
  readonly pinned: string;
  /** The registry has the pinned version. */
  readonly published: boolean;
  readonly latest: string | undefined;
}

export interface Move extends PackageVersion {
  readonly from: string | undefined;
  /** The move takes `latest` to an older version than the one it is on. */
  readonly back: boolean;
}

export interface Promotion {
  /** Packages whose `latest` moves to the release's version. */
  readonly moves: readonly Move[];
  /** Packages whose `latest` is already at the release's version. */
  readonly unchanged: readonly PackageVersion[];
  /** Every pin that must be `latest` before anything moves; none in a rollback. */
  readonly waitsFor: readonly ProductPin[];
  /** Those of `waitsFor` that are not `latest` yet. */
  readonly pending: readonly ProductPin[];
}

/** What the promote job moves, and the pinned versions it first waits to see at `latest`. */
export interface PromotionPlan {
  readonly version: string;
  readonly packages: readonly PackageVersion[];
  readonly waitsFor: readonly PackageVersion[];
}

export class PromotionError extends Error {}

const EMPTY: RegistryState = { versions: [], latest: undefined };
const NOT_FOUND = /E404|404 Not Found/;
const DEVELOPMENT_BUILD = /-dev\.\d+$/;
/** The same patterns as the wait step in publish.yml, so nothing is refused only after the approval. */
export const PIN_VERSION =
  /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;
export const PIN_NAME = /^@prisma\/(orm|composer)(-[a-z0-9-]+)?$/;
const LATEST_WAITS_FOR =
  "If promoted now, latest would not move until these pinned versions are latest";
const PRODUCT_PIN = /^@prisma\/(orm|composer)/;

/**
 * A package's state from the output of `npm view <name> versions dist-tags --json`. A package
 * the registry does not have is empty; any other failure stops the promotion.
 */
export function registryStateFrom(
  name: string,
  result: { status: number | null; stdout: string; stderr: string },
): RegistryState {
  if (result.status !== 0) {
    if (NOT_FOUND.test(`${result.stdout}${result.stderr}`)) return EMPTY;
    throw new PromotionError(
      `Could not read ${name} from the registry:\n${result.stderr}`,
    );
  }
  if (result.stdout.trim() === "") return EMPTY;
  const view: {
    versions?: string | string[];
    "dist-tags"?: Record<string, string>;
  } = JSON.parse(result.stdout);
  const versions = view.versions ?? [];
  return {
    versions: Array.isArray(versions) ? versions : [versions],
    latest: view["dist-tags"]?.latest,
  };
}

/** Why the release data checked out cannot be the release asked for, or `undefined` when it is. */
export function releaseRootMismatch(
  rootVersion: string,
  requested: string,
): string | undefined {
  if (rootVersion === requested) return undefined;
  return `The release data is release ${rootVersion}, not ${requested}. Check out the release's tag, v${requested}, as the release data, and run again.`;
}

/**
 * What promoting a release does to each package. Refuses, naming them:
 * - when any package's version is not on the registry, so a promotion changes all packages or none;
 * - when a move takes `latest` back to an older version, unless `allowDowngrade`;
 * - when it pins no ORM or Composer version, except in a rollback;
 * - when a pinned ORM or Composer version is not on the registry;
 * - when a pinned version is older than that package's `latest`, except in a rollback;
 * - in a rollback, when a pinned version is newer than that package's `latest`.
 * Otherwise a pinned version newer than its `latest` is not a refusal: the promote job waits
 * for it, so that the ORM's, Composer's and this promotion can be started and approved together.
 * A `latest` on a development build is not a release, so moving off it is never a move back.
 */
export function planPromotion(options: {
  packages: readonly PackageVersion[];
  registry: ReadonlyMap<string, RegistryState>;
  pins: readonly ProductPin[];
  allowDowngrade: boolean;
}): Promotion {
  const packages = [...options.packages].sort((a, b) =>
    a.name < b.name ? -1 : 1,
  );
  const stateOf = (name: string) => options.registry.get(name) ?? EMPTY;
  const missing = packages.filter(
    ({ name, version }) => !stateOf(name).versions.includes(version),
  );
  if (missing.length > 0) {
    throw new PromotionError(
      [
        "These packages are not on the registry at the release version, so latest moves for none of them:",
        ...missing.map(({ name, version }) => `  ${name}@${version}`),
        "If the release was published only minutes ago, the registry may still be catching up: wait a few minutes and run again.",
        'Otherwise publish the release first: rerun its "Publish to npm" run, or dispatch that workflow from main with dist-tag=next and dry-run=false.',
      ].join("\n"),
    );
  }
  const moves: Move[] = [];
  const unchanged: PackageVersion[] = [];
  for (const pkg of packages) {
    const from = stateOf(pkg.name).latest;
    if (from === pkg.version) {
      unchanged.push(pkg);
      continue;
    }
    const back =
      from !== undefined &&
      !DEVELOPMENT_BUILD.test(from) &&
      compareVersions(pkg.version, from) < 0;
    moves.push({ ...pkg, from, back });
  }
  const backwards = moves.filter(({ back }) => back);
  if (backwards.length > 0 && !options.allowDowngrade) {
    throw new PromotionError(
      [
        "Promoting this release would move latest back to an older version for these packages:",
        ...backwards.map(
          ({ name, version, from }) => `  ${name}: ${from} -> ${version}`,
        ),
        "To roll latest back on purpose, run the promotion again with allow-downgrade on.",
      ].join("\n"),
    );
  }
  // A rollback, or a repeat run of one that already finished: nothing moves forward.
  const rollback = options.allowDowngrade && moves.every(({ back }) => back);
  if (!rollback && options.pins.length === 0) {
    throw new PromotionError(
      "The release pins no ORM or Composer version, so the order of the promotions cannot be kept.",
    );
  }
  const pinProblems = options.pins.flatMap(
    (pin) => productPinProblem(pin, rollback) ?? [],
  );
  if (pinProblems.length > 0) {
    throw new PromotionError(pinProblems.join("\n"));
  }
  const waitsFor = rollback ? [] : options.pins;
  return {
    moves,
    unchanged,
    waitsFor,
    pending: waitsFor.filter(({ pinned, latest }) => pinned !== latest),
  };
}

function productPinProblem(
  { name, pinned, published, latest }: ProductPin,
  rollback: boolean,
): string | undefined {
  if (!PIN_VERSION.test(pinned)) {
    return `The release pins ${name} as "${pinned}", which is not an exact version, so it cannot be compared with latest.`;
  }
  if (!PIN_NAME.test(name)) {
    return `The release pins ${name}, whose name is not one the promote job can wait for.`;
  }
  if (!published) {
    return `The release pins ${name}@${pinned}, which is not on the registry. If it was published only minutes ago, wait a few minutes and run again.`;
  }
  const ahead = latest === undefined || compareVersions(pinned, latest) > 0;
  if (rollback) {
    return ahead
      ? `The release pins ${name}@${pinned}, but its latest is ${latest ?? "unset"}. Roll the ORM or Composer back only as far as the versions this release pins.`
      : undefined;
  }
  if (ahead || pinned === latest || DEVELOPMENT_BUILD.test(latest)) {
    return undefined;
  }
  return `The release pins ${name}@${pinned}, older than its latest, ${latest}. Promote a CLI release that pins ${latest}.`;
}

/**
 * The ORM and Composer versions the release pins, from the dependencies of its `prisma` and
 * `@prisma/cli` manifests. Both packages ship the same CLI, so they must pin the same versions.
 */
export function productPinsOf(
  manifests: readonly {
    readonly name: string;
    readonly dependencies?: Readonly<Record<string, string>>;
  }[],
): Map<string, string> {
  const pins = new Map<string, string>();
  const differ: string[] = [];
  for (const manifest of manifests) {
    for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
      if (!PRODUCT_PIN.test(name)) continue;
      const seen = pins.get(name);
      if (seen !== undefined && seen !== version) {
        differ.push(`  ${name}: ${seen} and ${version}`);
      }
      pins.set(name, version);
    }
  }
  if (differ.length > 0) {
    throw new PromotionError(
      ["prisma and @prisma/cli pin different versions of:", ...differ].join(
        "\n",
      ),
    );
  }
  return pins;
}

export function formatPromotion(promotion: Promotion): string {
  return [
    ...promotion.moves.map(
      ({ name, version, from, back }) =>
        `${name}: latest moves ${back ? "back " : ""}${from ?? "(none)"} -> ${version}`,
    ),
    ...promotion.unchanged.map(
      ({ name, version }) => `${name}: latest is already ${version}`,
    ),
    `${promotion.moves.length} to move, ${promotion.unchanged.length} already there.`,
    ...(promotion.pending.length === 0
      ? []
      : [
          `${LATEST_WAITS_FOR}:`,
          ...promotion.pending.map(
            ({ name, pinned, latest }) =>
              `  ${name}@${pinned} (latest is ${latest ?? "unset"})`,
          ),
        ]),
  ].join("\n");
}

/** One line for the run's page, where the approver sees it. */
export function pendingNotice(promotion: Promotion): string | undefined {
  if (promotion.pending.length === 0) return undefined;
  const pins = promotion.pending.map(({ name, pinned }) => `${name}@${pinned}`);
  return `${LATEST_WAITS_FOR}: ${pins.join(", ")}. Approve this run only if they are being promoted too: it waits for them for up to an hour, then fails.`;
}

export function promotionPlan(
  version: string,
  promotion: Promotion,
): PromotionPlan {
  return {
    version,
    packages: [...promotion.moves, ...promotion.unchanged]
      .map(({ name, version: packageVersion }) => ({
        name,
        version: packageVersion,
      }))
      .sort((a, b) => (a.name < b.name ? -1 : 1)),
    waitsFor: promotion.waitsFor.map(({ name, pinned }) => ({
      name,
      version: pinned,
    })),
  };
}
