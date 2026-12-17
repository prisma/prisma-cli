# `prisma` refuses a product command when the project has its own copy of that product

Status: built in prisma/prisma-cli, 2026-11-30. The decision is recorded in `docs/architecture/adrs/0007-no-second-copy-of-a-product.md`. Rollout item 19 in prisma/orm `planning/rollout-8.0.md`, stream 7 project 13 in prisma/orm `projects/ga-compatibility/plan.md`.

## Purpose

No package of ours runs as two copies in one `prisma` process. Before an ORM or Composer command, the shell checks that the copy of the product it would run is the copy the project's config will load. If it is not, the command stops and names both copies.

Supporting two versions side by side is not a goal.

## Why

1. **What a command writes must match the project's runtime.** `contract emit`, migrations and generated files are read later by the application's own runtime, at the version the application installed. A newer toolchain could write output an older runtime does not understand, even if it reads the older project perfectly. Only running the project's own release avoids that.
2. **Two copies fail today with an error that names neither.** Values made by one copy of the ORM framework are refused by another (they carry a private-field mark; prisma/orm `packages/1-framework/1-core/framework-components/src/shared/data-type.ts`). The user sees `CONTRACT.SOURCE_LOAD_FAILED … was handed an object no data type constructed`. It happens at the same version too, when the two are separate installs.

## Design

1. Before an ORM or Composer command, the shell finds each checked package in the project and in its own install, and compares real directory paths. Checked: `@prisma/orm-toolchain` and `@prisma/orm-framework`; plus `@prisma/composer` for Composer commands.
2. The project's copy is looked for from the directory of the nearest `prisma.config.ts` at or above the current directory (the current directory when there is none, or the directory of the `--config` file), upward through `node_modules` folders to the repository boundary (the first directory with `.git`).
3. Same path for every package: the command runs.
4. Any different path: the command fails before the project's config is loaded, with `CLI.SECOND_PACKAGE_COPY`. It names the package, both versions and both locations. Next action: run the project's own `prisma` when the project has one, it is not the one running, and it would itself pass; otherwise change the project's packages to the version this `prisma` uses, or use a `prisma` that uses the project's version.
5. A package the project does not have is skipped. `orm init` in an empty folder runs with the shell's copies.
6. The shell decides the command tree, as before. A refused command keeps its help.
7. The check is the shell's and applies only to the ORM and Composer commands that read the project's config. It is not a guard inside our packages, so Composer's deploy, which loads its own ORM copy on purpose, is unaffected.

## Decided while building

- **`@prisma/cli-engine` is not compared**, though the handover listed it. An application does not list the engine, so from the project it is found only when the package manager hoists it. A development build installs two engine copies on purpose while the products catch up to a new engine (prisma-cli ADR 0004), and the comparison would refuse every ORM command in such a build. And when the toolchain is one copy, the engine it resolves is one copy.
- **The project's copy is found by walking `node_modules` folders, not by `require.resolve`.** `require.resolve` returns real paths, so the repository boundary could not be applied to where the package was found. The cost: under Yarn Plug'n'Play the check finds nothing and the command runs as before.

- **Only commands that read the project's config are refused.** A code review pointed out that a command such as `emulator list` neither reads the config nor writes files the runtime reads. Every other ORM and Composer command is refused: they declare a config section, or (`lsp`, `orm init`) load the project's config or packages themselves.
- **Checked against real installs.** With `prisma` 8.0.0-rc.36 beside the ORM and Composer packages at the versions it uses, npm, pnpm, Yarn (node-modules linker) and Bun each install one copy of the toolchain, the framework and `@prisma/composer`. Under pnpm the engine is not reachable from the project at all.

## Cost

This reverses project 13's original reason ("updating `prisma` must not lock a user out of an older project"). A user who updates `prisma` past their project's ORM release has to run the project's own `prisma` or update the project. The prisma/orm plan, rollout item 19 and ADR 329 must be rewritten to say so.

## Rejected

- Running the project's toolchain at another version. It needs a promise that two engine copies work together, and stand-in commands for ones an older toolchain lacks.
- A Node module hook to share one engine: the CLI may run on Bun or Deno.
- Making framework values work across copies by recognising them by shape. The private-field mark does contradict the ORM's error decision record (ADR 239), which is worth raising with the ORM separately, but it does not fix reason 1.
- Splitting the config entrypoint out of the toolchain. The config reaches the toolchain's migration code through its control descriptors, the application needs the toolchain for migration files and the vite plugin anyway, and the collision is between framework copies.
- A global "two copies loaded" guard inside the packages. It existed as `RUNTIME.MULTIPLE_ORM_COPIES` and crashed Composer services.

## Out of scope

- A compatibility policy for the `prisma` CLI and for Composer. See `deferred.md`.
