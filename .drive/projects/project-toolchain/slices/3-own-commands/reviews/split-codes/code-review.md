# Code review: one error code per bad-input situation

Range: `origin/main...HEAD` on `claude/split-diagnostic-codes`. Round 1 reviewed `6050f5f0`; round 2 reviewed the fixes up to `59a3e819` (code in `71e0ac50`). Spec: `wip/review-code/split-codes/spec.md` (the implementation brief). Lens: principal engineer. Repository conventions read: `AGENTS.md`, `packages/cli/AGENTS.md`, `docs/product/error-conventions.md`, `docs/reference/output-names.md`. The repository has no `.drive/CODE-REVIEW.md`.

## Summary

The branch replaces every `<GROUP>.USAGE_ERROR` in `packages/cli/src` with one code per situation, splits the two combined checks correctly, and pins every new code with a test that fails when the code regresses. Round 1 found two small documentation defects; round 2 fixed both, along with the design pass's points, and nothing is open.

## What looks solid

- No `*.USAGE_ERROR` remains anywhere in the repository outside the new "Codes removed before 8.0" table (`git grep`).
- Exit codes do not change. A failure exits 2 whatever its code (`packages/cli-engine/src/execution/settlement.ts`), so a script that branched on the exit code is unaffected; only scripts matching the old code strings change, and the new table tells them what to match.
- Both split sites are correct:
  - `bucket key delete` now checks the bucket id first (`BUCKET.ID_REQUIRED`, pointing at `prisma bucket list`), then the key id (`BUCKET.KEY_ID_REQUIRED`, pointing at `prisma bucket key list <the bucket given>`, shell-quoted through `formatCommandArgument`). The old next action printed a literal `<bucketId>`; the new one names the real bucket.
  - `pitr restore` maps an empty or whitespace `--to` (the handler trims before parsing) to `POSTGRES.RESTORE_TIME_REQUIRED` and any other unparseable value to `POSTGRES.RESTORE_TIME_INVALID`.
- `envUsageError` and the variable `usageError` take the code as a typed parameter (`PROJECT.ENV_${string}`, `VARIABLE.${string}`), so a call cannot silently fall back to a shared code, and every call passes a string literal that `scripts/list-error-codes.mjs` can find.
- `POSTGRES.RESPONSE_INVALID` is a better fit than `API_ERROR` for a successful response missing a field, and the test pins that it carries no `meta`.
- `VARIABLE.AUTH_ERROR` now carries `apiCode` the same way `VARIABLE.API_ERROR` does.
- `pnpm check:error-reference` passes: "Error-reference lists all 216 known codes."

## Findings

None open at `59a3e819`.

## Round 2: the fixes in `71e0ac50`

Read as if fresh. Each change is correct:

- **Cancel in the `project link` picker** now throws `CLI.PROMPT_CANCELLED` and exits 3, as other declined prompts do; `PROJECT.LINK_CANCELLED` is gone from source and reference. The error no longer carries next actions; for a choice the user made on purpose, that is acceptable.
- **A picker answer that matches no Project** throws a plain `Error`, so it surfaces as `CLI.INTERNAL_ERROR` (exit 1). The picker only returns values it offered, so this is a bug path, and treating it as an internal error is right. It has no test, which is fine for an unreachable branch.
- **`prisma service` commands with a stored session that names no workspace** now raise `AUTH.SESSION_WORKSPACE_MISSING` through the shared `workspaceRequiredError`; `SERVICE.WORKSPACE_REQUIRED` is removed from source, tests and the reference, and listed in the removed-codes table. The service-token path is unchanged. `runCommandAction` in `service/errors.ts` is still used elsewhere, so nothing was left unused.
- **`TargetTimeMissingError` is split from `TargetTimeInvalidError`.** `parseTargetTime("")` returns the missing-time error; the handler trims `--to` first, so whitespace counts as missing. Each error maps to its own code with no conditional, and both share `pickTimeActions`.
- **Reference entries** now say that leaving a required argument out fails earlier with `CLI.INVALID_ARGUMENTS`. That matches the engine: a parse failure from the argument parser maps to `CLI.INVALID_ARGUMENTS` (`packages/cli-engine/src/execution/stricli-adapter.ts`). The claim is made only for positionals the parser requires; `pitr restore --name` is a flag, and its entry correctly makes no such claim.
- The removed-codes section now dates the removal to "the first release after 8.0.0-rc.45"; `packages/cli/package.json` is at `8.0.0-rc.45`.

Checks at `59a3e819`: `postgres.test.ts`, `project.test.ts` and `service-session.test.ts` pass (321 tests). `pnpm check:error-reference` passes ("all 214 known codes", two fewer than round 1 after the two removals). No heading in the reference lacks a blank line before it.

Defects planted for the new behaviour, all caught, then reverted:

| Planted defect | Tests that failed |
| --- | --- |
| Picker Cancel raises `PROJECT.LINK_CANCELLED` again | "reports the picker's Cancel choice as CLI.PROMPT_CANCELLED" |
| Service `requireWorkspace` treats a stored session as an environment token | both "reports AUTH.SESSION_WORKSPACE_MISSING ... as the resource commands do" cases |
| `parseTargetTime` drops the empty-value check | "refuses no time as a missing time, not an invalid one", and the end-to-end `RESTORE_TIME_REQUIRED` test |

## Deferred (out of scope)

- **`PROJECT.NAME_REQUIRED` summary says "Project create requires a name" for `project rename` and `project link` too** (`packages/cli/src/lib/project/setup.ts`). The summary predates this branch and summaries are not a promise; fixing the wording is a separate help-text change.
- **The two variable command families treat a bare word with no `=` differently.** `project env add foo` raises `PROJECT.ENV_ASSIGNMENT_INVALID`; `project variable add foo` raises `VARIABLE.KEY_INVALID`, because the variable code path treats any bare word as a key read from the shell. Both codes describe their own behaviour accurately, and the behaviour predates this branch. Aligning them is a behaviour change to `project variable`, outside a code-naming change.
- **Pre-existing alphabetical-order slips in the error reference** (`AUTH.LOGIN_WORKSPACE_UNKNOWN` before `AUTH.LOGIN_DENIED`, `POSTGRES.BACKUP_NOT_FOUND` before `POSTGRES.BACKUPS_UNSUPPORTED`, and four similar). None were introduced here; every new entry is in order.

## Already addressed

| Finding | Fixed in | How |
| --- | --- | --- |
| F01: headings with no blank line before them | `71e0ac50` | Blank lines restored at all six places. |
| F02: "value missing" entries omitted the empty-shell-value case | `71e0ac50` | Both entries now say "or is set to an empty value". |

## Acceptance-criteria verification

Every test file the diff touches was run at `6050f5f0`: 11 files, 638 tests, all passing. To confirm the new tests can fail, six defects were planted at once and the five affected test files run; each plant was caught, then all were reverted:

| Planted defect | Tests that failed |
| --- | --- |
| `pitr restore` REQUIRED and INVALID codes swapped | 4 tests in `postgres.test.ts` (no `--to`, and the three invalid-time cases) |
| `bucket key delete` key-id check raises `BUCKET.ID_REQUIRED` | "rejects a blank key id as BUCKET.KEY_ID_REQUIRED" |
| `meta: { flag }` removed from `POSTGRES.USAGE_DATE_INVALID` | "rejects an invalid --from", "rejects an invalid --to" |
| `PROJECT.ENV_VALUE_MISSING` changed to `ENV_VALUE_EMPTY` | "reports a key not set in the shell on the command line" |
| `AUTH.SESSION_WORKSPACE_MISSING` changed to the service-token code | both "reports the workspace-required error" cases in `project.test.ts` |
| `apiCode` dropped from `VARIABLE.AUTH_ERROR` meta | "maps a 401 to VARIABLE.AUTH_ERROR" |

| AC | Verdict | Detail |
| --- | --- | --- |
| AC1: ADDRESS split into `INVALID`, `CONFLICTING_FLAGS`, `ENVIRONMENT_NOT_ALLOWED` | **PASS** | `lib/address/address.ts` lines 244, 433, 451. `address.test.ts` pins each code with its `meta` (`address`, and `flags` for the conflict); `postgres.test.ts`, `project.test.ts` and `service-address.test.ts` pin them end to end. |
| AC2: AUTH split into `SESSION_WORKSPACE_MISSING` and `SERVICE_TOKEN_WORKSPACE_MISSING` | **PASS** | `resources-shared/workspace.ts`. `project.test.ts` pins both; `service-session.test.ts` pins the token case through a service command. Plant caught. |
| AC3: BUCKET `ID_REQUIRED` at four sites; `key delete` check split, `KEY_ID_REQUIRED` | **PASS** | Split verified above. `bucket.test.ts` pins `ID_REQUIRED` for `delete`, `key list`, `key create`, and `key delete` (blank bucket with and without a blank key), and `KEY_ID_REQUIRED` with its next actions. Plant caught. |
| AC4: `BUILD.TAIL_INVALID` | **PASS** | `build/logs.ts`; `build.test.ts` asserts the code and that no API call was made. |
| AC5: `GIT.REPO_URL_REQUIRED` | **PASS** | `git/connect.ts`; `git.test.ts` asserts code, summary and why. |
| AC6: `POSTGRES.NAME_REQUIRED` (create, pitr restore) | **PASS** | `postgres.test.ts` pins both sites. |
| AC7: `POSTGRES.CONNECTION_ID_REQUIRED` (delete, rotate) | **PASS** | Both pinned in `postgres.test.ts`. |
| AC8: `POSTGRES.BACKUP_ID_REQUIRED` | **PASS** | Pinned in `postgres.test.ts`. |
| AC9: `POSTGRES.RESTORE_TIME_REQUIRED` / `RESTORE_TIME_INVALID` | **PASS** | A new test pins REQUIRED with no API call; the three invalid-value cases pin INVALID. Plant caught. |
| AC10: `POSTGRES.USAGE_DATE_INVALID` with `meta: { flag }` | **PASS** | `controllers/database.ts`; tests pin `meta.flag` as `--from` and `--to`. Plant caught. |
| AC11: `POSTGRES.USAGE_PERIOD_REVERSED` | **PASS** | Pinned in `postgres.test.ts`. |
| AC12: `POSTGRES.BACKUP_LIMIT_INVALID` | **PASS** | Pinned in `postgres.test.ts`. |
| AC13: `POSTGRES.DATABASE_REQUIRED` | **PASS** | New `database-errors.test.ts` calls `resolveDatabase` with a blank reference and asserts the code and that no listing happened. |
| AC14: `POSTGRES.RESPONSE_INVALID` with no status or apiCode; `POSTGRES.API_ERROR` kept in `databaseApiError` | **PASS** | `provider.ts` line 715; the test asserts the code and `meta` undefined. `API_ERROR` stays at `provider.ts` line 975 and its existing tests still pass. |
| AC15: PROJECT `NAME_REQUIRED`, `CONFLICTING_FLAGS`, and the picker's Cancel choice | **PASS** | `NAME_REQUIRED` and `CONFLICTING_FLAGS` pinned in `project.test.ts`. Round 2 replaced `LINK_CANCELLED` with `CLI.PROMPT_CANCELLED` (exit 3), also pinned there. |
| AC16: the twelve `PROJECT.ENV_*` input codes, via a code parameter on `envUsageError` | **PASS** | Every site in `env-config.ts`, `env-file.ts`, `env-shared.ts` and `app-env.ts` passes its code. New `project-env-input.test.ts` pins every code, including key-too-long, empty key and unreadable file; `project.test.ts` pins the conflicting-flags, scope and missing-`=` codes end to end. Plant caught. |
| AC17: the ten `VARIABLE.*` input codes, via a code parameter on `usageError` | **PASS** | Every site in `assignment.ts` and `variable/list.ts` passes its code. `variable.test.ts` pins each, including `VALUE_TOO_LONG` from argument, shell and file, a new end-to-end `BRANCH_REQUIRED` test, and `SERVICE_AMBIGUOUS`. |
| AC18: `VARIABLE.AUTH_ERROR` adds `apiCode` when present | **PASS** | `lib/variable/api.ts`; test pins `meta: { status: 401, apiCode: "unauthorized" }`. Plant caught. The path with no API code is not pinned, but it uses the same spread as `VARIABLE.API_ERROR`. |
| AC19: no `*.USAGE_ERROR` in `packages/cli/src`; doc comments updated | **PASS** | `git grep` finds none in source, tests or e2e. The one doc comment that named the old code (`validateKey`) now names `VARIABLE.KEY_INVALID`. |
| AC20: error reference: new entries in order, in the house style, removed entries gone, "Codes removed before 8.0" section, `check:error-reference` passes | **PASS** (F01 and F02 fixed in round 2) | Each new entry's conditions and `Meta:` were checked against the code, including next actions (`bucket list`, `bucket key list`, `postgres list`, `service list`, `pitr show`). `SERVICE.WORKSPACE_REQUIRED` was removed in round 2 and is listed in the removed-codes table. The check passes. |
| AC21: other docs and `output-names.md` | **PASS** | No other doc in `docs/` or `.drive/` names a removed code. `output-names.md` does not list meta fields one by one (it points to the error reference), so `flag` needs no entry there. |

### Summary

| Result | Count | ACs |
| --- | --- | --- |
| PASS | 21 | AC1–AC21 |
| FAIL | 0 | |
| NOT VERIFIED | 0 | |
| WEAK | 0 | |
