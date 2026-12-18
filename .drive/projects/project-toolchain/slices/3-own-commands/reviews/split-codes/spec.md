# Brief: give each bad-input situation its own error code (prisma-cli)

Worktree: /Users/wmadden/Projects/prisma/prisma-cli/.claude/worktrees/project-toolchain-ga-levels-bfa556, branch `claude/split-diagnostic-codes` (already checked out, based on origin/main). Do not switch branches. Commit when done with `git commit -s --trailer "Signed-off-by: Will Madden <madden@prisma.io>"`; do not push.

## Why

A diagnostic's `code` is what a script branches on; its `summary` and `why` are text for people and are not promised (docs/product/error-conventions.md, docs/architecture/adrs/0008-what-scripts-may-depend-on.md). Today each command group puts every bad-argument error under one `<GROUP>.USAGE_ERROR`, so a script cannot tell "missing --name" from "bad --to date" without reading English. We are fixing that before 8.0, when codes become a promise. The repository already names codes this way: `SERVICE.NAME_REQUIRED`, `SERVICE.TIMEOUT_INVALID`, `VARIABLE.CONFLICTING_FLAGS` (one code for "two flags that cannot be combined", whichever pair), `POSTGRES.AMBIGUOUS`. Follow that style: name the situation, not each flag.

The mapping below is our best effort, not a fixed spec. Check it against the code. If a site does something the mapping did not expect (for example a check that covers two situations, or a site that cannot be reached), decide sensibly, keep to the purpose above, and say what you changed and why in your report.

## Mapping

Keep each error's summary, why, nextActions and meta as they are unless the split needs a change. Where one check covers two situations, split the check.

ADDRESS (packages/cli/src/lib/address/address.ts)
- not a valid address (≈line 433) → `ADDRESS.INVALID`
- address combined with --project/--branch (≈244) → `ADDRESS.CONFLICTING_FLAGS`
- a Project's address given an environment (≈451) → `ADDRESS.ENVIRONMENT_NOT_ALLOWED`

AUTH (packages/cli/src/commands/resources-shared/workspace.ts)
- stored session names no workspace (≈12) → `AUTH.SESSION_WORKSPACE_MISSING`
- PRISMA_SERVICE_TOKEN's token names no workspace (≈39) → `AUTH.SERVICE_TOKEN_WORKSPACE_MISSING`

BUCKET (commands/bucket/delete.ts, key-create.ts, key-list.ts, key-delete.ts)
- bucket id missing → `BUCKET.ID_REQUIRED`
- key-delete: bucket id missing → `BUCKET.ID_REQUIRED`; key id missing → `BUCKET.KEY_ID_REQUIRED` (split the combined check)

BUILD: logs --tail not 1–1000 → `BUILD.TAIL_INVALID`
GIT: connect with no URL and no origin remote → `GIT.REPO_URL_REQUIRED`

POSTGRES
- create without name; pitr restore without --name → `POSTGRES.NAME_REQUIRED`
- connection delete/rotate without id → `POSTGRES.CONNECTION_ID_REQUIRED`
- backup restore without --backup → `POSTGRES.BACKUP_ID_REQUIRED`
- pitr restore: --to missing → `POSTGRES.RESTORE_TIME_REQUIRED`; --to given but invalid → `POSTGRES.RESTORE_TIME_INVALID`
- controllers/database.ts ≈57, --from/--to not an ISO date → `POSTGRES.USAGE_DATE_INVALID` (add `meta: { flag }`)
- usage.ts --from later than --to → `POSTGRES.USAGE_PERIOD_REVERSED`
- backup list --limit not 1–100 → `POSTGRES.BACKUP_LIMIT_INVALID`
- database id or name missing (controllers/database.ts ≈109) → `POSTGRES.DATABASE_REQUIRED`
- lib/database/provider.ts ≈715, a database response with no project id → `POSTGRES.RESPONSE_INVALID` (it is not a failed API call, and carries no status or apiCode)
- `POSTGRES.API_ERROR` in `databaseApiError` stays: it carries `status` and `apiCode` in meta.

PROJECT
- lib/project/setup.ts create with empty name → `PROJECT.NAME_REQUIRED`
- transfer with both recipient flags → `PROJECT.CONFLICTING_FLAGS`
- project link: the user picked the Cancel choice → `PROJECT.LINK_CANCELLED`
- `project env` (lib/app/env-file.ts, env-config.ts, commands/project/env-shared.ts, controllers/app-env.ts; give `envUsageError` a code parameter):
  - both --role and --branch; both KEY=VALUE and --file → `PROJECT.ENV_CONFLICTING_FLAGS`
  - unknown --role → `PROJECT.ENV_ROLE_INVALID`
  - write without --role or --branch → `PROJECT.ENV_SCOPE_REQUIRED`
  - no KEY=VALUE (and no --file) → `PROJECT.ENV_ASSIGNMENT_REQUIRED`
  - KEY=VALUE without `=` → `PROJECT.ENV_ASSIGNMENT_INVALID`
  - key alone, not set in the shell → `PROJECT.ENV_VALUE_MISSING`
  - empty value (argument or file) → `PROJECT.ENV_VALUE_EMPTY`
  - key empty, too long or wrong shape (argument or file) → `PROJECT.ENV_KEY_INVALID`
  - --file without a path → `PROJECT.ENV_FILE_PATH_REQUIRED`
  - file unreadable → `PROJECT.ENV_FILE_UNREADABLE`; no assignments → `PROJECT.ENV_FILE_EMPTY`; key set twice → `PROJECT.ENV_FILE_DUPLICATE_KEY`

VARIABLE (lib/variable/assignment.ts: give `usageError` a code parameter; commands/project/variable/list.ts)
- no KEY=VALUE and no --file → `VARIABLE.ASSIGNMENT_REQUIRED`
- key invalid (argument or file) → `VARIABLE.KEY_INVALID`
- key alone, not set in the shell → `VARIABLE.VALUE_MISSING`
- empty value (argument or file) → `VARIABLE.VALUE_EMPTY`
- value over the byte limit (argument, shell or file) → `VARIABLE.VALUE_TOO_LONG`
- file unreadable → `VARIABLE.FILE_UNREADABLE`; no assignments → `VARIABLE.FILE_EMPTY`; key set twice → `VARIABLE.FILE_DUPLICATE_KEY`
- list --service without --branch → `VARIABLE.BRANCH_REQUIRED`
- --service name matches several services → `VARIABLE.SERVICE_AMBIGUOUS`
- `VARIABLE.AUTH_ERROR` (lib/variable/api.ts ≈253) stays, as it covers one situation (HTTP 401), but add `apiCode` to its meta when the response has one, like `VARIABLE.API_ERROR` does.

Unchanged, because each carries the API's `status` and `apiCode` in meta: ADDRESS/BRANCH/BUCKET/BUILD/PROJECT/VARIABLE `.API_ERROR`, PROJECT.ENV_API_ERROR. CLI.AUTH_SERVICE_ERROR (engine) and CLI.INTERNAL_ERROR stay. Do not touch packages/cli-engine.

After this, no `*.USAGE_ERROR` code may remain in packages/cli/src. Update doc comments that name the old codes.

## Tests first

For every new code, a test that fails before the change and passes after it, pinning `error.code` (and meta where you add it). Many tests already assert the old codes (grep `USAGE_ERROR`, `POSTGRES.API_ERROR` in packages/cli/tests and packages/cli/e2e): change those to the new code, and add tests for situations no test covers yet. Use the existing test style in each file. Run the tests before the source change and confirm they fail, then after and confirm they pass.

## Docs

- docs/reference/error-reference.md: replace each removed entry with entries for the new codes, in alphabetical order within the namespace, in the existing style (condition, fix, `Meta:`). Fix every other mention of the old codes in that file (for example SERVICE.WORKSPACE_REQUIRED's entry names AUTH.USAGE_ERROR). Add a short section near the end, "Codes removed before 8.0", listing each removed code and the codes that replaced it, so someone migrating a script can find them. Check `scripts/list-error-codes.mjs` to see whether it objects to codes in the doc that are not in source; make it pass.
- docs/product/error-conventions.md mentions `*.API_ERROR`; that stays. Check it and other docs (grep the repo's docs/ and .drive/ outside reviews folders) for mentions of the removed codes and fix them.
- docs/reference/output-names.md: if you add a meta field name not listed there (for example `flag`), add it.

## Limits (this machine is shared with many sessions)

- Run only the test files you change: `pnpm --filter @prisma/cli exec vitest run tests/<file>`. Never the whole suite.
- Every build, typecheck, lint or test command goes through the machine-wide lock: `lockf -t 3600 /Users/Shared/claude-shared/heavy-command.lock <command>`. Run them one at a time.
- Put Node 24 first: `export PATH=/opt/homebrew/bin:$PATH`.
- Finish with `pnpm --filter @prisma/cli typecheck`, `pnpm exec biome check` on the changed files, and `pnpm check:error-reference`, each through the lock.
- Write no temp files outside the worktree; use `wip/split-codes/`.
- No comments that repeat what the code says.

## Report

Commit hash; the final mapping as built (old site → new code), noting every place you departed from the mapping and why; the tests you added or changed; and the output of the checks.
