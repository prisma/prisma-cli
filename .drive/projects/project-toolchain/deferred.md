# Deferred

- A compatibility policy for the `prisma` CLI and Composer: https://github.com/prisma/prisma-cli/issues/416

## Found while building slice 1 (for slice 3)

Since engine 0.11.0 a result command prints no event lines under `--json`. These commands reported something only in events, which slice 3 must move into their results: `service domain wait` (each state the domain passed through), `service version promote` (the live URL and a promotion failure reported only as a warning message), `service delete`, `rollback`, `start` and `stop` (step and progress events). Commands whose events carry something a person must act on while they wait (`auth login`'s sign-in URL) declare `streams: true` instead.

## Found while fixing the dev publish after slice 1 (2026-12-15)

- **The engine publishes only after the shell's dev check passes.** That check installs the products' dev builds, which can disagree with each other, while ADR 0004 says a product can require a new engine only once it is on npm. So a disagreement between the products' dev builds can hold back the engine the products need, and they wait on each other. That is what happened after prisma/prisma-cli#449: the dev publish stopped on a misread of the installed tree, and engine 0.11.0 never reached npm. The fix for the misread is in place; the structural fix is a separate engine publish job that runs after checks of the engine alone, with ADR 0004's section on the catch-up window updated. Publishing an unchecked engine is not an option: an npm release cannot be taken back.
- **The dev build installs two ORM toolchain copies, and no check reports it.** The dev build of `@prisma/composer-prisma-cloud` depends on `@prisma/orm-toolchain` 8.0.0-rc.28 while the shell takes the ORM's dev build, so one `prisma` install holds two toolchain releases. The conformance check counts copies of the engine but not of the product packages; before the fix above, the misread surfaced this duplicate by accident. Add the one-copy check for the product packages the shell pins, with dev exceptions like the engine's, and have the dev step take a Composer dev build only when its toolchain pin matches the ORM's dev build.

## Found while building slice 3

- **`telemetry status` data lines are not escaped by the engine.** The engine's own `telemetry` commands still return strings, not fields. Moving them to fields is an engine change, so it waits for the next engine release instead of forcing one on the ORM and Composer; their values practically never contain a tab or newline. When it moves, the tests that put the config path in its data line (`packages/cli/tests/telemetry.test.ts` and `packages/cli-engine/tests/telemetry-commands.test.ts`) must expect the path escaped, or they fail on Windows as two `project show` tests did after prisma/prisma-cli#452.
- **`deploy`'s warnings about settings are `message` events, not diagnostics.** The shell cannot add diagnostics to the result Composer presents. Settle with slice 5 (Composer).
- **`deploy`'s start command and build output are only in `message` events.** For one Service, the shell chooses a start command (`start.value.command` or a static folder, and where it came from) and a kind of build output (`traced server`, `standalone output`, a folder), and reports them only as `message` events, whose text ADR 0008 does not promise. The audit proposed `service{startCommand | staticDir, from}` and `buildOutput{kind}` in the result. The result is Composer's deploy result, which the shell cannot add to yet. Settle with slice 5, or a later pass once the shell can add fields to Composer's result.
- **`studio` and `service logs` publish no result schema yet.** The next engine version takes `outputSchema` on a session command. Each needs a schema written and declared once this repository is on that engine. Their schemas must accept `{}`: a command that runs until stopped reports `{}` when a stop ends it (ADR 0008, "Schemas").
- **`deploy` names no `outputSchema` yet.** The pinned Composer ships no `@prisma/composer-cli/cli/deploy-output.schema.json`, and the compatibility check stops when a declared schema cannot be read. The pull request that pins the Composer release with that schema adds `outputSchema` to the wrapper in `packages/cli/src/commands/deploy/command.ts`.

## Found while building slice 4 (the ORM's commands; recorded here because the ORM keeps no deferred list)

- **Errors raised in the ORM's framework packages keep their old `meta` names**, while the CLI package's own diagnostics use the result names (`spaceId`, `ref: {name}`, `signature: {storageHash}`). They need fixing before 8.0, because `meta` is promised per code in the error reference. Renaming them changes the ORM's framework layer, so it waits on a decision with Will. The codes: `MIGRATION.INSTALLED_SPACE_UNREACHABLE` (`signatureHash`); `MIGRATION.NO_INVARIANT_PATH` and `MIGRATION.REF_NOT_RESOLVABLE` (`refName`, raised in `@internal/migration-tools`); `MIGRATION.CONCURRENT_CHANGE` (`space`, raised by the runner and by `db sign`, which keeps `space` so the code has one shape); `CONTRACT.SIGNATURE_READ_FAILED` and `CONTRACT.SIGNATURE_ROW_CORRUPT` (`space`).
- **`MIGRATION.HASH_NOT_IN_GRAPH` has two `meta` shapes**: `hash` when `@internal/migration-tools` raises it, `resolvedHash` when the CLI does (`migration new` on an empty graph). It predates slice 4; fix it with the item above.
- **`migration graph --dot` declares `printsDocument`** on the flag, which engine 0.12.0 allows, once the ORM is on that engine.
- **`db migrate` reports its tie-breaks as data.** Slice 4 dropped `tieBreakReasons`, which was prose; `tieBreaks: [{from, candidates}]` needs the ORM's published control-API types `PathDecision` and `MigratePathDecision` to change.
- **Each `orm init` warning gets its own diagnostic code**, instead of one shared code.
- **The dev publish's "Verify the dev version resolves" step gives up too early.** On 2026-12-16 the registry took about six minutes to show `@prisma/cli-engine` 0.11.0 after it was published, so the step failed a run that had published everything. Wait longer, or verify by the registry's version document rather than by resolving.
<<<<<<< HEAD

## Found while working on slice 7 (a)

- **`orm init --skip-install` prints `prisma@latest`** in the install command it gives the user, and npm, pnpm, Yarn and Bun save that with a `^` range. Today `orm init` installs `prisma@latest` too. Once slice 7 (a) has `orm init` write the `prisma` line itself, the printed command still will not match it. Printing the line `orm init` would write needs a registry read or an install, which `--skip-install` exists to avoid.
=======
- **A recorded break in a GA command can ship in any `prisma` release.** The `CLI Compatibility` check accepts a break recorded in `cli-breaks.json` whatever the next version is. Since `prisma` takes the ORM's major and minor, it has no major of its own, so a break to a GA command now waits for the ORM's next major. The check should refuse such an entry until then. Belongs with slice 8, which decides which commands are GA.
>>>>>>> 0e313388cfeeae6782dae9b2a2199f602ce27271
