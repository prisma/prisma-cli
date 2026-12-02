import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { promotionProblems, readState } from "./check-promotion.mjs";

const PRODUCTS_FIRST = /Promote the ORM and Composer releases first/;
const OLDER_PIN = /older than its latest, 8.0.0-rc.26/;

const published = (latest) => ({
  prisma: { published: true, latest },
  "@prisma/cli": { published: true, latest },
});

const promotedPins = {
  "@prisma/orm-toolchain": { pinned: "8.0.0-rc.26", latest: "8.0.0-rc.26" },
  "@prisma/composer": { pinned: "0.41.0", latest: "0.41.0" },
};

describe("promotionProblems", () => {
  it("allows a published, newer version whose products are already latest", () => {
    assert.deepEqual(
      promotionProblems({
        version: "8.0.0-rc.37",
        allowOlder: false,
        cli: published("8.0.0-rc.36"),
        pins: promotedPins,
      }),
      [],
    );
  });

  it("allows promoting the version that is already latest, so a second run is harmless", () => {
    assert.deepEqual(
      promotionProblems({
        version: "8.0.0-rc.37",
        allowOlder: false,
        cli: published("8.0.0-rc.37"),
        pins: promotedPins,
      }),
      [],
    );
  });

  it("refuses a version that is not on npm", () => {
    const problems = promotionProblems({
      version: "8.0.0-rc.37",
      allowOlder: false,
      cli: {
        prisma: { published: true, latest: "8.0.0-rc.36" },
        "@prisma/cli": { published: false, latest: "8.0.0-rc.36" },
      },
      pins: promotedPins,
    });
    assert.deepEqual(problems, ["@prisma/cli@8.0.0-rc.37 is not on npm."]);
  });

  it("refuses a version older than latest unless the promoter allows it", () => {
    const state = {
      version: "8.0.0-rc.35",
      cli: published("8.0.0-rc.36"),
      pins: promotedPins,
    };
    assert.equal(promotionProblems({ ...state, allowOlder: false }).length, 2);
    assert.deepEqual(promotionProblems({ ...state, allowOlder: true }), []);
  });

  it("refuses a CLI whose ORM or Composer pins are not latest yet", () => {
    const problems = promotionProblems({
      version: "8.0.0-rc.37",
      allowOlder: false,
      cli: published("8.0.0-rc.36"),
      pins: {
        ...promotedPins,
        "@prisma/orm-toolchain": {
          pinned: "8.0.0-rc.26",
          latest: "8.0.0-rc.25",
        },
      },
    });
    assert.equal(problems.length, 1);
    assert.match(problems[0], PRODUCTS_FIRST);
  });

  it("refuses a malformed version before reading anything else", () => {
    for (const version of ["8.0.0-rc.37; rm -rf /", "latest", "8.0.0-dev.3"]) {
      assert.equal(
        promotionProblems({ version, allowOlder: false, cli: {}, pins: {} })
          .length,
        1,
        version,
      );
    }
  });

  it("refuses a CLI that pins an older product than latest, unless it is a rollback", () => {
    const state = {
      version: "8.0.0-rc.35",
      cli: published("8.0.0-rc.36"),
      pins: {
        "@prisma/orm-toolchain": {
          pinned: "8.0.0-rc.25",
          latest: "8.0.0-rc.26",
        },
      },
    };
    const problems = promotionProblems({ ...state, allowOlder: false });
    assert.ok(problems.some((problem) => OLDER_PIN.test(problem)));
    assert.deepEqual(promotionProblems({ ...state, allowOlder: true }), []);
  });

  it("does not let allow-older pass older pins when the version is not a rollback", () => {
    const problems = promotionProblems({
      version: "8.0.0-rc.37",
      allowOlder: true,
      cli: published("8.0.0-rc.36"),
      pins: {
        "@prisma/orm-toolchain": {
          pinned: "8.0.0-rc.25",
          latest: "8.0.0-rc.26",
        },
      },
    });
    assert.equal(problems.length, 1);
    assert.match(problems[0], OLDER_PIN);
  });

  it("refuses a CLI pinning a product that has no latest", () => {
    const problems = promotionProblems({
      version: "8.0.0-rc.37",
      allowOlder: false,
      cli: published("8.0.0-rc.36"),
      pins: {
        "@prisma/orm-toolchain": { pinned: "8.0.0-rc.26", latest: undefined },
      },
    });
    assert.match(problems[0], PRODUCTS_FIRST);
  });

  it("refuses a rollback whose pins are newer than the products' latest", () => {
    const problems = promotionProblems({
      version: "8.0.0-rc.30",
      allowOlder: true,
      cli: published("8.0.0-rc.36"),
      pins: {
        "@prisma/orm-toolchain": {
          pinned: "8.0.0-rc.27",
          latest: "8.0.0-rc.26",
        },
      },
    });
    assert.match(problems[0], PRODUCTS_FIRST);
  });
});

describe("readState", () => {
  const registry = {
    "prisma@8.0.0-rc.37 version": "8.0.0-rc.37",

    "@prisma/cli@8.0.0-rc.37 dependencies": {
      "@prisma/orm-toolchain": "8.0.0-rc.26",
      "@prisma/composer": "0.41.0",
      "@prisma/cli-engine": "0.10.4",
      effect: "4.1.4",
    },
  };
  const latest = {
    prisma: "8.0.0-rc.36",
    "@prisma/cli": "8.0.0-rc.36",
    "@prisma/orm-toolchain": "8.0.0-rc.26",
    "@prisma/composer": "0.41.0",
  };
  const reads = {
    view: (spec, field) => registry[`${spec} ${field}`],
    latestOf: (name) => latest[name],
  };

  it("checks only the ORM and Composer pins, not the engine or third-party packages", () => {
    assert.deepEqual(Object.keys(readState("8.0.0-rc.37", false, reads).pins), [
      "@prisma/orm-toolchain",
      "@prisma/composer",
    ]);
  });

  it("reports a version npm does not have as unpublished", () => {
    const { cli } = readState("8.0.0-rc.37", false, reads);
    assert.equal(cli.prisma.published, true);
    assert.equal(cli["@prisma/cli"].published, false);
  });
});
