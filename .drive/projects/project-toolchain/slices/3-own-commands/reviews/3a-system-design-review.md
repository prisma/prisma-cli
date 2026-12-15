# System design review: slice 3, part 3a (data lines as fields), and the slice 3 spec and audit

Pass: system design (architect lens), `/drive-code-review` § 3.

## Scope

- Branch `pippi-32/data-lines-as-fields`, range `origin/main...HEAD` (fetched 2026-12-15): `4ad7a2c6` (data lines as fields), `0466a677` (telemetry left as strings), `5287ed57` (spec, audit, plan).
- Expectations: `.drive/projects/project-toolchain/slices/3-own-commands/spec.md`, and ADR 0008 (`docs/architecture/adrs/0008-what-scripts-may-depend-on.md`): "What a script may depend on", "Rules for every result", "Data lines", "Schemas".
- Also read: `docs/product/output-conventions.md` ("Data Lines", "One-Time Secret Output"), `docs/reference/output-names.md` (the `printsDocument` row), the engine's `DataLine` and `printsDocument` (`packages/cli-engine/src/presentation.ts`, `commands.ts`), the audit (`audit.md`), and slice 2's decision that every `enum` and `const` in a schema is a closed set (branch `pippi-32/compat-check`). The repository has no `.drive/CODE-REVIEW.md`.

## Part 3a

### What it changes

Every `stdout` presentation of this repository's commands returns a list of fields per line, and the engine escapes and joins them. `fieldLines` stays but now returns fields. Two commands declare `printsDocument` instead: `build logs` and `bucket key create`. `bucket key create` also quotes a value that a dotenv parser or a shell would misread. The engine's own `telemetry` commands stay on strings until the next engine release (`deferred.md`).

The mechanical part is correct in shape: field arrays in place of `join("\t")`, one-value commands as one-field lines. Nothing to raise.

### Is the `bucket key create` dotenv block a document or data lines?

**A document. Declaring `printsDocument` is right, but the docs still class it as data lines.**

ADR 0008's "Data lines" section keeps output conventions' rules. Output conventions lists "A set of credentials" as one form of data lines: `NAME=value` lines to append to `.env`. Data lines are now fields that the engine escapes (`\\`, `\t`, `\n`, `\r`). A dotenv parser does not read those escapes: an escaped backslash in a secret would reach the `.env` file as two backslashes. So the dotenv block cannot be data lines under the engine's escaping. It is text in a format that has its own quoting rules, written as it is. That is what `printsDocument` declares, so the declaration matches the ADR's meaning: "A command that prints a document raw ... its lines are strings, written as they are."

What is missing:

- **Output conventions still lists the credentials form under data lines**, with plain `NAME=value`. It should move out of the data-line forms and say: such a command prints a dotenv document and declares `printsDocument`; a value a dotenv parser or a shell would misread is single-quoted, or double-quoted with shell escapes when it holds a single quote. That quoting is now what a script piping the command relies on, so it belongs in the documented promise, not only in a code comment.
- **This changes the command's output form.** ADR 0008 counts a change to `printsDocument` as breaking, and slice 2's check reports it as `command-prints-document-changed`. No release with a command list exists yet, so nothing is compared today. If one publishes before 3a merges, 3a needs a record entry. Mention it in the pull request.

### Is `build logs` a document?

**Its lines must be written raw, so `printsDocument` is the right mechanism. But "document" stretches to cover it, and the ADR should say what the word covers.**

A build log is text from a CI job, in no format of ours. Escaped as one field per line, a Windows path or tab-indented compiler output would be changed (`\` becomes `\\`, a tab becomes `\t`). So it cannot be data lines either. Before this branch it returned plain strings, so declaring `printsDocument` changes no output.

The typology question: `printsDocument` now covers a contract (`contract print`), a dotenv file and a CI log. Read cold, "document" suggests a structured file, and a log is not one. What the three really share is: stdout is text written as it is, not tab-separated fields. Two ways to settle it:

- Keep the name, and define it in ADR 0008's "Data lines" section and in output conventions: "a document is text in a format of its own (a contract, a dotenv file, a log), written as it is". This costs nothing, and is the recommendation.
- Rename the field (for example to `printsText`). `@prisma/cli-engine` 0.11.0 is not on npm yet (`latest` is 0.10.4), so the name is not published. But it is an engine change that the ORM uses for `contract print`, so it would need the engine release chain. Not worth that for a name.

Either way, the line "every result command either prints data lines or says why not" should read "prints data lines, prints a document, or says why it prints nothing".

## The slice 3 spec

The plan (3a, then 3b, then 3c), the audit coming first, and names taken from the type that owns the concept all fit ADR 0008. Five points:

1. **Keeping create-prisma's names "where a rename gains nothing for a reader" (decision 3) is not an exception ADR 0008 allows.** Rule 3 says one concept has one name in every command, settled in `output-names.md`. It has no mechanism for an exception. Its test is whether the name matches the rest of the results, not what renaming gains one reader. And before 8.0 is the only time a name can change. Suggested wording: "where the current name already follows rule 3, keep it, even if another name would read better". The audit applies the decision in a way that does break rule 3 (see the first audit point below).
2. **The order of create-prisma and the CLI release.** The audit notes that create-prisma's schemas use `NullOr`, so leaving out `auth whoami`'s and `project show`'s absent fields fails its parsing until slice 6 changes it. Slice 6 is planned after slices 4 and 5. If a CLI release carries 3b first, create-prisma breaks on that release: the failure the ADR's Context describes, where telemetry lost the error code silently. The spec should say that create-prisma accepts both forms before the release that carries 3b, or that 3b holds back those two commands until then.
3. **Open sets in the generated schemas (3c).** Slice 2's check treats every `enum` and `const` as a closed set, and an open set as a string with no `enum`. A TypeScript union of string literals generates an `enum`. So a set that a command means to keep open (the audit's point D: `database.status`, `build.state` and the others) must be typed `string` in the result type, with the known values in its description. Put that in 3c's decision, or 3c will publish closed sets that the API then breaks. 3c should also check that the schema generator emits only the keywords slice 2's comparison handles; otherwise every change to a command's schema is reported for a person to check.
4. **The engine's `telemetry` commands are in the slice, but changing them is an engine change.** The spec counts 66 commands, including the engine's 3 `telemetry` commands. 3a already deferred their data lines to the next engine release, and the audit proposes renaming `enableTelemetry` to `enabled` in 3b. Both need an engine release, which the ORM and Composer then have to adopt. The spec should say the telemetry changes ride the next engine release, and that the slice is done without them.
5. **Small differences from what 3a built.** Decision 1 says `fieldLines` goes; it stays, returning fields. The Outcome says every command's data lines become fields; `build logs` and `bucket key create` become documents instead. Update both lines.

## The audit (input for 3b): what contradicts ADR 0008

- **`auth workspace list` keeps `workspaceId` and `workspaceName` as "an exception in `output-names.md`".** Everywhere else a workspace is `workspace{id, name}`. Rule 3 allows no exceptions, and create-prisma has to change for slice 6 anyway, as it does for `whoami` and `project show`. Recommend `items[].workspace{id, name}`, listed for slice 6, with create-prisma accepting both forms first (spec point 2).
- **Point G finds four names for one idea, then keeps three.** It keeps `existing`, `alreadyInState` and `action`, and also says "Settle one name in `output-names.md`". Those two cannot both hold. `action: "created" | "linked"` says which of two things happened, so it is a different concept and can stay. But `existing` (the resource was already there) and `alreadyInState` (the version was already started or stopped) both mean "nothing needed to change". Either argue in the audit that they are two concepts, or pick one name.
- **Projects get two places in a result.** Point A puts a list's subject in `context.project`; point C puts it at the top as `project` in every other result. A reader of `project list` reads `.context.project`, and a reader of `postgres show` reads `.project`. Rule 3 is about one name; one name in two places costs a reader the same lookup. Pick one, or state the rule ("a list's subjects are under `context`, everything else at the top") in `output-names.md` so it is a decision and not a side effect.
- **Rule 2 is flagged without a change in three rows.** `build list` `errorMessage` is prose (rule 2), but the proposed change only leaves out absent fields. `feedback` `context` "repeats what the run already knows" (rule 2), but the proposal only leaves out nulls. `project rename` `previousName` is noted as "3 at most" with no decision. 3b should either change these or say why each stays.
- **`source` has five meanings.** The audit keeps `source` for "where a value came from" in `whoami`, an environment variable, a transfer recipient and a build, each with its own set of values. That is defensible as one concept. But `output-names.md` must then define it as one concept, with each command's set documented in its own schema, or a reader will take the build's `source` and the variable's `source` as the same set.

Consistent with ADR 0008, and worth keeping: removing `null` throughout, with a named field where a reader needs the reason (`reported: false`); one result type for `project env add` and `project show`; moving prose into diagnostics; event-only data moving into results; declaring exit codes only where a script would act differently (`service domain wait` timing out, `skills list` with an `outcome`); `whoami` keeping exit 0 when signed out; deleting the unused `types/auth.ts` result types.

## Out of scope for this pass

- Whether `dotenvLine`'s quoting is correct for every value (multi-line single-quoted values, the backslashes a dotenv parser keeps inside double quotes), and the tests for it: code review.
- Whether `output-conventions.md`'s new wording reads clearly to a contributor: documentation review.
