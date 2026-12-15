# Slice 3c code review: published result schemas

Principal-engineer pass of `/drive-code-review` (§ 4 only). Round 1.

- Branch: `pippi-32/result-schemas`, stacked on 3b. Range `bot/pippi-32/results-follow-adr-0008...HEAD`, HEAD b26d252d (fetched 2026-12-15).
- Expectation sources: the 3c paragraph and decision 5 of `../spec.md`; ADR 0008 ("Schemas", "The check"); `docs/reference/output-names.md`; `packages/cli-conformance/src/checks/schema-compat.ts` (what slice 2 compares); `AGENTS.md`.
- What I ran, each alone under the machine lock:
  - One build: `turbo run build --filter=prisma` (it builds `@prisma/cli` as a dependency). 31 s wall time, two of four tasks cached.
  - The schema script alone, into `wip/`: 1.3 s for 60 schemas. Its output is byte-identical to `packages/cli/dist/cli` and `packages/prisma/dist/cli`.
  - `node packages/prisma/dist/prisma.js --help --json`: 97 commands, 60 with `outputSchema`.
  - `require.resolve` of `prisma/cli/project-list-output.schema.json` from `packages/prisma`, and of `@prisma/cli/cli/…` from `packages/cli`. Both resolve to the built files.
  - Test files `result-schemas`, `printed-result`, `compat-check`: all pass.
  - An experiment, reverted afterwards: I made the test validator reject any field its schema does not declare (`additionalProperties: false` on every object), then ran 25 command test files (`auth`, `whoami`, `project`, `postgres`, `bucket`, `build`, `branch`, `feedback`, `git`, `init`, `skills-sync`, every `service` file). All pass, so every fixture prints exactly what its named type declares.
  - Hand-made wrong results against the built schemas: `service show` with `liveUrl: null`, with `service` missing, and with a numeric version `status`. All three are rejected with the right path.

## Summary

The mechanism is sound and cheap. Each command has one named `*Json` type. Every serializer and every `json:` presentation is annotated with it. A generator turns the types into 60 inlined draft 2020-12 schemas that use only keywords slice 2 compares. Both packages export them under `cli/*`, `prisma --help --json` names them, and the compatibility check resolves them through `prisma`'s exports. The test helper validates real output against them, and a wrong output fails.

Five things need fixing. One is in a published promise: `resolution.targetName` is published as possibly `null`, though no code writes `null`. The other four are about how the tests guard the schemas: they read possibly stale build output; the names test accepts almost any word; `auth whoami` is never validated; and nothing keeps a named type from being narrower than what is printed.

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

### F01 — `resolution.targetName` is published as possibly `null`

- **Location:** `packages/cli/src/types/project.ts` line 35 (`targetName?: string | null`). It reaches `git-connect-output.schema.json`, `git-disconnect-output.schema.json` and `project-show-output.schema.json` as `"type": ["string", "null"]`.
- **Issue:** Rule 5 and output names allow `null` in three places only: `auth whoami`, `project show`'s `project`, and `auth workspace use`'s `workspace.name`. No code writes `targetName: null`: `lib/project/resolution.ts` sets it only from strings at lines 618, 648 and 661. The schema still tells every reader of `git connect` and `git disconnect` to handle a `null` that cannot occur. Removing `null` from the type later is a type change the compatibility check reports.
- **Suggestion:** Type it `targetName?: string`. Before the first release with schemas, check the other published schemas for `null` outside the three recorded places: today `targetName` is the only one.

### F02 — The test helper validates against whatever is in `dist`, which a single-file run does not rebuild

- **Location:** `packages/cli/tests/helpers/printed-result.ts`, `validatorFor` (reads `dist/cli/<file>`).
- **Issue:** `pnpm --filter @prisma/cli test` builds first, but `vitest run tests/<file>` does not. AGENTS.md and the machine's limits make that the normal way to run tests locally. After a developer changes a `*Json` type, the helper validates against the schema of the last build. A test can then pass against the old shape, or fail with a schema error the code no longer has. The helper reports only a missing file, not a stale one. Generating the schemas in process costs about a second (`generateResultSchemas`, which `result-schemas.test.ts` already calls), so reading `dist` buys nothing.
- **Suggestion:** In the helper, build the validators once per test worker from `generateResultSchemas()` instead of from `dist`. Keep one test, the existing build-script path or `compat-check.test.ts`, that checks `dist/cli` matches the generator, so the published files are still covered.

### F03 — The names test accepts almost any word, including `ok`, `error` and `result`

- **Location:** `packages/cli/tests/result-schemas.test.ts`, "use only field names docs/reference/output-names.md lists".
- **Issue:** The test treats every alphanumeric word inside any code span anywhere in output names as a listed name. That is 358 words, including words from file names, the command list section, Composer's table and prose: `output`, `json`, `schema`, `ok`, `error`, `message`, `data`, `result`, `envelope`, `diagnostics`, `label`. A result field named `ok` would pass, though ADR 0008 says a result has no `ok` of its own. So would `message` or `data`. The test therefore cannot fail on the names it most needs to catch.
- **Suggestion:** Read only the "Command results" section. Take the first column of its Names table, plus the fields a row spells out inside `{…}` or in the Meaning column's code spans (for example `repository{owner, name, fullName, url}`). Add one negative case to show the test fails on an unlisted name such as `ok`.

### F04 — `auth whoami`'s schema is never checked against its real output

- **Location:** `packages/cli/tests/whoami.test.ts` (no `printedResult` call).
- **Issue:** Every other command's `--json` test passes through `printedResult`, which now also validates against the schema. `auth whoami` does not, because it writes `null`s and would need `allowNull`. It is the schema with the most nullable fields: `expiresAt`, `source`, `user.*` and `workspace.name`, and its `source` enum includes `null`. It is also one of the outputs create-prisma reads. A mismatch between its type and its output would go unnoticed.
- **Suggestion:** Call `printedResult(result.stdout, { allowNull: [...] })` in the authenticated and unauthenticated `--json` tests of `whoami.test.ts`, naming the null paths each one prints.

### F05 — Nothing stops a command from printing fields its named type does not declare

- **Location:** `packages/cli/tests/helpers/printed-result.ts` (Ajv over the published schemas); serializers that spread or pass through working objects: `variableOutput` (`{...variable}`), `serializeBucketKeyList` and `KeyCreate` (`{...key}`), `backupOutput` (`{...backup}`), `domainTarget` (`workspace: target.workspace`, `service: target.service`), `json: (): AuthLoginJson => result`.
- **Issue:** The published schemas rightly accept fields they do not declare, so readers survive additions. But that also means the test's validation passes when a command prints a field its type lacks. TypeScript does not catch it either: a spread or a passed-through object of a wider type is assignable to the narrower `*Json` type. If a working type gains a field, that field reaches `--json` without appearing in the schema, output names or the compatibility check. Readers then come to depend on an unrecorded field. Today every fixture prints exactly its type: I checked this by closing every object in the test validator and running 25 test files, all green. Nothing keeps it that way.
- **Suggestion:** In the test helper only, compile a closed copy of each schema (`additionalProperties: false` on every object that has `properties` and no `additionalProperties` of its own), as my experiment did. The published files stay open.

## Deferred (out of scope)

- **Session commands' `outputSchema`.** `studio` and `service logs` publish no schema because the engine accepts `outputSchema` on result commands only. Recorded in `deferred.md` for the next engine change.
- **`project show`'s schema does not tie `setup` to `project: null`.** It lists `setup` as optional beside a nullable `project`, so a linked result with `setup`, or an unlinked one without it, would validate. Expressing that would take two `anyOf` branches, which the compatibility check handles. Whether to promise it is a design choice for slice 6, when create-prisma moves to absent fields and `project: null` goes.

## Already addressed

None: first round.

## Acceptance-criteria verification

The 3c acceptance in the spec, with decision 5:

| AC | Verdict | Detail |
| --- | --- | --- |
| Each command has one named type for exactly what it prints | **PASS** | `src/result-types.ts` exports the `*Json` types; `RESULT_TYPES` maps 60 commands to them. All serializers and direct `json:` presentations are annotated, and my closed-schema experiment found no printed field outside a type across 25 test files. F05 is about keeping it so. |
| Schema generated at build from the type, not hand-written | **PASS** | `scripts/write-result-schemas.ts` runs in both packages' `build`. The files in both `dist/cli` folders are byte-identical to a fresh run of the generator. |
| Exported from `prisma` and `@prisma/cli` as `cli/<command path>-output.schema.json` | **PASS** | `"./cli/*": "./dist/cli/*"` in both packages' `exports`, and `dist` is in `files`. `require.resolve` of `prisma/cli/project-list-output.schema.json` and `@prisma/cli/cli/project-list-output.schema.json` resolve to the built files. File names use the whole path (`service-domain-wait-output.schema.json`). |
| Named in `outputSchema` and listed by `prisma --help --json` | **PASS** | The built `prisma --help --json` lists `outputSchema` for all 60 of this repository's result commands, as `prisma/cli/<file>`. A test checks each mounted command's `outputSchema` against `outputSchemaFor`. |
| Slice 2's check reads the files through `prisma`'s exports | **PASS** | `compat-check.ts` `installedSource` resolves each `outputSchema` with `createRequire(packages/prisma/package.json)`, the path I resolved by hand. `compat-check.test.ts` compares the current build with itself over the built schemas, asserting more than 50, and gets no breaks. |
| A test validates each command's real `--json` output against its schema | **WEAK** | `printedResult` validates every command's `--json` test with Ajv 2020, and rejects wrong outputs: its own test, plus my three hand-made cases. But it reads `dist`, which single-file runs do not rebuild (F02). `auth whoami` is never validated (F04). Fields outside the type would pass (F05). |
| Decision 5: only keywords slice 2 compares; API-owned sets are strings | **PASS** | The keyword set is checked at build and in a test, and matches `schema-compat.ts`'s handled and annotation keywords. Every `enum`/`const` in the 60 schemas is CLI-owned. |
| Rule 5 holds in the published schemas | **FAIL** | `resolution.targetName` allows `null` in `git connect`, `git disconnect` and `project show` (F01). |
| Every name a result uses is in output names | **WEAK** | The test passes, but it would also pass names output names does not list as result fields, such as `ok` (F03). |
| Engine untouched (decision 6) | **PASS** | No engine file in the range. |

### Summary

| Result | Count | ACs |
| --- | --- | --- |
| PASS | 7 | Named types; generated at build; exported; listed in `--help --json`; read by slice 2 through exports; decision 5; engine untouched |
| FAIL | 1 | Rule 5 in published schemas |
| WEAK | 2 | Real output validated against schema; names in output names |
| NOT VERIFIED | 0 | — |
