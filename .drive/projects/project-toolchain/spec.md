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

## Open questions

- How `prisma` decides it is inside a project.
- What it does when the project has no toolchain, or one older than its engine range allows.
- What happens when the project's toolchain lacks a command the shell expects. A missing command must not crash startup, as it did in `prisma@8.0.0-rc.8`.
- How the shell keeps a static command tree (engine requirements "static tree, lazy guts" and "the shell defines the command tree") when the families come from the project.

## Out of scope

- A compatibility policy for the `prisma` CLI and for Composer, like the one the ORM has. See `deferred.md`.
- Making values from two copies of the ORM framework work together. Discussed on 2026-11-30 and set aside: it does not fix reason 1.
