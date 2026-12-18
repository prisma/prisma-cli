# Code review: CI fails when an error code disappears without a record

Branch `claude/error-code-removal-check` against `origin/main`. Round 1 reviewed a5fdd1fb, round 2 dfc36716, round 3 eb2c3d50 and round 4 b8a7455f. Spec: `wip/review-code/error-code-check/spec.md` (the implementation brief).

## Round 4 (bedaa9c6, b8a7455f)

**The move to `scripts/error-code-patterns.mjs`.** `NAMESPACES`, `CODE` and `codesInBuiltText` moved to a module with no `#!` line. `list-error-codes.mjs` now imports `CODE` from it, and the source scan still finds 214 codes.

**`lastRelease` must be a version.** `isVersion` refuses blank values, names such as `rc.45` and a `v` prefix. A new core test shows that such a record makes the check exit 2 instead of passing over a removal.

**Tests.** `error-code-check.test.ts` and `compat-check.test.ts` pass, 65 tests. I changed `isVersion` to accept any non-empty string. Three refusal tests then failed. I reverted the change.

### F05: `scripts/error-code-patterns.mjs` defines `CODE_RE` and never uses it

- **Location:** `scripts/error-code-patterns.mjs`, the `CODE_RE` line.
- **Issue:** The source scan's regex was copied into the new module, but only `list-error-codes.mjs` uses it, and that file still defines its own `CODE_RE`. `pnpm exec biome check scripts/error-code-patterns.mjs` reports 1 warning, from this line. The two definitions can drift apart.
- **Suggestion:** Delete the line from `error-code-patterns.mjs`.

F02 is fixed: the plan now names #484 (c9a94230). F05 is the only open finding.

## Round 3 (eb2c3d50)

F04 is fixed. `DEPLOY` stays on the closed list, so the `deploy` wrapper's own `DEPLOY.SERVICE_*` codes are checked. Exceptions are now listed by code: `CONFIG.SECTION_TWICE`, `CONFIG.SECTION_MISSING` and the `NAMESPACE.SUBCODE` placeholder. The release-automation doc, ADR 0008 and deferred.md now all say the same thing: Composer's own codes, and the `CONFIG` codes this repository raises for Composer's commands, are not checked. `error-code-check.test.ts` passes, 24 tests. To test the new rule, I added an exception for `DEPLOY.SERVICE_NO_START`, whose namespace is on the list. The test "leaves out no code whose namespace is on the list" then failed. I reverted the change. Nothing is open except F02 (`#PRNUM`).

## Round 2 (dfc36716)

I read the fixes fresh and ran the two touched test files: 60 tests pass. To test the new engine resolution, I changed `errorCodesOfPackage` to resolve the engine from the script's own location instead of the package's. The fixture test "reads the engine the package resolves, not the workspace's" then failed: it found the workspace engine's codes. I reverted the change. F01 and F03 are fixed. F02 (`#PRNUM`) is still open until the pull request is opened. There is one new finding, F04.

### F04: The docs and the new test say `DEPLOY` is left out of the closed list, but it is on it, so this repository's `DEPLOY` codes are checked

- **Location:** `scripts/list-error-codes.mjs` (`NAMESPACES` includes `"DEPLOY"`); `packages/cli/tests/error-code-check.test.ts` (the `DEPLOY` entry of `OUTSIDE_THE_LIST`); `docs/oss/release-automation.md` ("That includes the `CONFIG` and `DEPLOY` codes this repository raises ... such as `DEPLOY.SERVICE_BUILD_FAILED`"); ADR 0008 amendment; `.drive/projects/project-toolchain/deferred.md` ("this repository's own `CONFIG` and `DEPLOY` codes need to join the closed list").
- **Issue:** `DEPLOY` is on `NAMESPACES`, and the build's scan finds `DEPLOY.SERVICE_BUILD_FAILED`, `DEPLOY.SERVICE_FILES_OUTSIDE_FOLDER`, `DEPLOY.SERVICE_INSTALL_FAILED` and `DEPLOY.SERVICE_NO_START`. The check therefore compares them, and removing one would fail CI, while the docs say they are not checked. The test's `DEPLOY` entry can never apply, because the test looks at `NAMESPACES` before `OUTSIDE_THE_LIST`. A reader of either the docs or the test gets the wrong idea. `CONFIG` is described correctly.
- **Suggestion:** Decide which one is intended. If this repository's `DEPLOY.SERVICE_*` codes should be checked, keep `DEPLOY` on the list. Then remove its `OUTSIDE_THE_LIST` entry, and say in both docs and in deferred.md that only Composer's own `DEPLOY` codes go unchecked. If they should not be checked, remove `DEPLOY` from `NAMESPACES`. That also takes these codes out of `pnpm check:error-reference`, so say so. Either way, make the test refuse an entry in `OUTSIDE_THE_LIST` whose namespace is also on `NAMESPACES`, so the two lists cannot contradict each other again.

## Summary

The check works as designed. It finds the same 214 codes in the built JavaScript that the source scan finds. It fails on the nine #482 removals when the record is empty and passes with the seed. Its tests fail when the logic is broken. One finding matters: the docs say Composer checks its own codes, but Composer has no such check, so 17 `DEPLOY.*` codes that ship in `prisma` have no protection.

## What looks solid

- `codesInBuiltText` uses a backreference, so the opening and closing quote must match. That stops false hits such as `"AUTH.X'`. On this build it finds exactly the 214 codes that `scripts/list-error-codes.mjs` finds in source (`pnpm check:error-reference` counts the same set). Nothing is missing and nothing extra is found. ORM codes in this repository's namespaces (41 `CLI.*` in `@prisma/orm-toolchain`, for example) do not leak in, because only `prisma/dist` and `cli-engine/dist` are scanned and `node_modules` is skipped.
- If a side has no codes at all, the check reports that it could not run (exit 2) instead of passing. A broken scan cannot pass silently.
- The exit code is `Math.max(compat, codes)`. Both checks always run, and both reports are printed even when the first one fails.
- A saved baseline from before this change skips the code comparison and says so. It does not pass silently.
- Record validation refuses unknown fields, codes that are not dotted, a `replacedBy` that is not a list of codes, an empty `reason` and a missing `lastRelease`. A badly written `lastRelease` such as `latest` or `8.0.0-rc.4` still fails loudly: it is either reported as later than the last release or leaves the code unrecorded.
- Moving `compareVersions` into `versions.ts` avoids an import cycle between core and the error-code module.

## Findings

### F01: The docs say Composer checks its own codes, but it does not, so 17 `DEPLOY.*` codes that ship in `prisma` are unchecked

- **Location:** `docs/architecture/adrs/0008-what-scripts-may-depend-on.md` (new amendment paragraph, "The ORM's and Composer's codes are checked in their own repositories."); `docs/oss/release-automation.md` line 110.
- **Issue:** `prisma` depends on `@prisma/composer`, `@prisma/composer-cli` and `@prisma/composer-prisma-cloud`. Their published JavaScript holds 17 `DEPLOY.*` codes that this build does not hold (for example `DEPLOY.PREFLIGHT_FAILED` and `DEPLOY.TARGET_NOT_FOUND`). `DEPLOY` is on this repository's closed namespace list. A freshly fetched `prisma/composer` `origin/main` has no `removed-error-codes` file and no code-removal check. Nothing therefore stops a Composer release from removing a code that `prisma` users can match on, and both docs tell readers that something does. The ORM is fine: its check covers `CLI`. A second, smaller effect: a code that moves from this repository into Composer is reported here as removed, even though users still get it, and its record cannot name it in `replacedBy` because the code is not in this build.
- **Suggestion:** Make the docs accurate. Say that the ORM checks its codes with `packages/9-public/removed-error-codes.json` and that Composer has no such check yet. Record the gap as a follow-up in `.drive/projects/project-toolchain/deferred.md` (or in the plan row's "required before 8.0" note). There are two ways to close it: give Composer its own check, or have this check also scan the Composer packages that `prisma` installs, limited to the `DEPLOY` namespace. Building it is outside this branch's brief, which left Composer out on purpose. The wrong statement in the docs is in scope.

### F02: `#PRNUM` placeholder in the plan

- **Location:** `.drive/projects/project-toolchain/plan.md`, row 2.
- **Issue:** The row says "merged in prisma/prisma-cli#PRNUM". If it merges unchanged, main's plan names no pull request.
- **Suggestion:** Replace it with the real number when the pull request is opened.

### F03: The exit-code line in `compat-check.ts` is out of date

- **Location:** `packages/cli/scripts/compat-check.ts`, line 19.
- **Issue:** It still says "1 an unrecorded break". `compat-check-core.ts` was updated to "1 an unrecorded break or removed error code". The file's other doc lines were updated, so this line now contradicts them.
- **Suggestion:** Use the same wording as in core.

## Deferred (out of scope)

- **A code whose meaning changes is not caught.** The error reference notes that a database response with no project id used to be `POSTGRES.API_ERROR` and is now `POSTGRES.RESPONSE_INVALID`. `POSTGRES.API_ERROR` still exists, so the check passes, but a script that matched it for that case now behaves differently. A check of whether a code is present cannot see this. It would need a check per situation, which is a different design.
- **Two lists of removed codes.** The error reference's "Codes removed before 8.0" table and `removed-error-codes.json` hold the same information. They match exactly today (I checked all nine rows, `replacedBy` included), but nothing keeps them in step. The brief left this choice to the implementer. Generating the table from the record, or pointing the table to the record, would be a docs change for later.

## Already addressed

| Finding | Fixed in | How |
| --- | --- | --- |
| F01 | dfc36716 | The docs say Composer's codes are unchecked while its commands are Preview, and a deferred item was added. F04 is new and was found in the wording of this fix. |
| F03 | dfc36716 | The exit-code line now matches core. |
| F02 | c9a94230 | The plan names prisma/prisma-cli#484. |
| F04 | eb2c3d50 | `DEPLOY` stays on the list and the docs are corrected. Exceptions are listed by code, and a test refuses an exception whose namespace is on the list. |

## Acceptance-criteria verification

| AC | Verdict | Detail |
| --- | --- | --- |
| AC1: Codes come from this repository's namespaces, read from the published JavaScript of `prisma` and `@prisma/cli-engine`: the installed last release on one side, `packages/prisma/dist` and `packages/cli-engine/dist` on the other | **PASS** | `installedSource().errorCodes` scans `<pkg>/dist` and the `dist` of the `@prisma/cli-engine` it resolves, recursively, skipping `node_modules`. My own scan of this build found the same 214 codes as the source scan, with none extra and none missing. The last release gave 180 codes, matching the check's output. The unit test covers matching quotes, other namespaces, mismatched quotes and codes inside text. Breaking the backreference made that test fail. |
| AC2: The ORM's and Composer's codes are left out, and the docs say so | **PASS** | Round 3: fixed. The docs say accurately what is left out and why. |
| AC3: A record `packages/cli/removed-error-codes.json` with `{ code, lastRelease, replacedBy[], reason }` that applies only while `lastRelease` is the last release | **PASS** | `compareErrorCodes` treats an older record as removable and a later one as a problem. Tests: "earlier release is removable", "earlier release does not cover a code removed since", "later release is a problem". |
| AC4: Each code named in `replacedBy` must appear in the build | **PASS** | `recordedProblem` checks it. The test "replacement is not in the build is a problem" also asserts that the code stays unrecorded. |
| AC5: A record is a problem if its code still appears or never appeared; an older record is removable | **PASS** | Each case has a test that asserts the problem text and exit 1, or that the record is removable with exit 0. Duplicate records are also caught. |
| AC6: Record validation | **PASS** | Seven `parseRemovedCodes` refusal cases. The core test "an invalid record exits 2" checks the exit code and the message. The real record is validated by its own test. |
| AC7: Runs inside `pnpm check:compat`, joins its report, fails the same way, and prints records with an empty reason | **PASS** | The core test "a code that is gone and unrecorded exits 1 and shows the record" passes. With the exit code planted as `compatExitCode(report)` only, it and "a saved baseline's codes are compared" fail. In the real run with an empty record, the check printed the nine records with `"reason": ""`. |
| AC8: Combined exit code with the command-list check | **PASS** | `Math.max` of two 0-or-1 values. Tested: codes alone fail (1), a break and a code together fail (1), and both reports are printed. An exception in either part exits 2. |
| AC9: The seed holds every code in rc.45 that is not in this build, with replacements and a reason | **PASS** | My own scan of the installed rc.45 against this build finds exactly the nine codes in the seed. Each `replacedBy` matches the error reference row exactly. Each reason cites #482. |
| AC10: With an empty record `pnpm check:compat` fails on the #482 codes; with the seed it passes | **PASS** | Ran both through the lock. Seed: exit 0, "180 in the last release 8.0.0-rc.45, 214 in this build; 0 removed and not recorded, 9 recorded". Empty record (`[]`, then reverted): exit 1, nine "✘ removed" lines and the suggested records. Logs: `compat-seed.log`, `compat-empty.log` in this folder. |
| AC11: Docs (release-automation, ADR 0008, error reference) and the plan and deferred items moved | **WEAK** | Release-automation and ADR are updated, the deferred item is removed and the plan row is updated. The error reference table is kept, which the brief allowed. Round 3: F01 and F04 are fixed. Only F02 (`#PRNUM`) is open. |
| AC12: Unit tests in the style of `compat-check.test.ts` | **PASS** | 58 tests across the two touched files pass. I planted three defects (coverage ignored, code exit code dropped, quote backreference removed) and five tests failed, then reverted. |

### Round 4 (bedaa9c6, b8a7455f)

**The move to `scripts/error-code-patterns.mjs`.** `NAMESPACES`, `CODE` and `codesInBuiltText` moved to a module with no `#!` line. `list-error-codes.mjs` now imports `CODE` from it, and the source scan still finds 214 codes.

**`lastRelease` must be a version.** `isVersion` refuses blank values, names such as `rc.45` and a `v` prefix. A new core test shows that such a record makes the check exit 2 instead of passing over a removal.

**Tests.** `error-code-check.test.ts` and `compat-check.test.ts` pass, 65 tests. I changed `isVersion` to accept any non-empty string. Three refusal tests then failed. I reverted the change.

### F05: `scripts/error-code-patterns.mjs` defines `CODE_RE` and never uses it

- **Location:** `scripts/error-code-patterns.mjs`, the `CODE_RE` line.
- **Issue:** The source scan's regex was copied into the new module, but only `list-error-codes.mjs` uses it, and that file still defines its own `CODE_RE`. `pnpm exec biome check scripts/error-code-patterns.mjs` reports 1 warning, from this line. The two definitions can drift apart.
- **Suggestion:** Delete the line from `error-code-patterns.mjs`.

F02 is fixed: the plan now names #484 (c9a94230). F05 is the only open finding.

## Round 3 (eb2c3d50)

F04 is fixed. `DEPLOY` stays on the closed list, so the `deploy` wrapper's own `DEPLOY.SERVICE_*` codes are checked. Exceptions are now listed by code: `CONFIG.SECTION_TWICE`, `CONFIG.SECTION_MISSING` and the `NAMESPACE.SUBCODE` placeholder. The release-automation doc, ADR 0008 and deferred.md now all say the same thing: Composer's own codes, and the `CONFIG` codes this repository raises for Composer's commands, are not checked. `error-code-check.test.ts` passes, 24 tests. To test the new rule, I added an exception for `DEPLOY.SERVICE_NO_START`, whose namespace is on the list. The test "leaves out no code whose namespace is on the list" then failed. I reverted the change. Nothing is open except F02 (`#PRNUM`).

## Round 2 (dfc36716)

I read the fixes fresh and ran the two touched test files: 60 tests pass. To test the new engine resolution, I changed `errorCodesOfPackage` to resolve the engine from the script's own location instead of the package's. The fixture test "reads the engine the package resolves, not the workspace's" then failed: it found the workspace engine's codes. I reverted the change. F01 and F03 are fixed. F02 (`#PRNUM`) is still open until the pull request is opened. There is one new finding, F04.

### F04: The docs and the new test say `DEPLOY` is left out of the closed list, but it is on it, so this repository's `DEPLOY` codes are checked

- **Location:** `scripts/list-error-codes.mjs` (`NAMESPACES` includes `"DEPLOY"`); `packages/cli/tests/error-code-check.test.ts` (the `DEPLOY` entry of `OUTSIDE_THE_LIST`); `docs/oss/release-automation.md` ("That includes the `CONFIG` and `DEPLOY` codes this repository raises ... such as `DEPLOY.SERVICE_BUILD_FAILED`"); ADR 0008 amendment; `.drive/projects/project-toolchain/deferred.md` ("this repository's own `CONFIG` and `DEPLOY` codes need to join the closed list").
- **Issue:** `DEPLOY` is on `NAMESPACES`, and the build's scan finds `DEPLOY.SERVICE_BUILD_FAILED`, `DEPLOY.SERVICE_FILES_OUTSIDE_FOLDER`, `DEPLOY.SERVICE_INSTALL_FAILED` and `DEPLOY.SERVICE_NO_START`. The check therefore compares them, and removing one would fail CI, while the docs say they are not checked. The test's `DEPLOY` entry can never apply, because the test looks at `NAMESPACES` before `OUTSIDE_THE_LIST`. A reader of either the docs or the test gets the wrong idea. `CONFIG` is described correctly.
- **Suggestion:** Decide which one is intended. If this repository's `DEPLOY.SERVICE_*` codes should be checked, keep `DEPLOY` on the list. Then remove its `OUTSIDE_THE_LIST` entry, and say in both docs and in deferred.md that only Composer's own `DEPLOY` codes go unchecked. If they should not be checked, remove `DEPLOY` from `NAMESPACES`. That also takes these codes out of `pnpm check:error-reference`, so say so. Either way, make the test refuse an entry in `OUTSIDE_THE_LIST` whose namespace is also on `NAMESPACES`, so the two lists cannot contradict each other again.

## Summary

| Result | Count | ACs |
| --- | --- | --- |
| PASS | 11 | AC1, AC2, AC3, AC4, AC5, AC6, AC7, AC8, AC9, AC10, AC12 |
| FAIL | 0 | |
| NOT VERIFIED | 0 | |
| WEAK | 1 | AC11 (only F02, the `#PRNUM` placeholder) |
