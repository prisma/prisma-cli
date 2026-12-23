#!/usr/bin/env node

// Checks a published release before the promotion workflow moves `latest` to it, and writes what
// to move and what to wait for (docs/oss/versioning.md). It moves no tag and needs no token. Usage:
//   node scripts/promote-release.ts <version> [--release-root <dir>] [--allow-downgrade]
//                                   [--plan-out <file>]
// `--release-root` is a checkout of the release's tag, `v<version>`, read as data only: its
// root, `packages/cli` and `packages/prisma` manifests. It defaults to this repository.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatPromotion,
  type ProductPin,
  type Promotion,
  PromotionError,
  pendingNotice,
  planPromotion,
  productPinsOf,
  promotionPlan,
  registryStateFrom,
  releaseRootMismatch,
} from "./promote-release-utils.ts";

const USAGE =
  "Usage: node scripts/promote-release.ts <version> [--release-root <dir>] [--allow-downgrade] [--plan-out <file>]";

const PROMOTED_MANIFESTS = [
  "packages/cli/package.json",
  "packages/prisma/package.json",
];
const LATEST_LINE = /^latest: (\S+)$/m;

function readJson(path: string) {
  return JSON.parse(readFileSync(path, "utf-8"));
}

function readRegistry(name: string) {
  return registryStateFrom(
    name,
    spawnSync("npm", ["view", name, "versions", "dist-tags", "--json"], {
      encoding: "utf-8",
    }),
  );
}

/** `npm dist-tag ls` is not cached the way `npm view` is, so a product promoted minutes ago is seen. */
function readLatest(name: string): string | undefined {
  const result = spawnSync("npm", ["dist-tag", "ls", name], {
    encoding: "utf-8",
  });
  if (result.status !== 0) {
    return registryStateFrom(name, result).latest;
  }
  return LATEST_LINE.exec(result.stdout)?.[1];
}

interface Options {
  readonly version: string;
  readonly releaseRoot: string;
  readonly allowDowngrade: boolean;
  readonly planOut: string | undefined;
}

function parseArgs(args: readonly string[]): Options | undefined {
  let version: string | undefined;
  let releaseRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  let allowDowngrade = false;
  let planOut: string | undefined;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? "";
    const value = args[index + 1];
    if (arg === "--allow-downgrade") {
      allowDowngrade = true;
    } else if (arg === "--release-root" && value !== undefined) {
      releaseRoot = resolve(value);
      index++;
    } else if (arg === "--plan-out" && value !== undefined) {
      planOut = resolve(value);
      index++;
    } else if (!arg.startsWith("--") && version === undefined) {
      version = arg;
    } else {
      return undefined;
    }
  }
  return version === undefined
    ? undefined
    : { version, releaseRoot, allowDowngrade, planOut };
}

function main(args: readonly string[]): number {
  const options = parseArgs(args);
  if (options === undefined) {
    console.error(USAGE);
    return 2;
  }
  const rootVersion: string = readJson(
    join(options.releaseRoot, "package.json"),
  ).version;
  const mismatch = releaseRootMismatch(rootVersion, options.version);
  if (mismatch !== undefined) {
    console.error(mismatch);
    return 1;
  }

  const manifests = PROMOTED_MANIFESTS.map((path) =>
    readJson(join(options.releaseRoot, path)),
  );
  const packages = manifests.map(({ name, version }) => ({ name, version }));

  let promotion: Promotion;
  try {
    const registry = new Map(
      packages.map(({ name }) => [
        name,
        { ...readRegistry(name), latest: readLatest(name) },
      ]),
    );
    const pins: ProductPin[] = [...productPinsOf(manifests)].map(
      ([name, version]) => ({
        name,
        pinned: version,
        published: readRegistry(name).versions.includes(version),
        latest: readLatest(name),
      }),
    );
    promotion = planPromotion({
      packages,
      registry,
      pins,
      allowDowngrade: options.allowDowngrade,
    });
  } catch (error) {
    if (!(error instanceof PromotionError)) throw error;
    console.error(error.message);
    return 1;
  }
  console.log(`Promoting release ${options.version} to latest:`);
  console.log(formatPromotion(promotion));
  const notice = pendingNotice(promotion);
  if (notice !== undefined) console.log(`::notice::${notice}`);
  if (options.planOut !== undefined) {
    writeFileSync(
      options.planOut,
      `${JSON.stringify(promotionPlan(options.version, promotion))}\n`,
    );
  }
  return 0;
}

process.exitCode = main(process.argv.slice(2));
