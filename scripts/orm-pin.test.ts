import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { readOrmPin } from "./orm-pin.ts";

const NO_PIN = /does not depend on @prisma\/orm-toolchain/;

function withManifest(
  dependencies: Record<string, string>,
  check: (root: string) => void,
) {
  const root = mkdtempSync(join(tmpdir(), "orm-pin-"));
  try {
    mkdirSync(join(root, "packages", "prisma"), { recursive: true });
    writeFileSync(
      join(root, "packages", "prisma", "package.json"),
      JSON.stringify({ dependencies }),
    );
    check(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("readOrmPin", () => {
  it("reads the toolchain version the prisma package pins", () => {
    withManifest({ "@prisma/orm-toolchain": "8.4.0" }, (root) => {
      assert.equal(readOrmPin(root), "8.4.0");
    });
  });

  it("refuses a manifest without the toolchain", () => {
    withManifest({}, (root) => {
      assert.throws(() => readOrmPin(root), NO_PIN);
    });
  });
});
