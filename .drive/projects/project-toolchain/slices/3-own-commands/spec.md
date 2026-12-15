# Slice 3: This tool's own commands follow ADR 0008

Part of the `prisma` tool's interface work (see `../../plan.md`). The engine part is done (slice 1); the compatibility check is slice 2. This slice brings the 63 commands this repository defines, plus the engine's 3 `telemetry` commands, in line with ADR 0008's rules for every result, and publishes each result's schema.

## Outcome

For every command of this repository: its `--json` result follows ADR 0008 rules 1 to 8, its data lines are written as fields the engine escapes, it declares the exit codes a script would act on, and the schema of its result is published and named in `outputSchema`, so the compatibility check holds it from then on.

## Decisions

1. **Three pull requests**, each reviewed and merged on its own:
   - **3a. Data lines as fields.** Every `stdout` presentation returns field arrays (the engine escapes them). `fieldLines` and the `row.join("\t")` sites go. No output changes unless a value contains a tab, newline, carriage return or backslash. Small and mechanical; it lands first.
   - **3b. Results follow the rules.** Per command, the result changes needed for rules 1 to 8: no `null` (rule 5), no sentences (rule 2), one name per concept across commands, recorded in `docs/reference/output-names.md` (rule 3), one kind of value per field (rule 4), named values for fixed sets (rule 6), one result type per command (rule 7), findings in `diagnostics` (rule 8). Data reported only in events moves into results (the deferred list: `service domain wait`, `service version promote`, `rollback`, `start`, `stop`, `delete`). Declared exit codes where a script would act differently (for example `service domain wait` timing out). Each break is recorded in `cli-breaks.json` once slice 2 merges.
   - **3c. Published schemas.** Each command's result type gets a JSON Schema file, generated at build from the TypeScript result type, exported from `prisma` (and `@prisma/cli`) as `cli/<command>-output.schema.json`, and named in the command's `outputSchema`. Generated, not hand-written, so it cannot drift from the code; a test validates each command's real `--json` output in the unit tests against its schema.
2. **An audit comes first.** Before 3b, a table of all 66 commands: current result fields, which rule each breaks, the proposed change, and the readers affected. It is the slice's working document and goes in this folder.
3. **Readers.** create-prisma reads `auth whoami`, `auth login`, `auth workspace list`, `auth workspace use`, `project list`, `project show` and `init`. Changes to those fields are listed for slice 6, which moves create-prisma to the published schemas; where a rename gains nothing for a reader, keep the name.
4. **Names.** A concept's name comes from the type that owns it (the Management API SDK for resources). The list pattern `{context, items[{name, id, status}], count}` is kept as the shape of a list, minus `status: null`.

## Done when

Each of 3a, 3b and 3c is merged with its drive code review fixed, the check from slice 2 passes against its recorded breaks, and `output-names.md` lists every name the results use.

## Out of scope

The ORM's and Composer's commands (slices 4 and 5), create-prisma (slice 6), which commands are GA (slice 8).
