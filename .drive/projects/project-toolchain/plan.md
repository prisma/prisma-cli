# Plan: `prisma` refuses a second copy of our packages

Part of the Prisma 8.0 GA compatibility stream (stream 7, project 13; rollout item 19 in prisma/orm `planning/rollout-8.0.md`). The stream is led by buckbeak-90 (took over from khan-87 on 2026-12-03). Since 2026-12-04 the project is run by lovelace-53.

## The copy check

| Step | State |
| --- | --- |
| The check in prisma/prisma-cli (`CLI.SECOND_PACKAGE_COPY`), with decision record 0007 | Merged in prisma/prisma-cli#417 on 2026-11-30. First released in `prisma` 8.0.0-rc.37 (2026-12-02); 8.0.0-rc.39 is `latest` since 2026-12-03. prisma/prisma-cli#424 made the error's advice give the path of the project's own `prisma` |
| Rollout item 19 and the project 13 plan in prisma/orm describe this behaviour and its cost | Done by khan-87 on 2026-11-30 |
| prisma/orm ADR 329, `docs/oss/versioning.md`, `docs/reference/error-reference.md` and the upgrade skill describe the check | Merged in prisma/orm#31302 on 2026-12-01. They said the check was not released yet; prisma/orm#31355 named rc.37, merged 2026-12-04 |
| The policy page in prisma/web (`apps/docs/content/docs/(index)/versioning-and-support.mdx`, the section "Prisma CLI" and the "Commands" item under "What stays compatible") describes the check, and prisma/web's copy of the ORM error reference names rc.37 | Merged in prisma/web#9034 on 2026-12-04. The 8.0 launch docs (prisma/web#8969) keep these passages when they merge `main`. prisma.io's generated ORM error reference picks up the rc.37 wording from the next ORM release after prisma/orm#31355 |
| Check a published `prisma` in a real project | Done 2026-12-04 with `prisma` 8.0.0-rc.39 in a new pnpm project: a `prisma` installed elsewhere is refused, from the project folder and from a subfolder; the project's own `prisma` runs `contract emit` |

See `spec.md` for the design and `deferred.md` for what is out of scope.

## The `prisma` tool's interface

Project 13 also covers every command's flags, exit codes and machine-readable output, settled before 8.0.0 and checked in CI. Release 8.0 waits for it. Scope: section 13 of prisma/orm `projects/ga-compatibility/plan.md` (branch `ga-compatibility`); the survey of 91 commands and 21 issues is `projects/ga-compatibility/research/2026-11-25-prisma-cli-surface-survey.md` on the same branch.

Agreed with Will on 2026-12-14: all 91 commands are brought in line before 8.0; which are frozen as GA at 8.0 is decided later, possibly only the ORM's. The rules are in [ADR 0008](../../../docs/architecture/adrs/0008-what-scripts-may-depend-on.md) (proposed, reviewed twice).

| Slice | Repository | What | State |
| --- | --- | --- | --- |
| 1. Engine and conventions | prisma-cli | One envelope for result commands, `formatVersion`, `exitCode` on errors, `{}` for empty results, JSON not filtered by log level, `start` event, interrupted and server-command cases, data-line escaping in the engine, maturity field, `--help --json` command list, JSON Schemas for envelope, events and diagnostic, `CliErrorEnvelope` removed; output and error conventions corrected; `docs/reference/output-names.md` started; ADR 0008 | Merged in prisma/prisma-cli#449 on 2026-12-15 (engine 0.11.0). Spec: `slices/1-engine/spec.md`. A CLI release is refused until the ORM and Composer release on engine 0.11.0 |
| 2. Compatibility check | prisma-cli | CI job comparing the command list and schemas with the last release; a break passes only when `packages/cli/cli-breaks.json` records it, as the ORM's own API check does with `api-breaks.json`. Until slice 8 sets levels every command counts as GA, so breaks before 8.0 are recorded; a change of a command's output form is breaking | Merged in prisma/prisma-cli#451. Spec: `slices/2-compat-check/spec.md`. `CLI Compatibility` is a required check on `main` since 2026-12-15 |
| 3. The tool's own 66 commands | prisma-cli | Results follow ADR 0008's rules; schemas exported; names in output names. Three pull requests: 3a data lines as fields, 3b results, 3c published schemas. Spec and audit: `slices/3-own-commands/` | Merged: 3a in prisma/prisma-cli#452, 3b in prisma/prisma-cli#455, 3c in prisma/prisma-cli#456 |
| 4. The ORM's 26 commands | prisma/orm | Inner `ok` becomes `outcome`, no `summary`, one name per concept, diagnostics in the envelope, flag variants, schemas exported, exit codes in definitions, `docsUrl` on `https://www.prisma.io/docs/orm/reference/error-reference`; CLI Style Guide, README and `prisma-8` skill corrected | Engine 0.11.0 and the one envelope merged in prisma/orm#31440 on 2026-12-16. The command results and their schemas are in prisma/orm#31446, in review with auto-merge on |
| 5. Composer's 6 commands | prisma/composer | Results follow the rules; `dev` behaves as a command that runs until stopped; deploy report's next version (no `null`, failure as a diagnostic) with a schema | Merged in prisma/composer#519 on 2026-12-16 |
| 6. Readers | create-prisma | Tests read the published schemas, not hand-written documents | After 4 and 5 |
| 7. `prisma` moves with the ORM | prisma/orm, prisma-cli, create-prisma | (a) The ORM's `docs/oss/versioning.md` ("What an application writes"), `prisma orm init`, the `prisma-8` upgrade skill and create-prisma write the `prisma` line with the database package's range. (b) The ORM, Composer and `prisma` are released together. (c) ADR 0007's error advice and the versioning policy page say to update `prisma` with the ORM. Part (b) needs design: read this repository's release docs and the ORM's `publish-npm-version` skill before proposing anything | After 6 |
| 8. Which commands are GA at 8.0 | prisma-cli, prisma/web | Decided with Will once 3 to 5 show the cost. Then the policy page (prisma/web `versioning-and-support.mdx`) changes to match ADR 0008: today it says a command has its package's level and the CLI's own commands have none; ADR 0008 lets a command or flag state a level below its package's | Last |

Version pinning, decided with Will on 2026-12-15: `prisma` keeps pinning the ORM and Composer packages exactly (ADR 0004, edge 2 stands). An application lists `prisma` with the same range as its database package: `^` for a GA database, `~` below GA, so one update moves the ORM and `prisma` together. That needs the ORM, Composer and `prisma` released in tandem: every ORM or Composer release has a `prisma` release carrying it, published at the same time, or updates refuse with `CLI.SECOND_PACKAGE_COPY` until it arrives. A `~` or `^` range inside `prisma` was tested and rejected: `~` does not help GA applications, which use `^` and move across minors, and `^` lets `prisma` run an ORM newer than it was built with and clashes with the exact engine peers. Slice 7 builds it.
