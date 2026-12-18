# System-design review: one error code per bad-input situation

Range: `origin/main...HEAD` on `claude/split-diagnostic-codes`. Round 1 reviewed 6050f5f0; round 2 reviewed the fixes up to 59a3e819 (code fix in 71e0ac50). See "Round 2" at the end for the status of each finding. Spec: [spec.md](spec.md) (the implementation brief; its mapping was best effort). Judged against the purpose: each code names one situation a script might handle differently, and a wrapped API error keeps one shared code only if it carries the API's `status` and `apiCode` in `meta`.

Read for this pass: `docs/product/error-conventions.md`, `docs/architecture/adrs/0003-structured-output-and-errors.md`, `docs/architecture/adrs/0008-what-scripts-may-depend-on.md`, `docs/reference/error-reference.md`, `scripts/list-error-codes.mjs`, and the raise sites in the diff plus their neighbours (`commands/service/errors.ts`, `commands/service/target.ts`, `commands/project/link.ts`, `commands/postgres/pitr-restore.ts`). The repository has no `.drive/CODE-REVIEW.md`.

## What the change does

Before: each command group reported every bad argument under one `<GROUP>.USAGE_ERROR`, so a script had to read English to tell "missing --name" from "bad --to date". ADR 0008 makes `error.code` a promise from 8.0 and the prose unpromised, so this had to be fixed before 8.0.

After: eight `*.USAGE_ERROR` codes are gone, replaced by 44 codes that each name a situation (`POSTGRES.RESTORE_TIME_REQUIRED`, `PROJECT.ENV_KEY_INVALID`, and so on). One check that covered two situations was split (`bucket key delete`'s bucket id and key id), one mapper now picks between two codes (`pitr restore --to` missing or invalid), a database response with no project id moved off `POSTGRES.API_ERROR` to `POSTGRES.RESPONSE_INVALID`, and `VARIABLE.AUTH_ERROR` gained `meta.apiCode`. The error reference lists every new code and has a table, "Codes removed before 8.0", mapping each old code to its replacements.

The new invariant: no `USAGE_ERROR` code exists in source, and a code is chosen at the raise site as a literal, so `pnpm check:error-reference` can list it. Both helpers that used to hard-code the group code (`envUsageError`, `usageError`) now take the code as their first argument, and every call site passes a literal.

## Where it fits

The change keeps the rules error conventions sets. Codes are assigned at origin, not built by concatenation, and no boundary rewrites one. The naming follows the repository's existing pattern: `<NOUN>_REQUIRED`, `<NOUN>_INVALID`, `CONFLICTING_FLAGS` for "two inputs that cannot be combined, whichever pair" (as `VARIABLE.CONFLICTING_FLAGS` already does, including KEY=VALUE against `--file`), and `ENV_` as the sub-family prefix inside `PROJECT`, which `PROJECT.ENV_API_ERROR` and `PROJECT.ENV_BRANCH_NOT_FOUND` already use. `project env` and `project variable` now name the same situations the same way (`VALUE_MISSING`, `VALUE_EMPTY`, `KEY_INVALID`, `FILE_UNREADABLE`, `FILE_EMPTY`, `FILE_DUPLICATE_KEY`), which is what a script that moves from one to the other needs.

The `POSTGRES.RESPONSE_INVALID` move is right: that site is not a failed API call, has no status or API code, and the API-error rule ("put the API's code and status in meta") cannot apply to it. Keeping `VARIABLE.AUTH_ERROR` as one code with `apiCode` added matches the rule for wrapped API errors.

No dependency direction changes. `packages/cli-engine` is untouched, as the brief required.

## Findings

### S1. `PROJECT.LINK_CANCELLED` is a second code for a cancelled prompt, with the wrong exit code

`project link`'s picker offers a "Cancel" choice; picking it now raises `PROJECT.LINK_CANCELLED` and exits 2. Error conventions define a cancelled prompt as `CLI.PROMPT_CANCELLED`, exit 3, and this repository already maps a user declining inside a command to that code: `userCancelledError` in `commands/service/errors.ts` raises `CLI.PROMPT_CANCELLED` for a declined rollback. So "the user said no at a prompt" now has two codes and two exit codes depending on which command asked. The old `PROJECT.USAGE_ERROR` hid this; naming the code makes it a promise.

Suggestion: raise `CLI.PROMPT_CANCELLED` (exit 3) for the Cancel choice, as `userCancelledError` does, and drop `PROJECT.LINK_CANCELLED`. The next actions can stay. This changes the exit code from 2 to 3, which is allowed before 8.0 and is what the exit-code table says.

### S2. The same `setupCanceledError` also covers an impossible case

`link.ts` line 146 throws `setupCanceledError()` when the prompt returns a value that matches no Project. The prompt can only return one of the values it was given, so this is an invariant break, not a user cancelling. Under this change it is reported as `PROJECT.LINK_CANCELLED` (today) or would become `CLI.PROMPT_CANCELLED` (after S1), both of which tell a script the user declined. Error conventions say a bug fails fast and reaches the outer boundary as `CLI.INTERNAL_ERROR`.

Suggestion: throw a plain `Error` there (it becomes `CLI.INTERNAL_ERROR`, exit 1), so the cancellation code names one situation.

### S3. "The session names no workspace" has two codes, chosen by command group

`resolveActiveWorkspace` (resources-shared, used by project, postgres, bucket and the rest) raises `AUTH.SESSION_WORKSPACE_MISSING`. `requireWorkspace` in `commands/service/target.ts` runs the same test on the same credential and raises `SERVICE.WORKSPACE_REQUIRED`. The environment-token branch of both already shares one code, `AUTH.SERVICE_TOKEN_WORKSPACE_MISSING`. The error reference's opening section says an error's code never depends on which command you reached the failure through; this pair contradicts it, and the change has just given the resource-side one a new, promised name.

Suggestion: use `AUTH.SESSION_WORKSPACE_MISSING` in `requireWorkspace` too, remove `SERVICE.WORKSPACE_REQUIRED`, and add it to the "Codes removed before 8.0" table. It is the same class of fix as the rest of the change and has to happen before 8.0 or not at all.

### S4. Required-subject codes use three naming patterns

The new codes for "the subject positional was empty" are `BUCKET.ID_REQUIRED` and `POSTGRES.DATABASE_REQUIRED`; the existing service one is `SERVICE.TARGET_REQUIRED`. `BUCKET.ID_REQUIRED` is also narrower than what the positional takes: its brief says "Bucket id, or its address", while `POSTGRES.DATABASE_REQUIRED` correctly names the thing, not its form ("id or name"). A reader cold to the code list cannot tell these are the same situation.

Suggestion: name the subject, not its form, as `POSTGRES.DATABASE_REQUIRED` does. `BUCKET.BUCKET_REQUIRED` reads awkwardly, so either accept `BUCKET.ID_REQUIRED` with its entry saying it covers an address too, or rename the bucket and postgres pair to the `TARGET_REQUIRED` pattern the service group set. Low cost either way, but it is decided now or never.

### S5. Omitting a required positional and passing it empty give different codes

The bucket id, connection id and database positionals are required by the engine, so leaving one out raises `CLI.INVALID_ARGUMENTS` before the handler runs. The new `*_REQUIRED` codes fire only when the argument is present but empty or whitespace, which is the common script failure (`prisma bucket delete "$ID"` with `ID` unset). That is acceptable: they are different situations a script may treat differently. But the entries say "was given an empty bucket id" and nothing points at the other code, so a script author handling one will miss the other.

Suggestion: in each such entry, add one sentence saying that omitting the argument fails earlier with `CLI.INVALID_ARGUMENTS`.

### S6. `pitr restore` decides missing or invalid at the mapper, from data

`TargetTimeInvalidError` still covers two situations (no `--to`, and a `--to` that is not a valid time), and `restoreRefusal` picks the code from whether `error.value` is empty. The brief said to split a check that covers two situations; here the code is chosen one step away from the check, by re-reading what the check knew. It works, but the domain error's name and doc comment still describe both cases, and a future caller of `parseTargetTime` gets a "not valid" error for a missing value.

Suggestion: split it into `TargetTimeMissingError` and `TargetTimeInvalidError`, raised where the absence is detected, each mapping to one code. Small; can be taken or left.

### S7. Helper names still say "usage error"

`envUsageError` (`lib/app/env-errors.ts`) and `usageError` (`lib/variable/assignment.ts`) now build errors of many codes, none of them a usage error. The name refers to the concept this change removes.

Suggestion: rename to describe what they build, for example `envInputError` and `inputError`. Their `code` parameter types (`` `PROJECT.ENV_${string}` ``, `` `VARIABLE.${string}` ``) are a reasonable guard against a code from the wrong namespace.

## The removed codes and the compatibility check

Judged: recording the removed codes in the error reference, not in `packages/cli/cli-breaks.json`, is the right call.

- `cli-breaks.json` records breaks that the compatibility check detects. The check compares the command list and result schemas, which carry no error codes, so it cannot see this break. ADR 0008 says an entry that matches no detected break is reported as removable, so an entry would be noise that the tooling itself asks to delete.
- The readers who need the mapping are script authors, and they look in the error reference, where each old code's `docsUrl` pointed. The table gives them the replacements in one place.

The gap this exposes is real but outside this change: ADR 0008 promises `error.code` and says the check fails on any change it calls breaking, yet no check sees codes. After 8.0, removing or renaming a code (or changing which situation raises it) would pass CI. Record it where follow-up work is tracked; one way to close it is to have the check compare the codes listed in the last release's error reference with the build's `scripts/list-error-codes.mjs` output, failing on a code that disappeared.

Two smaller points on the table:

- It says the old code "should match the codes that replaced it", which is right. It does not say when the removal happened. Naming the release (8.0.0-rc.46 or whichever ships this) lets a script author who pinned an rc know whether they are affected.
- `scripts/list-error-codes.mjs` checks only that every code in source is in the reference, not the reverse, so the old codes in the table do not trip it. That is the behaviour wanted here; it also means a stale entry for a deleted code would never be caught, which is the same gap as above at smaller scale.

## Test strategy, at the architectural level

The property to prove is "each situation raises its own code". Every new code has at least one test that pins `error.code` at its situation (checked by searching `packages/cli/tests` and `packages/cli/e2e` for each). The registry property (every source code is documented) is held by `check:error-reference`. Nothing proves the inverse property the purpose implies, that no two sites raise different codes for one situation; S3 is an instance a test could not have caught, and only reading for it can. That is acceptable for a one-off cleanup.

## Out of scope for this pass

- Whether each test assertion is strong, failure modes, and the documentation's formatting (several new entries in the error reference, from `POSTGRES.RESTORE_TIME_INVALID` to `POSTGRES.USAGE_PERIOD_REVERSED`, lack the blank line before the next heading) belong to the code-review pass.
- `SERVICE.LOGS_RANGE_CONFLICT` is another "two flags that cannot be combined" under a different pattern. It predates this change and is not touched by it; worth folding into the same naming decision if S3 or S4 is taken up.

## Round 2 (59a3e819)

Read as if fresh: 71e0ac50 (code and error reference), 59a3e819 and 2266705f (Drive plan and deferred list).

| Finding | Status | What I checked |
| --- | --- | --- |
| S1 Cancel in `project link` | Fixed | The Cancel choice raises `CLI.PROMPT_CANCELLED`; the test now expects exit 3. `PROJECT.LINK_CANCELLED` is gone from source and the reference, and `CLI.PROMPT_CANCELLED`'s entry names the new raise site. |
| S2 impossible picker value | Fixed | A plain `Error` naming the unexpected value, so it reaches the boundary as `CLI.INTERNAL_ERROR`. |
| S3 two codes for one situation | Fixed | `requireWorkspace` uses the shared `workspaceRequiredError`; `SERVICE.WORKSPACE_REQUIRED` is removed from source and reference and listed in the removed-codes table. A new test pins the service path to `AUTH.SESSION_WORKSPACE_MISSING`. |
| S4 subject-required naming | Not taken; I accept the reason | Each name says what is missing, as `SERVICE.NAME_REQUIRED` does, and an empty argument is neither an id nor an address, so `BUCKET.ID_REQUIRED` does not mislead. `SERVICE.TARGET_REQUIRED` stays the odd one out, outside this change. |
| S5 missing versus empty argument | Fixed | Each `*_REQUIRED` entry for a required positional, plus `PROJECT.NAME_REQUIRED`, `SERVICE.NAME_REQUIRED` and `PROJECT.ENV_FILE_PATH_REQUIRED`, now says that leaving the value out fails earlier with `CLI.INVALID_ARGUMENTS`. |
| S6 `pitr restore --to` | Fixed | `TargetTimeMissingError` is raised by `parseTargetTime` for an empty value, and each domain error maps to one code. A test pins the split. |
| S7 helper names | Not taken | Cosmetic; I agree it does not affect what a script sees. |
| Removed-codes table | Fixed | It names the release ("the first release after 8.0.0-rc.45"). The missing check on error codes is recorded in `.drive/projects/project-toolchain/deferred.md`, with a proposed way to close it. |
| Missing blank lines in the reference | Fixed | Blank lines added before the `CLI`, `INIT` and `PROJECT` headings and between the `POSTGRES` entries. |

### New points (both low)

- **N1. `AUTH.SESSION_WORKSPACE_MISSING`'s entry is narrower than its raise condition.** Both `resolveActiveWorkspace` and `requireWorkspace` raise it when there is no credential at all, as well as when a stored session names no workspace. The new service test pins the no-credential case to this code. In practice the engine's `needs: { credentials: true }` check stops a run with no credential first (`CLI.CREDENTIALS_REQUIRED`), so the case is hard to reach. But the entry says "found a stored session that names no workspace", and the test now promises the code for a case the entry does not describe. Suggestion: either say in the entry that it also covers no credential when a command runs without the engine's credentials check, or drop the "no credential" row from the test so the promise matches the entry.
- **N2. The removed-codes intro explains only the `USAGE_ERROR` split.** `SERVICE.WORKSPACE_REQUIRED` in the table is a different kind of removal (two codes merged). Its row explains itself, so this is wording only: a sentence such as "One code was merged into the code other groups raised for the same situation" would make the intro cover the whole table.

The plan row for slice 3 holds `prisma/prisma-cli#PRNUM` as a placeholder; it needs the pull request number before the pull request is marked ready.

No finding from round 1 is still open that I would ask to be fixed. The design holds: each code now names one situation, and no situation is reported under two codes in the code paths this change touches.
