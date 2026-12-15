# Slice 2: Compatibility check

Part of the `prisma` tool's interface work (see `../../plan.md`). ADR 0008's section "The check": a CI job compares the command list and every schema with those of the last release, and fails on any change the ADR calls breaking. It runs in this repository over the assembled `prisma`, so it covers every product's commands.

## Outcome

A pull request that breaks what a script may rely on in `prisma` fails CI, unless the break is recorded on purpose. Before 8.0 we still break things deliberately (slices 3 to 5), so the record is the normal path then; from 8.0 a recorded break of a GA command is a decision a reviewer sees.

This follows the ORM's own API check (prisma/orm GA plan, project 4): it compares with the last published release, fails on any break not recorded in the package's `api-breaks.json`, fails during the release candidates too, and lets names below GA break.

## Design

1. **What is compared.** The current build's command list (`prisma --help --json`), the engine's four JSON Schemas, and each command's result schema named by its `outputSchema`, against the same from the last published `prisma`.
2. **The last release.** The newest published version of `prisma` that is not a dev build and is at or below the version being built, as the ORM's check chooses. The check installs it into a folder under `wip/`-style scratch space in the job and runs its `--help --json`. A release whose `--help --json` gives no command list (published before engine 0.11.0) has nothing to compare against: the check says so and passes.
3. **Breaking changes in the command list.** A command removed; its kind, `streams`, `runsUntilStopped` or `printsDocument` changed; a kind removed from `promisedEvents`; `outputSchema` removed or renamed; a flag or alias removed; a flag's type changed; a flag's default changed; a value removed from a flag's set of values; a flag made required, or a new required flag; the same for positional arguments, plus a positional moved or made variadic; a declared exit code removed; a level lowered (GA to a level below). Not breaking: anything added that is optional, a new command, a new exit code, help text.
4. **Breaking changes in a schema.** It describes output, so a change breaks a reader when it removes or renames a property, changes a property's type, makes an optional property required or a required one optional, or adds a value to a closed set (any `enum` or `const`; an open set is a string with no `enum`). Adding a property, removing a value from a set, splitting a new variant out of an open branch that already accepted it (a new event kind), or narrowing a pattern only to exclude more known values does not. The comparison handles the parts of JSON Schema the engine's generator emits (objects, `properties`, `required`, `type`, `enum`, `const`, `items`, `anyOf`/`oneOf`, `$ref`/`$defs`); anything else it cannot compare is reported as a change to check by hand, not silently passed.
5. **Below GA.** A command, or a flag, whose level in the last release was below GA may change in any way. The check reports such changes without failing.
6. **The record.** `packages/cli/cli-breaks.json` lists breaks made on purpose since the last release, and names that release in `lastRelease`. Each entry names the subject (a command, the shared flags or a schema file), the kind of break, where, the old and new values, and why. A break in the record passes; an entry matching no current break is reported as removable (not a failure). After a release the entries no longer apply and are reported as removable, so the release pull request needs no change to the record.
7. **Where it runs.** A required job in `.github/workflows/pr-quality.yml`, after building the shell. The comparison logic lives in `@repo/cli-conformance` (private, not published) with unit tests; because the check runs over the assembled `prisma`, it already covers the ORM's and Composer's commands. The script that gathers the two lists lives in `packages/cli/scripts/`.
8. **Output.** For each finding: the command, what changed, old and new values, and whether it breaks, is recorded, or is below GA. A summary line with counts.

## Done when

- Unit tests over hand-built command lists and schemas cover each rule above, written before the code.
- The script runs locally against the last published `prisma` and reports "nothing to compare" today (no release has a command list yet), and against a fixture baseline produces the expected findings.
- The CI job is in `pr-quality.yml`, and `release-automation.md` says how the record is kept across a release and who records the ORM's and Composer's breaks.
- ADR 0008's "The check" section says how it works (record file, below-GA rule, first release with a list).
- `plan.md` shows slice 1 merged and slice 2's state.

## Out of scope

Each command's own result schema (slices 3 to 5 add `outputSchema`); create-prisma's readers (slice 6).
