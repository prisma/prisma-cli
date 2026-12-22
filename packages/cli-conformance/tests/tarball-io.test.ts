import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { realTarballIo } from "../src/tarball-io";

function writeManifest(dir: string, manifest: object | string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    typeof manifest === "string" ? manifest : JSON.stringify(manifest),
  );
}

describe("realTarballIo.readInstalledManifest", () => {
  let sandbox: string;
  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), "tarball-io-"));
    writeManifest(join(sandbox, "node_modules/@prisma/orm-toolchain"), {
      name: "@prisma/orm-toolchain",
      version: "8.0.0-rc.28",
    });
    writeManifest(
      join(
        sandbox,
        "node_modules/@prisma/cli/node_modules/@prisma/orm-toolchain",
      ),
      { name: "@prisma/orm-toolchain", version: "8.0.1-dev.68" },
    );
  });
  afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

  // realTarballIo empties its work folder, so it gets one of its own.
  const io = () => realTarballIo(join(sandbox, "work"));

  test("reads the copy nested under the resolving package first", async () => {
    const manifest = await io().readInstalledManifest(
      sandbox,
      "@prisma/orm-toolchain",
      "@prisma/cli",
    );
    expect(manifest?.version).toBe("8.0.1-dev.68");
  });

  test("falls back to the top copy when the resolving package has none", async () => {
    const manifest = await io().readInstalledManifest(
      sandbox,
      "@prisma/orm-toolchain",
      "prisma",
    );
    expect(manifest?.version).toBe("8.0.0-rc.28");
  });

  test("returns undefined for a package installed nowhere", async () => {
    const manifest = await io().readInstalledManifest(
      sandbox,
      "@prisma/composer-cli",
      "@prisma/cli",
    );
    expect(manifest).toBeUndefined();
  });

  test("an unreadable nested copy is not replaced by the top copy", async () => {
    writeManifest(
      join(
        sandbox,
        "node_modules/@prisma/cli/node_modules/@prisma/orm-toolchain",
      ),
      "{ not json",
    );
    await expect(
      io().readInstalledManifest(
        sandbox,
        "@prisma/orm-toolchain",
        "@prisma/cli",
      ),
    ).rejects.toThrow();
  });
});

describe("realTarballIo.listBuildScripts", () => {
  let sandbox: string;
  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), "tarball-io-"));
  });
  afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

  test("finds install scripts and binding.gyp, and ignores the lockfile's own flag", async () => {
    const modules = join(sandbox, "node_modules");
    writeManifest(join(modules, "esbuild"), {
      name: "esbuild",
      version: "0.28.2",
      scripts: { postinstall: "node install.js" },
    });
    writeManifest(join(modules, "before"), {
      name: "before",
      version: "1.1.0",
      scripts: { preinstall: "node check.js" },
    });
    writeManifest(join(modules, "during"), {
      name: "during",
      version: "1.2.0",
      scripts: { install: "node build.js" },
    });
    writeManifest(join(modules, "a/node_modules/native"), {
      name: "native",
      version: "1.0.0",
    });
    writeFileSync(join(modules, "a/node_modules/native/binding.gyp"), "{}");
    writeManifest(join(modules, "a"), {
      name: "a",
      version: "2.0.0",
      scripts: { build: "tsc", prepare: "tsc" },
    });
    writeManifest(join(modules, "fsevents"), {
      name: "fsevents",
      version: "2.3.3",
    });
    writeFileSync(
      join(modules, ".package-lock.json"),
      JSON.stringify({
        packages: {
          "node_modules/esbuild": {},
          "node_modules/before": {},
          "node_modules/during": {},
          "node_modules/a": {},
          "node_modules/a/node_modules/native": {},
          "node_modules/fsevents": { hasInstallScript: true },
        },
      }),
    );

    const built = await realTarballIo(join(sandbox, "work")).listBuildScripts(
      sandbox,
    );

    expect(built).toEqual([
      { name: "esbuild", version: "0.28.2" },
      { name: "before", version: "1.1.0" },
      { name: "during", version: "1.2.0" },
      { name: "native", version: "1.0.0" },
    ]);
  });
});
