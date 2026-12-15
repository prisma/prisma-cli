# System design review: slice 2, compatibility check

Pass: system design (architect lens), `/drive-code-review` § 3. The code review (§ 4) and walkthrough (§ 5) are separate.

## Scope

- Branch `pippi-32/compat-check`, range `origin/main...HEAD` (fetched 2026-12-15), two commits: `adb8d8f7` (the check) and `4301e288` (plan and record notes). No pull request yet.
- Canonical spec: `.drive/projects/project-toolchain/slices/2-compat-check/spec.md`.
- Design record: `docs/architecture/adrs/0008-what-scripts-may-depend-on.md`, sections "The command list and maturity" and "The check" (both changed on this branch).
- Model the spec names: prisma/orm's API check. Read from prisma/orm `origin/main` (`af6a0ff51b`): `docs/architecture docs/adrs/ADR 336 - CI finds breaking and accidental API changes against the last release.md`, and the record rules in `packages/9-public/AGENTS.md`.
- Also read: `docs/architecture/package-structure.md`, `docs/oss/release-automation.md`, `docs/product/output-conventions.md` (open sets), `packages/cli-engine/src/schemas.ts` (how the engine marks open sets), `packages/cli-conformance/src/findings.ts` and `subjects.ts`. The repository has no `.drive/CODE-REVIEW.md`.

## Round 2 (`4301e288..e1a1f6d3`)

Read fresh: `4acaaf6f`, `041bb5bf`, `e1a1f6d3`. Round 1's findings follow this section unchanged, as the record of what was raised.

**Resolved**

- 1: the record's field is `lastRelease`; the spec's Design item 6 and "Done when" describe the expiring record.
- 2: an unreadable result schema in the current build, or an unreadable engine schema on either side, stops the check with exit code 2 (`readEngineSchemas`, `readOutputSchemas` in `packages/cli/scripts/compat-check-core.ts`). Only an unreadable result schema from the last release stays a recordable `schema-needs-manual-check`, which round 1 accepted.
- 3: ADR 0008's Status paragraph lists the amendment; the maturity sentence no longer implies the promise applies, and says the check uses only the declared level, not the package's.
- 4: the ADR no longer promises reuse to the ORM and Composer; `renderCompat` no longer names the record file (record advice is rendered in the script); `highestRelease` is gone from the shared module; the module header says why it does not use `Finding`; the package description and `package-structure.md` are updated.
- 5: entries match on subject, kind, place, and old and new values; `release-automation.md` says an entry covers exactly one break.
- 6: the last release is the newest published `prisma` that is not a dev or integration build and is at or below the version being built (`lastReleaseOf`), which is the ORM's rule in substance.
- 7: `release-automation.md` says who records a product's breaks, and how to repair `main` when a release lands between a pull request's check and its merge.
- 8: every `enum` and `const` is closed; an open set is a string with no `enum`, as the engine's are. The phrase match is gone.
- 9: `command` is `subject` in the finding and the record.
- 10: the gathered list is validated against `command-list.schema.json` with ajv, and `packages/cli/tests/compat-check.test.ts` compares the real current list with itself and asserts more than 50 commands and no findings.

New code since round 1 (`positional-no-longer-variadic`, `schema-variant-split-out`, the `pattern` comparison, `levelOf` treating an unknown level as GA, a new flag under a below-GA command counting as below GA) fits the existing typology and raises no system-design concern.

**Remaining**

- **R2-1. The spec still contradicts the build in two places.** Design item 4 still says a closed set is "an `enum` without the open-set marker the engine's schemas use"; the check now treats every `enum` as closed and has no marker. Design item 7 still says the comparison lives in `@repo/cli-conformance` "so the ORM and Composer can run it over their own commands later", the promise the ADR dropped. Fix: item 4, "adds a value to an `enum` or `const` (every one is a closed set; an open set is a string with no `enum`)"; item 7, drop the reuse clause or say the package is unpublished. The decision on how a command marks a set of its own open (ADR 0008 rule 6: "A command may mark a set of its own open") now has an answer in code only; one sentence in ADR 0008's rule 6 or in output conventions ("an open set is a string with no `enum`; its known values are listed in its description") would put it where slices 3 to 5 will look.

## What the branch adds

A new concept: **the record of breaks made on purpose** (`packages/cli/cli-breaks.json`), and a CI job that compares what `prisma` promises scripts (command list, engine schemas, each command's result schema) with the last published `prisma`. A difference is sorted into one of five statuses: breaking, needs a person to check, recorded, below GA, compatible. The first two fail the job.

Where the parts live:

- The comparison, as pure functions over two already-gathered sides: `packages/cli-conformance/src/checks/cli-compat.ts` and `schema-compat.ts`, exported as `@repo/cli-conformance/cli-compat`.
- Gathering the two sides (npm lookup, install, running `--help --json`, reading schema files) and reading the record: `packages/cli/scripts/compat-check.ts`.
- The job: `CLI Compatibility` in `.github/workflows/pr-quality.yml`.

The split between a pure comparison and a script that does the I/O is the right shape. The comparison restates the command list types instead of importing the engine, which keeps the package's stated rule that it depends on no package it checks (`subjects.ts`).

## The implementer's departures from the spec

### 1. The record carries `since` instead of being emptied by the release pull request

**Verdict: agree. The spec was wrong, and the departure matches the ORM more closely than the spec did.**

The spec said the release pull request empties the record. That cannot work: the release pull request still compares with the previous release, so emptying the record there makes the release pull request fail on the very breaks it is releasing. With `since`, the entries apply while `since` names the last release, and stop applying once a later release is out. ADR 336 does the same thing per entry (`"lastRelease":"8.1.0"` in each record; "When a new release becomes the last release, the records made against the earlier one stop applying, and the job lists them as removable").

Three things to fix around it:

- **The spec on this branch still says the release pull request empties the record** (Design item 6, and "Done when"). The spec is new in this diff, so it should describe what was built, with a line saying why the plan changed.
- **Name the field as the ORM does.** The ORM calls the same value `lastRelease`. `since` read cold is ambiguous (inclusive or exclusive? since which event?). `lastRelease` says what it is: the release these breaks are measured against. It is also the word the report already uses (`report.lastRelease`), so the record and the report would share one name for one thing.
- **One `since` for the whole file, where the ORM has one per entry.** That is a reasonable simplification here, because every entry is against the same release. Keep it, but say so in `release-automation.md` so nobody copies the ORM's per-entry form in later.

### 2. A schema change the check cannot compare fails until recorded

**Verdict: agree with failing. But the same kind now names two different situations, and one of them should not be recordable.**

Failing is consistent with the ADR ("fails on any change this record calls breaking"; a change the check cannot judge may be one) and with ADR 336's reasoning: a wrong report costs the author one recorded line, a missed break reaches users. The spec's wording ("reported as a change to check by hand, not silently passed") allowed either; failing is the safer reading.

The problem is typology. `schema-needs-manual-check` is used for:

- (a) a real schema difference in a keyword the comparison does not handle, such as a changed `pattern`. A person can judge it, and recording that judgement is right.
- (b) a result schema file that **could not be read**, from the last release or from the current build (`compareOutputSchemas`, and `readSchema` in the script, which turns any read or parse error into `undefined`).

(b) is not a schema change; it is the check failing to gather its input. When the current build's file is missing, a command now declares a result schema it does not ship. That is a defect of the build, and the honest finding is closer to `output-schema-removed`. Making it recordable under the same kind as (a) means an entry written for a missing file reads like a judged schema change, and keeps passing until the next release. Recommend: give (b) its own kind. For the current build, either fail with exit code 2 ("the check could not run"), which the script already has, or report it as a breaking removal. For the last release, a separate recordable kind is fine, since a release that shipped without its file cannot be fixed.

Smaller point in the same area: `needs-manual-check` is both a `ChangeKind` (`schema-needs-manual-check`) and a `CompatStatus`, and the status is derived only from that kind. One name would do; the status could stay and the kind could be the only source, or the reverse. Not worth churn on its own, but worth folding in if (b) gets its own kind.

### 3. The changed ADR sentence on the default GA level

**Verdict: the substance is right, but this reverses a recorded decision, and the branch does not say so where a reader would look.**

Before: "Until then the compatibility check does not treat that default as a promise." After: "Until then the compatibility check treats that default like a declared GA: a break fails the check unless it is recorded." The plan's old row said the same as the old sentence ("the check must not hold commands to the 8.x promise by their maturity alone").

Why the new version is right: the spec's own Outcome says the record is the normal path before 8.0, and the ORM's check works the same way for the same reason (ADR 336: "a break in one should still be a decision someone made, so the checks apply to every release, release candidates included"). Under the old sentence the check would pass every break for every command until slice 8, so it would prove nothing on real changes during the period when most of the breaks happen (slices 3 to 5).

What needs fixing:

- **Say that a decision changed.** ADR 0008's Status paragraph lists each amendment and what it decided. This one reverses a sentence, so add it there. The plan row was rewritten in place; that is fine for a plan, but the pull request description should state the reversal and why, so the change is reviewed as a decision and not as an edit.
- **The new sentence still reads as "held to the promise".** "Treats that default like a declared GA" suggests the 8.x promise applies before 8.0. It does not; the check only asks that each break be written down. Suggest: "Until then the check compares every such command as if it were GA. No release before 8.0 makes the promise, so a break is recorded rather than refused, and each one is still a visible decision."
- **It conflicts with another sentence in the same section.** The ADR says "A command's or flag's level can be no higher than its package's level". Every package is `8.0.0-rc.N` today, so by that rule every command is at most RC, which is below GA, and the check would let everything change. The check reads the declared level only and ignores the package cap. That is the right behaviour (it matches "fails during the release candidates too"), but the ADR should say that the check uses the declared level, not one capped by a pre-release package version. Otherwise a reader can argue from the ADR that the check is wrong.

## Is `@repo/cli-conformance` the right place for the ORM and Composer to reuse?

**Verdict: it is the right place inside this repository. It is not a place the ORM or Composer can reuse from, and the ADR and spec say it is.**

`@repo/cli-conformance` is `private: true` and never published (`docs/oss/versioning.md`: "Private packages are never published"). prisma/orm and prisma/composer are other repositories; neither references it today (checked both `origin/main`). So "the comparison lives in `@repo/cli-conformance` ... so the ORM and Composer can run it over their own commands later" (spec item 7) and the ADR's "The ORM and Composer may run it over their own commands too ... The comparison is in `@repo/cli-conformance`" describe something placement alone does not give them.

Options, for when the reuse is actually wanted:

- Publish the comparison. The only package all three repositories already depend on, and which already owns the command list's shape (`command-list.schema.json`), is `@prisma/cli-engine`. A `@prisma/cli-engine/compat` entrypoint would put the comparison next to the shape it compares, and would remove the restated `CommandList` types (see "Test strategy" below). The cost: the engine carries a check, and changes to it need an engine release with the usual release chain.
- Publish `cli-conformance` itself as a real package. More packages to release, for one consumer each.
- Leave it here, and let the assembled check in this repository be the only one. That is today's reality.

None of these is needed for this slice. What is needed is that the ADR and spec do not promise the first two. Recommend the ADR say: "The comparison is in `@repo/cli-conformance`, which is not published; running it in the ORM or Composer needs it published first."

Within the package, three things would make it reusable when that day comes:

- **Product-specific text in the shared module.** `renderCompat` hard-codes `cli-breaks.json` in three messages. Another product would have its own record file. Pass the record's display name in, or render those lines in the script.
- **Release-selection policy in the shared module.** `highestRelease` (highest of `latest` and `next` on npm) is this repository's channel policy, not part of comparing two command lists. It belongs in `packages/cli/scripts/compat-check.ts`, with the rest of the gathering.
- **A second findings model in the same package.** The package already has `Finding`, `Report`, `Suppression`, `exitCodeFor` and `renderHuman` (`findings.ts`), and `Suppression` is described as "a recorded reason a finding does not fail the run. Suppressed findings still print", which is the same idea as a recorded break. The new check introduces `CompatFinding`, `CompatReport`, `RecordedBreak`, `compatExitCode` and `renderCompat` beside it, and `CheckName` does not list the new check. There is a real difference (five statuses including purely informational ones, `old`/`new` values, expiry by release), so a separate model can be justified, but the branch should say so: a sentence in the module's header on why it does not use `Finding`, and an updated package description and `package-structure.md` row. Both still describe the package as checks run by the publish workflow on built output and tarballs; it now also holds a pull-request check against the last release.

## Further findings

### The record's match key lets one entry cover a later, different break

An entry matches a finding by `command`, `kind` and `at` only. Once `deploy flag-default-changed --stage` is recorded, any further change of that flag's default before the next release also passes, under the first entry's reason. ADR 336 guards against exactly this: its record carries a fingerprint, so "a record cannot hide a later, different break", and a record whose break has gone fails the job. Here an unmatched entry is only reported as removable.

For the CLI the fix is cheaper than a fingerprint: the finding already carries `old` and `new`. Including `new` in the record (copied from the check's output, like the other fields) and matching on it would make an entry cover exactly the break it was written for. Whether an unmatched entry should fail, as in the ORM, is a separate choice; with `since` expiring entries, reporting it as removable is defensible, but the ADR should state the difference from the ORM and the reason.

### "The last release" is defined differently from the ORM's check

Here: the highest `prisma` on npm under `latest` or `next`. ADR 336: "the newest release tag at or below the version in the root `package.json` of the branch the pull request merges into ... the registry's `latest` tag is not consulted". Two checks the spec says follow one model now disagree on their basic term. The practical difference shows on a maintenance branch: once 8.1 release candidates publish under `next`, a fix pull request to an 8.0.x branch is compared with 8.1, not with 8.0.x. That may not matter before 8.0, and npm is the simpler source while this repository has no release tags to read. But the ADR should either adopt the ORM's definition or say why this one differs and that it assumes one release line. Routing the operational consequences (dev builds, maintenance branches) to the code review.

### A break made in the ORM or Composer is recorded here, by whoever bumps the pin

The check runs over the assembled `prisma`, so a break in an ORM command shows up first in the pull request that moves this repository's pin on `@prisma/orm-toolchain`: the hand-made release pull request, or the workflow's `product-versions/...` pull request. That pull request will fail `CLI Compatibility` until someone writes an entry for a break they did not make, in a repository other than the one where it was made. Slice 4 alone changes 23 ORM commands.

This is a real consequence of where the check runs, and the design accepts it implicitly. It should say so: `release-automation.md`'s new section and its release steps should state that the release pull request records the products' breaks, with the reasons taken from the product's own release notes. This is also the strongest argument for the ORM and Composer eventually running the comparison themselves (previous section): then a break is recorded where it is made, by the person who made it.

### The open-set marker is read from prose

`schema-compat.ts` treats an `enum` as open when its `description` matches `/an open set/i`. A description is an annotation, which the same module otherwise ignores as text for people. So rewording a description can change what the check considers breaking, and adding the phrase to a closed set (which loosens the promise to readers) is not reported.

The engine's own open sets do not use `enum` at all: they are `type: "string"` with the known values listed in the description (`packages/cli-engine/src/schemas.ts`). If that is the convention, an `enum` is always closed and the check needs no marker. ADR 0008 says only "closed unless its schema marks it open" and "a command may mark a set of its own open", without saying how. Slices 3 to 5 will write the commands' own schemas, so the way to mark a set open should be decided and written down now (in ADR 0008 or output conventions), and the check should follow that rule, not a phrase. Recommend: an open set has no `enum`, as the engine already does; or, if a list of known values must be machine-readable, a named keyword rather than wording.

## Naming and typology

- `cli-breaks.json`, `CLI Compatibility`, "breaking", "recorded", "below GA": consistent with the ORM's `api-breaks.json` and "break", and with ADR 0008's words. Good.
- `since` → `lastRelease`, see departure 1.
- `schema-needs-manual-check` covers two situations, see departure 2.
- `SHARED_FLAGS = "(shared flags)"` is a display string used as an identifier in the record (`command: "(shared flags)"`), and the record's `command` field also holds engine schema file names. So `command` is a homonym for three kinds of subject. Read cold, an author would not guess that a schema file goes in a field called `command`. ADR 336's record uses `path` and `export`. Suggest `subject` (the word `findings.ts` already uses for "what the finding is about") in both the finding and the record.
- `CompatSide`: "side" is understandable in context (old side, new side) but reads cold as nothing. `Snapshot` or `Surface` (what a release promises) would say what it holds. Minor.
- `compareCli`: the comparison takes a command list and schemas, not "a CLI"; `comparePromises` or keeping the module name `cli-compat` with `compare` is fine. Minor, mention only.

## Test strategy at the architectural level

The unit tests cover each rule over hand-built lists, which is the right level for the rules themselves. The architectural property they cannot prove is that **the comparison's restated `CommandList` types match what the engine actually prints**. The script casts the parsed result to `CommandList` without checking it. If the engine renames a field (`takesSharedFlags`, `promisedEvents`), every comparison of it silently sees `undefined` on both sides and reports nothing.

Two cheap checks would close this, and neither needs the network:

- Validate the gathered command list against the engine's own `command-list.schema.json` in the script, and fail with "the check could not run" when it does not validate.
- One test in `packages/cli` that compares the current build with itself and asserts no findings and a non-zero number of commands compared. It proves the gathering path end to end.

## Out of scope for this pass (routed)

- Whether the script's npm install, timeouts, and scratch folder behave correctly in CI; the `helpJson` fallback that accepts stdout from a failed run; maintenance-branch and dev-build behaviour of `highestRelease`: code review (§ 4).
- Whether `release-automation.md`'s new section is clear to a contributor recording their first break: a documentation reader review.

## Summary

Round 2: findings 1 to 10 are resolved. R2-1 (spec items 4 and 7 out of date; open-set convention not yet written in the ADR or output conventions) remains.

Round 1:

| # | Finding | Kind |
| --- | --- | --- |
| 1 | Spec still says the release pull request empties the record; rename `since` to the ORM's `lastRelease` | Spec drift, naming |
| 2 | `schema-needs-manual-check` covers both an uncomparable change and an unreadable file; the second should not be recordable | Typology |
| 3 | Default-GA sentence reverses a recorded decision without an amendment note; wording implies the promise applies; conflicts with "no higher than its package's level" | ADR |
| 4 | `@repo/cli-conformance` is private, so the ADR and spec promise reuse the ORM and Composer cannot have; product text and release policy sit in the shared module; second findings model undeclared | Placement |
| 5 | Record entries match on command, kind and place only, so one entry covers a later, different break | Record design |
| 6 | "The last release" is defined differently from the ORM's check | Conceptual integrity |
| 7 | ORM and Composer breaks are recorded here by whoever moves the pin; the docs do not say so | Ownership |
| 8 | Open sets are detected from description wording; the convention is undecided before slices 3 to 5 need it | Contract |
| 9 | `command` field holds commands, `(shared flags)` and schema file names | Naming |
| 10 | Nothing proves the restated `CommandList` matches the engine's output | Test strategy |
