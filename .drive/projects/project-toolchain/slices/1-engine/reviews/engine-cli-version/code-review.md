# Code review: `claude/engine-cli-version`

Range: `origin/main...HEAD` (round 1: aef34b4d; round 2: ff8768e5). Spec: [spec.md](spec.md) (inferred). Lens: principal engineer.

## Summary

The engine now puts the CLI's name and version on every command's context as `ctx.cli`, the test harness can set both, and the engine moves to 0.12.3 with the conformance exceptions rewritten for families that still peer 0.12.2. The code is small, correct and tested; the findings are a stale project plan and one ambiguous doc comment.

## What looks solid

- The value flows from the one place that already knew it: `createCli`'s `spec.version` → `Invocation.cliVersion` → `makeContext`. No second source of truth, no reading `package.json` from the engine.
- The test fails when the version is wrong: I replaced `invocation.cliVersion` with `"0.0.0"` in `command-context.ts`, rebuilt the engine, and the `ctx.cli` test failed (`expected version "8.0.0-rc.45", received "0.0.0"`); reverted and rebuilt. The test uses a name and version that differ from the harness defaults (`prisma-test`, `0.0.0`), so it cannot pass on the defaults.
- `pnpm bump-cli-engine-version patch` edited everything the script owns: the engine manifest, both consumer manifests (`packages/cli`, `packages/prisma`, the only manifests in the repo that name the engine) and both lockfile importers. 0.12.3 is not on npm yet, so `check-engine-version` will accept it.
- Conformance exceptions match the registry. `npm view` on 2026-12-18: `@prisma/orm-toolchain@8.0.0-rc.29` (pinned; also `latest`/`next`) and its `dev` build `8.0.1-dev.103` both peer `@prisma/cli-engine` `0.12.2`; `@prisma/composer-cli@0.45.0` (pinned; `latest`/`next`) and its `dev` build `0.45.0-dev.4` both peer `0.12.2`. The shell packs 0.12.3. So each family's mismatch finding reads "peers …@0.12.2 while the shell ships 0.12.3", which `applyExceptions` in `packages/cli-conformance/src/checks/tarball.ts` covers by matching both version strings plus the family name; the "2 copies of @prisma/cli-engine (0.12.3, 0.12.2)" finding is covered through its `detail` containing `0.12.2`. The three removed exceptions (family pins 0.10.4 and 0.12.1 against shell 0.12.2) were already dead on main, because main's shell pinned 0.12.2 and both families peer 0.12.2.
- Both exceptions are `channel: "dev"`, which is what PR CI (`PUBLISH_CHANNEL: dev` in `pr-quality.yml`) and the dev publish run. A release-channel run stays refused until the ORM and Composer peer 0.12.3, the same deliberate block previous engine bumps used.
- `pnpm --filter @prisma/cli-engine typecheck` passes. No code outside the engine builds a `CommandContext` object literal (the `CommandContext` in `packages/cli/tests/helpers.ts` is the CLI's own, unrelated type), so the new required field breaks nothing in this repository.

## Findings

Round 2 (ff8768e5): no open findings. F01 and F02 are fixed; see Already addressed. Their round-1 text is kept below for the record.

### F01 — The project plan still says the families must move to 0.12.2

- **Location:** `.drive/projects/project-toolchain/plan.md` line 25 (row "1. Engine and conventions").
- **Issue:** The row records each engine version and ends "The ORM and Composer each move their exact peer to 0.12.2, or `prisma` cannot carry both". After this branch that is wrong: the shell ships 0.12.3, a CLI release is refused until both families peer 0.12.3, and nothing in the plan says 0.12.3 exists or why (`ctx.cli`, for `orm init` installing the running version). The previous engine bump (prisma/prisma-cli#473) updated this row in the same pull request. Other sessions on this project read the plan to learn what the ORM and Composer must release before the next CLI release.
- **Suggestion:** Add 0.12.3 to the row ("0.12.3 adds `ctx.cli`, the running CLI's name and version, so `orm init` can install the exact `prisma` that is running") and change the target peer to 0.12.3.

### F02 — `ctx.cli.name` is the binary name, but the doc comment reads as if it were the package to install

- **Location:** `packages/cli-engine/src/context.ts` lines 138–144.
- **Issue:** The comment says a command "that installs or names its own CLI, such as `init` adding `prisma` to a project, takes the version from here". `name` is `createCli`'s `name`, which the engine uses as the binary name (`Invocation.cliName`: "The name of the binary the user ran, substituted for `{bin}`"), and the shell passes `CLI_NAME`. The npm package can differ: `@prisma/cli` and `prisma` both ship the `prisma` binary. Today the name and the package coincide and the two packages share a version, so `prisma@${ctx.cli.version}` is right. But an ORM author reading this comment could reasonably build the install specifier as `${ctx.cli.name}@${ctx.cli.version}`, which is only correct by coincidence.
- **Suggestion:** Say what `name` is: "`name` is the binary the user ran (what `{bin}` becomes in help), not necessarily an npm package name; `version` is the version of the package running it." Keep the `init` example tied to the version only.

## Deferred (out of scope)

- **A patch engine bump still forces an ORM and Composer release before the next CLI release.** `ctx.cli` is additive, yet the families' exact peers (ADR 0004) mean the release channel refuses the CLI until both re-release on 0.12.3. That is the recorded versioning design, not something this branch can change; the ORM needs a release for its `init` change anyway. Recorded here so the release order is visible (see F01).
- **Families that hand-build a `CommandContext` in their own tests** will need a `cli` field when they move to 0.12.3. I found none in this repository; the ORM and Composer repositories are outside this review.

## Already addressed

| Finding | Fixed in | How |
| --- | --- | --- |
| F01: plan row 1 still named 0.12.2 as the families' target | ff8768e5 | `.drive/projects/project-toolchain/plan.md` row 1 now records 0.12.3 (`ctx.cli`, so `prisma orm init` installs the running `prisma` instead of `prisma@latest`, which fails with `CLI.SECOND_PACKAGE_COPY`) and says the ORM and Composer move their exact peer to 0.12.3. |
| F02: `ctx.cli.name` read as a package name | ff8768e5 | The doc comment in `packages/cli-engine/src/context.ts` now says `name` is the command users type (substituted for `{bin}`) and that a command adding its CLI to a project names the package itself and takes only the version from `ctx.cli`. |

## Acceptance-criteria verification

| AC | Verdict | Detail |
| --- | --- | --- |
| AC1: handlers read `ctx.cli.name` / `ctx.cli.version`, equal to what `createCli` was given | **PASS** | `CommandContext.cli` declared in `context.ts`; `EngineImpl` copies `spec.name`/`spec.version` into the invocation (`engine.ts` 449–450); `makeContext` sets `cli` from them (`command-context.ts` 205). The `ctx.cli` test in `tests/execution.test.ts` asserts `presented.data` deep-equals `{ name: "prisma", version: "8.0.0-rc.45" }`, the values given to the harness, which hands them to `buildEngine` exactly as `createCli` would. |
| AC2: a test proves AC1 and fails without the change | **PASS** | Planted defect (version replaced by `"0.0.0"` in `makeContext`), rebuilt the engine (tests import the built package), the test failed on the version; reverted and rebuilt. Without the field at all, the handler's `ctx.cli` would also fail typecheck and return `undefined`. |
| AC3: engine is 0.12.3 and every consumer manifest pins it | **PASS** | `packages/cli-engine/package.json` 0.12.3; `packages/cli` and `packages/prisma` pin `workspace:0.12.3`; both lockfile importers updated. A repo-wide search finds no other manifest naming `@prisma/cli-engine`. |
| AC4: dev-channel exceptions match the real pins; none stale | **PASS** | Verified against npm (pinned and `dev` builds of both families peer 0.12.2) and against `applyExceptions`' matching rule (both version strings plus family name, or the version in `detail`). The removed exceptions could no longer match anything. No test covers the exception list itself; PR CI's conformance run is the check, as for earlier bumps. |
| AC5: `createTestCli` lets a test set name and version | **PASS** | `testing.ts` adds optional `name` and `version`, defaulting to the previous fixed values, passed to `buildEngine`. The AC1 test uses both. |

### Summary

| Result | Count | ACs |
| --- | --- | --- |
| PASS | 5 | AC1, AC2, AC3, AC4, AC5 |
| FAIL | 0 | |
| NOT VERIFIED | 0 | |
| WEAK | 0 | |
