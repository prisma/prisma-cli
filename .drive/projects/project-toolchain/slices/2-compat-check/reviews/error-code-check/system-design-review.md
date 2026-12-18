# System-design review: error codes in the compatibility check

Branch `claude/error-code-removal-check` against `origin/main`. Round 1 reviewed a5fdd1fb; round 2 (at the end) reviews dfc36716. Spec: `wip/review-code/error-code-check/spec.md` (implementation brief; judged against its purpose). Read: ADR 0008 (whole "The check" section and the maturity section), `docs/oss/release-automation.md`, `docs/product/error-conventions.md`, `docs/reference/error-reference.md` ("Codes removed before 8.0"), the ORM's `scripts/public-api/error-codes.mjs`, `records.mjs` and `packages/9-public/removed-error-codes.json` at `origin/main`, and `packages/cli-conformance/src/checks/cli-compat.ts` for how `cli-breaks.json` is parsed and applied. No `.drive/CODE-REVIEW.md` exists in this repository.

## What the change does

From 8.0 a script may branch on `error.code`, and nothing checked that a code survives a release. The branch adds that to the existing `pnpm check:compat` run: it collects the codes of this repository's namespaces from the published JavaScript of the last release and of the build, and fails when a code of the last release is gone unless `packages/cli/removed-error-codes.json` records the removal. The new guarantee is "a code a released `prisma` could raise is still in the next build, or its removal is written down with what replaces it". The record is seeded with the nine codes #482 removed against 8.0.0-rc.45.

## Verdict

The design is sound and close to the ORM's model. It reads what users install, runs where it should, and the record's rules are coherent. I found no reason to change its shape before merging. The findings below are a documented gap in what the check can promise, two consistency points with `cli-breaks.json`, and one untested property.

## Does it read what users get?

Yes, with one caveat.

- **Last release:** it reads `dist` of the installed `prisma` and of the `@prisma/cli-engine` that `prisma` resolves. The engine is resolved with `createRequire` rooted at the installed package (`installedSource`), so it is the release's engine, not the workspace's. Since `@prisma/cli` is bundled into `prisma` (`packages/prisma/tsdown.config.ts`, `alwaysBundle`), `prisma`'s `dist` holds every command's code. I confirmed every code `list-error-codes.mjs` finds in source lives in `packages/cli` or `packages/cli-engine`; `packages/compute` holds none, so no published package of this repository is missed.
- **Build:** it reads `packages/prisma/dist` (the bundle that would be published) and the workspace `packages/cli-engine/dist`. `prisma` pins the engine exactly (`workspace:0.12.5`), so this equals what users would install as long as engine source never changes without a version bump. The repository's release chain for engine changes already enforces that in practice; it is not something this check can see. Acceptable.
- **Other packages' codes:** the ORM's and Composer's packages stay external in the bundle, so their codes (the ORM also uses `CLI.*`, for example `CLI.INIT_EMIT_FAILED`) are not read on either side. Correct, and the docs say so. `@prisma/studio-core` is bundled; it holds no literals in our namespaces today, but if it ever did, a Studio upgrade could fail this check for a code we do not own. Low risk; no change needed now.

## Where it runs

Inside `check:compat`, in the same required `CLI Compatibility` job, reusing the release install and the version resolution (`lastReleaseOf`). Its report follows the command report and the exit code is the larger of the two. This is the right place: one install, one definition of "last release", one required check. The `--baseline` path skips codes (with a printed line) only for a baseline saved before codes existed; CI never passes `--baseline`, so this cannot hide a removal in CI.

## The record's shape and rules next to `cli-breaks.json`

### D1. Two sibling records express "applies only to the last release" differently

`cli-breaks.json` is `{ lastRelease, breaks: [...] }`: one release for the whole file, and when it is stale the whole file stops applying. `removed-error-codes.json` is a flat list with `lastRelease` on each record (the ORM's shape), and stale records are listed one by one as removable. Both read by the same check, same rule, two layouts. Someone who has written one will mis-write the other, and the printed advice differs ("set `lastRelease` in the file" versus "each record names its release").

The per-record shape is defensible: it is what the ORM uses in all four of its record files, and the same file name now means the same thing in both repositories. I would keep it. But the release-automation section should say plainly that, unlike `cli-breaks.json`, each record carries its own `lastRelease`, so the difference reads as intended. Optional, larger alternative: move `cli-breaks.json` to per-record `lastRelease` in a later change so the repository has one convention, matching the ORM.

### D2. A record that matches nothing fails here, but is only "removable" in `cli-breaks.json`

In `cli-breaks.json` an entry that matches no break is reported as removable and passes; the docs use this to record a product's break ahead of the pin move. Here a record whose code still appears in the build fails the check. That is the ORM's rule, and it is right for this repository: the codes come only from `packages/cli` and `packages/cli-engine`, both workspace packages, so there is no pin lag and nothing to record ahead. The docs list the failing cases correctly. No change, but this is a real difference between the two records and the doc sentence "As in `cli-breaks.json`, a record applies only while it names the last release" should not be read as "the rules are the same". One clause would prevent that.

### D3. `replacedBy` is a list here and a single code or `null` in the ORM

Same file name, same field name, different type across the two repositories. The list is needed: #482 split one code into up to fourteen, and a single code would make most of the seed records false. This is a deliberate, justified departure from the model. It should be recorded as such (in the pull request description at least), and it is worth proposing that the ORM adopt the list, since a split is just as possible there. Empty list for "nothing replaces it" is cleaner than `null`.

## What the check cannot promise

### D4. Codes are not tied to commands, so maturity does not apply to them

ADR 0008 says a command below GA "may change in any way", and the command comparison reports such changes without failing. The code comparison cannot do the same: it reads string literals and does not know which commands raise a code. So removing a code used only by a Preview command (for example the `PROJECT.ENV_*` codes when Preview `project env` is retired, which `deferred.md` already anticipates) fails the check and needs a record, though the policy allows the change.

That is the safe direction and the record is cheap, so I would not change the mechanism. But neither the ADR paragraph nor the release-automation section says it, so the first person to hit it will think the check is wrong. Add one sentence to both: the check cannot tell which commands raise a code, so a code removed with a command below GA still needs a record, whose reason says the command was below GA.

### D5. The closed namespace list decides what is promised

The check sees only namespaces on the closed list in `scripts/list-error-codes.mjs`. A new namespace added to code without adding it there is invisible on both sides, so its codes are never protected. This risk existed for the error reference already; it now also covers the stability promise. The docs name the closed list, which is enough for now. If the list has no test that fails on a code-shaped literal in an unlisted namespace, that would be a cheap follow-up.

### D6. Removed codes and the error reference

A record becomes removable after the next release, so the record cannot be the lasting user-facing history of removals. Keeping the error reference's "Codes removed before 8.0" section as that history (not replacing it with a pointer to the record) is therefore the right call. The release-automation section does not tell the author of a future removal to add it to the error reference as well. One sentence would close that.

## Boundaries and naming

- The pure comparison (`error-code-check.ts`) sits in `packages/cli/scripts` beside `compat-check-core.ts`, while the command comparison's pure core lives in `packages/cli-conformance`. This follows the brief and the code it extends sits next to it, so I accept it. It does mean the compatibility check's decisions are split across two packages; if the check grows again, moving both into one place is worth doing.
- `packages/cli/scripts/compat-check.ts` imports `codesInBuiltText` from the repository-root `scripts/list-error-codes.mjs` through a hand-written `.d.mts`. One extraction regex for source and for built text, with one namespace list, is the right design (it is how the ORM shares `codesInBuiltText`). The cross-boundary relative import is the cost; acceptable for a script.
- Extracting `compareVersions` into `packages/cli/scripts/versions.ts` so both checks use one version order is correct.
- Names: `removed-error-codes.json`, `RemovedCode`, `replacedBy`, `lastRelease` match the ORM and read cold. `unrecorded` (the ORM says `missing`) is the more precise word here, since a recorded removal is also missing. No qualifier prefixes or mechanism-named concepts introduced.
- ADR 0008: the new dated amendment and the paragraph under "The check" fit the record's existing structure and do not contradict it, apart from the missing sentence in D4.

## Test strategy at the architectural level

The comparison rules are covered by unit tests (gone and unrecorded, recorded, never in release, still present, missing replacement, duplicate, older and later release) and the wiring through `runCompatCheck` with a fake IO (exit codes, combined failure, invalid record, empty side, saved baselines). That matches the conceptual split.

### D7. The property "the release's engine, not the workspace's" has no test

The real `errorCodes()` in `compat-check.ts` is exercised only by running `pnpm check:compat`. If a later edit resolved `@prisma/cli-engine` from the script's own location instead of from the installed package, the last-release side would read the workspace engine, engine codes would be compared with themselves, and an engine code removal would pass silently. Either a small test of `installedSource(...).errorCodes()` over a fixture folder with a nested `node_modules/@prisma/cli-engine/dist`, or a comment-free structural guard (for example passing the engine directory in explicitly from the install step), would pin it.

## Out of scope for this pass

Implementation correctness of the regex (backtick matching, word boundaries), exit-code plumbing, the stale header comment in `compat-check.ts` ("Exit codes: ... 1 an unrecorded break", not updated as `compat-check-core.ts` was), and acceptance-criteria verification belong to the code-review pass.

## Round 2: dfc36716

Read as if fresh. All seven findings are answered.

| Finding | Status |
| --- | --- |
| D1 record layout | Fixed: release-automation says each record carries its own `lastRelease`, unlike `cli-breaks.json`. |
| D2 a record that matches nothing fails | Fixed: release-automation states the difference and why (both packages are built here, so nothing is recorded ahead). |
| D3 `replacedBy` as a list | To be stated in the pull request description; the ORM's session has been told. Accepted. |
| D4 codes are not tied to commands | Fixed in ADR 0008 and release-automation. |
| D5 closed namespace list | Fixed: `error-code-check.test.ts` fails when production source has a code-shaped literal in a namespace that is neither on `NAMESPACES` nor in `OUTSIDE_THE_LIST` with a reason. |
| D6 error reference | Fixed: release-automation tells the author to add the removal to the error reference. |
| D7 the release's own engine | Fixed: `errorCodesOfPackage` (`packages/cli/scripts/package-error-codes.ts`) resolves the engine from the package folder it is given, and a fixture test proves it reads the nested engine and skips `dist/node_modules`. |

### The call on `CONFIG` and `DEPLOY`

The implementer found `CONFIG.SECTION_TWICE` (`packages/cli/src/runtime.ts`), `CONFIG.SECTION_MISSING` (`commands/deploy/config.ts`) and four `DEPLOY.SERVICE_*` codes (`commands/deploy/errors.ts`) raised in this repository but outside the closed list, so neither checked nor in the error reference. It left them out, with reasons in the test, a deferred.md item, and a paragraph in ADR 0008 and release-automation.

I agree with the call. I checked that each code is raised only for `deploy`: `SECTION_TWICE` sits behind `if (name !== "deploy") return loaded`, and the others live in the `deploy` wrapper. `deploy` has Composer's level, Preview while Composer is `0.x` (ADR 0008, the maturity section), so these codes are not promised at 8.0. Adding the namespaces to the list would make the check guard codes the policy does not promise, and would claim `CONFIG` and `DEPLOY`, which are Composer's namespaces, for this repository. Recording it as owed work for when Composer reaches GA is the right size.

Two residual points, neither blocking:

- **R1. The exemption is by namespace, not by command.** `OUTSIDE_THE_LIST` lets any future `CONFIG.*` or `DEPLOY.*` literal through, including one raised by a GA command of this repository. `CONFIG` is a generic enough name for that to happen. The reasons in the test name the specific codes, which helps a reader, but nothing fails. Cheap tightening: list the exempt codes themselves (the six known ones) rather than whole namespaces, so a new `CONFIG` or `DEPLOY` code forces a decision. Optional.
- **R2. The deferred item is the only thing that remembers.** When Composer's commands reach GA, the command check starts guarding them on its own, because it reads each command's level from the release. The code check will not: `CONFIG` and `DEPLOY` stay outside the list until someone adds them. Composer reaching GA is a deliberate, planned event, and the deferred.md item and the reasons in the test both name it, so this is acceptable. Pointing the test's reasons at the plan row for Composer's GA, if one exists, would make it harder to miss.

### Open

Nothing blocking. R1 is an optional tightening. D3 depends on the pull request description saying it.
