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

## Next: the `prisma` tool's interface

Project 13 also covers designing every command's flags, exit codes and machine-readable output before 8.0.0, with a CI check that fails on an incompatible change. Release 8.0 waits for it. Its scope is section 13 of prisma/orm `projects/ga-compatibility/plan.md` (branch `ga-compatibility`), and the survey of 91 commands and 21 issues is `projects/ga-compatibility/research/2026-11-25-prisma-cli-surface-survey.md` on the same branch. Design with Will comes first. Open questions it must answer, among others:

- Which of the CLI's own commands (Prisma Postgres, Compute, Composer) the compatibility policy covers.
- Whether a flag below GA states its level in its name or only in its help text.
- Whether `prisma` keeps pinning `@prisma/orm-toolchain` and `@prisma/orm-framework` exactly, while the ORM tells applications to write `~` ranges. After an ORM patch release a project on a range gets a newer copy than `prisma`'s, and the copy check refuses it. Not settled; if the answer is ranges, try npm, pnpm and Yarn on a small project first.
