# Brief: CI fails when an error code disappears without a record (prisma-cli)

Worktree: /Users/wmadden/Projects/prisma/prisma-cli/.claude/worktrees/project-toolchain-ga-levels-bfa556. Create branch `claude/error-code-removal-check` from a freshly fetched `origin/main` (`git fetch origin main && git switch -c claude/error-code-removal-check origin/main`); prisma/prisma-cli#483 has just merged into main. Commit with `git commit -s --trailer "Signed-off-by: Will Madden <madden@prisma.io>"`; do not push.

## Why

From 8.0 a script may branch on a diagnostic's `error.code` (ADR 0008, `docs/architecture/adrs/0008-what-scripts-may-depend-on.md`; `docs/product/error-conventions.md`), and the version policy page on prisma.io promises codes are stable within 8.x. Nothing in this repository checks that. The CLI Compatibility check (`pnpm check:compat`, `packages/cli/scripts/compat-check.ts` and `compat-check-core.ts`, CI job `compat` in `.github/workflows/pr-quality.yml`) compares only the command list and result schemas, which hold no codes. So after 8.0 a pull request could remove or rename a code and CI would pass. prisma/prisma-cli#482 removed many codes on purpose before 8.0 (they are listed in `docs/reference/error-reference.md`, "Codes removed before 8.0"); see `.drive/projects/project-toolchain/deferred.md`, "Nothing checks that an error code survives a release".

## The model to follow

The ORM already has this check: `scripts/public-api/error-codes.mjs` in prisma/orm, with its record `packages/9-public/removed-error-codes.json`. A checkout is at /Users/wmadden/Projects/prisma/orm (read `origin/main` with `git -C /Users/wmadden/Projects/prisma/orm show origin/main:<path>`; the working tree may be stale). Read `scripts/public-api/error-codes.mjs`, `records.mjs`, `scripts/list-error-codes.mjs` and their tests there. In short: it reads the codes written as string literals in the published JavaScript of the last release and of this build, and fails when a code of the last release no longer appears unless the record names it (`{ code, lastRelease, replacedBy, reason }`). It reports records that no longer apply (the code still appears, or never appeared) as problems, and records for an older release as removable. It reads published code, not source, so the comparison is of what users get.

## What to build here

This is our best-effort design, not a fixed spec; check it against the code and say where you depart and why.

- **Which codes.** The codes this repository owns: the namespaces on the closed list in `scripts/list-error-codes.mjs`. Read them from the published JavaScript of `prisma` (which bundles `@prisma/cli`) and `@prisma/cli-engine`: for the last release, from the copy `compat-check.ts` already installs into its scratch folder (`installRelease`; `@prisma/cli-engine` is in that install's `node_modules`), and for this build, from `packages/prisma/dist` and `packages/cli-engine/dist`. Reuse the code extraction in `scripts/list-error-codes.mjs` if it fits built JavaScript, or add a built-text mode there, as the ORM did with `codesInBuiltText`. The ORM's and Composer's codes are checked in their own repositories; leave them out, and say so in the docs.
- **The record.** `packages/cli/removed-error-codes.json`, next to `cli-breaks.json`, with the same rule as that file: an entry applies only while its `lastRelease` equals the last release. Entry shape like the ORM's, but `#482` split one code into several, so let `replacedBy` hold a list of codes (empty when nothing replaced it); check each named replacement appears in the build.
- **Where it runs.** Inside `pnpm check:compat`, so it reuses the installed last release and the `compat` CI job, unless that makes the code worse; its output joins the check's report, and it fails the check the same way. When it fails, print the entries that would record each missing code, with an empty reason, as the compatibility check does.
- **Seed the record** with every code that is in `prisma` 8.0.0-rc.45 and not in this build, each with `lastRelease: "8.0.0-rc.45"`, its replacements, and a reason taken from #482 or #483. Run the check to find the list rather than copying it from the error reference.
- **Docs.** `docs/oss/release-automation.md` (next to the `cli-breaks.json` section), ADR 0008 where it describes the check (it is Accepted; add to its 2026-12-18 amendment note or a new dated one), and the error reference's "Codes removed before 8.0" section (point to the record as the source of truth or keep it, your call). Move the deferred.md item into `.drive/projects/project-toolchain/plan.md`: add it to the row for the compatibility check (row 2) as done in `prisma/prisma-cli#PRNUM` and required before 8.0, and remove it from deferred.md.

## Tests

Unit tests for the comparison in the style of `packages/cli/tests/compat-check.test.ts` (or the ORM's `error-codes.test.mjs`): a code gone and unrecorded fails; recorded passes; a record whose code still appears, or never appeared, or whose replacement is missing, is a problem; a record for an older release is removable. Write them first. Then run `pnpm check:compat` on the real build: with the record empty it must fail on the #482 codes; with the seed it must pass.

## Limits (this machine is shared with many sessions)

- Run only the test files you change or add, never a whole suite.
- Every build, typecheck, lint or test command goes through the machine-wide lock, one at a time: `lockf -t 3600 /Users/Shared/claude-shared/heavy-command.lock <command>`.
- Put Node 24 first: `export PATH=/opt/homebrew/bin:$PATH`.
- `pnpm check:compat` needs `pnpm exec turbo run build --filter=prisma` first; it uses npm and network.
- Finish with typecheck of `@prisma/cli`, `pnpm exec biome check` on changed files, and `pnpm check:compat`, through the lock.
- No temp files outside the worktree; use `wip/error-code-check/`. No comments that repeat what the code says.

## Report

Commit hash; what you built; departures and why; the tests with their failing output before the change; the check output with an empty record and with the seed.
