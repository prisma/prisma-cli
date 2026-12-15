# Slice 3c: system design review

Architect pass of `/drive-code-review`, § 3 only. Round 2 is first, then round 1.

- Branch: `pippi-32/result-schemas`, range `bot/pippi-32/results-follow-adr-0008...HEAD` (`0aeebcc8` to `b26d252d`), stacked on 3b, no pull request yet.
- Expectations: the 3c part of `../spec.md` (decision 1) and decision 5, and ADR 0008's "Schemas" paragraph and rule 6.
- Also read: `packages/cli-conformance/src/checks/schema-compat.ts` (slice 2's comparison), `docs/product/output-conventions.md` and `docs/reference/output-names.md` as changed here, and `deferred.md`.

## Round 2 (`2fb346a5`)

I read `git diff c470913e..HEAD` again.

### Resolved

- C1: `printedResult` now validates against a closed copy of each schema. The copy is generated from the current types (not read from `dist`), and every object with `properties` gets `additionalProperties: false`. A field the code prints but the type does not declare now fails the command's own test, while the published schema stays open. I accept leaving out the type-checked map from command to type. With closed validation, a wrong entry in `RESULT_TYPES` fails any test that prints that command's result, so a second hand-kept map would add little (but see R1 below).
- C2: `result-schemas.test.ts` validates each schema against the 2020-12 meta-schema, and the build refuses an array-valued `items`.
- C3: `COMPARED_KEYWORDS` is exported from `schema-compat.ts` and imported. There is one list.
- C4: `listedResultNames` reads only the first column of the "Command results" tables, plus fields spelled out in braces. `output-conventions.md` now says what the test cannot check (a listed name used for another concept).
- C5: both packages keep their copy, and the spec gives the reason: a user who installed `@prisma/cli` and its `prisma-cli` binary has no `prisma` package. That gives the copy a real reader. Accepted.
- C6: renamed.
- The inlining comment now gives the real reason, and `deferred.md` says that session-command schemas must accept `{}`.

### Still open

- **R1 (small). The closed check covers only commands whose tests call `printedResult`, and nothing checks that every command has one.** Most command test files use it now (28 files). But no test asserts that each of the 61 entries in `RESULT_TYPES` was checked against its closed schema at least once. A command with no such test can still print an undeclared field, unseen. Suggestion: in `result-schemas.test.ts`, assert that each command path appears in a test that goes through `printedResult`. A simple search of the test files for the command's path, near a `printedResult` call, is enough. Or list the commands that have none, with reasons, as `e2e-coverage.test.ts` does with its exclusions.
- **R2 (small). `deferred.md` now has two entries about session commands and `outputSchema`.** One is the older entry, and the other is the new one with the `{}` requirement. Merge them.

## What the branch does

- **One named type per command.** Each command's `--json` result gets a named type (`*Json`), all collected in `src/result-types.ts`. `src/result-schemas.ts` maps each command path to its type's name.
- **Generated schemas.** At build, `scripts/write-result-schemas.ts` runs ts-json-schema-generator on each type and writes the schema to `dist/cli/<command path>-output.schema.json`, in both `prisma` and `@prisma/cli`.
- **Two edits to the generator's output.** The `$schema` label is replaced with draft 2020-12. The empty `definitions` is dropped, and a non-empty one fails the build.
- **Other keywords refused.** The build refuses any keyword outside a list of the keywords slice 2's check compares.
- **Declared in each command.** Each command declares `outputSchema: "prisma/cli/…"`.
- **Tests.**
  - Tests check that the schemas cover the registry, use only those keywords, never write `additionalProperties: false`, keep sets the Management API owns as plain strings, and mark platform text as not promised.
  - A test checks that every property name appears in `output-names.md`.
  - The test helper `printedResult` now validates printed results against the built schema with Ajv's 2020-12 validator.

The overall design is right. It closes 3b's open point R1: there is now exactly one named result type per command, and that type is the single source. The naming typology is now clean as well: `*Json` is a whole command's result, `*Output` is one item inside a result, and `*Result` is a command's working type. Inlining every type, so there is no `$ref`, is the simplest way to keep the output inside what slice 2's check compares. Leaving objects open (`additionalProperties` never `false`) matches ADR 0008's rule that a reader ignores fields it does not know, and that adding a field is compatible.

## Findings

### C1. Nothing ties a command's printed JSON to the type its schema is generated from, and open objects hide the difference

The schema claims to describe what the command prints, but three gaps break that link:

- The link between a command and its type is a string in `RESULT_TYPES` (for example `"service version promote": "VersionPromoteJson"`). The type checker cannot check it: a command's `json()` could return `DomainShowJson` while the table names `DomainAddJson`.
- The serializers do declare their return types. But several build their result by spreading objects (`...domainTarget(result)`), and TypeScript does not reject extra fields that arrive through a spread.
- At run time, `printedResult` validates against the published schema, which accepts any extra field. So a field the code prints but the type does not declare passes every test. It is also absent from the schema, so neither the names test nor the compatibility check ever sees it.

Spec decision 1 promises a schema "generated, not hand-written, so it cannot drift from the code". Today it can drift in the one way that matters most to slice 2's check: an undeclared field.

Suggestion: in the test helper, validate against a strict copy of the schema, with `additionalProperties: false` added to every object that has `properties` (records keep their schema-valued `additionalProperties`). Then a field printed but not declared fails the command's own test. The published schema stays open. Optionally, also make the mapping a type, for example an interface from command path to result type that `defineCommand`'s `json` is checked against, so that a wrong entry in the table fails typecheck.

### C2. Relabelling draft-07 as 2020-12 is safe only while no draft-07-only form appears, and nothing checks that directly

The relabel is honest for the keywords used today. The two drafts differ in four places:

- `definitions` against `$defs`, which is guarded.
- `dependencies`, which the keyword list refuses.
- `additionalItems`, which the keyword list refuses.
- An array-valued `items`, which the generator writes for tuple types. In 2020-12 that is `prefixItems`, and an array-valued `items` is invalid.

`items` is on the allowed list, so an array-valued `items` passes both the build's keyword check and the schema tests. It would be caught only indirectly, when Ajv's 2020-12 validator compiles that command's schema inside a test that uses `printedResult`, and only for commands whose tests pass their command name.

Suggestion: in `result-schemas.test.ts`, validate every generated schema against the 2020-12 meta-schema (`new Ajv2020().validateSchema(schema)`; `ajv` is already a dev dependency), and refuse an array-valued `items` in the build script as it refuses unknown keywords. Then the relabel is checked rather than assumed.

### C3. The keyword list is a copy of slice 2's, in another package

`UNDERSTOOD_KEYWORDS` in `scripts/result-schemas-lib.ts` is a hand copy of `HANDLED` and `ANNOTATIONS` in `packages/cli-conformance/src/checks/schema-compat.ts`, which are not exported. The point of the list is to "use only what the check compares". If the check learns a keyword or drops one, this copy goes stale without warning. `@repo/cli-conformance` is already a dev dependency of `@prisma/cli`.

Suggestion: export the two sets from cli-conformance, for example as `COMPARED_KEYWORDS`, and import them here. One list, owned by the check that defines its meaning.

### C4. The names test checks that a word appears in a code span, not that a field name is listed

The test collects every word inside any backtick span anywhere in `output-names.md`. That includes:

- the envelope, the events, the command list and Composer's section;
- command paths (`list`, `show`, `create`, `delete`);
- values (`production`, `ready`);
- URL fragments (`postgres`).

A result field named `delete`, `production` or `kind` passes, whatever it means. As a guard against names nobody thought to list, it works. But `output-conventions.md` now describes it as failing "on a field name output names does not list", which is stronger than what it checks.

Suggestion: read only the first column of the tables under "Command results" (and the names spelled out inside those cells, such as `repository{owner, …}`), so that "listed" means listed as a result name. The test still cannot catch a homonym, where one name is used for two concepts. That stays a job for review, and the docs should not suggest otherwise.

### C5. `@prisma/cli` publishes a second copy of every schema that nothing names

`outputSchema` names `prisma/cli/…`, and `@prisma/cli` ships the same files under its own name. The ADR says the package "owning the command" exports the schema. `@prisma/cli` is bundled into `prisma` (`packages/prisma/tsdown.config.ts`), so `prisma` is what users install, and the compatibility check resolves the schemas from it. Choosing `prisma` is therefore right, and `output-conventions.md` records it. But the copy in `@prisma/cli` is a second published identity for each schema. No command list points at it, and it can only drift from the copy in `prisma` (the two packages build separately). The spec asked for both, but gives no reader for the second.

Suggestion: if no reader resolves schemas from `@prisma/cli`, stop exporting them there and drop the "(and `@prisma/cli`)" from the docs. If one does, name it in the spec.

### C6 (small). One item type breaks the new naming partition

`SkillsPackageJson` (`commands/skills/json.ts`) is one item inside `skills sync` and `skills list`, not a command's whole result. Under the partition this branch sets up, it is `SkillsPackageOutput`.

## Accepted as designed

- **Inlining.** Dropping `definitions` loses sharing between schemas and rules out recursive types; none exist, and the build fails if one appears. One correction to the comment in `result-schemas-lib.ts`: slice 2's check can resolve a local `$ref` into `$defs`. The real reason for inlining is that the generator points its references at draft-07's `definitions`.
- **Several commands share one type** (`postgres create` and `connection create`, `domain show` and `retry`, `version start` and `stop`, `project create` and `link`, `git connect` and `disconnect`, `env add` and `update`). Each command still gets its own schema file, so the compatibility check judges each one separately. A change to the shared type shows up as a break on both, which is accurate.
- **Session commands (`studio`, `service logs`) publish no schema** until the engine accepts `outputSchema` on them, recorded in `deferred.md`. When they do, their schema must accept `{}`, as ADR 0008 says. Add that to the `deferred.md` entry so it is not missed. `deploy` publishing none is right, because its result is Composer's (slice 5).
- **The generator is pinned to an exact version (2.10.0).** An upgrade that changes the output will appear as schema changes in the compatibility check, which is the right place to see it.

## Out of scope for this pass

Whether each schema matches each command's current output in detail, the test helper's reliance on a built `dist`, and build ordering belong to the code-review pass.
