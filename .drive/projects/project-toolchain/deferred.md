# Deferred

- A compatibility policy for the `prisma` CLI and Composer: https://github.com/prisma/prisma-cli/issues/416

## Found while building slice 1 (for slice 3)

Since engine 0.11.0 a result command prints no event lines under `--json`. These commands reported something only in events, which slice 3 must move into their results: `service domain wait` (each state the domain passed through), `service version promote` (the live URL and a promotion failure reported only as a warning message), `service delete`, `rollback`, `start` and `stop` (step and progress events). Commands whose events carry something a person must act on while they wait (`auth login`'s sign-in URL) declare `streams: true` instead.

## Found while fixing the dev publish after slice 1 (2026-12-15)

- **The engine publishes only after the shell's dev check passes.** That check installs the products' dev builds, which can disagree with each other, while ADR 0004 says a product can require a new engine only once it is on npm. So a disagreement between the products' dev builds can hold back the engine the products need, and they wait on each other. That is what happened after prisma/prisma-cli#449: the dev publish stopped on a misread of the installed tree, and engine 0.11.0 never reached npm. The fix for the misread is in place; the structural fix is a separate engine publish job that runs after checks of the engine alone, with ADR 0004's section on the catch-up window updated. Publishing an unchecked engine is not an option: an npm release cannot be taken back.
- **The dev build installs two ORM toolchain copies, and no check reports it.** The dev build of `@prisma/composer-prisma-cloud` depends on `@prisma/orm-toolchain` 8.0.0-rc.28 while the shell takes the ORM's dev build, so one `prisma` install holds two toolchain releases. The conformance check counts copies of the engine but not of the product packages; before the fix above, the misread surfaced this duplicate by accident. Add the one-copy check for the product packages the shell pins, with dev exceptions like the engine's, and have the dev step take a Composer dev build only when its toolchain pin matches the ORM's dev build.

## Found while building slice 3

- **`telemetry status` data lines are not escaped by the engine.** The engine's own `telemetry` commands still return strings, not fields. Moving them to fields is an engine change, so it waits for the next engine release instead of forcing one on the ORM and Composer; their values practically never contain a tab or newline.
- **A flag can print a document.** `migration graph` prints data lines, and `migration graph --dot` prints a DOT document, so `printsDocument` must be declarable for a flag (or a run), not only a whole command, before the engine refuses string data lines. Needed by the ORM (ramone-79); goes in the next engine change, with the `outputSchema` doc comment in `packages/cli-engine/src/commands.ts`, whose example should become `@prisma/orm-toolchain/cli/orm-init-output.schema.json`.
- **A failure cannot have its own exit code yet.** ADR 0008 lets a command declare a code from 4 to 99 for a failure of its own (`ok: false`, such as `orm init` failing to install packages), but engine 0.11.0 gives every failure exit 2. `service domain wait` timing out would use one; until then a script tells it apart by `error.code` (`SERVICE.DOMAIN_VERIFICATION_TIMEOUT`). Goes in the next engine change.
- **`deploy`'s warnings about settings are `message` events, not diagnostics.** The shell cannot add diagnostics to the result Composer presents. Settle with slice 5 (Composer).
