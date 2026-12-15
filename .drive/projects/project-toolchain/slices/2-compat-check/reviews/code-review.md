# Code review: slice 2, compatibility check

Branch `pippi-32/compat-check`, range `origin/main...HEAD`. There is no pull request yet. Spec: `.drive/projects/project-toolchain/slices/2-compat-check/spec.md`, with ADR 0008's "What is compatible" and "The check". Lens: principal engineer (failure modes, false passes and false failures, operability).

- Round 1 reviewed `adb8d8f7` and `4301e288`.
- Round 2 reviewed the fixes in `4acaaf6f`, `041bb5bf` (spec) and `e1a1f6d3`, read as `git diff 4301e288..HEAD`.

## Summary

Round 2 fixes all thirteen round-1 findings. I confirmed each against the code, and re-ran my round-1 probe cases. One new false pass remains, and it sits in the engine's own stream-event schema. When a new event kind is split out of the "any other kind" event, the new variant is never compared with the variant that used to accept it. So it can drop `commandId` or `timestamp`, or change their types, and still pass as compatible. There are also two small items: a stale sentence in the spec, and one exit code.

## What looks solid

- **Clear split between deciding and doing.** The script is now `compat-check-core.ts`, which makes the decisions with its npm, file and process work passed in, and `compat-check.ts`, which supplies that work. 24 tests drive every branch of the core: the exit codes, "nothing to compare", what stops the check, the baseline, picking the last release, reading the command list, and the retries.
- **"Nothing to compare" is decided from a fact.** The check reads the installed release's `@prisma/cli-engine` version and compares it with 0.11.0. A release that prints no list for any other reason (a timeout, a non-zero exit, a crash) now exits 2, with the release's stderr.
- **Fails closed when it cannot read its input.**
  - It validates both command lists with ajv against that side's own `command-list.schema.json`.
  - It exits 2 when an engine schema cannot be read on either side, or when the current build cannot read a result schema.
  - It treats an unknown or missing maturity level as GA.
- **The last release is chosen safely.** It is the newest published version at or below the root `package.json` version, skipping dev and integration builds. A release pull request therefore still compares with the release before it, and the record needs no emptying. I checked the rule against the live npm version list: it picks `8.0.0-rc.43` and skips the dev builds.
- **A record entry covers one break only.** Entries now match on old and new values too, so an entry for one change cannot excuse a later change to the same flag.
- **The walker no longer skips comparisons.** It compares a `$ref` pair only when both sides are `$ref`s. It compares unknown keywords with `$ref`s resolved. It compares keywords that sit beside `anyOf`.
- **What I ran:**
  - `tests/cli-compat.test.ts`: 81 tests pass.
  - `packages/cli/tests/compat-check.test.ts`: 24 tests pass.
  - The script against npm: it printed "prisma@8.0.0-rc.43 uses @prisma/cli-engine 0.10.4 … nothing to compare" and exited 0.

## Findings

### F14: an event kind split out of the open event is not compared with the open event

- **Location:** `packages/cli-conformance/src/checks/schema-compat.ts` lines 370–407.
- **Issue:** `compareUnions` reports a new variant as `schema-variant-split-out` (compatible) when an old variant already accepted its discriminating constants. In the engine's `stream-event.schema.json`, the old variant that accepts them is the "any other kind" event. That variant requires `commandId`, `kind` and `timestamp`. A reader written against the last release handles an unknown kind through that shape. But only the constants are checked. The rest of the new variant is never compared with the old variant that accepted it.
- **Evidence:** I tested this with a throwaway file, `wip/code-review-probe/probe2.test.ts`, which is not committed. A new `kind: "foo"` variant that drops `commandId`, makes `timestamp` optional and changes its type to `number` produced only `schema-variant-split-out`, with no break. Any of those changes breaks a reader that relied on the open event's shape.
- **Suggestion:** compare the new variant with the old variant that accepted it, apart from the discriminating properties. That means: every property the old variant required is still required; each shared property passes `compareNode`; and the discriminating property is checked only by `accepts`, as it is today. One way to do this is to call `compareNode` on both variants with the discriminating properties removed. Add a test where the split-out variant drops a field the open event required, and one where it changes that field's type.

### F15: spec item 4 still describes the open-set marker

- **Location:** `.drive/projects/project-toolchain/slices/2-compat-check/spec.md` line 16.
- **Issue:** the spec still says a closed set is "an `enum` without the open-set marker the engine's schemas use". The code now treats every `enum` and `const` as closed, and an open set as a string with no `enum`. The tests say the same ("an enum is closed even when its description calls it open"). The spec's list of what the comparison handles also leaves out two things the code now does: comparing `pattern`, and treating narrower exclusion patterns and split-out event kinds as compatible.
- **Suggestion:** rewrite design item 4 to match: every `enum`/`const` is closed; a pattern that only excludes more known values is compatible; a new event kind the open event already allowed is compatible.

### F16: an unknown command-line option exits 1

- **Location:** `packages/cli/scripts/compat-check.ts` lines 53–62.
- **Issue:** `parseArgs` runs at module level, outside `runCompatCheck`. An unknown or misspelled option (for example `--basline`) therefore throws, and the script exits 1, the code for an unrecorded break. I confirmed this with `--bogus`. CI passes no options, so only local use is affected, but the header promises that 1 means a break.
- **Suggestion:** parse the options inside a `try` that prints the message and exits 2, or pass `strict: false` and reject unknown options as `CheckCannotRun`.

## Deferred (out of scope)

- **Adding `CLI Compatibility` to the `main` ruleset's required checks.** This is a repository setting, changed after merge. `plan.md` tracks it.
- **Reusing the `Test` job's build instead of building `prisma` again.** This is a CI cost question across jobs, not something this slice delivers.

## Already addressed

| Finding | What was wrong | Fixed in | How I checked |
| --- | --- | --- | --- |
| F01 | A release that printed no list for any reason counted as "nothing to compare" | `4acaaf6f` | The decision now uses the engine version (`compat-check-core.ts` lines 124–134). Any other missing list exits 2. Tests "a release with an engine older than 0.11.0 passes" and "an unexpected error exits 2, not 1". My script run printed engine 0.10.4. |
| F02 | The walker skipped comparisons: a `$ref` against an inline schema, `$ref`s inside unhandled keywords, keywords beside `anyOf` | `4acaaf6f` | My round-1 probes now report `$.b.x` removed, a manual check for `allOf`, and `$.gone` removed. Three new tests cover the cases. |
| F03 | A closed set marked open in the same change passed | `4acaaf6f` | Every `enum`/`const` is closed. My probe now reports `schema-value-added`. Test "an enum is closed even when its description calls it open". |
| F04 | A new event kind failed the check | `4acaaf6f` | Split-out variants and narrower exclusion patterns are compatible. Tests "a new event kind, which the open event already allowed, is compatible" and "a new variant no old variant allowed still breaks". F14 covers the gap this leaves. |
| F05 | A new flag on a command below GA was held to GA | `4acaaf6f` | `flagBelowGa: commandBelowGa`. Test "a new flag on a command below GA is below GA". |
| F06 | A positional that stopped being variadic was not reported | `4acaaf6f` | New kind `positional-no-longer-variadic`. Test "a positional that stops being variadic breaks". |
| F07 | Errors other than "cannot run" exited 1 | `4acaaf6f` | `runCompatCheck` maps every error to 2. Test "an unexpected error exits 2, not 1". F16 covers the one path outside it. |
| F08 | The spec said the release pull request empties the record | `041bb5bf` | Spec items 2 and 6 and the third "Done when" item now describe `lastRelease`. F15 covers a remaining stale sentence in item 4. |
| F09 | After a release, `main` could fail every pull request; product breaks need entries | `4acaaf6f` | `release-automation.md` explains how to recover when `main` fails after a release, and who records the ORM's and Composer's breaks. On failure the check prints the entries to add. |
| F10 | One npm failure blocked every pull request | `4acaaf6f` | `withRetries` tries three times. The message says the failure is not a break and the job can be re-run. Tests "tries three times, then gives up" and "an unreachable registry exits 2 and says so". |
| F11 | Engine schemas missing from the release were skipped silently | `4acaaf6f` | `readEngineSchemas` throws on both sides. Test "an engine schema the last release cannot read". |
| F12 | The script's logic had no tests | `4acaaf6f` | 24 tests in `packages/cli/tests/compat-check.test.ts`, including comparing the current build with itself. |
| F13 | An unknown maturity level counted as below GA | `4acaaf6f` | `levelOf` defaults to GA. Test "a missing or unknown level counts as GA". |

## Acceptance-criteria verification

| AC | Verdict | Detail |
| --- | --- | --- |
| Design 1: the command list, the four engine schemas and each `outputSchema` are compared with the last release | **PASS** | `gatherSide` reads all three, validates the list with ajv, and stops on any engine schema it cannot read. Test "the current build compared with itself lists commands, and finds no change" runs over the real build. |
| Design 2: the last release is the newest published non-dev release at or below the built version; a release with no command list passes with a message | **PASS** | `lastReleaseOf` is tested for the newest at or below the ceiling, the release before on a release pull request, skipping dev and integration builds, and a release above its candidates. The "nothing to compare" path is decided by the engine version and tested. My run against npm passed with the engine 0.10.4 message. |
| Design 3: breaking changes in the command list | **PASS** | Every listed rule has a test asserting `breaking`, with the allowed opposite asserting `compatible`. A positional that stops being variadic is now covered too. |
| Design 4: breaking changes in a schema; anything not comparable is reported, never passed silently | **WEAK** | The round-1 silent passes are fixed and tested. The split-out rule still passes a new event shape without comparing it with the open event it replaces (F14). The spec text is stale (F15). |
| Design 5: below GA may change in any way, reported without failing | **PASS** | Tests cover a command below GA, a flag below GA, the last release's level counting, a new flag on a command below GA, and unknown levels counting as GA. |
| Design 6: the record; a recorded break passes; an unmatched entry is removable; the record needs no change at release | **PASS** | Tests: a recorded break passes; an entry for another flag does not excuse a break; an entry matches only its old and new values; an unmatched entry is removable; a record written against an earlier release no longer applies. |
| Design 7: a required job in `pr-quality.yml` after building; logic in `@repo/cli-conformance` with tests; script in `packages/cli/scripts/` | **PASS** | The job is unchanged since round 1 and its actions are pinned by SHA. Making it required in the ruleset happens after merge. |
| Design 8: output gives command, change, old and new values, status, and a summary with counts | **PASS** | The `renderCompat` test asserts these lines. On failure the check also prints the record entries to add (test "an unrecorded break exits 1 and shows the entry that would record it"). |
| Done 1: unit tests cover each rule, written before the code | **WEAK** | Every rule now has tests, except the split-out case in F14. The test-first order cannot be checked from the commits. |
| Done 2: the script reports "nothing to compare" against npm today, and expected findings against a fixture baseline | **PASS** | I ran it against npm: the message, exit 0. Test "a saved baseline is compared without installing anything" and the exit-code tests cover baseline findings repeatably. |
| Done 3: CI job in `pr-quality.yml`; `release-automation.md` says how the record is kept across a release and who records the ORM's and Composer's breaks | **PASS** | The "Releasing", "Breaks in the ORM and Composer" and "When `main` fails the check after a release" sections say both. |
| Done 4: ADR 0008's "The check" says how it works | **PASS** | It describes the last release, the levels, the record with `lastRelease` and values, manual checks, and engine 0.11.0. |
| Done 5: `plan.md` shows slice 1 merged and slice 2's state | **PASS** | Unchanged since round 1. |

### Summary

| Result | Count | ACs |
| --- | --- | --- |
| PASS | 11 | Design 1, 2, 3, 5, 6, 7, 8; Done 2, 3, 4, 5 |
| FAIL | 0 | |
| NOT VERIFIED | 0 | |
| WEAK | 2 | Design 4, Done 1 |
