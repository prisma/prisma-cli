# Inside a project, `prisma` runs the project's own toolchain

Status: design in discussion with Will (started 2026-11-30). Nothing is built yet. Rollout item 19 in prisma/orm `planning/rollout-8.0.md`, stream 7 project 13 in prisma/orm `projects/ga-compatibility/plan.md`.

## Purpose

Inside a project, every ORM and Composer command runs the copy of the product's command package that the project itself depends on (`@prisma/orm-toolchain`, `@prisma/composer-cli`). Outside a project, `prisma` runs the copy it brings with it.

## Why

1. **What a command writes must match the project's runtime.** `contract emit`, migrations and generated files are read later by the application's own runtime, at the version the application installed. A newer toolchain could write output that an older runtime does not understand, even if it reads the older project perfectly. Making the newer toolchain accept the older project's values does nothing about that. Only running the project's own toolchain does. This reason must be stated in the decision record this project publishes.
2. **Updating `prisma` must not lock a user out of their project.** Today `prisma` carries one exact `@prisma/orm-toolchain`. A project on another release fails on its first literal default with `CONTRACT.SOURCE_LOAD_FAILED … Codec pg/bool@1 takes only values of pg/bool, and was handed an object no data type constructed.` The error names no versions. Telling users to install the matching `prisma` was considered and rejected.
3. **One copy of the framework in the process.** Values made by one copy of the ORM framework are refused by another copy (they carry a private-field mark; prisma/orm `packages/1-framework/1-core/framework-components/src/shared/data-type.ts`). Running the project's toolchain means the config and the command use the same copy.

## What we have agreed so far

- **Load the package the project resolves, not the project's `prisma`.** The application lists `@prisma/orm-toolchain` itself (prisma/orm ADR 329). So the project's own `prisma` could carry toolchain 8.4 while the project pins 8.3. Handing off to the project's `prisma` binary therefore does not solve it. The shell resolves the toolchain package from the project and loads that.
- **The same applies to Composer.** `@prisma/composer-cli` is resolved from the project in the same way.
- **The engine peer becomes a version range.** The product command packages name `@prisma/cli-engine` as an exact peer today (prisma-cli ADR 0004). The engine no longer changes much, so they move to a range. The shell's engine then runs command objects that a project's older toolchain built, as long as the shell's engine is inside that range. ADR 0004 is amended to match.

## Proposed design (2026-11-30, not yet agreed)

The goal is that no package of ours runs as two copies in one process. Different versions are not supported; a second copy fails before any command runs. Earlier drafts loaded a project's toolchain at another version, which needed a promise that two engine copies work together and stand-in commands for missing ones. We dropped that on 2026-11-30: the problem to solve is two copies of the same code in one process, and supporting a second version adds that problem back instead of removing it.

1. **Before an ORM or Composer command, the shell checks it would load the project's copies.** It resolves each of our packages the project's config will load (`@prisma/orm-toolchain`, `@prisma/orm-framework`, `@prisma/cli-engine`; `@prisma/composer` for Composer commands) from the project, and the same package from its own location, and compares the real file paths.
2. **Same path for every package: the command runs.** The shell's copy is the project's copy, so there is one copy of each.
3. **Any different path: the command fails before loading anything.** The error names the package, both versions and both locations, and says how to fix it: run the project's own `prisma` (`npx prisma <command>`), or make the project's ORM packages and its `prisma` the same release.
4. **Nothing resolves from the project: the shell uses its own copies.** That is `orm init` in an empty folder.
5. **The CLI decides the command tree**, as today. It mounts the commands of the toolchain it was built with. Because the command runs only when that toolchain is the project's copy, the tree and the toolchain always match.
6. **The check is the shell's, run only for product commands.** It is not a guard inside our packages, so Composer's deploy, which loads its own ORM copy on purpose, is not affected (the removed `RUNTIME.MULTIPLE_ORM_COPIES` crashed it), and `prisma auth login` never runs it.

## Open questions

- Project 13's plan gave as its reason that updating `prisma` must not lock a user out of their project, and rejected "install the matching `prisma`". This design reverses that. The plan and rollout item 19 must say so.
- Why an application lists `@prisma/orm-toolchain` at all. Investigated 2026-11-30 (prisma/orm main 50f1da8e14); splitting the config out of the toolchain does not remove the second copy:
  - The config entrypoint (`packages/3-targets/postgres/9-facade/src/exports/config.ts`) imports no toolchain module directly. It reaches the toolchain's migration code through the control descriptors it puts in the config: `@internal/family-sql/control` → `control-instance.ts` → `@internal/migration-tools/spaces`, and the same from the target, the adapter and extensions such as pgvector.
  - The application also needs the toolchain outside the config: its migration files import `@prisma/orm-postgres/migration`, which runs the toolchain's migration code when the file is executed, and the vite plugin is toolchain code.
  - The failure is between two copies of `@prisma/orm-framework`, not of the toolchain. The config builds data-type values and descriptors with the application's framework; the CLI's toolchain reads them with the framework it resolves. A toolchain installed in the application resolves the application's framework (it is a peer); one carried by a separate `prisma` install resolves that install's framework. So the second copy goes away only when the toolchain the CLI runs is the application's copy, which is what the check above requires.

## Out of scope

- A compatibility policy for the `prisma` CLI and for Composer, like the one the ORM has. See `deferred.md`.
- Making values from two copies of the ORM framework work together. Discussed on 2026-11-30 and set aside: it does not fix reason 1.
