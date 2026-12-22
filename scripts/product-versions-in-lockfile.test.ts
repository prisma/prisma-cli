import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  assertOneVersionOfEachProduct,
  productVersionsIn,
} from "./product-versions-in-lockfile.ts";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const TOOLCHAIN_TWICE = /@prisma\/orm-toolchain: 8\.0\.0-rc\.30 and 8\.0\.1/;

function lockfile(...packages: string[]): string {
  return [
    "lockfileVersion: '9.0'",
    "packages:",
    ...packages.map((key) => `  '${key}':\n    resolution: {integrity: x}`),
  ].join("\n");
}

describe("assertOneVersionOfEachProduct", () => {
  it("refuses an ORM release pinned beside a Composer release that names the one before", () => {
    const pins = lockfile(
      "@prisma/composer-prisma-cloud@0.46.0",
      "@prisma/orm-framework@8.0.1",
      "@prisma/orm-toolchain@8.0.0-rc.30",
      "@prisma/orm-toolchain@8.0.1",
    );
    assert.throws(() => assertOneVersionOfEachProduct(pins), TOOLCHAIN_TWICE);
  });

  it("allows the products' packages at different versions from each other", () => {
    assertOneVersionOfEachProduct(
      lockfile(
        "@prisma/composer@0.47.0",
        "@prisma/composer-cli@0.47.0",
        "@prisma/orm-mongo@8.0.1-ea.0",
        "@prisma/orm-toolchain@8.0.1",
      ),
    );
  });

  it("ignores packages of other owners at several versions", () => {
    assertOneVersionOfEachProduct(
      lockfile(
        "effect@4.1.0",
        "effect@4.2.0",
        "@prisma/dev@0.1.0",
        "@prisma/dev@0.2.0",
      ),
    );
  });
});

describe("productVersionsIn", () => {
  // Not that each has one version: a dev publish runs these tests on the
  // products' dev builds, which may disagree.
  it("finds the products in this repository's lockfile", () => {
    const found = productVersionsIn(
      readFileSync(join(ROOT, "pnpm-lock.yaml"), "utf-8"),
    );
    assert.ok(found.has("@prisma/orm-toolchain"));
    assert.ok(found.has("@prisma/composer"));
    assert.ok(found.has("@prisma/composer-prisma-cloud"));
  });
});
