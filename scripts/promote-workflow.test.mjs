import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { parse } from "yaml";
import { PIN_NAME, PIN_VERSION } from "./promote-release-utils.ts";

const ALLOW_DOWNGRADE_GUARD = /^\$\{\{ inputs\.allow-downgrade \}\}$/;
const workflow = parse(
  readFileSync(
    new URL("../.github/workflows/publish.yml", import.meta.url),
    "utf8",
  ),
);
const moveStep = workflow.jobs.promote.steps.find((step) => step.id === "move");
const permissionStep = workflow.jobs.promote.steps.find(
  (step) => step.name === "Check npm lets this job move the tags",
);
const waitStep = workflow.jobs.promote.steps.find(
  (step) => step.name === "Wait for the pinned versions",
);
const markStep = workflow.jobs["mark-latest"].steps.at(-1);
const semverLt = workflow.env.SEMVER_LT;

/** A startup file can put the real `npm`, `gh` and `curl` back in front of the stand-ins. */
const NO_STARTUP_FILES = ["--noprofile", "--norc"];

function read(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

// Runs the permission step and then the move step against a stand-in registry client that logs its calls. `latest` gives a
// package's current latest; `missing` lists name@version the registry lacks; `failing` lists
// name@version whose move of latest fails; `unticked` lists packages whose trusted publisher
// refuses every tag change; `removalFails` lists packages whose throwaway tag cannot be
// removed; `lookupFailsOnce` lists packages whose first lookup fails.
function runMove(
  plan,
  {
    latest = {},
    missing = [],
    failing = [],
    unticked = [],
    removalFails = [],
    allowDowngrade = false,
    lookupFailsOnce = [],
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "promote-move-"));
  try {
    const calls = join(dir, "calls");
    const list = (values) => values.map((value) => `"${value}"`).join(" ");
    writeFileSync(
      join(dir, "npm"),
      [
        "#!/usr/bin/env bash",
        `echo "$*" >> "${calls}"`,
        'if [ "$1" = view ] && [ "$3" = version ]; then',
        `  for m in ${list(missing)}; do [ "$m" = "$2" ] && exit 0; done`,
        '  echo "$' + '{2##*@}"; exit 0',
        "fi",
        'if [ "$1" = view ]; then',
        `  echo "${plan.version}"; exit 0 # up to five minutes old, so never to be used`,
        "fi",
        `for u in ${list(unticked)}; do [ "$1" = dist-tag ] && [ "$` +
          `{3%@*}" = "$u" ] && exit 1; done`,
        `for r in ${list(removalFails)}; do [ "$2" = rm ] && [ "$3" = "$r" ] && exit 1; done`,
        `for f in ${list(failing)}; do [ "$f" = "$3" ] && [ "$4" = latest ] && exit 1; done`,
        "exit 0",
        "",
      ].join("\n"),
    );
    chmodSync(join(dir, "npm"), 0o755);
    writeFileSync(
      join(dir, "curl"),
      [
        "#!/usr/bin/env bash",
        'url="$' +
          '{@: -1}"; name="$' +
          '{url#https://registry.npmjs.org/-/package/}"',
        'name="$' + '{name%/dist-tags}"; name="$' + '{name/\\%2f//}"',
        `for f in ${list(lookupFailsOnce)}; do [ "$f" = "$name" ] && [ ! -e "${dir}/lookup-failed" ] && touch "${dir}/lookup-failed" && exit 22; done`,
        ...Object.entries(latest).map(
          ([name, version]) =>
            `[ "$name" = "${name}" ] && echo '{"latest":"${version}"}' && exit 0`,
        ),
        `echo '{"latest":"0.0.0"}'`,
      ].join("\n"),
    );
    chmodSync(join(dir, "curl"), 0o755);
    const output = join(dir, "output");
    writeFileSync(output, "");
    // Two shells, as on GitHub, so neither step can lean on the other's variables.
    const run = (step) =>
      spawnSync("bash", [...NO_STARTUP_FILES, "-e", "-c", step.run], {
        encoding: "utf8",
        env: {
          PATH: `${dir}:${process.env.PATH}`,
          PLAN: JSON.stringify(plan),
          RUNNER_TEMP: dir,
          GITHUB_OUTPUT: output,
          GITHUB_RUN_ID: "7",
          GITHUB_RUN_ATTEMPT: "1",
          SEMVER_LT: semverLt,
          LATEST_OF: workflow.env.LATEST_OF,
          ALLOW_DOWNGRADE: String(allowDowngrade),
        },
      });
    const results = [run(permissionStep)];
    if (results[0].status === 0) results.push(run(moveStep));
    const logged = read(calls).split("\n");
    return {
      status: results.at(-1).status,
      log: results.map(({ stdout, stderr }) => stdout + stderr).join(""),
      moves: logged.filter(
        (line) => line.startsWith("dist-tag add") && line.endsWith(" latest"),
      ),
      probes: logged.filter((line) => line.endsWith(" promote-check-7-1")),
      output: read(output).trim(),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const GROUP =
  /^\$\{\{ inputs\.promote-version == '' && 'npm-publish' \|\| \(\(inputs\.dry-run \|\| github\.ref != 'refs\/heads\/main'\) && format\('npm-promote-dry-run-\{0\}', github\.run_id\) \|\| 'npm-promote'\) \}\}$/;
const ON_MAIN = /refs\/heads\/main/;
const NOT_DRY_RUN = /!inputs\.dry-run/;
const PROMOTING = /inputs\.promote-version != ''/;
const PUBLISHING = /inputs\.promote-version == ''/;
const CREDENTIAL_ENV = /NODE_AUTH_TOKEN|NPM_.*TOKEN|NPM_CONFIG/;
const CREDENTIAL_USE = /secrets\.|_authToken|NPM_CONFIG_USERCONFIG|\.npmrc/;
const EXACT_NPM = /npm@\d+\.\d+\.\d+ *$/m;
const NO_SCRIPTS = /--ignore-scripts/;
const NOT_ON_REGISTRY = /prisma@8\.1\.0 is not on the registry/;
const RERUN_FINISHES =
  /Moved in this run: @prisma\/cli\. Run the workflow again to move the rest/;
const REFUSED_TAG_MOVE =
  /npm refused a tag change on: @prisma\/cli prisma\. Nothing moved\..*tick "Allow npm dist-tag"/;
const UNREMOVED =
  /Could not remove the promote-check-7-1 tag from: @prisma\/cli\./;
const LATEST_LOOKUP_FAILED = /Reading the repository's Latest release failed/;
const MOVE_BACK = /from 8\.2\.0 back to 8\.1\.0.*allow-downgrade/;
const LOOKUP_FAILED = /Reading the current latest of prisma failed/;
const MARK_BACK = /v8\.2\.0, newer than v8\.1\.0.*allow-downgrade/;
const NOT_LATEST_IN_TIME =
  /::error::.*@prisma\/orm-toolchain@8\.1\.0 \(latest is 8\.0\.1\)\. Nothing moved\./;
const ERROR_NAMES_COMPOSER = /::error::.*composer@/;
const PIN_OVERTAKEN = /@prisma\/composer.*0\.49\.0.*Nothing moved/;
const EVALUATED = /^ran$/m;
const DIST_TAG_REFUSED = /a promotion always moves latest/;
const DOWNGRADE_REFUSED = /allow-downgrade applies only to a promotion/;

const plan = {
  version: "8.1.0",
  packages: ["@prisma/cli", "prisma"].map((name) => ({
    name,
    version: "8.1.0",
  })),
};

describe("the promotion jobs of publish.yml", () => {
  it("give the npm identity only to the job that runs no repository code and cannot write the repository", () => {
    const { check, promote } = workflow.jobs;
    assert.equal(promote.environment, "npm-promote");
    assert.deepEqual(promote.permissions, { "id-token": "write" });
    assert.ok(promote.steps.every((step) => step.uses === undefined));
    assert.deepEqual(check.permissions, { contents: "read" });
    assert.deepEqual(workflow.jobs["mark-latest"].permissions, {
      contents: "write",
    });
    assert.match(promote.if, ON_MAIN);
    assert.match(promote.if, NOT_DRY_RUN);
    assert.match(promote.if, PROMOTING);
  });

  it("run only for a promotion, and the publish jobs never do", () => {
    assert.match(workflow.jobs.check.if, PROMOTING);
    assert.match(workflow.jobs.version.if, PUBLISHING);
    assert.equal(workflow.jobs.dev.needs, "version");
    assert.equal(workflow.jobs.release.needs, "version");
  });

  it("use no stored npm token and write no npm credentials", () => {
    const jobs = ["check", "promote", "mark-latest"].map(
      (name) => workflow.jobs[name],
    );
    const envKeys = [
      workflow.env,
      ...jobs.flatMap((job) => [job.env, ...job.steps.map((step) => step.env)]),
    ].flatMap((env) => Object.keys(env ?? {}));
    assert.ok(
      !envKeys.some((key) => CREDENTIAL_ENV.test(key)),
      envKeys.join(", "),
    );
    for (const job of jobs) {
      assert.doesNotMatch(JSON.stringify(job), CREDENTIAL_USE);
    }
  });

  it("install an exact npm version for the promotion", () => {
    const install = workflow.jobs.promote.steps.find(
      (step) => step.name === "Install npm",
    );
    assert.match(install.run, EXACT_NPM);
    assert.match(install.run, NO_SCRIPTS);
  });
});

describe("the inputs", () => {
  function runStep(step, env) {
    return spawnSync("bash", [...NO_STARTUP_FILES, "-e", "-c", step.run], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, ...env },
    });
  }

  it("a promotion refuses a dist-tag other than the default", () => {
    const step = workflow.jobs.check.steps[0];
    const promote = { VERSION: "8.1.0", DRY_RUN: "true" };
    assert.equal(runStep(step, { ...promote, DIST_TAG: "" }).status, 0);
    assert.equal(runStep(step, { ...promote, DIST_TAG: "next" }).status, 0);
    const result = runStep(step, { ...promote, DIST_TAG: "beta" });
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, DIST_TAG_REFUSED);
  });

  it("a publish refuses allow-downgrade", () => {
    const step = workflow.jobs.version.steps[0];
    assert.match(step.if, ALLOW_DOWNGRADE_GUARD);
    const result = runStep(step, {});
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, DOWNGRADE_REFUSED);
  });
});

describe("concurrency", () => {
  it("keeps promotions out of the publishes' group, and gives every promotion but a real one from main its own group, so it cannot replace a waiting real promotion", () => {
    assert.match(workflow.concurrency.group, GROUP);
    assert.equal(workflow.concurrency["cancel-in-progress"], false);
  });
});

describe("the npm version check", () => {
  const step = workflow.jobs.promote.steps.find(
    (s) => s.name === "Check the npm version",
  );

  function accepts(version) {
    const dir = mkdtempSync(join(tmpdir(), "promote-npm-version-"));
    try {
      writeFileSync(join(dir, "npm"), `#!/usr/bin/env bash\necho ${version}\n`);
      chmodSync(join(dir, "npm"), 0o755);
      const result = spawnSync(
        "bash",
        [...NO_STARTUP_FILES, "-e", "-c", step.run],
        {
          encoding: "utf8",
          env: { PATH: `${dir}:${process.env.PATH}`, SEMVER_LT: semverLt },
        },
      );
      return result.status === 0;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("accepts only an npm that can move a dist-tag through trusted publishing", () => {
    const versions = [
      "10.9.4",
      "11.20.9",
      "11.21.0",
      "11.21.3",
      "12.1.9",
      "12.2.0",
      "13.0.0",
    ];
    assert.deepEqual(Object.fromEntries(versions.map((v) => [v, accepts(v)])), {
      "10.9.4": false,
      "11.20.9": false,
      "11.21.0": true,
      "11.21.3": true,
      "12.1.9": false,
      "12.2.0": true,
      "13.0.0": true,
    });
  });
});

describe("the permission check before any move", () => {
  it("adds and removes a throwaway tag on every package, even when latest is already there", () => {
    const result = runMove(plan, {
      latest: { "@prisma/cli": "8.1.0", prisma: "8.1.0" },
    });
    assert.equal(result.status, 0, result.log);
    assert.deepEqual(
      { moves: result.moves, probes: result.probes },
      {
        moves: [],
        probes: ["@prisma/cli", "prisma"].flatMap((name) => [
          `dist-tag add ${name}@8.1.0 promote-check-7-1`,
          `dist-tag rm ${name} promote-check-7-1`,
        ]),
      },
    );
  });

  it("moves nothing and names every package whose trusted publisher cannot move tags", () => {
    const result = runMove(plan, { unticked: ["@prisma/cli", "prisma"] });
    assert.notEqual(result.status, 0);
    assert.deepEqual(result.moves, []);
    assert.match(result.log, REFUSED_TAG_MOVE);
  });

  it("warns about a throwaway tag it cannot remove, and still moves, since adding a tag new to the run proved the permission", () => {
    const result = runMove(plan, { removalFails: ["@prisma/cli"] });
    assert.equal(result.status, 0, result.log);
    assert.equal(result.moves.length, 2);
    assert.match(result.log, UNREMOVED);
  });
});

// Runs the wait step against a stand-in registry: `latest` gives each package's successive
// answers, the last one repeated; "fail" is a failed read.
function runWait(
  waitsFor,
  latest = {},
  { limit = "60", allowDowngrade = false, rawPlan } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "promote-wait-"));
  try {
    const calls = join(dir, "calls");
    for (const [name, answers] of Object.entries(latest)) {
      writeFileSync(
        join(dir, name.replaceAll("/", "%2f")),
        `${answers.join("\n")}\n`,
      );
    }
    writeFileSync(
      join(dir, "curl"),
      [
        "#!/usr/bin/env bash",
        'url="$' + '{@: -1}"',
        `echo "$url" >> "${calls}"`,
        'name="$' + '{url#https://registry.npmjs.org/-/package/}"',
        `file="${dir}/\${name%/dist-tags}"`,
        'answer="$(head -n 1 "$file")"',
        '[ "$(wc -l < "$file")" -gt 1 ] && sed -i 1d "$file"',
        '[ "$answer" = fail ] && exit 22',
        '[ "$answer" = unset ] && echo "{}" && exit 0',
        `printf '{"latest":"%s"}' "$answer"`,
      ].join("\n"),
    );
    chmodSync(join(dir, "curl"), 0o755);
    const result = spawnSync(
      "bash",
      [...NO_STARTUP_FILES, "-e", "-c", waitStep.run],
      {
        encoding: "utf8",
        env: {
          PATH: `${dir}:${process.env.PATH}`,
          PLAN: rawPlan ?? JSON.stringify({ ...plan, waitsFor }),
          ALLOW_DOWNGRADE: String(allowDowngrade),
          SEMVER_LT: semverLt,
          LATEST_OF: workflow.env.LATEST_OF,
          WAIT_LIMIT_SECONDS: limit,
          WAIT_INTERVAL_SECONDS: "0",
        },
      },
    );
    return {
      status: result.status,
      log: `${result.stdout}${result.stderr}`,
      reads: read(calls).split("\n").filter(Boolean).length,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("the wait for the pinned versions", () => {
  const TOOLCHAIN = "@prisma/orm-toolchain";
  const COMPOSER = "@prisma/composer";
  const pins = [
    { name: TOOLCHAIN, version: "8.1.0" },
    { name: COMPOSER, version: "0.48.0" },
  ];

  it("comes after the permission check, before the step that moves latest, and the job outlives its limit", () => {
    const { steps, "timeout-minutes": timeout } = workflow.jobs.promote;
    assert.ok(steps.indexOf(permissionStep) < steps.indexOf(waitStep));
    assert.ok(steps.indexOf(waitStep) < steps.indexOf(moveStep));
    assert.ok(Number(waitStep.env.WAIT_LIMIT_SECONDS) < timeout * 60);
    assert.equal(waitStep["continue-on-error"], undefined);
    assert.equal(waitStep.if, undefined);
  });

  it("passes at once when every pinned version is latest", () => {
    const result = runWait(pins, {
      [TOOLCHAIN]: ["8.1.0"],
      [COMPOSER]: ["0.48.0"],
    });
    assert.equal(result.status, 0, result.log);
    assert.equal(result.reads, 2);
  });

  it("waits until every pinned version is latest, through older, unset, development and unreadable ones", () => {
    const result = runWait(pins, {
      [TOOLCHAIN]: ["8.0.1", "fail", "unset", "8.2.0-dev.3", "8.1.0"],
      [COMPOSER]: ["0.48.0"],
    });
    assert.equal(result.status, 0, result.log);
    assert.equal(result.reads, 10);
  });

  it("fails at the limit, naming what is missing and that nothing moved", () => {
    const result = runWait(
      pins,
      { [TOOLCHAIN]: ["8.0.1"], [COMPOSER]: ["0.48.0"] },
      { limit: "0" },
    );
    assert.notEqual(result.status, 0);
    assert.match(result.log, NOT_LATEST_IN_TIME);
    assert.doesNotMatch(result.log, ERROR_NAMES_COMPOSER);
  });

  it("fails at once when a pinned package's latest is newer, since waiting cannot help", () => {
    const result = runWait(pins, {
      [TOOLCHAIN]: ["8.0.1"],
      [COMPOSER]: ["0.49.0"],
    });
    assert.notEqual(result.status, 0);
    assert.equal(result.reads, 2);
    assert.match(result.log, PIN_OVERTAKEN);
  });

  it("counts an answer that is not a version as not there yet, and never evaluates it", () => {
    const result = runWait([pins[0]], {
      [TOOLCHAIN]: ["a[$(echo ran >&2)].0.0", "8.1.0"],
    });
    assert.equal(result.status, 0, result.log);
    assert.doesNotMatch(result.log, EVALUATED);
  });

  it("has nothing to wait for in a rollback, whose plan lists no pin", () => {
    const result = runWait([], {}, { allowDowngrade: true });
    assert.equal(result.status, 0, result.log);
    assert.equal(result.reads, 0);
  });

  it("refuses an empty list outside a rollback, and an empty plan always", () => {
    assert.notEqual(runWait([]).status, 0);
    const emptyPlan = { allowDowngrade: true, rawPlan: "" };
    assert.notEqual(runWait([], {}, emptyPlan).status, 0);
  });

  it("accepts the same names and versions as the check, so no pin is refused only after the approval", () => {
    const inShell = (name) =>
      waitStep.run.match(new RegExp(`^${name}='(.*)'$`, "m"))[1];
    const inScript = (pattern) => pattern.source.replaceAll("\\/", "/");
    assert.equal(inShell("version_re"), inScript(PIN_VERSION));
    assert.equal(inShell("name_re"), inScript(PIN_NAME));
  });

  for (const [what, waitsFor] of [
    ["no list of pins", undefined],
    [
      "a package that is not the ORM's or Composer's",
      [{ name: "left-pad", version: "8.1.0" }],
    ],
    [
      "a name with a path in it",
      [{ name: "@prisma/orm-x/../y", version: "8.1.0" }],
    ],
    [
      "a version that is not a version",
      [{ name: TOOLCHAIN, version: "8.1.0 x" }],
    ],
  ]) {
    it(`refuses a plan with ${what}, before any registry call`, () => {
      const result = runWait(waitsFor);
      assert.notEqual(result.status, 0);
      assert.equal(result.reads, 0);
    });
  }
});

describe("the move step", () => {
  it("moves latest for each package not already there", () => {
    const result = runMove(plan, { latest: { "@prisma/cli": "8.1.0" } });
    assert.equal(result.status, 0, result.log);
    assert.deepEqual(
      { moves: result.moves, output: result.output },
      {
        moves: ["dist-tag add prisma@8.1.0 latest"],
        output: "version=8.1.0",
      },
    );
  });

  for (const [what, packages] of [
    [
      "a name that is not one of ours",
      [{ name: "left-pad", version: "8.1.0" }],
    ],
    [
      "a package of ours that is not promoted",
      [{ name: "@prisma/cli-engine", version: "8.1.0" }],
    ],
    [
      "a name that only starts like ours",
      [{ name: "prismax", version: "8.1.0" }],
    ],
    [
      "a version that is not a version",
      [{ name: "prisma", version: "8.1.0 --tag x" }],
    ],
    ["no package", []],
  ]) {
    it(`refuses a plan with ${what}, before any registry call`, () => {
      const result = runMove({ version: "8.1.0", packages });
      assert.notEqual(result.status, 0);
      assert.deepEqual(result.moves, []);
    });
  }

  it("moves nothing when a package is missing from the registry", () => {
    const result = runMove(plan, { missing: ["prisma@8.1.0"] });
    assert.notEqual(result.status, 0);
    assert.deepEqual(result.moves, []);
    assert.match(result.log, NOT_ON_REGISTRY);
  });

  it("says which packages moved, and that a rerun finishes, when a move fails part-way", () => {
    const result = runMove(plan, { failing: ["prisma@8.1.0"] });
    assert.notEqual(result.status, 0);
    assert.match(result.log, RERUN_FINISHES);
    assert.deepEqual(result.moves, [
      "dist-tag add @prisma/cli@8.1.0 latest",
      "dist-tag add prisma@8.1.0 latest",
      "dist-tag add prisma@8.1.0 latest",
    ]);
  });
});

describe("semver_lt", () => {
  it("orders versions by Semantic Versioning precedence, prerelease identifiers included", () => {
    const ordered = [
      "8.0.0-rc.9",
      "8.0.0-rc.10",
      "8.0.1-dev.40",
      "8.0.1-ea.0",
      "8.0.1-preview.2",
      "8.0.1-rc.0",
      "8.0.1",
      "8.1.0",
      "8.10.0",
      "10.0.0",
    ];
    const pairs = ordered.flatMap((lower, index) =>
      ordered.slice(index + 1).map((higher) => [lower, higher]),
    );
    const script = [
      semverLt,
      ...pairs.map(
        ([lower, higher]) =>
          `semver_lt ${lower} ${higher} && ! semver_lt ${higher} ${lower} || echo "wrong: ${lower} ${higher}"`,
      ),
      ...ordered.map(
        (version) =>
          `! semver_lt ${version} ${version} || echo "wrong: ${version}"`,
      ),
    ].join("\n");
    const result = spawnSync("bash", [...NO_STARTUP_FILES, "-c", script], {
      encoding: "utf8",
      env: { LC_ALL: "C" },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "");
  });
});

describe("the move step and a plan older than latest", () => {
  const stale = {
    version: "8.1.0",
    packages: [{ name: "prisma", version: "8.1.0" }],
  };

  it("refuses to move latest back, and moves nothing, when the plan is from an earlier run", () => {
    const result = runMove(stale, { latest: { prisma: "8.2.0" } });
    assert.notEqual(result.status, 0);
    assert.deepEqual(result.moves, []);
    assert.match(result.log, MOVE_BACK);
  });

  it("moves latest back with allow-downgrade on", () => {
    const result = runMove(stale, {
      latest: { prisma: "8.2.0" },
      allowDowngrade: true,
    });
    assert.equal(result.status, 0, result.log);
    assert.deepEqual(result.moves, ["dist-tag add prisma@8.1.0 latest"]);
  });

  it("moves nothing when reading the current latest fails, since a move back cannot be ruled out", () => {
    const result = runMove(stale, {
      latest: { prisma: "8.2.0" },
      lookupFailsOnce: ["prisma"],
    });
    assert.notEqual(result.status, 0);
    assert.deepEqual(result.moves, []);
    assert.match(result.log, LOOKUP_FAILED);
  });

  it("treats a latest on a development build as no release, so moving off it is not back", () => {
    const result = runMove(stale, { latest: { prisma: "8.2.0-dev.3" } });
    assert.equal(result.status, 0, result.log);
    assert.deepEqual(result.moves, ["dist-tag add prisma@8.1.0 latest"]);
  });
});

function latestLookup(latest, lookupFails) {
  if (lookupFails) {
    return 'if [ "$1" = api ]; then echo "gh: Server Error (HTTP 502)" >&2; exit 1; fi';
  }
  if (latest === undefined) {
    return 'if [ "$1" = api ]; then echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi';
  }
  return `if [ "$1" = api ]; then echo ${latest}; exit 0; fi`;
}

// Runs the mark-latest step against a stand-in GitHub client. `prerelease` says whether the
// release is a pre-release; `latest` is the tag of GitHub's current Latest release: leave it
// out for a repository with none, or set `lookupFails` for a lookup that fails for another reason.
function runMark(
  version,
  {
    prerelease = false,
    latest,
    lookupFails = false,
    allowDowngrade = false,
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "promote-mark-"));
  try {
    const calls = join(dir, "calls");
    writeFileSync(
      join(dir, "gh"),
      [
        "#!/usr/bin/env bash",
        `echo "$*" >> "${calls}"`,
        `if [ "$1 $2" = "release view" ]; then echo ${prerelease}; exit 0; fi`,
        latestLookup(latest, lookupFails),
        "exit 0",
        "",
      ].join("\n"),
    );
    chmodSync(join(dir, "gh"), 0o755);
    const result = spawnSync(
      "bash",
      [...NO_STARTUP_FILES, "-e", "-c", markStep.run],
      {
        encoding: "utf8",
        env: {
          PATH: `${dir}:${process.env.PATH}`,
          VERSION: version,
          GITHUB_REPOSITORY: "prisma/prisma-cli",
          RUNNER_TEMP: dir,
          SEMVER_LT: semverLt,
          ALLOW_DOWNGRADE: String(allowDowngrade),
        },
      },
    );
    return {
      status: result.status,
      log: `${result.stdout}${result.stderr}`,
      edits: read(calls)
        .split("\n")
        .filter((line) => line.startsWith("release edit")),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("the mark-latest step", () => {
  const edit = ["release edit v8.1.0 --repo prisma/prisma-cli --latest"];

  it("marks a stable release Latest when it is newer than the current one, or there is none", () => {
    assert.deepEqual(runMark("8.1.0", { latest: "v8.0.1" }).edits, edit);
    assert.deepEqual(runMark("8.1.0").edits, edit);
  });

  it("marks nothing when reading the current Latest release fails, since a move back cannot be ruled out", () => {
    const result = runMark("8.1.0", { lookupFails: true });
    assert.notEqual(result.status, 0);
    assert.deepEqual(result.edits, []);
    assert.match(result.log, LATEST_LOOKUP_FAILED);
  });

  it("leaves a pre-release unmarked", () => {
    const result = runMark("8.0.0-rc.37", {
      prerelease: true,
      latest: "v8.0.0-rc.36",
    });
    assert.equal(result.status, 0, result.log);
    assert.deepEqual(result.edits, []);
  });

  it("refuses to mark an older release Latest, as a rerun of an earlier run would", () => {
    const result = runMark("8.1.0", { latest: "v8.2.0" });
    assert.notEqual(result.status, 0);
    assert.deepEqual(result.edits, []);
    assert.match(result.log, MARK_BACK);
  });

  it("marks an older release Latest with allow-downgrade on", () => {
    assert.deepEqual(
      runMark("8.1.0", { latest: "v8.2.0", allowDowngrade: true }).edits,
      edit,
    );
  });
});
