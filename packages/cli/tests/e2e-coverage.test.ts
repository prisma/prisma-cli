/**
 * The convention, enforced: every command mounted in the binary must
 * have at least one real-API happy path in `e2e/`.
 *
 * This runs in the ordinary unit suite, with no credentials, so adding
 * a command without an end-to-end test fails the pull request that adds
 * it rather than being noticed a year later.
 *
 * Why this repo owes that, when the commands have owners of their own:
 * the product repos test their commands exhaustively, and none of them
 * can reproduce the configuration THIS binary assembles. The mount
 * paths, the engine version actually linked, several families' config
 * sections in one file, the credential wiring and the dependency tree
 * inside the published tarball exist only here. A command can pass its
 * owner's entire suite and be broken the moment it is mounted.
 *
 * #171 is the proof rather than the worry. Making the engine call every
 * presentation a command declares turned `prisma migration list` into an
 * exit 2, while orm-toolchain's own tests stayed green throughout —
 * they know nothing about the engine version they will be mounted
 * against. One in-process mount test caught it. Twenty-one other ORM
 * commands had nothing that would have.
 *
 * A happy path here means the command ran and did its job. Not `--help`,
 * not "it parsed its arguments", not "it failed honestly without
 * credentials" — those prove a command is reachable, which is a
 * different claim.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

const CLI_SOURCE = path.resolve(import.meta.dirname, "../src/cli.ts");
const E2E_DIR = path.resolve(import.meta.dirname, "../e2e");

/**
 * Commands with no real-API happy path, and why. Every entry is a gap
 * with a reason, not a permanent exemption — an exclusion whose command
 * has been deleted fails this test, so the list cannot rot quietly.
 */
/**
 * The ORM family's commands never call the management API this suite
 * exists to cover: they work against local files and the user's own
 * database. Their real end-to-end suite lives in prisma/prisma (R7,
 * argv-in/bytes-out against the engine harness); what this repo owes is
 * composition, which `tests/orm-mount.test.ts` proves per family
 * (R8).
 */
const ORM_FAMILY_REASON =
  "ORM command: no management API involved. Real e2e lives in prisma/prisma (R7); the shell proves composition in orm-mount.test.ts (R8).";

/**
 * Composer's local commands talk to emulators on this machine, never to
 * the management API this suite exists to cover. Composer's own
 * integration tests run them against real emulators.
 */
const LOCAL_EMULATOR_REASON =
  "Local emulators only: no management API involved. Composer's own integration tests run it against real emulators.";

const EXCLUSIONS: Readonly<Record<string, string>> = {
  "contract emit": ORM_FAMILY_REASON,
  "contract infer": ORM_FAMILY_REASON,
  "db init": ORM_FAMILY_REASON,
  "db schema": ORM_FAMILY_REASON,
  "db sign": ORM_FAMILY_REASON,
  "db update": ORM_FAMILY_REASON,
  "db verify": ORM_FAMILY_REASON,
  "contract format": ORM_FAMILY_REASON,
  "contract print": ORM_FAMILY_REASON,
  lsp: ORM_FAMILY_REASON,
  "db migrate": ORM_FAMILY_REASON,
  "migration check": ORM_FAMILY_REASON,
  "migration graph": ORM_FAMILY_REASON,
  "migration list": ORM_FAMILY_REASON,
  "migration log": ORM_FAMILY_REASON,
  "migration new": ORM_FAMILY_REASON,
  "migration plan": ORM_FAMILY_REASON,
  "migration show": ORM_FAMILY_REASON,
  "migration status": ORM_FAMILY_REASON,
  "orm init": ORM_FAMILY_REASON,
  "migration ref delete": ORM_FAMILY_REASON,
  "migration ref list": ORM_FAMILY_REASON,
  "migration ref set": ORM_FAMILY_REASON,
  "migration ref policy delete": ORM_FAMILY_REASON,
  "migration ref policy set": ORM_FAMILY_REASON,
  "migration ref policy show": ORM_FAMILY_REASON,
  init: "Writes a package.json script, scaffolds prisma.config.ts and syncs skills from installed packages. No management API is involved; its credential-free happy path against the built binary lives in e2e/init.e2e.ts.",
  "skills sync":
    "Copies files from installed packages into the project's skill directories. No management API is involved, and the whole surface is filesystem behavior the unit fixtures drive directly.",
  "skills list":
    "Reads the project's installed packages and skill directories. No management API is involved.",
  feedback:
    "Posts a real message to the feedback service the CLI team reads. A per-CI-run post is spam, not a test.",
  "auth login":
    "Interactive browser OAuth. There is no non-interactive path to a real sign-in, so CI cannot drive it.",
  "auth workspace use":
    "Selects among stored OAuth sessions. A service-token host has none, and CI cannot mint OAuth sessions.",
  "auth workspace logout":
    "Ends a stored OAuth session. Same reason as `auth workspace use`.",
  "project transfer":
    "Irreversibly moves a project to another workspace, and needs a second workspace plus a recipient who accepts. Not safe to run unattended.",
  "postgres backup restore":
    "Needs an existing backup. Backups are created on the platform's own schedule, so a database made during the run never has one.",
  "git connect":
    "Needs a GitHub App installation on the account under test, which CI cannot provision.",
  "git disconnect":
    "Needs a connected repository, which `git connect` cannot create here.",
  deploy:
    "Provisions real cloud infrastructure, through a child `alchemy deploy`: for a Composer app's entry point, and for the one Service of a repository with no Composer config, which gets a Project of its own. Standing that up per CI run is neither cheap nor unattended-safe.",
  "deploy list":
    "Lists a deployed Composer app's stage, and this suite deploys none (see `deploy`). Composer's e2e deploy workflow runs it after every deploy and checks it against the platform.",
  dev: "A session command: it runs until SIGINT or SIGTERM, redeploying on file change, so it has no happy path that terminates on its own.",
  "dev url": LOCAL_EMULATOR_REASON,
  "dev stop": LOCAL_EMULATOR_REASON,
  "emulator list": LOCAL_EMULATOR_REASON,
  "project variable add":
    "Variable group endpoints are not yet in the published @prisma/management-api-sdk. End-to-end tests require the demo control-plane deployment that ships with pdp-control-plane#6109.",
  "project variable update":
    "Variable group endpoints are not yet in the published @prisma/management-api-sdk. End-to-end tests require the demo control-plane deployment that ships with pdp-control-plane#6109.",
  "project variable delete":
    "Variable group endpoints are not yet in the published @prisma/management-api-sdk. End-to-end tests require the demo control-plane deployment that ships with pdp-control-plane#6109.",
  "project variable list":
    "Variable group endpoints are not yet in the published @prisma/management-api-sdk. End-to-end tests require the demo control-plane deployment that ships with pdp-control-plane#6109.",
  "project variable group list":
    "Variable group endpoints are not yet in the published @prisma/management-api-sdk. End-to-end tests require the demo control-plane deployment that ships with pdp-control-plane#6109.",
  "project variable group create":
    "Variable group endpoints are not yet in the published @prisma/management-api-sdk. End-to-end tests require the demo control-plane deployment that ships with pdp-control-plane#6109.",
  "project variable group update":
    "Variable group endpoints are not yet in the published @prisma/management-api-sdk. End-to-end tests require the demo control-plane deployment that ships with pdp-control-plane#6109.",
  "project variable group delete":
    "Variable group endpoints are not yet in the published @prisma/management-api-sdk. End-to-end tests require the demo control-plane deployment that ships with pdp-control-plane#6109.",
};

/**
 * Commands that were already mounted when this convention arrived and
 * still need a happy path written. This is a backlog, not a second
 * exclusions list: every entry is work owed, and nothing new belongs
 * here. A command added from today on needs a test or an EXCLUSIONS
 * entry saying why it cannot have one.
 *
 * This list used to hold everything that needed a DEPLOYED service, on
 * the grounds that only Composer can make one. It can now be made here:
 * `e2e/deployed-service.ts` creates a deployment through the management
 * API, uploads an artifact to the pre-signed URL it answers with, and
 * starts and promotes it through the CLI. That covered seven commands,
 * and what is left needs something the deployment alone does not give.
 *
 * `service version rollback` needs a SECOND promoted deployment to
 * roll back from. The fixture makes one; making two and promoting them
 * in order is more run time and more teardown, and is the next thing to
 * write.
 *
 * `service domain wait` succeeds only once a hostname serves, which
 * needs DNS records for a domain the test account owns. The other four
 * domain commands are covered in `e2e/service-domain.e2e.ts`, because
 * the platform keeps a hostname before its DNS exists; that file also
 * runs `wait --timeout 0`, which proves its read but is not a happy
 * path.
 */
const AWAITING_COVERAGE: readonly string[] = [
  "service version rollback",
  "service domain wait",
];

async function mountedCommands(): Promise<string[]> {
  const source = await readFile(CLI_SOURCE, "utf8");
  const marker = "mountedCommands: Readonly<Record<string, AnyCommand>> = {";
  const start = source.indexOf(marker);
  if (start === -1) {
    throw new Error(`could not find mountedCommands in ${CLI_SOURCE}`);
  }
  const end = source.indexOf("\n};", start);
  if (end === -1) {
    throw new Error(
      `could not find the end of mountedCommands in ${CLI_SOURCE}. Without ` +
        "it the scan runs to the end of the file and reports every other " +
        "object literal's keys as commands.",
    );
  }
  const block = source.slice(start + marker.length, end);
  // Quoted keys are multi-word paths; bare identifier keys are the
  // single-word mounts (feedback), which the quoted-only scan
  // used to miss entirely.
  return [
    ...block.matchAll(/^\s{2}(?:"([^"]+)"|([A-Za-z][A-Za-z0-9]*)):/gm),
  ].map((match) => (match[1] ?? match[2]) as string);
}

async function readSuites(): Promise<Array<{ entry: string; source: string }>> {
  const entries = await readdir(E2E_DIR);
  return Promise.all(
    entries
      .filter((name) => name.endsWith(".e2e.ts"))
      .map(async (entry) => ({
        entry,
        source: await readFile(path.join(E2E_DIR, entry), "utf8"),
      })),
  );
}

async function coveredCommands(): Promise<Map<string, string[]>> {
  const suites = await readSuites();

  const covered = new Map<string, string[]>();
  for (const { entry, source } of suites) {
    for (const match of source.matchAll(/describeCommand\(\s*"([^"]+)"/g)) {
      const command = match[1] as string;
      covered.set(command, [...(covered.get(command) ?? []), entry]);
    }
  }
  return covered;
}

const ASSERTION = /expect\(([^\n]*)/g;
const ENVELOPE_OK_ASSERTION = /^\s*run\d*\.envelope\.ok\s*\)/;
const EXIT_CODE_ASSERTION = /^\s*run\d*\.exitCode\s*\)/;

/** Each `describeCommand("x", () => { … })` in a file, as the command it
 *  names plus the source between it and the next one. Good enough to
 *  attribute assertions to a command without parsing TypeScript. */
function splitDescribeCommandBlocks(
  source: string,
): Array<{ command: string; body: string }> {
  const starts = [...source.matchAll(/describeCommand\(\s*"([^"]+)"/g)];
  return starts.map((match, index) => ({
    command: match[1] as string,
    body: source.slice(
      match.index,
      index + 1 < starts.length ? starts[index + 1]?.index : undefined,
    ),
  }));
}

describe("real-API end-to-end coverage", () => {
  it("covers every mounted command, or excludes it with a reason", async () => {
    const mounted = await mountedCommands();
    const covered = await coveredCommands();

    const uncovered = mounted.filter(
      (command) =>
        !covered.has(command) &&
        EXCLUSIONS[command] === undefined &&
        !AWAITING_COVERAGE.includes(command),
    );

    expect(
      uncovered,
      "Every command in the binary needs a real-API happy path in " +
        "packages/cli/e2e (see AGENTS.md). Add a describeCommand(...) for " +
        "it, or add it to EXCLUSIONS here with the reason it cannot be " +
        `tested against the real API. Missing: ${uncovered.join(", ")}`,
    ).toEqual([]);
  });

  it("has no exclusion or backlog entry for a command that no longer exists", async () => {
    const mounted = new Set(await mountedCommands());
    const stale = [...Object.keys(EXCLUSIONS), ...AWAITING_COVERAGE].filter(
      (command) => !mounted.has(command),
    );

    expect(stale, `stale entries: ${stale.join(", ")}`).toEqual([]);
  });

  it("does not leave a command both covered and listed as owed", async () => {
    const covered = await coveredCommands();
    const done = AWAITING_COVERAGE.filter((command) => covered.has(command));

    expect(
      done,
      `these now have tests and should be removed from AWAITING_COVERAGE: ${done.join(", ")}`,
    ).toEqual([]);
  });

  it("does not declare the same command in two files", async () => {
    const covered = await coveredCommands();
    const duplicated = [...covered.entries()]
      .filter(([, files]) => files.length > 1)
      .map(([command, files]) => `${command} (${files.join(", ")})`);

    expect(duplicated).toEqual([]);
  });

  /**
   * A happy path that only checks `envelope.ok` or `exitCode` proves the
   * command returned, and nothing about what it returned. `auth whoami`
   * showed why: with no credential at all it answers ok, with
   * `authenticated: false` and exit 0, so the weak form passed on a CLI
   * that had authenticated nobody. Every block must read something out
   * of the result.
   */
  it("has no happy path that only checks ok or exitCode", async () => {
    const suites = await readSuites();
    const weak: string[] = [];

    for (const { entry, source } of suites) {
      for (const block of splitDescribeCommandBlocks(source)) {
        const assertions = [...block.body.matchAll(ASSERTION)].map(
          (match) => match[1] as string,
        );
        const substantive = assertions.filter(
          (assertion) =>
            !ENVELOPE_OK_ASSERTION.test(assertion) &&
            !EXIT_CODE_ASSERTION.test(assertion),
        );
        if (assertions.length > 0 && substantive.length === 0) {
          weak.push(`${entry}: ${block.command}`);
        }
      }
    }

    expect(
      weak,
      "These read nothing out of the result, so they pass on any " +
        `successful response: ${weak.join(", ")}`,
    ).toEqual([]);
  });

  it("finds the command registry and the e2e suite at all", async () => {
    // Guards the parsing above: a rename that silently produced an
    // empty list would make every assertion here vacuously pass.
    expect((await mountedCommands()).length).toBeGreaterThan(30);
    expect((await coveredCommands()).size).toBeGreaterThan(20);
  });
});
