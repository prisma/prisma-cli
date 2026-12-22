#!/usr/bin/env node

/**
 * Fails when the root version does not follow the ORM version `prisma`
 * pins (docs/oss/versioning.md). The publish workflow refuses such a
 * release too; this catches it in the pull request. Also fails when the
 * pinned ORM and Composer releases do not go together.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertFollowsOrm } from "./determine-version-utils.ts";
import { readOrmPin } from "./orm-pin.ts";
import { assertOneVersionOfEachProduct } from "./product-versions-in-lockfile.ts";

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const { version } = JSON.parse(
  readFileSync(join(rootDir, "package.json"), "utf-8"),
) as { version: string };
const ormPin = readOrmPin(rootDir);

assertFollowsOrm(version, ormPin);
console.log(`prisma ${version} follows the ORM it pins, ${ormPin}.`);

assertOneVersionOfEachProduct(
  readFileSync(join(rootDir, "pnpm-lock.yaml"), "utf-8"),
);
console.log("The pinned ORM and Composer releases go together.");
