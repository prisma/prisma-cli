# Output names

This is the one list of field names in the JSON output of `prisma`, for every command from all three repositories that build it: this one, prisma/orm and prisma/composer. It is kept here. [ADR 0008](../architecture/adrs/0008-what-scripts-may-depend-on.md) records why: one concept has one name in every command that reports it, so a script that learns a name once can read it anywhere. Before this list, `migration plan` called a migration's hash `migrationHash` and `migration list` called it `hash`.

How to use it:

- Before naming a field in a command's result, look for the concept here and use its name.
- A command that reports a concept not listed here adds the name in the same change. Take the name from the type in the code that owns the concept.
- When two commands, or two repositories, want different names for one concept, or one name for two concepts, settle it here first, then change the commands.

The engine's own names come first. They are kept by `@prisma/cli-engine` and published as JSON Schema files under `@prisma/cli-engine/schemas/` (see [output conventions](../product/output-conventions.md#the-command-list-and-json-schemas)). A reader must ignore fields it does not know, because a later 8.x release may add one.

## Envelope

The one object a result command prints under `--json`, and the `envelope` of a stream's `result` event.

| Name | Meaning | Where |
| --- | --- | --- |
| `formatVersion` | The version of the envelope, event and diagnostic shapes: `1`. Changes only in a major release | Every envelope; the `start` event |
| `ok` | `true`: the command did its job and `result` holds its answer. `false`: it could not, and `error` holds why | Every envelope |
| `commandId` | The command's path joined by dots, such as `project.list`. `help` (the command list, from `--help --json`) and `version` (from `--version --json`) are the engine's own ids. When the run reached no command, such as an unknown command, it is the words typed joined by dots, and names no command | Every envelope; every stream event; each command in the command list |
| `exitCode` | The process's exit code | Every envelope |
| `result` | The command's answer. Always an object; `{}` when there is nothing to report. Its shape is the command's own result schema | Envelope with `ok: true` |
| `error` | The diagnostic that stopped the command | Envelope with `ok: false` |
| `diagnostics` | Findings, each a diagnostic. Always present | Every envelope |
| `nextActions` | Suggested follow-up actions, each a next action. Always present. On a failure it repeats `error.nextActions` | Every envelope |

## Diagnostic

A finding, or the error that stopped a command.

| Name | Meaning | Where |
| --- | --- | --- |
| `code` | A stable dotted code, `NAMESPACE.SUBCODE`, listed in the [error reference](error-reference.md). An open set: a reader must expect new codes | Every diagnostic |
| `severity` | `error`, `warn` or `info` | Every diagnostic |
| `summary` | A one-line headline for people. Not promised | Every diagnostic |
| `why` | The immediate cause, for people. Not promised | When known |
| `nextActions` | Follow-up actions for this diagnostic. Always present, even if empty | Every diagnostic |
| `where` | The location it concerns: `path`, and `line` when known | When it applies |
| `meta` | Structured data about the failure, such as a server's `apiCode` and HTTP `status`, or a child's `exitCode` and `signal`. Its fields are listed per code in the error reference | When the code defines it |
| `docsUrl` | The address of the code's entry in the error reference | When an entry exists |

## Next action

| Name | Meaning | Where |
| --- | --- | --- |
| `kind` | What the action asks for: `run-command`, `open-url`, `user-choice`, `edit-file` or `done`. An open set | Every next action |
| `label` | What the action does, for people. Not promised | Every next action |
| `command` | One command to run | `run-command` actions |
| `commands` | Commands to choose between or run in order | When there are several |
| `url` | The address an `open-url` action sends the user to. Never put in `command` | `open-url` actions |
| `reason` | Why the action is suggested | Optional |

## Stream events

One JSON object per line, from a command that streams under `--json`.

### Fields on every event

| Name | Meaning | Where |
| --- | --- | --- |
| `kind` | The kind of event, from the table below. An open set: a reader ignores a kind it does not know | Every event |
| `commandId` | As on the envelope | Every event |
| `timestamp` | When the event was written, ISO 8601 UTC | Every event |
| `data` | The command's own extra data for the event, passed through by the engine. Its shape is the command's | Optional on every event the command reports |

### Kinds

| Kind | Meaning | Its own fields |
| --- | --- | --- |
| `start` | The first line of every stream | `formatVersion` |
| `result` | The last line of every stream | `envelope` |
| `step-started` | A step of the work began | `step`, optional `id`, `parentId` |
| `step-finished` | A step ended | `step`, `outcome` (`ok`, `failed`, `skipped` or `warning`), optional `id` |
| `progress` | How far a step has got | `completed`, optional `step`, `total` |
| `message` | Commentary for people | `severity` (`warn`, `info` or `verbose`), `text` |
| `output` | One line of output from a child process or tool | `source`, `channel` (`data` or `diagnostic`), `line` |
| `remediation` | A suggested action, reported while the command runs | `action` (a next action) |
| `endpoint` | An address the command made available | `name`, `url` |
| `status` | Something changed state | `subject`, `status`, optional `from` |
| `artifact` | A file the command produced | `path`, optional `description` |

### Event fields

| Name | Meaning | Where |
| --- | --- | --- |
| `envelope` | The run's envelope | `result` |
| `step` | The name of a step of the work | `step-started`, `step-finished`, `progress` |
| `id` | An identifier for the step, which `parentId` and `step-finished` can refer to | `step-started`, `step-finished` |
| `parentId` | The `id` of the step this one is part of | `step-started` |
| `outcome` | How a step ended | `step-finished` |
| `completed`, `total` | Units done, and units in all when known | `progress` |
| `severity` | How important the commentary is | `message` |
| `text` | The commentary, for people. Not promised | `message` |
| `source` | What produced an output line | `output` |
| `channel` | `data` for a line of the source's data, `diagnostic` for its commentary | `output` |
| `line` | One line of output | `output` |
| `action` | A next action | `remediation` |
| `name` | The name of an endpoint | `endpoint` |
| `url` | An absolute address | `endpoint` |
| `subject`, `status`, `from` | What changed state, its new state, and its old one | `status` |
| `path` | A file path. Not a command path: the command list uses `commandPath` and `groupPath` | `artifact`; a diagnostic's `where` |
| `description` | What a file is, for people | `artifact` |

## Command list

The `result` of `prisma --help --json`.

| Name | Meaning | Where |
| --- | --- | --- |
| `sharedFlags` | The flags every command except a server command takes, listed once | Result |
| `groups` | The command groups: `groupPath` and `brief` | Result |
| `commands` | The commands, sorted by path | Result |
| `groupPath` | A group's path as typed: `migration` | Group |
| `commandPath` | A command's path as typed: `migration status` | Command |
| `brief` | One line for people. Not promised | Group, flag |
| `kind` | `result`, `session` or `server`. An open set: the engine may gain kinds of command | Command |
| `summary` | The command's one-line summary for people. Not promised | Command |
| `maturity` | Its maturity level, on the ORM's scale: `ea` (Early Access), `preview`, `rc` (Release Candidate) or `ga`. `ga` when undeclared, which the compatibility check does not treat as a promise until levels are decided | Command, flag |
| `streams` | Prints a stream of events under `--json`, not one envelope | Command |
| `promisedEvents` | The event kinds a streaming command promises to print before it ends, such as `["endpoint"]` for `auth login`. Always present, `[]` when it promises none. Removing a kind is breaking | Command |
| `runsUntilStopped` | Runs until a signal stops it; being stopped is its normal end | Command |
| `maySpawn` | May start a child process | Command |
| `printsDocument` | Prints a document raw on stdout rather than data lines | Command |
| `takesSharedFlags` | Takes the `sharedFlags`. `false` for a server command | Command |
| `outputSchema` | The JSON Schema file of the command's result, as the owning package exports it, such as `@prisma/orm-toolchain/cli/init-output.schema.json` | Command, when declared |
| `flags` | The command's own flags | Command |
| `positionals` | The command's positional arguments, in order | Command |
| `exitCodes` | The codes from 4 to 99 the command declares: `code` and `meaning` | Command |
| `name` | A flag as typed (`--dry-run`), or a positional's name | Flag, positional |
| `type` | A flag: `string`, `number`, `boolean`, `enum` or `statement`. A positional: `string`. An open set: a reader treats an unknown type as a string | Flag, positional |
| `alias` | A flag's short form as typed: `-n` | Flag, when it has one |
| `values` | The values an `enum` flag accepts | Flag |
| `default` | The value a flag has when it is not given | Flag, when it has one |
| `arity` | How many values a `statement` flag takes | Statement flag |
| `optional` | Whether it may be left out | Flag, positional |
| `repeated` | Whether a flag may be given more than once | Flag |
| `negatable` | Whether a flag also takes a `--no-` form. A plain boolean flag does not | Flag |
| `variadic` | Whether a positional takes any number of values | Positional |
| `code`, `meaning` | A declared exit code and what it means | Exit code |

## Data lines

Data lines are not JSON, but scripts read them, so their conventions are listed here too; the rules are in [output conventions](../product/output-conventions.md#data-lines). Fields are separated by a tab. In each field the engine writes a backslash as `\\`, a tab as `\t`, a newline as `\n` and a carriage return as `\r`, and an absent value as an empty field.
