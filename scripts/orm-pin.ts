import { readFileSync } from "node:fs";
import { join } from "node:path";

const ORM_PACKAGE = "@prisma/orm-toolchain";

/** The ORM version `prisma` pins, which its own version follows. */
export function readOrmPin(rootDir: string): string {
  const manifestPath = join(rootDir, "packages", "prisma", "package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as {
    dependencies?: Record<string, string>;
  };
  const pin = manifest.dependencies?.[ORM_PACKAGE];
  if (pin === undefined) {
    throw new Error(`${manifestPath} does not depend on ${ORM_PACKAGE}`);
  }
  return pin;
}
