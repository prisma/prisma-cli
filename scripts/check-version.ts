#!/usr/bin/env node

/**
 * Fails when the root version does not follow the ORM version `prisma`
 * pins (docs/oss/versioning.md). The publish workflow refuses such a
 * release too; this catches it in the pull request.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertFollowsOrm } from "./determine-version-utils.ts";
import { readOrmPin } from "./orm-pin.ts";

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const { version } = JSON.parse(
  readFileSync(join(rootDir, "package.json"), "utf-8"),
) as { version: string };
const ormPin = readOrmPin(rootDir);

assertFollowsOrm(version, ormPin);
console.log(`prisma ${version} follows the ORM it pins, ${ormPin}.`);
