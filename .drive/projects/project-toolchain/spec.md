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

1. **Inside a project means the toolchain resolves from the project.** At startup the shell resolves `@prisma/orm-toolchain/package.json` with Node's module resolution, starting at the current directory (or at the directory of the file `--config` names). It ignores a result above the repository boundary, the first directory with a `.git` entry, which is the boundary config discovery already uses. If the result is the copy the shell carries (one shared install), nothing changes. If it is another copy, that is the project's toolchain. If nothing resolves, the shell uses its own copy, which is what `orm init` in an empty folder needs. The code to resolve a package from a directory already exists (`packages/cli/src/lib/skills/resolve.ts`).
2. **The choice is made at startup, before the tree is built.** `cli.ts` imports the family statically today. It changes to a dynamic import of whichever copy step 1 chose. Startup cost is the same import as today plus a few file lookups. The tree is still built once, before arguments are parsed, so "static tree, lazy guts" holds. "Pinned versions, tandem releases" changes: inside a project, the project's toolchain decides how ORM commands behave, not the shell's version. That requirement is amended to say so.
3. **The project's toolchain brings its own engine, and the shell runs its commands.** The CLI may run on Node, Bun or Deno, so it cannot redirect imports with a Node-only module hook (rejected 2026-11-30). The project's toolchain imports the engine copy installed in the project, which the project's own `prisma` brings. The shell's engine runs command objects built by that copy. That is what ADR 0004 calls unsupported today, and this project makes it supported for engine versions inside the toolchain's range: everything a family hands the shell is plain data or carries a `Symbol.for` marker, never a class identity or module state shared across the two copies. A first read of the engine found only checks that stay inside one copy (`config-schema.ts` module state, the stricli `FlagNotFoundError` check in the shell's adapter). CI proves it by running a family built with the oldest engine in the range under the newest shell. If the project has a toolchain but no engine (no `prisma` installed in it), ORM commands stop and say to install `prisma` in the project.
4. **The project's toolchain must accept the shell's engine.** Before importing it, the shell reads the toolchain's `@prisma/cli-engine` peer range from its `package.json` and checks that its own engine version is in it.
5. **When it is not, ORM commands stop and say why; nothing else does.** The shell mounts its own copy's definitions, so help and every non-ORM command still work. Running an ORM command fails before it loads anything, with an error naming both versions, for example: `This project's Prisma ORM toolchain 8.1.2 works with CLI engine >=1.0.0 <1.3.0; this prisma has engine 1.4.0.` The next actions are to update the project's ORM packages or to run a `prisma` the toolchain accepts. The shell does not fall back to its own toolchain, because that would write output the project's runtime may not read (reason 1).
6. **The ORM commands are the ones the project's toolchain has.** The shell mounts the family's commands under the paths the family keys them by, which already equal the shell's paths. A command the project's release does not have is not in the tree, so running it is an unknown command, rejected before anything runs, like a typo. The shell's hand-written list of ORM paths goes, and "the shell defines the command tree" is amended for product families loaded from a project. A stand-in command for each missing path was considered and rejected on 2026-11-30 as a hack. Failing at startup when the lists differ was also rejected: it would stop every command, `prisma auth login` included, in any project on an older release.
7. **Help and flags come from the project's copy.** `prisma db migrate --help` inside a project describes the project's release.
8. **Composer works the same way, once projects list `@prisma/composer-cli`.** Today a Composer project lists `@prisma/composer` and its extensions, not `@prisma/composer-cli`, so there is nothing to resolve. Composer needs to adopt the same rule as the ORM's peer-dependency decision record: the application lists the command package, or the library brings it. Until it does, Composer commands use the shell's copy.

## Open questions

- How wide the engine range is, and what the engine promises inside it. That is the engine half of the CLI compatibility policy in `deferred.md`. A proposal: the engine goes to 1.0.0 at GA, and product packages peer `^1.x`.
- Whether a family built with one engine copy runs correctly under another today, including signals and child processes. A spike answers it.
- The first toolchain release that peers a range is the oldest one a later shell can load. Every project on an earlier release candidate still needs the exact `prisma` release that matches it.

## Out of scope

- A compatibility policy for the `prisma` CLI and for Composer, like the one the ORM has. See `deferred.md`.
- Making values from two copies of the ORM framework work together. Discussed on 2026-11-30 and set aside: it does not fix reason 1.
