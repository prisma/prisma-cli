# Plan: `prisma` refuses a second copy of our packages

Part of the Prisma 8.0 GA compatibility stream (stream 7, project 13; rollout item 19 in prisma/orm `planning/rollout-8.0.md`). The stream is led by khan-87, session `local_b2fe1b5d-9100-4799-8ab2-e6a4f369ada5`.

| Step | State |
| --- | --- |
| The check in prisma/prisma-cli (`CLI.SECOND_PACKAGE_COPY`), with decision record 0007 | Merged in the pull request that adds this file |
| Rollout item 19 and the project 13 plan in prisma/orm describe this behaviour and its cost | Done by khan-87 on 2026-11-30 |
| prisma/orm ADR 329 still describes a check that compares minor versions; amend it | To do, in prisma/orm |
| Tell khan-87 the check has merged | To do |
| Update the policy page in prisma/web (`apps/docs/content/docs/(index)/versioning-and-support.mdx`, the section "Prisma CLI" and the "Commands" bullet under "What stays compatible") to describe what merged: the toolchain and the framework are compared, plus `@prisma/composer` for Composer commands, and not the engine | To do, after the merge. Handed over by khan-87 on 2026-12-01 |
| Check the published `prisma` in a real project: a global `prisma` beside a project's own install is refused, the project's own runs | To do, once a release carries the check |

See `spec.md` for the design and `deferred.md` for what is out of scope.
