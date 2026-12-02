import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  applyUpdates,
  compareVersions,
  computeUpdates,
  isPackageAbsent,
  pinChanges,
  publishedVersions,
  selectTag,
  tagsFor,
} from "./update-product-versions.mjs";

const CLI = "packages/cli/package.json";
const PRISMA = "packages/prisma/package.json";

describe("tagsFor", () => {
  it("reads each package's own release tags on the release channel", () => {
    assert.deepEqual(tagsFor({ release: ["latest"] }, "release"), ["latest"]);
    assert.deepEqual(tagsFor({ release: ["next", "latest"] }, "release"), [
      "next",
      "latest",
    ]);
  });

  it("reads the shared dev tag on the dev channel", () => {
    assert.deepEqual(tagsFor({ release: ["next", "latest"] }, "dev"), ["dev"]);
  });
});

describe("selectTag", () => {
  it("takes the first candidate the package publishes", () => {
    assert.deepEqual(
      selectTag({ next: "8.0.0-rc.2", latest: "8.0.0-rc.1" }, [
        "next",
        "latest",
      ]),
      { tag: "next", version: "8.0.0-rc.2" },
    );
  });

  /**
   * The case that makes this a list: a product that has not created the
   * preferred tag must still be followed, not silently skipped.
   */
  it("falls through to a later candidate when the preferred tag does not exist", () => {
    assert.deepEqual(
      selectTag({ latest: "8.0.0-rc.1", dev: "8.0.0-rc.1-dev.46" }, [
        "next",
        "latest",
      ]),
      { tag: "latest", version: "8.0.0-rc.1" },
    );
  });

  it("takes next while a release waits to be promoted", () => {
    assert.deepEqual(
      selectTag({ next: "8.0.0-rc.26", latest: "8.0.0-rc.25" }, [
        "next",
        "latest",
      ]),
      { tag: "next", version: "8.0.0-rc.26" },
    );
  });

  it("takes next once it and latest name the same version", () => {
    assert.deepEqual(
      selectTag({ next: "0.41.0", latest: "0.41.0" }, ["next", "latest"]),
      { tag: "next", version: "0.41.0" },
    );
  });

  it("never takes a stale next behind latest, so no pin moves backwards", () => {
    assert.deepEqual(
      selectTag({ next: "8.0.0-rc.25", latest: "8.0.0-rc.27" }, [
        "next",
        "latest",
      ]),
      { tag: "latest", version: "8.0.0-rc.27" },
    );
  });

  it("finds nothing when the package publishes none of them", () => {
    assert.equal(
      selectTag({ dev: "0.1.0-dev.1" }, ["next", "latest"]),
      undefined,
    );
  });
});

describe("isPackageAbsent", () => {
  it("reads npm's answer for a package that does not exist", () => {
    assert.equal(
      isPackageAbsent("npm error code E404\nnpm error 404 Not Found"),
      true,
    );
  });

  /**
   * The reason this is a function and not a bare `catch`: any of these
   * read as "not published" would leave a dev publish pinned to the
   * committed release versions while calling itself a dev build.
   */
  it("refuses to read any other failure as absence", () => {
    assert.equal(isPackageAbsent("npm error code ETIMEDOUT"), false);
    assert.equal(isPackageAbsent("npm error code E401 Unauthorized"), false);
    assert.equal(isPackageAbsent("npm error code EAI_AGAIN"), false);
    assert.equal(isPackageAbsent("execFileSync ENOENT npm"), false);
    assert.equal(isPackageAbsent(""), false);
  });
});

describe("computeUpdates", () => {
  it("moves a watched dependency whose registry version moved", () => {
    const updates = computeUpdates(
      [
        {
          path: CLI,
          manifest: {
            dependencies: {
              "@prisma/composer-cli": "0.6.0-dev.22",
              left: "1.0.0",
            },
          },
        },
      ],
      new Map([["@prisma/composer-cli", "0.7.0"]]),
    );
    assert.deepEqual(updates, [
      {
        path: CLI,
        field: "dependencies",
        name: "@prisma/composer-cli",
        from: "0.6.0-dev.22",
        to: "0.7.0",
      },
    ]);
  });

  /** Both manifests carry the same pins; missing one is how they drift. */
  it("updates every manifest that declares the package", () => {
    const updates = computeUpdates(
      [
        {
          path: CLI,
          manifest: { dependencies: { "@prisma/orm-toolchain": "8.0.0-rc.1" } },
        },
        {
          path: PRISMA,
          manifest: { dependencies: { "@prisma/orm-toolchain": "8.0.0-rc.1" } },
        },
      ],
      new Map([["@prisma/orm-toolchain", "8.0.0-rc.2"]]),
    );
    assert.deepEqual(
      updates.map((update) => update.path),
      [CLI, PRISMA],
    );
  });

  it("repairs a manifest that has already drifted from its sibling", () => {
    const updates = computeUpdates(
      [
        {
          path: CLI,
          manifest: { dependencies: { "@prisma/composer-cli": "0.7.0" } },
        },
        {
          path: PRISMA,
          manifest: {
            dependencies: { "@prisma/composer-cli": "0.6.0-dev.22" },
          },
        },
      ],
      new Map([["@prisma/composer-cli", "0.7.0"]]),
    );
    assert.deepEqual(updates, [
      {
        path: PRISMA,
        field: "dependencies",
        name: "@prisma/composer-cli",
        from: "0.6.0-dev.22",
        to: "0.7.0",
      },
    ]);
  });

  it("finds a watched package in devDependencies too — the library the fixture needs", () => {
    const updates = computeUpdates(
      [
        {
          path: CLI,
          manifest: {
            dependencies: { "@prisma/composer-cli": "0.7.0" },
            devDependencies: { "@prisma/composer": "0.6.0-dev.22" },
          },
        },
      ],
      new Map([
        ["@prisma/composer-cli", "0.7.0"],
        ["@prisma/composer", "0.7.0"],
      ]),
    );
    assert.deepEqual(updates, [
      {
        path: CLI,
        field: "devDependencies",
        name: "@prisma/composer",
        from: "0.6.0-dev.22",
        to: "0.7.0",
      },
    ]);
  });

  it("skips watched packages a manifest does not declare — candidates, not requirements", () => {
    const updates = computeUpdates(
      [{ path: CLI, manifest: { dependencies: { left: "1.0.0" } } }],
      new Map([["@prisma/composer-cli", "0.7.0"]]),
    );
    assert.deepEqual(updates, []);
  });

  it("skips a package the registry has never seen at its tag", () => {
    const updates = computeUpdates(
      [
        {
          path: CLI,
          manifest: {
            dependencies: { "@prisma/orm-toolchain": "8.0.0-rc.1-dev.40" },
          },
        },
      ],
      new Map([["@prisma/orm-toolchain", undefined]]),
    );
    assert.deepEqual(updates, []);
  });

  it("reports every moved package in one run", () => {
    const updates = computeUpdates(
      [
        {
          path: CLI,
          manifest: {
            dependencies: {
              "@prisma/composer-cli": "0.6.0",
              "@prisma/orm-toolchain": "8.0.0-rc.1",
            },
          },
        },
      ],
      new Map([
        ["@prisma/composer-cli", "0.7.0"],
        ["@prisma/orm-toolchain", "8.0.0-rc.2"],
      ]),
    );
    assert.equal(updates.length, 2);
  });
});

describe("compareVersions", () => {
  it("orders the version shapes the products publish", () => {
    const ascending = [
      "0.40.0",
      "0.41.0",
      "8.0.0-rc.2",
      "8.0.0-rc.10",
      "8.0.0",
      "8.0.1-dev.40",
      "8.0.1",
      "8.1.0",
    ];
    for (let i = 0; i < ascending.length - 1; i++) {
      assert.ok(
        compareVersions(ascending[i], ascending[i + 1]) < 0,
        `${ascending[i]} < ${ascending[i + 1]}`,
      );
      assert.ok(compareVersions(ascending[i + 1], ascending[i]) > 0);
    }
    assert.equal(compareVersions("8.0.0-rc.26", "8.0.0-rc.26"), 0);
  });
});

describe("the release table", () => {
  /**
   * The ORM, Composer and this CLI publish a release under `next` and move
   * `latest` only once the releases are checked together. Following only
   * `latest` would miss a product release until it is promoted, and open
   * pull requests that move pins back to the older `latest`.
   */
  it("reads next before latest for every product it asks the registry about", () => {
    const asked = new Map();
    publishedVersions("release", (name, tags) => {
      asked.set(name, tags);
      return "1.0.0";
    });
    assert.ok(asked.size > 0);
    for (const [name, tags] of asked) {
      assert.deepEqual(tags, ["next", "latest"], name);
    }
  });
});

describe("publishedVersions", () => {
  const registry = {
    "@prisma/composer-cli": "0.41.0",
    "@prisma/composer": "0.41.0",
    "@prisma/orm-toolchain": "8.0.0-rc.26",
    "@prisma/orm-framework": "8.0.0-rc.27",
  };

  /**
   * These ORM packages name each other as exact peers, so their pins must
   * agree with the toolchain's. Reading each package's own tag could catch
   * the ORM mid-publish with some moved and others not.
   */
  const FOLLOWS_TOOLCHAIN = [
    "@prisma/orm-framework",
    "@prisma/orm-postgres",
    "@prisma/orm-family-sql",
    "@prisma/orm-target-postgres",
  ];

  it("pins each ORM package at the toolchain's version without asking the registry", () => {
    const asked = [];
    const published = publishedVersions("release", (name) => {
      asked.push(name);
      return registry[name];
    });
    for (const name of FOLLOWS_TOOLCHAIN) {
      assert.equal(published.get(name), "8.0.0-rc.26", name);
      assert.equal(asked.includes(name), false, name);
    }
  });

  it("moves every ORM package in the same run as the toolchain", () => {
    const updates = computeUpdates(
      [
        {
          path: PRISMA,
          manifest: {
            dependencies: Object.fromEntries(
              ["@prisma/orm-toolchain", ...FOLLOWS_TOOLCHAIN].map((name) => [
                name,
                "8.0.0-rc.25",
              ]),
            ),
          },
        },
      ],
      publishedVersions("release", (name) => registry[name]),
    );
    assert.deepEqual(
      updates.map(({ name, to }) => [name, to]).sort(),
      ["@prisma/orm-toolchain", ...FOLLOWS_TOOLCHAIN]
        .map((name) => [name, "8.0.0-rc.26"])
        .sort(),
    );
  });
});

/**
 * A product package the shell pins but this script does not watch stays on
 * its old version while the rest move, and one missing from the install-age
 * exemption fails the release pull request's install for a day.
 */
const PRODUCT_PACKAGE = /^@prisma\/(orm-|composer)/;
const EXEMPT_LIST_START = /^minimumReleaseAgeExclude:\n/m;
const NEXT_TOP_LEVEL_KEY = /^\S/m;
const EXEMPT_ENTRY = /^ {2}- '([^']+)'$/gm;

describe("the shell's product pins", () => {
  const watched = new Set(publishedVersions("release", () => "1.0.0").keys());
  const workspace = readFileSync(
    new URL("../pnpm-workspace.yaml", import.meta.url),
    "utf8",
  );
  const exemptBlock =
    workspace.split(EXEMPT_LIST_START)[1]?.split(NEXT_TOP_LEVEL_KEY)[0] ?? "";
  const exempt = [...exemptBlock.matchAll(EXEMPT_ENTRY)].map(
    (match) => match[1],
  );
  const productPins = [CLI, PRISMA].flatMap((path) => {
    const manifest = JSON.parse(
      readFileSync(new URL(`../${path}`, import.meta.url), "utf8"),
    );
    return Object.keys(manifest.dependencies ?? {}).filter((name) =>
      PRODUCT_PACKAGE.test(name),
    );
  });

  it("finds product pins to check", () => {
    assert.ok(productPins.length > 0);
  });

  it("watches every product package the shell pins", () => {
    assert.deepEqual(
      productPins.filter((name) => !watched.has(name)),
      [],
    );
  });

  it("exempts every product package the shell pins from the install-age quarantine", () => {
    assert.deepEqual(
      productPins.filter((name) => !exempt.includes(name)),
      [],
    );
  });
});

describe("applyUpdates", () => {
  it("writes each update into the manifest it names", () => {
    const manifests = [
      {
        path: CLI,
        manifest: {
          dependencies: { "@prisma/composer-cli": "0.6.0-dev.22" },
          devDependencies: { "@prisma/composer": "0.6.0-dev.22" },
        },
      },
      {
        path: PRISMA,
        manifest: {
          dependencies: { "@prisma/composer-cli": "0.6.0-dev.22" },
        },
      },
    ];
    applyUpdates(
      manifests,
      computeUpdates(
        manifests,
        new Map([
          ["@prisma/composer-cli", "0.7.0"],
          ["@prisma/composer", "0.7.0"],
        ]),
      ),
    );
    assert.deepEqual(manifests[0].manifest, {
      dependencies: { "@prisma/composer-cli": "0.7.0" },
      devDependencies: { "@prisma/composer": "0.7.0" },
    });
    assert.deepEqual(manifests[1].manifest, {
      dependencies: { "@prisma/composer-cli": "0.7.0" },
    });
  });
});

describe("pinChanges", () => {
  const manifests = (cli, prisma) => [
    { path: CLI, manifest: { dependencies: cli } },
    { path: PRISMA, manifest: { dependencies: prisma } },
  ];

  /**
   * The case that needs it: a follow pull request merged after a release
   * that already took its version number, so main holds pins no release
   * shipped and the registry comparison finds nothing to move.
   */
  it("lists each watched pin main moved since the last release, once", () => {
    assert.deepEqual(
      pinChanges(
        manifests(
          { "@prisma/orm-toolchain": "8.0.0-rc.21", execa: "^9.0.0" },
          { "@prisma/orm-toolchain": "8.0.0-rc.21" },
        ),
        manifests(
          { "@prisma/orm-toolchain": "8.0.0-rc.22", execa: "^9.6.1" },
          { "@prisma/orm-toolchain": "8.0.0-rc.22" },
        ),
      ),
      [
        {
          name: "@prisma/orm-toolchain",
          from: "8.0.0-rc.21",
          to: "8.0.0-rc.22",
        },
      ],
    );
  });

  it("finds nothing when main holds the pins the last release shipped", () => {
    const pins = { "@prisma/composer-cli": "0.36.0" };
    assert.deepEqual(
      pinChanges(manifests(pins, pins), manifests(pins, pins)),
      [],
    );
  });
});
