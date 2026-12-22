import { parse } from "yaml";

const PRODUCT_PACKAGE = /^(@prisma\/(?:orm|composer)(?:-[a-z-]+)?)@(.+)$/;

/** Each ORM and Composer package in the lockfile, with its versions. */
export function productVersionsIn(
  lockfile: string,
): ReadonlyMap<string, readonly string[]> {
  const { packages } = parse(lockfile) as { packages: Record<string, unknown> };
  const versions = new Map<string, string[]>();
  for (const key of Object.keys(packages)) {
    const [, name, version] = PRODUCT_PACKAGE.exec(key) ?? [];
    if (name === undefined || version === undefined) continue;
    versions.set(name, [...(versions.get(name) ?? []), version]);
  }
  return versions;
}

/**
 * Refuses pins that install a product twice, as an ORM release does until
 * the Composer release that names it is pinned too. Every ORM command
 * would then stop with CLI.SECOND_PACKAGE_COPY.
 */
export function assertOneVersionOfEachProduct(lockfile: string): void {
  const several = [...productVersionsIn(lockfile)].filter(
    ([, versions]) => versions.length > 1,
  );
  if (several.length === 0) return;
  const list = several.map(
    ([name, versions]) => `  ${name}: ${versions.join(" and ")}`,
  );
  throw new Error(
    [
      "The pinned ORM and Composer releases do not go together. pnpm-lock.yaml holds more than one version of:",
      ...list,
      "Pin a Composer release whose dependencies name the pinned ORM version. If none is out yet, wait for it: update-product-versions.yml then opens a new pull request with both.",
    ].join("\n"),
  );
}
