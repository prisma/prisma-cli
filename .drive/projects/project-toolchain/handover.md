# Handover: `prisma` refuses a second copy of the ORM packages

Written 2026-12-02 by anastasia-63. Read `spec.md` and `plan.md` in this folder first.

## The project

The `prisma` command-line tool (repo prisma/prisma-cli) depends on its own copy of `@prisma/orm-toolchain` and `@prisma/orm-framework` (plus `@prisma/composer` for Composer commands). An application lists those packages too. When the two are separate installs (a global `prisma`, or a project whose ORM packages are on another version than its `prisma` depends on), ORM commands used to fail deep inside the ORM with an error that names nothing, for example `Codec pg/bool@1 takes only values of pg/bool, and was handed an object no data type constructed.` The framework marks values with private class fields, so a second copy rejects them, even at the same version.

We decided `prisma` refuses the command before it loads the config, with `CLI.SECOND_PACKAGE_COPY`, naming both copies and how to get to one. It compares real directory paths, not versions. Reasons: different versions write files the project's own runtime may not read; and two copies of one version fail anyway. The cost: users update `prisma` and their ORM packages together.

It is part of the Prisma 8.0 GA compatibility stream (stream 7, project 13; rollout item 19 in prisma/orm `planning/rollout-8.0.md`), coordinated by session khan-87 ("ga-compat coordinator", `local_b2fe1b5d-9100-4799-8ab2-e6a4f369ada5`).

## Done

- prisma/prisma-cli#417 merged 2026-11-30 (squash 70ff7899): the check, in `packages/cli/src/second-copy.ts`, `lib/package-copies.ts`, `main.ts`, `cli.ts`; decision record `docs/architecture/adrs/0007-no-second-copy-of-a-product.md`; amendment to ADR 0004.
- prisma/orm#31302 merged 2026-12-01: ORM ADR 329, `docs/oss/versioning.md`, `docs/reference/error-reference.md` and `skills/prisma-8/references/upgrade-app.md` describe the check as built, and as not yet in a released `prisma`.

## Open

1. **No `prisma` build with the check is published.** Newest is `8.0.0-rc.36` (latest) and `8.0.0-rc.36-dev.202` (dev), both 2026-11-26. "Publish to npm" on prisma-cli main fails since #417. Cause and fix are in `plan.md` under "Blocker". In short: release the ORM with the `migration ref policy` commands, then one prisma-cli pull request bumps the ORM pins and mounts them. Do not make the mount conditional; Will rejected that firmly. Releasing the ORM affects every user: confirm with Will or khan-87 before starting one. Another session, loggins-98, was looking at the publish failure; check its state before acting.
   Update 2026-12-02: session blackwell-57 (`local_c232e1ed-6196-4b81-9c22-7628f4e6f158`) is coordinating ORM rc.26 and a CLI release. prisma/prisma-cli#420 is to ship as `prisma` 8.0.0-rc.37, carrying ORM rc.26; that is the first release expected to contain the check. Do not cut a CLI release (`pnpm bump-version` or a release pull request) before it. blackwell-57 says it will announce rc.37.
2. **prisma/web policy page.** Branch `anastasia-63/policy-cli-second-copy` (pushed, commits 9b35a7d78 and ccf43f2bf) edits `apps/docs/content/docs/(index)/versioning-and-support.mdx`. Open its pull request once a published `prisma` has the check. If that release is 8.0, tell the 8.0 docs owner (session dylan-26) to cherry-pick the two commits instead.
3. **Check a published `prisma` in a real project**: a global `prisma` beside a project's own install is refused, and the project's own `prisma` runs.
4. **Upgrade skill wording nit.** prisma/orm branch `anastasia-63/upgrade-skill-check-unreleased` (commits 0d768cc5af, dbb951ff4a) changes one sentence so a global `prisma` is refused "from the first `prisma` release with the copy check". It rides along in the next prisma/orm pull request in this area. It does not block a release. Its own pull request, prisma/orm#31309, was closed on purpose: Will does not want two-line pull requests. khan-87 asked to have it on main before an ORM release candidate; I declined.
5. **Pinning question, with khan-87 and Will.** The ORM's policy tells applications to write tilde ranges, but `prisma` pins the toolchain and framework exactly. After an ORM patch release, a project on a tilde range gets a newer copy than `prisma`'s, and the check refuses. The upgrade skill currently tells applications to write those two lines exactly. Not decided.
6. **Out of scope, tracked:** a written compatibility policy for the CLI and Composer, prisma/prisma-cli#416.

## Lessons from this session

- Answer the question asked. I attached a minor wording issue to a "is the release safe?" answer, which led to a needless pull request.
- Product code never works around our own build or release process (now in the shared guidance).

## Context

Full transcript of the previous session: `/Users/Shared/claude-shared/handovers/anastasia-63-project-toolchain-transcript.jsonl` (readable from every account). It is long; search it rather than read it whole.
