# Slice 3c code review: published result schemas

Principal-engineer pass of `/drive-code-review` (§ 4 only). Round 2.

- Branch: `pippi-32/result-schemas`, stacked on 3b. Range `bot/pippi-32/results-follow-adr-0008...HEAD`, HEAD 2fb346a5 (fetched 2026-12-15).
- Round 1 reviewed up to b26d252d. Round 2 read `git diff c470913e..HEAD`: the fixes for F01 to F05, the meta-schema check, the keyword list shared with slice 2's comparison, and the output-names rows that now spell out their fields.
- Expectation sources: the 3c paragraph and decision 5 of `../spec.md`; ADR 0008 ("Schemas", "The check"); `docs/reference/output-names.md`; `packages/cli-conformance/src/checks/schema-compat.ts` (what slice 2 compares); `AGENTS.md`.
- What I ran in round 1, each alone under the machine lock:
  - One `turbo run build --filter=prisma`.
  - `prisma --help --json`, which listed `outputSchema` for all 60 of this repository's result commands.
  - `require.resolve` through both packages' exports.
  - An experiment closing every schema object, over 25 command test files.
  - Hand-made wrong outputs, which the schemas rejected.
- What I ran in round 2, each alone under the lock: `result-schemas`, `printed-result`, `whoami`, `compat-check`, `git`, `project`, `skills-sync`, `service-domain` in `@prisma/cli`, and `cli-compat` in `@repo/cli-conformance`. All pass (469 tests). Each `@prisma/cli` file took 2 to 13 s, including generating the 60 schemas once per worker.

## Summary

All five round-1 findings are fixed:

- `targetName` is `string`.
- The test helper validates against closed copies of schemas generated from the current types, so a single-file run checks the code as it is, and a field outside the type fails.
- The names test reads only the "Command results" tables. A test shows it rejects `ok`, `error`, `result`, `envelope` and `data`.
- `auth whoami`'s tests validate its output, naming the `null`s it still writes.
- A new test compares `dist/cli` with the generator when a build exists.
- The keyword list is now slice 2's own (`COMPARED_KEYWORDS`).
- A meta-schema test checks each schema is valid draft 2020-12.

One trivial item remains: a doc comment that the edit left as a run-on sentence.

## What looks solid

- **One named type per command, enforced by annotation.** Every serializer the 43 serializer-based `json:` presentations call declares its `*Json` return type, and the 14 direct `json:` presentations are annotated (`json: (): AuthLoginJson => result`). The only unannotated ones (`git connect`/`disconnect`, `project rename`) return a value whose declared type is the alias the registry names (`GitConnectionJson`, `ProjectRenameJson`).
- **The generator's output is constrained where the check needs it.** It uses `expose: "none"` and refuses non-empty `definitions`, so there is no `$ref` the check cannot follow. Objects accept added fields (`additionalProperties` is only written for `Record` maps, `domain.conditions`). The keyword list is checked in the build script and in a test. The keywords actually used are `type`, `properties`, `required`, `description`, `items`, `anyOf`, `enum`, `const` and `additionalProperties`. There are no tuple `items`, so relabelling draft-07 as 2020-12 is safe.
- **Decision 5 holds in the output.** Every `enum`/`const` in the 60 schemas is a set this CLI owns (`link.status`, `action`, scope `kind`, `init`'s outcomes, branch `role`, `projectSource`, `recipient.source`, skills `state`). API-owned sets (`state`, `status`, key `role`, `builder`) are plain strings. A test asserts two of them.
- **Cost.** Generation takes about 1 s and runs inside the existing `build` script of both packages.
  - The `@prisma/cli` `test` script already builds first, so CI's unit job validates against fresh schemas.
  - The `compat` job builds `prisma` through turbo. `@prisma/cli` is a dev dependency of `prisma`, so a change to a result type invalidates `prisma`'s cached build.
  - `prepack` builds, and `files: ["dist"]` ships `dist/cli`.
- **`prisma --help --json`.** Every result command of this repository names its schema. The 37 without one are the ORM's, Composer's, the engine's `telemetry` and the two session commands. The session commands are recorded in `deferred.md` as needing an engine change.
- **Engine untouched.** No file under `packages/cli-engine` in the range.


## Findings

### F06 — The generator's header comment is now a run-on sentence

- **Location:** `packages/cli/scripts/result-schemas-lib.ts`, lines 7–14.
- **Issue:** The clause added in 2fb346a5 ("because the generator points references at draft-07's `definitions`, which draft 2020-12 calls `$defs`,") runs straight into the next item ("objects accept fields a later release adds"). The comment now reads as if `$defs` were the reason objects stay open. The comment is the only place that explains why the generator's options are what they are, so a misreading costs whoever changes them next.
- **Suggestion:** End the clause and start the next item as its own sentence. For example: "every type is inlined (`expose: "none"`, no `$ref`), because the generator points references at draft-07's `definitions`, which draft 2020-12 calls `$defs`. Objects accept fields a later release adds (no `additionalProperties: false`), and each doc comment becomes a description."

## Deferred (out of scope)

- **Session commands' `outputSchema`.** `studio` and `service logs` publish no schema because the engine accepts `outputSchema` on result commands only. Recorded in `deferred.md` for the next engine change.
- **`project show`'s schema does not tie `setup` to `project: null`.** It lists `setup` as optional beside a nullable `project`, so a linked result with `setup`, or an unlinked one without it, would validate. Expressing that would take two `anyOf` branches, which the compatibility check handles. Whether to promise it is a design choice for slice 6, when create-prisma moves to absent fields and `project: null` goes.


## Already addressed

| Finding | What was wrong | Fixed in |
| --- | --- | --- |
| F01 | `resolution.targetName` published as possibly `null` | 2fb346a5: `targetName?: string`; no published schema allows `null` outside the three recorded exceptions |
| F02 | The test helper validated against possibly stale `dist` | 2fb346a5: validators built once per worker from `generateResultSchemas()`; a separate test compares `dist/cli` with the generator when `dist` exists, and CI's test script builds first |
| F03 | Names test accepted any word in any code span | 2fb346a5: `listedResultNames` reads the first column of the "Command results" tables and the fields rows spell out in braces; a test asserts `ok`, `error`, `result`, `envelope`, `data` are not listed |
| F04 | `auth whoami` output never validated | 2fb346a5: both `--json` tests call `printedResult` with the `null` paths each prints |
| F05 | Fields outside the named type would pass | 2fb346a5: `closedSchema()` in the helper adds `additionalProperties: false` to every object with `properties` and none of its own, keeping `Record` maps open; its own test covers a nested extra field, a top-level one and a map |

## Acceptance-criteria verification

The 3c acceptance in the spec, with decision 5:

| AC | Verdict | Detail |
| --- | --- | --- |
| Each command has one named type for exactly what it prints | **PASS** | All serializers and direct `json:` presentations are annotated with their `*Json` type. The helper's closed schemas now fail any printed field outside the type, in every `--json` test that calls `printedResult`. |
| Schema generated at build from the type, not hand-written | **PASS** | `write-result-schemas.ts` runs in both packages' `build`, and refuses a schema with an uncompared keyword or a tuple `items`. A test compares `dist/cli` with the generator. |
| Exported from `prisma` and `@prisma/cli` as `cli/<command path>-output.schema.json` | **PASS** | Unchanged since round 1, where both exports resolved to the built files. |
| Named in `outputSchema` and listed by `prisma --help --json` | **PASS** | Unchanged since round 1 (60 of 60); the test checking each mounted command's `outputSchema` passes. |
| Slice 2's check reads the files through `prisma`'s exports | **PASS** | Unchanged since round 1. `compat-check.test.ts` passes, and `cli-compat` in `@repo/cli-conformance` passes with `COMPARED_KEYWORDS` exported. |
| A test validates each command's real `--json` output against its schema | **PASS** | `printedResult` validates against closed copies generated from the current types, including `auth whoami` with its recorded `null`s. A wrong value or an extra field fails (`printed-result.test.ts`, `result-schemas.test.ts`). |
| Decision 5: only keywords slice 2 compares; API-owned sets are strings | **PASS** | The keyword list is slice 2's `COMPARED_KEYWORDS`, checked at build and in a test. Each schema passes Ajv's draft 2020-12 meta-schema. |
| Rule 5 holds in the published schemas | **PASS** | `targetName` no longer allows `null`. The only `null` types left are `auth whoami`'s and `auth workspace use`'s `workspace.name`, both recorded, plus `project show`'s `project`. |
| Every name a result uses is in output names | **PASS** | `listedResultNames` reads only the result tables, and the test that every schema property is listed passes against it. |
| Engine untouched (decision 6) | **PASS** | No engine file in the range. |

### Summary

| Result | Count | ACs |
| --- | --- | --- |
| PASS | 10 | All |
| FAIL | 0 | — |
| WEAK | 0 | — |
| NOT VERIFIED | 0 | — |
