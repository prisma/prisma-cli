# Plan: `prisma` refuses a second copy of our packages

Part of the Prisma 8.0 GA compatibility stream (stream 7, project 13; rollout item 19 in prisma/orm `planning/rollout-8.0.md`). The stream is led by khan-87, session `local_b2fe1b5d-9100-4799-8ab2-e6a4f369ada5`.

| Step | State |
| --- | --- |
| The check in prisma/prisma-cli (`CLI.SECOND_PACKAGE_COPY`), with decision record 0007 | Merged in the pull request that adds this file |
| Rollout item 19 and the project 13 plan in prisma/orm describe this behaviour and its cost | Done by khan-87 on 2026-11-30 |
| prisma/orm ADR 329, `docs/oss/versioning.md`, `docs/reference/error-reference.md` and the upgrade skill describe the check that merged | Merged in prisma/orm#31302 on 2026-12-01. One wording fix to the upgrade skill (it says a global `prisma` "is refused" before any release refuses it) is on prisma/orm branch `anastasia-63/upgrade-skill-check-unreleased`, to ride along in the next prisma/orm pull request in this area; it does not block a release |
| Tell khan-87 the check has merged | Done 2026-11-30 |
| Update the policy page in prisma/web (`apps/docs/content/docs/(index)/versioning-and-support.mdx`, the section "Prisma CLI" and the "Commands" bullet under "What stays compatible") to describe what merged: the toolchain and the framework are compared, plus `@prisma/composer` for Composer commands, and not the engine | Written on prisma/web branch `anastasia-63/policy-cli-second-copy` (commits 9b35a7d78, ccf43f2bf), not opened. Open it once a published `prisma` contains the check. If that release is 8.0, the 8.0 docs owner cherry-picks the two commits instead |
| Check the published `prisma` in a real project: a global `prisma` beside a project's own install is refused, the project's own runs | To do, once a release carries the check. Blocked: no dev or release build of `prisma` has published since 2026-11-26 (see below) |

See `spec.md` for the design and `deferred.md` for what is out of scope.

## Blocker: `prisma` dev builds do not publish

The "Publish to npm" job on prisma-cli main has failed since #417 (2026-11-30). The dev channel swaps in the ORM's dev build, which has three commands no ORM release has yet (`migration ref policy set`, `show`, `delete`). `check:grammar` (`tests/mount-coverage.test.ts`) fails because the CLI does not mount them. The fix is in the release order: an ORM release that contains those commands, then a prisma-cli pull request that bumps `@prisma/orm-toolchain` and `@prisma/orm-framework` to it and mounts the three commands plainly. Mounting them only when the installed ORM has them was proposed and rejected: product code does not work around our own build process.
