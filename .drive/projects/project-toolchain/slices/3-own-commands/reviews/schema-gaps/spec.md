# Brief: every command that prints a result names its result schema (prisma-cli)

Worktree: /Users/wmadden/Projects/prisma/prisma-cli/.claude/worktrees/project-toolchain-ga-levels-bfa556, branch `claude/result-schema-gaps` (checked out, based on origin/main). Do not switch branches. Commit with `git commit -s --trailer "Signed-off-by: Will Madden <madden@prisma.io>"`; do not push.

## Why

ADR 0008 (docs/architecture/adrs/0008-what-scripts-may-depend-on.md, "Schemas") says each command's result has a JSON Schema file that the package owning the command exports under `cli/<command path>-output.schema.json`, named by the command's `outputSchema`. The command list (`prisma --help --json`) names it, and the CLI Compatibility check compares each schema with the last release. A command with no schema has a result that scripts read but that nothing checks, so after 8.0 it could change shape without anyone noticing.

`prisma --help --json` built from main shows five of 107 commands with `outputSchema: null`:

- `lsp`: deliberate. A server command speaks the language-server protocol on stdout and prints no envelope.
- `deploy`: a gap. `packages/cli/src/commands/deploy/command.ts` wraps Composer's deploy. The pinned `@prisma/composer-cli` 0.45.0 now exports `./cli/deploy-output.schema.json`; the wrapper does not name it yet (see `.drive/projects/project-toolchain/deferred.md`, last bullet of "Found while building slice 3"). Check that what the wrapper prints matches that schema; if the shell adds or changes anything in Composer's result, say so and decide whether the schema still fits.
- `telemetry status`, `telemetry enable`, `telemetry disable`: gaps. They are the engine's own commands (`packages/cli-engine/src/telemetry/commands.ts`). `status` reports `TelemetryStatus`; `enable` and `disable` report `{ enableTelemetry, configPath }`. Their schemas belong to `@prisma/cli-engine`: export `./cli/telemetry-status-output.schema.json`, `./cli/telemetry-enable-output.schema.json` and `./cli/telemetry-disable-output.schema.json`, generated from the TypeScript result types the way the engine already writes `schemas/*.schema.json` (`packages/cli-engine/scripts/write-schema-files.ts`) or the way the CLI writes its result schemas (`packages/cli/scripts/write-result-schemas.ts`, `src/result-schemas.ts`); pick whichever fits the engine, and follow the closed-schema form ADR 0008 asks for. Set each command's `outputSchema`. Update the "Not here" comment in `packages/cli/src/result-schemas.ts`.

This is our best-effort design, not a fixed spec. If the code shows a better way (for example the engine already has a mechanism for its own commands' schemas), use it and say why.

## The test

A test that fails when a command mounted in `prisma` names no result schema, unless it is on an exceptions list in the test with a reason. Today the list is `lsp` only. Read the command list the way `packages/cli/tests/command-levels.test.ts` or `tests/e2e-coverage.test.ts` read the mounted commands. Cover the ORM's and Composer's commands too, since they are mounted. If one of them has no schema, report it rather than listing it as an exception without a reason. Also check that each named schema file can be read, if no existing test already does (look at `tests/result-schemas.test.ts` and the compatibility check, which stops when a declared schema cannot be read). Write the test first and show it fails on main for `deploy` and the three telemetry commands.

## Engine release

The engine change needs a patch bump: `pnpm bump-cli-engine-version patch` (to 0.12.5). Then `packages/cli/scripts/conformance.ts`: the dev-channel exceptions today allow the ORM and Composer to peer 0.12.2 and 0.12.3 against the shell's 0.12.4. Move them to the shell's 0.12.5 and allow 0.12.2, 0.12.3 and 0.12.4, each with a reason and removeWhen in the existing style. ADR 0004 (`docs/architecture/adrs/0004-engine-version-pinning.md`) describes these exceptions; keep it accurate. In `.drive/projects/project-toolchain/plan.md`, row 1 says the ORM and Composer move their peer to 0.12.4: make it 0.12.5 and say 0.12.5 publishes the telemetry commands' schemas. Remove the `deploy` and `studio`/`service logs` bullets from deferred.md that this resolves (check the studio one was already resolved by prisma/prisma-cli#480).

Docs: `docs/product/output-conventions.md` and any doc that lists commands without schemas. Engine tests import the built engine: rebuild it with `pnpm --filter @prisma/cli-engine run build` after engine changes.

## Limits (this machine is shared with many sessions)

- Run only the test files you change or add, never a whole suite.
- Every build, typecheck, lint or test command goes through the machine-wide lock, one at a time: `lockf -t 3600 /Users/Shared/claude-shared/heavy-command.lock <command>`.
- Put Node 24 first: `export PATH=/opt/homebrew/bin:$PATH`.
- Finish with typecheck of `@prisma/cli-engine` and `@prisma/cli`, `pnpm exec biome check` on changed files, and `pnpm check:compat` after `pnpm exec turbo run build --filter=prisma` (both through the lock). The compatibility check should report the new schemas as `output-schema-added`, which is compatible.
- No temp files outside the worktree; use `wip/schema-gaps/`. No comments that repeat what the code says.

## Report

Commit hash; what you built; any departure from this brief and why; the test, with its failing output on main; the check outputs.

## Additions after the brief

- `deploy`: `createDeployCommand(composerDeploy)` copies `outputSchema: composerDeploy.outputSchema`.
- ADR 0008 is marked Accepted (status line, amendment note, ADR index, plan).
- The plan records the release step: in the `prisma` release that takes Composer 0.46.0, check that Composer's five commands show as `preview`.
