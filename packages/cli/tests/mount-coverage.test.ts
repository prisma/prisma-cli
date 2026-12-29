/**
 * The grammar completeness check. It runs in the test suite and, as
 * `pnpm check:grammar`, in `pr-quality.yml` and in `publish.yml` before
 * anything is published, so a tree that has lost a command cannot be
 * released.
 *
 * The exception set below (the engine's three telemetry commands,
 * `feedback`, and `init`) was ratified by the operator on 2026-08-12;
 * the `agent install|update|status` entries left it and `init` (the
 * local repository-setup command) entered it when the operator killed
 * that group on 2026-08-21. Adding to it requires an operator ruling
 * recorded here; giving those commands a real owning family, so the
 * exception set can shrink, is deferred work.
 *
 * `orm init` keeps its path: only the top-level `init` (the compute
 * config wizard) was removed, by the 2026-08-21 PM review.
 */
import type { AnyCommand, CommandFamily } from "@prisma/cli-engine";
import { defineCommand, telemetryCommandGroup } from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import { describe, expect, it } from "vitest";
import {
  cliGroups,
  composerCommandFamily,
  deployCommandFamily,
  mountedCommands,
  ormCommandFamily,
  platformCommandFamily,
  skillsCommandFamily,
  studioCommandFamily,
} from "../src/cli";
import { CLI_DOCS_URL } from "../src/cli-name";
import { feedbackCommand } from "../src/commands/feedback";
import { initCommand } from "../src/commands/init";

/**
 * Commands that deliberately belong to no family: the engine's consent
 * surface, which cli.ts spreads in whole, and the local utilities that
 * contribute no config section and call no API.
 */
const FAMILYLESS: ReadonlySet<unknown> = new Set([
  ...Object.values(telemetryCommandGroup({ docsUrl: CLI_DOCS_URL }).commands),
  feedbackCommand,
  initCommand,
]);

/** The family commands the tree does not mount, by family key. */
function unmountedFamilyCommands(
  commandFamily: Pick<CommandFamily, "commands">,
  tree: Readonly<Record<string, AnyCommand>>,
): readonly string[] {
  const mounted = new Set<unknown>(Object.values(tree));
  return Object.entries(commandFamily.commands)
    .filter(([, command]) => !mounted.has(command))
    .map(([key]) => key);
}

/** The mounted paths no family owns and no exception excuses. */
function unownedMountPaths(
  tree: Readonly<Record<string, AnyCommand>>,
  families: readonly Pick<CommandFamily, "commands">[],
  excepted: ReadonlySet<unknown>,
): readonly string[] {
  const owned = new Set<unknown>(
    families.flatMap((commandFamily) => Object.values(commandFamily.commands)),
  );
  return Object.entries(tree)
    .filter(([, command]) => !owned.has(command) && !excepted.has(command))
    .map(([path]) => path);
}

/**
 * Every path the CLI mounts, written out. The other assertions in
 * this file compare the two maps only to each other, so deleting a
 * command from both leaves them green; this is the one that fails when a
 * command goes missing or its path is misspelled. Adding a command means
 * adding its path here.
 */
const EXPECTED_MOUNT_PATHS: readonly string[] = [
  "auth login",
  "auth logout",
  "auth whoami",
  "auth workspace list",
  "auth workspace logout",
  "auth workspace use",
  "branch list",
  "bucket create",
  "bucket delete",
  "bucket key create",
  "bucket key delete",
  "bucket key list",
  "bucket list",
  "build list",
  "build logs",
  "contract emit",
  "contract format",
  "contract infer",
  "contract print",
  "db init",
  "db migrate",
  "db schema",
  "db sign",
  "db update",
  "db verify",
  "deploy",
  "deploy list",
  "dev",
  "dev stop",
  "dev url",
  "emulator list",
  "feedback",
  "git connect",
  "git disconnect",
  "init",
  "lsp",
  "migration check",
  "migration graph",
  "migration list",
  "migration log",
  "migration new",
  "migration plan",
  "migration ref delete",
  "migration ref invariant add",
  "migration ref invariant delete",
  "migration ref list",
  "migration ref policy delete",
  "migration ref policy set",
  "migration ref policy show",
  "migration ref set",
  "migration show",
  "migration status",
  "orm init",
  "postgres add",
  "postgres backup list",
  "postgres backup restore",
  "postgres connection create",
  "postgres connection delete",
  "postgres connection list",
  "postgres connection rotate",
  "postgres create",
  "postgres delete",
  "postgres list",
  "postgres pitr restore",
  "postgres pitr show",
  "postgres show",
  "postgres usage",
  "project create",
  "project delete",
  "project env add",
  "project env delete",
  "project env list",
  "project env update",
  "project link",
  "project list",
  "project rename",
  "project show",
  "project transfer",
  "project variable add",
  "project variable delete",
  "project variable group create",
  "project variable group delete",
  "project variable group list",
  "project variable group update",
  "project variable list",
  "project variable update",
  "service create",
  "service delete",
  "service domain add",
  "service domain delete",
  "service domain retry",
  "service domain show",
  "service domain wait",
  "service list",
  "service logs",
  "service open",
  "service show",
  "service version delete",
  "service version list",
  "service version promote",
  "service version rollback",
  "service version show",
  "service version start",
  "service version stop",
  "skills list",
  "skills sync",
  "studio",
  "telemetry disable",
  "telemetry enable",
  "telemetry status",
];

const MOUNTED_FAMILIES = {
  platform: platformCommandFamily,
  composer: composerCommandFamily,
  deploy: deployCommandFamily,
  orm: ormCommandFamily,
  skills: skillsCommandFamily,
  studio: studioCommandFamily,
};

/**
 * Family commands the tree does not mount under their own definition.
 * Composer's `deploy` is one: the shell's `deploy` is mounted at that
 * path and runs Composer's command for a repository with a Composer config.
 */
const RUN_BY_ANOTHER_COMMAND: Readonly<Record<string, readonly string[]>> = {
  composer: ["deploy"],
};

describe("prisma mount coverage", () => {
  it("mounts exactly the expected command paths", () => {
    expect(Object.keys(mountedCommands).sort()).toEqual(EXPECTED_MOUNT_PATHS);
  });

  it.each(
    Object.entries(MOUNTED_FAMILIES),
  )("mounts every command in the %s family", (name, commandFamily) => {
    expect(unmountedFamilyCommands(commandFamily, mountedCommands)).toEqual(
      RUN_BY_ANOTHER_COMMAND[name] ?? [],
    );
  });

  it("gives every mounted command a family, except the deliberately familyless ones", () => {
    expect(
      unownedMountPaths(
        mountedCommands,
        Object.values(MOUNTED_FAMILIES),
        FAMILYLESS,
      ),
    ).toEqual([]);
  });

  it("declares a group for every mount path prefix", () => {
    const missing = Object.keys(mountedCommands)
      .map((path) => path.split(" ").slice(0, -1).join(" "))
      .filter((group) => group.length > 0 && !(group in cliGroups));

    expect(missing).toEqual([]);
  });
});

/**
 * The check's own failure behaviour, on constructed families and trees
 * rather than the real mount: if these comparisons stopped reporting,
 * the assertions above would pass on a tree that had lost a command.
 */
describe("the completeness comparisons report what is wrong", () => {
  const toy = (summary: string): AnyCommand =>
    defineCommand({
      help: { summary },
      handler: async (_args, ctx) =>
        ok(
          ctx.present(
            { data: null, exitCode: 0 },
            {
              human: () => [],
              stdout: () => [],
              json: () => null,
              next: () => [],
            },
          ),
        ),
    });

  const kept = toy("kept");
  const dropped = toy("dropped");
  const stray = toy("stray");
  const excused = toy("excused");
  const family = { commands: { kept, dropped } };

  it("names a family command that the tree does not mount", () => {
    expect(unmountedFamilyCommands(family, { kept })).toEqual(["dropped"]);
  });

  it("says nothing when the tree mounts the whole family", () => {
    expect(unmountedFamilyCommands(family, { kept, dropped })).toEqual([]);
  });

  it("names a mounted command that no family owns", () => {
    expect(
      unownedMountPaths({ kept, "toy stray": stray }, [family], new Set()),
    ).toEqual(["toy stray"]);
  });

  it("excuses a mounted command in the exception set", () => {
    expect(
      unownedMountPaths({ kept, excused }, [family], new Set([excused])),
    ).toEqual([]);
  });
});
