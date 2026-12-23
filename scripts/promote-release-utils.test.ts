import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  formatPromotion,
  PromotionError,
  pendingNotice,
  planPromotion,
  productPinsOf,
  promotionPlan,
  type RegistryState,
  registryStateFrom,
  releaseRootMismatch,
} from "./promote-release-utils.ts";

const NOT_ON_REGISTRY = /not on the registry/;
const MOVES_BACK = /back to an older version/;
const ROLLBACK_AHEAD =
  /its latest is 8\.0\.0-rc\.25.*Roll the ORM or Composer back/;
const NAMES_PENDING =
  /would not move until.*@prisma\/orm-toolchain@8\.0\.0-rc\.26/;
const PIN_NOT_ON_NPM =
  /pins @prisma\/orm-toolchain@8\.0\.0-rc\.26, which is not on the registry/;
const OLDER_PIN = /older than its latest, 8\.0\.0-rc\.26/;
const COULD_NOT_READ = /Could not read prisma/;
const NOT_EXACT = /not an exact version/;
const PINS_DIFFER =
  /pin different versions of:\n {2}@prisma\/composer: 0\.41\.0 and 0\.40\.0/;
const NAMES_CLI = /@prisma\/cli@8\.0\.0-rc\.37/;
const NAMES_TAG = /v8\.0\.0-rc\.37/;

const NOTICE =
  /^::notice::.*@prisma\/composer@0\.41\.0\. Approve this run only if they are being promoted too/m;
const COMPOSER_NOT_ON_NPM =
  /pins @prisma\/composer@0\.41\.0, which is not on the registry/;
const NO_PINS = /pins no ORM or Composer version/;
const ODD_NAME = /pins @prisma\/orm_x, whose name/;

const release = [
  { name: "prisma", version: "8.0.0-rc.37" },
  { name: "@prisma/cli", version: "8.0.0-rc.37" },
];

const onRegistry = (latest: string): Map<string, RegistryState> =>
  new Map(
    ["prisma", "@prisma/cli"].map((name) => [
      name,
      { versions: ["8.0.0-rc.35", "8.0.0-rc.36", "8.0.0-rc.37"], latest },
    ]),
  );

const promotedPins = [
  {
    name: "@prisma/orm-toolchain",
    pinned: "8.0.0-rc.26",
    published: true,
    latest: "8.0.0-rc.26",
  },
  {
    name: "@prisma/composer",
    pinned: "0.41.0",
    published: true,
    latest: "0.41.0",
  },
];

const toolchainPin = (pinned: string, latest: string | undefined) => ({
  name: "@prisma/orm-toolchain",
  pinned,
  published: true,
  latest,
});

function refusal(run: () => unknown): string {
  let message = "";
  assert.throws(run, (error) => {
    message = error instanceof PromotionError ? error.message : "";
    return error instanceof PromotionError;
  });
  return message;
}

describe("planPromotion", () => {
  it("moves latest for both packages when the ORM and Composer pins are already latest", () => {
    const promotion = planPromotion({
      packages: release,
      registry: onRegistry("8.0.0-rc.36"),
      pins: promotedPins,
      allowDowngrade: false,
    });
    assert.deepEqual(
      promotion.moves.map(({ name, from, back }) => [name, from, back]),
      [
        ["@prisma/cli", "8.0.0-rc.36", false],
        ["prisma", "8.0.0-rc.36", false],
      ],
    );
    assert.deepEqual(promotionPlan("8.0.0-rc.37", promotion), {
      version: "8.0.0-rc.37",
      packages: [
        { name: "@prisma/cli", version: "8.0.0-rc.37" },
        { name: "prisma", version: "8.0.0-rc.37" },
      ],
      waitsFor: [
        { name: "@prisma/orm-toolchain", version: "8.0.0-rc.26" },
        { name: "@prisma/composer", version: "0.41.0" },
      ],
    });
    assert.deepEqual(promotion.pending, []);
    assert.equal(pendingNotice(promotion), undefined);
  });

  it("changes nothing on a second run", () => {
    const promotion = planPromotion({
      packages: release,
      registry: onRegistry("8.0.0-rc.37"),
      pins: promotedPins,
      allowDowngrade: false,
    });
    assert.equal(promotion.moves.length, 0);
    assert.equal(promotion.unchanged.length, 2);
  });

  it("moves nothing when a package is not on the registry", () => {
    const registry = onRegistry("8.0.0-rc.36");
    registry.set("@prisma/cli", {
      versions: ["8.0.0-rc.36"],
      latest: "8.0.0-rc.36",
    });
    const message = refusal(() =>
      planPromotion({
        packages: release,
        registry,
        pins: promotedPins,
        allowDowngrade: false,
      }),
    );
    assert.match(message, NOT_ON_REGISTRY);
    assert.match(message, NAMES_CLI);
  });

  it("refuses to move latest back unless allow-downgrade is on", () => {
    const options = {
      packages: release.map(({ name }) => ({ name, version: "8.0.0-rc.35" })),
      registry: onRegistry("8.0.0-rc.36"),
      pins: promotedPins,
    };
    assert.match(
      refusal(() => planPromotion({ ...options, allowDowngrade: false })),
      MOVES_BACK,
    );
    assert.equal(
      planPromotion({ ...options, allowDowngrade: true }).moves.length,
      2,
    );
  });

  it("does not count a development build on latest as a move back", () => {
    const promotion = planPromotion({
      packages: release,
      registry: onRegistry("8.0.0-rc.38-dev.4"),
      pins: promotedPins,
      allowDowngrade: false,
    });
    assert.equal(
      promotion.moves.every(({ back }) => !back),
      true,
    );
  });

  it("waits for a pinned version that is newer than its latest, or whose latest is unset or a development build", () => {
    for (const latest of ["8.0.0-rc.25", undefined, "8.0.0-rc.27-dev.3"]) {
      const promotion = planPromotion({
        packages: release,
        registry: onRegistry("8.0.0-rc.36"),
        pins: [toolchainPin("8.0.0-rc.26", latest), ...promotedPins.slice(1)],
        allowDowngrade: false,
      });
      assert.deepEqual(
        promotion.pending.map(({ name }) => name),
        ["@prisma/orm-toolchain"],
      );
      const line = `  @prisma/orm-toolchain@8.0.0-rc.26 (latest is ${latest ?? "unset"})`;
      assert.ok(formatPromotion(promotion).includes(line));
      assert.match(pendingNotice(promotion) ?? "", NAMES_PENDING);
      assert.equal(
        promotionPlan("8.0.0-rc.37", promotion).waitsFor.length,
        2,
        "a rerun checks every pin again, not only those pending now",
      );
    }
  });

  it("refuses a pinned version that is not on the registry", () => {
    const message = refusal(() =>
      planPromotion({
        packages: release,
        registry: onRegistry("8.0.0-rc.36"),
        pins: [
          { ...toolchainPin("8.0.0-rc.26", "8.0.0-rc.25"), published: false },
        ],
        allowDowngrade: false,
      }),
    );
    assert.match(message, PIN_NOT_ON_NPM);
  });

  it("refuses a rollback to a release pinning a version newer than latest, since no promotion is coming to wait for", () => {
    const message = refusal(() =>
      planPromotion({
        packages: release.map(({ name }) => ({ name, version: "8.0.0-rc.35" })),
        registry: onRegistry("8.0.0-rc.36"),
        pins: [toolchainPin("8.0.0-rc.26", "8.0.0-rc.25")],
        allowDowngrade: true,
      }),
    );
    assert.match(message, ROLLBACK_AHEAD);
  });

  it("refuses a release pinning an older version than latest, except in a rollback", () => {
    const pins = [toolchainPin("8.0.0-rc.25", "8.0.0-rc.26")];
    assert.match(
      refusal(() =>
        planPromotion({
          packages: release,
          registry: onRegistry("8.0.0-rc.36"),
          pins,
          allowDowngrade: true,
        }),
      ),
      OLDER_PIN,
    );
    const rollback = planPromotion({
      packages: release.map(({ name }) => ({ name, version: "8.0.0-rc.35" })),
      registry: onRegistry("8.0.0-rc.36"),
      pins,
      allowDowngrade: true,
    });
    assert.equal(rollback.moves.length, 2);
    assert.deepEqual(promotionPlan("8.0.0-rc.35", rollback).waitsFor, []);
  });
});

describe("product pins", () => {
  for (const [what, pins, problem] of [
    ["no pin at all", [], NO_PINS],
    [
      "a pin the promote job could not wait for",
      [{ ...toolchainPin("8.0.0-rc.26", undefined), name: "@prisma/orm_x" }],
      ODD_NAME,
    ],
  ] as const) {
    it(`refuses ${what}`, () => {
      const message = refusal(() =>
        planPromotion({
          packages: release,
          registry: onRegistry("8.0.0-rc.36"),
          pins,
          allowDowngrade: false,
        }),
      );
      assert.match(message, problem);
    });
  }

  it("refuses a pin that is not an exact version", () => {
    assert.match(
      refusal(() =>
        planPromotion({
          packages: release,
          registry: onRegistry("8.0.0-rc.36"),
          pins: [
            {
              name: "@prisma/composer",
              pinned: "^0.40.0",
              published: false,
              latest: "0.41.0",
            },
          ],
          allowDowngrade: false,
        }),
      ),
      NOT_EXACT,
    );
  });

  it("reads only ORM and Composer pins, from both prisma and @prisma/cli", () => {
    const pins = productPinsOf([
      {
        name: "@prisma/cli",
        dependencies: {
          "@prisma/orm-toolchain": "8.0.0-rc.26",
          "@prisma/cli-engine": "0.10.4",
          effect: "4.1.4",
        },
      },
      { name: "prisma", dependencies: { "@prisma/composer": "0.41.0" } },
    ]);
    assert.deepEqual(
      [...pins],
      [
        ["@prisma/orm-toolchain", "8.0.0-rc.26"],
        ["@prisma/composer", "0.41.0"],
      ],
    );
  });

  it("refuses when prisma and @prisma/cli pin different versions", () => {
    assert.match(
      refusal(() =>
        productPinsOf([
          {
            name: "@prisma/cli",
            dependencies: { "@prisma/composer": "0.41.0" },
          },
          { name: "prisma", dependencies: { "@prisma/composer": "0.40.0" } },
        ]),
      ),
      PINS_DIFFER,
    );
  });
});

describe("promote-release.ts", () => {
  // `composer` is what the stand-in npm has of @prisma/composer, which the release pins at 0.41.0.
  function check(composer: { versions: string[]; latest: string }) {
    const dir = mkdtempSync(join(tmpdir(), "promote-release-"));
    try {
      const manifest = {
        version: "8.0.0-rc.37",
        dependencies: { "@prisma/composer": "0.41.0" },
      };
      for (const [folder, name] of [
        [".", "root"],
        ["packages/cli", "@prisma/cli"],
        ["packages/prisma", "prisma"],
      ] as const) {
        mkdirSync(join(dir, folder), { recursive: true });
        writeFileSync(
          join(dir, folder, "package.json"),
          JSON.stringify({ ...manifest, name }),
        );
      }
      const view = (versions: string[], latest: string) =>
        JSON.stringify({ versions, "dist-tags": { latest } });
      mkdirSync(join(dir, "bin"));
      writeFileSync(
        join(dir, "bin", "npm"),
        [
          "#!/usr/bin/env bash",
          'case "$1 $2 $3" in',
          `  "view @prisma/composer "*) echo '${view(composer.versions, composer.latest)}';;`,
          `  "view "*) echo '${view(["8.0.0-rc.36", "8.0.0-rc.37"], "8.0.0-rc.36")}';;`,
          `  "dist-tag ls @prisma/composer") echo "latest: ${composer.latest}";;`,
          '  "dist-tag ls "*) echo "latest: 8.0.0-rc.36";;',
          "  *) exit 1;;",
          "esac",
        ].join("\n"),
      );
      chmodSync(join(dir, "bin", "npm"), 0o755);
      const planOut = join(dir, "plan.json");
      const script = new URL("./promote-release.ts", import.meta.url).pathname;
      const result = spawnSync(
        "node",
        [script, "8.0.0-rc.37", "--release-root", dir, "--plan-out", planOut],
        {
          encoding: "utf8",
          env: { PATH: `${join(dir, "bin")}:${process.env.PATH}` },
        },
      );
      const plan = existsSync(planOut)
        ? JSON.parse(readFileSync(planOut, "utf8"))
        : undefined;
      return { ...result, plan };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("passes a pin that is on npm but not latest, with a notice and the pin in the plan", () => {
    const result = check({ versions: ["0.40.0", "0.41.0"], latest: "0.40.0" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, NOTICE);
    assert.deepEqual(result.plan.waitsFor, [
      { name: "@prisma/composer", version: "0.41.0" },
    ]);
  });

  it("refuses a pin that is not on npm, and writes no plan", () => {
    const result = check({ versions: ["0.40.0"], latest: "0.40.0" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, COMPOSER_NOT_ON_NPM);
    assert.equal(result.plan, undefined);
  });
});

describe("a finished rollback", () => {
  it("passes a repeat run, so the second run is harmless as promised", () => {
    const promotion = planPromotion({
      packages: release.map(({ name }) => ({ name, version: "8.0.0-rc.35" })),
      registry: onRegistry("8.0.0-rc.35"),
      pins: [toolchainPin("8.0.0-rc.25", "8.0.0-rc.26")],
      allowDowngrade: true,
    });
    assert.equal(promotion.moves.length, 0);
  });
});

describe("registryStateFrom", () => {
  it("reads versions and latest", () => {
    assert.deepEqual(
      registryStateFrom("prisma", {
        status: 0,
        stdout: JSON.stringify({
          versions: ["8.0.0-rc.36"],
          "dist-tags": { latest: "8.0.0-rc.36", next: "8.0.0-rc.36" },
        }),
        stderr: "",
      }),
      { versions: ["8.0.0-rc.36"], latest: "8.0.0-rc.36" },
    );
  });

  it("reads a package the registry does not have as empty", () => {
    assert.deepEqual(
      registryStateFrom("prisma", {
        status: 1,
        stdout: "",
        stderr: "npm error code E404",
      }),
      { versions: [], latest: undefined },
    );
  });

  it("stops on any other registry failure", () => {
    assert.match(
      refusal(() =>
        registryStateFrom("prisma", {
          status: 1,
          stdout: "",
          stderr: "ETIMEDOUT",
        }),
      ),
      COULD_NOT_READ,
    );
  });
});

describe("releaseRootMismatch", () => {
  it("accepts the release asked for and names the tag otherwise", () => {
    assert.equal(releaseRootMismatch("8.0.0-rc.37", "8.0.0-rc.37"), undefined);
    assert.match(
      releaseRootMismatch("8.0.0-rc.36", "8.0.0-rc.37") ?? "",
      NAMES_TAG,
    );
  });
});
