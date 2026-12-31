# Prisma CLI Output Conventions

## Purpose

This document defines how commands use stdout and stderr, and how they report success, progress, warnings, and structured data.

Use `cli-style-guide.md` for broader presentation rules. This document is the source of truth for stream behavior and structured output.

What a script may rely on in this output (paths, flags, exit codes, JSON, data lines) is recorded in [ADR 0008](../architecture/adrs/0008-what-scripts-may-depend-on.md). Where this document and that record disagree, the record wins and this document is corrected.

## Stream Model

The CLI follows one stream model:

- `stdout` is for machine-readable data only
- `stderr` is for human-oriented decoration and status

Human-oriented stderr output may include:

- command headers
- progress
- warnings
- automatic update notifications
- help text
- target context
- final human-readable success or failure summaries

Rules:

- never write machine-readable data to stderr
- never write decorative or human-only output to stdout
- when `--json` is active, stdout must contain only structured output

### Delegated child processes

Commands that declare `maySpawn` use the same format rules as every other command:

- in human mode, the child inherits stdin, stdout, and stderr
- in JSON mode, stdin remains inherited while the child's stdout and stderr are routed to the CLI's diagnostic stderr stream
- JSON stdout is one envelope, unless the command declares that it streams; then it is the event stream described under [Streaming JSON Shape](#streaming-json-shape), ending in one `result` event
- a non-zero child status is preserved as the process exit code and is represented by `CLI.CHILD_PROCESS_FAILED`, with `exitCode` and `signal` in `error.meta`; a child that exits 0 gives an envelope with `ok: true` and the result `{}`

This lets automation consume a command family's structured result without
having to parse the delegated tool's human output.

## TTY and Piped Behavior

The output format never depends on where stdout goes. Without `--json`,
`--format json`, or `--format markdown`, every run is human output: blocks
on stderr and the command's data lines on stdout, whether stdout is a
terminal, a pipe, or a file. JSON is only ever explicit.

```bash
$ prisma project list | cut -f2
proj_cm3x…
proj_k91…
$ curl "$(prisma service domain wait shop.acme.com)"
$ prisma project list --json | jq '.result.items[].id'
```

No widely used CLI switches to JSON when piped (gh, aws, kubectl, gcloud, az,
docker, supabase all keep their default format). A user who pipes a command
expects the same values they saw, in a form `head`, `cut`, `xargs` and `$(…)`
can take.

Interactive TTY behavior:

- human-oriented status and progress are visible on stderr
- stdout carries the command's data lines; when stdout and stderr are the same
  terminal, the data lines are not written, because the card on stderr already
  shows the same values
- header framing, alignment, and color may be used when they improve scanability

Non-TTY or piped behavior:

- stdout carries exactly the command's data lines (see [Data Lines](#data-lines)),
  with three exceptions: `--help` writes its help card to stdout, `--version`
  writes the bare version, and a delegated child process writes its own output
  to the stdout it inherits (see [Delegated child processes](#delegated-child-processes))
- stderr still carries the human blocks, without color or animation
- decorative output is suppressed
- prompts are not shown
- a failure is a human error on stderr and a non-zero exit code; `--json`
  turns it into a failure envelope on stdout

This keeps pipes, captures, and automation clean.

## Data Lines

Every command decides what its stdout carries in human format. The data lines
are what a script or a person piping the command wants: values another command
takes, with no labels, colour, or prose. Choose by what the command returns:

- **A list:** one line per item, its fields separated by a tab, in the order
  the human table shows them. The fields always include the value a
  follow-up command takes: the id, or the name where commands take a name.
  Every line has every field, so a script can read them by position: an
  absent value is an empty field, never the placeholder words the table
  shows. An empty list writes nothing.
- **A show:** one `key<TAB>value` line per field, keys in the order the card
  shows them. A field whose value is absent is left out, so a script tests
  for the key rather than for an empty value. A field that holds several
  values, each with fields of its own, writes one line per value with the
  key repeated and the value's fields tab-separated: `service domain show`
  writes `dns<TAB>CNAME<TAB>shop.acme.com<TAB>edge.prisma.build` for each
  DNS record, the same fields `service domain add` prints.
- **One value:** a command whose result is one value prints it bare, on its
  own line: a URL, a connection string, the id of a created resource. This
  follows `docker port` and `encore db conn-uri`.
- **No data:** a command whose only result is that it succeeded (logout, a
  delete, a stop) writes nothing to stdout. Its exit code is the result. Its
  presentation says why with `noDataLines(reason)`.

Values are written as plain text: a boolean is `true` or `false`, a time is the ISO 8601 timestamp, and nothing is padded or coloured.

A command gives each data line to the engine as a list of fields, and the engine writes it. In each field it escapes a backslash as `\\`, a tab as `\t`, a newline as `\n` and a carriage return as `\r`, so a value can never split a field or a line. It writes an absent field (`undefined` or `null`) as an empty field, and joins the fields with tabs. A line given as one string is written unchanged: commands from Prisma ORM and Composer return strings they have already escaped with their own helpers, and the engine must not escape them twice. Every command moves to fields before 8.0, and a later engine then refuses string lines.

Every command prints data lines, prints a document (below), or prints nothing with `noDataLines(reason)` saying why.

### Documents

A document is text in a format of its own, which the command writes exactly as it is, with no escaping. A command that prints one declares `printsDocument` in its definition; a command that prints one only when a flag is given, such as `migration graph --dot`, declares it on that flag. Its lines are strings; a line of fields from such a command is an engine error (`CLI.INTERNAL_ERROR`). Examples:

- `contract print` prints the contract.
- `build logs` prints the build's log lines.
- `bucket key create` prints a dotenv block: its four `S3_*` credentials as `NAME=value` lines, so the output can be appended to a `.env` file or read with a shell's `source`.

The dotenv block writes a value bare when both a dotenv parser and a shell read it unchanged (letters, digits and `_@%+=:,./-`). Any other value goes in single quotes, which both read literally, including a backslash, a tab or a newline. A single quote cannot appear inside single quotes, so a value holding one goes in double quotes, escaped for a shell. A shell reads that value correctly. A dotenv parser does too, unless the value also holds a backslash, `"`, `$` or a backquote: then it keeps the escaping backslashes and reads `\n` as a newline. S3 credentials hold none of these characters.

A single secret the command exists to hand over is a one-value result (see
[One-Time Secret Output](#one-time-secret-output)). List and show commands
never print secrets.

Data lines are a stable interface: change their fields or order only as a
breaking change. A script that needs more than the data lines uses `--json`.

## Automatic Update Notifications

The CLI may print an advisory update notification before normal command output
when all of these are true:

- stderr is a TTY
- `--json` is not active
- `--quiet` is not active
- CI is not detected
- `NO_UPDATE_NOTIFIER` is not set
- cached update-check state already shows a newer official `prisma`
  version

The notification is human-only stderr output. It must never be written to
stdout, must not change the original command exit code, and must not block the
original command on network discovery.

Recommended shape:

```text
Update available: prisma <current> -> <latest>
Run <package-manager command> to update.
```

The update command must name the published `prisma` package. When the CLI
cannot confidently infer the install context, link directly to the Prisma CLI
installation instructions instead of guessing a package-manager command:

```text
Update available: prisma <current> -> <latest>
See https://www.prisma.io/docs/orm/release-status#what-you-get-when-you-install-today for installation commands.
```

## Prisma 7 Client In A New App

`npm install prisma @prisma/client`, the Prisma 7 habit, gives a new app `prisma` 8 and Prisma 7's client. The CLI then prints a notice after normal command output:

```text
This project has Prisma 8 or later, which doesn't use @prisma/client: that package is Prisma 7's client. To set up Prisma ORM and install the packages it needs, run 'prisma orm init --target postgres --authoring psl' (or --target mongodb). After that, remove @prisma/client only if nothing in your code imports it.
```

It goes to the same stream as the out-of-date agent skills notice below, never changes the exit code, and is not conditioned on a TTY. When both apply, this one comes first. Under `--format markdown` it is a section on stdout:

```markdown

### Notice
This project has Prisma 8 or later, which doesn't use @prisma/client: that package is Prisma 7's client.
- Set up Prisma ORM and install the packages it needs: `prisma orm init --target postgres --authoring psl` (or `--target mongodb`)
- After that, remove `@prisma/client` only if nothing in your code imports it.
```

It appears when the nearest `package.json` at or above the working directory, within the repository, lists `@prisma/client` 7 and `prisma` 8 or later in `dependencies` or `devDependencies`. A project that uses Prisma 7 must never be told to replace its client, so any of these signs keeps the notice silent, in that package or, inside a workspace, in the workspace root or any member:

- an `@prisma/orm-*` dependency: Prisma ORM 8 is already set up
- `@prisma/prisma7` is listed, or `prisma` below 8, also through an `npm:` alias
- a `prisma7.config.*` file, or a `prisma.config.*` whose text mentions neither `definePrismaConfig` nor `$prismaConfig`, also in `.config/`; the file is read, never run
- a `prisma` field in `package.json`, or a script there that runs a command Prisma 8 doesn't have (`prisma generate`, `validate`, `format`, `migrate`, or `db pull`, `push`, `seed` or `execute`), runs Prisma 7's own CLI (`prisma@7`, `prisma7`), or passes `--schema` or `--config` to `prisma`
- `prisma/schema.prisma`, `schema.prisma` or `prisma/schema/`

It is also silent when that package's own `package.json` cannot be read. If a workspace member's `package.json` cannot be parsed, only the package itself is checked.

It is also silent under `--quiet`, `--json` / `--format json` and `--version`, in CI, and after `orm init`, which does what it asks. It does appear after `init`, `skills` commands, help and failed commands. It is not a diagnostic: those are a command's own findings, and this is about the project.

Unlike the skills notice, it has no off switch. Anyone it wrongly reaches has a lasting fix: remove the client if it is unused, or, to keep using Prisma 7, list its CLI as `@prisma/prisma7`, as the [upgrade guide](https://www.prisma.io/docs/guides/upgrade-prisma-orm/postgresql) says. A switch for each notice would be a cost to everyone who reads these docs.

## Out-Of-Date Agent Skills

The CLI prints one advisory line after normal command output when the agent skills copied into the project's harness skill directories do not match the Prisma packages the project has installed:

```text
Prisma agent skills are out of date (installed @prisma/orm-postgres 8.1.0, synced 8.0.0). Run: prisma skills sync
```

A project that has never been synced is reported the same way, with `synced none`. Like the update notification, this is human-oriented stderr output and must never change the command's exit code. Unlike the update notification it is **not** conditioned on a TTY: its main reader is a coding agent, which runs the CLI without one.

Under `--format markdown` the notice goes to stdout instead, because that format promises the whole run on one stream. It is the last section of the document, separated from the command's output by a blank line:

```markdown

### Notice
Prisma agent skills are out of date (installed @prisma/orm-postgres 8.1.0, synced 8.0.0).
- Sync agent skills: `prisma skills sync`
```

Under every other format the notice is stderr output and must never reach stdout.

It is silent when:

- the copies match the installed packages
- `--quiet` or `--json` / `--format json` is active
- `--version` is being invoked, matching the update notification
- `PRISMA_SKILLS_CHECK=0` is set
- CI is detected
- a `prisma.config.ts` on the discovered config chain sets `skills: { check: false }` — a repository-root config silences it for every subdirectory that does not override the key
- the project has run `skills sync --disable`, which records the opt-out in `.prisma/skills.json` at the skills anchor (the workspace root inside a workspace member, otherwise the directory the command runs in; see below)
- the command being run is itself a `skills` command

This notice covers every project whose install does not resync the skills. `skills sync` itself never edits the user's `package.json` or root `.gitignore`. The synced copies are ordinary files that git tracks like any other file in the repository. Sync removes the `*` ignore file an older CLI wrote into its copies, but leaves a `.gitignore` the user authored in place.

Which agents get skill copies is configuration, never detection: `skills: { agents: [...] }` in `prisma.config.ts` names them, each agent name mapping to its directory — `claude` (`.claude/skills`), `cursor` (`.cursor/skills`), `agents` (`.agents/skills`), `devin` (`.devin/skills`). An unknown name is a config error naming the known agents. When the field or the whole config is absent, the default is every known agent, so a harness adopted later finds the skills already in place. An empty list (`agents: []`, what `prisma init --skills=none` scaffolds) is a recorded choice, not an omission: sync writes nothing and answers `No agents are configured to sync skills for.`, `skills list` reports the same, and the staleness notice never fires. Narrowing the list also removes what an earlier sync wrote: a copy this CLI installed (its `SKILL.md` names an allowlisted package) in the directory of an agent the config no longer names is reported by `skills list` as orphaned and removed by the next sync, along with the `<agent>/skills` and `<agent>` directories when that leaves them empty; `agents: []` after a full sync therefore removes all four directories and answers `Removed 1 skill.`. A skill in those directories that this CLI did not write is never touched. A copy that a symbolic link makes the same directory as a copy sync keeps is not an orphan, and a directory that an agent's skills directory, or its parent, links to is never removed, so the link does not dangle. A skill directory that is a link to a copy this CLI wrote is kept as a link and written through; a link that is dangling or points at a directory without a `SKILL.md` is replaced by a copy, and its target is left alone; a copy that a link at any level puts inside an installed package's files (only its `skills/` directory when the project is itself inside that package), or under a `node_modules` directory in the project, is refused as not managed by this CLI and is never pruned. `prisma init` writes the section into a fresh `prisma.config.ts`; a config that already exists is never edited — init reports the exact snippet to add instead. init also adds `prisma` to `devDependencies` at the CLI's exact version when no dependency field declares it, so the scaffolded config's `prisma/config` import resolves after the next install. Sync, list, the staleness notice, and the `.prisma/skills.json` opt-out all read from one directory, the skills anchor. Inside a workspace member it is the workspace root: walking up from cwd, the first directory that declares a workspace (a `pnpm-workspace.yaml`, or a `package.json` with a `workspaces` field) is the anchor when its declared members include cwd or a directory cwd is inside. Like config discovery, the walk stops at the repository boundary (the nearest directory with a `.git` entry), and outside a repository it looks at cwd alone. Everywhere else — at the workspace root, in a directory the workspace does not list as a member, or outside any workspace — the anchor is cwd. The root is where the copies belong because the root's sync already collects skills from every member's installed packages; so a `skills sync` run in a member, including the postinstall hook a package manager runs there, writes the root's copies, and the notice in a member reads them. A member directory that is itself a symbolic link is not listed by the workspace's globs, so it is not a member and anchors at itself. The skills settings resolve over the config chain discovered from the anchor, upward to the repository boundary, or over the chain of the file `--config` names; a `skills` section in a member's own `prisma.config.ts` therefore has no effect, and `init` in a member scaffolds its config without one. `skills sync`, `skills list`, and an `init` whose skills sync runs report such a section with a `SKILLS.MEMBER_CONFIG_IGNORED` warning naming the root config to move it to; the staleness notice stays silent about it. Those commands still validate the config chain discovered from cwd, as every command that reads config does, so an invalid `skills` section in a member's config fails them even though it would have no effect. So the staleness notice and the skills commands agree on the directory and the governing settings from anywhere in the workspace. Run inside a member, `skills list` and `skills sync` also report, as `SKILLS.MEMBER_LEFTOVER` warnings (and `init` reports the postinstall kind), what an earlier CLI that kept skills in the directory it ran in may have left in the member: skill copies it stamped, a `.prisma/skills.json` opt-out the check no longer reads, and a postinstall script running `skills sync`. They remove nothing; each warning says what to delete. Every member's postinstall hook now syncs the same root, and package managers run those hooks in parallel. The runs write identical content, so the copies normally end complete; a run can fail when another removes the folder it is writing, which the hook's `|| exit 0` hides, and in a rare interleaving a copy can lose a reference file while its `SKILL.md` still reads as current, until the next version change rewrites it. The notice reads the config only when the discovered chain holds at least one file and the full agent set already looks out of date, and evaluates the chain at most once; discovery is stat-only until a file exists, so a project without a config never pays a TypeScript transpile, uses the default agent set, and leans on the postinstall hook as the primary resync trigger.

`Agent skills are up to date.` appears only when installed skills exist and are current — a project with nothing to sync never borrows that line. The three empty states each name themselves: `agents: []` answers `No agents are configured to sync skills for.`; a project with no allowlisted package installed answers `No Prisma packages with agent skills are installed.`; installed packages whose versions ship no skills at all (older releases without a `skills/` directory) answer `No Prisma dependencies in your project ship agent skills to sync.` from sync and `No Prisma dependencies in your project ship agent skills.` from list. The sync JSON result carries a `skills` array naming every skill the installed packages ship, so machine consumers can make the same distinction. `prisma init` reports it in its JSON `skills.outcome`, whose values are `synced`, `up-to-date`, `no-agents`, `no-packages`, `no-skills`, `failed`, and `skipped`; a `skipped` outcome that no flag explains carries a `reason`: `"workspace-member"` when the directory is inside a workspace member, whatever else governs it, so the step belongs at the workspace root, and otherwise `"governing-config"` when another `prisma.config.ts` on the discovered chain governs the directory, so the step belongs at the repository root. The JSON `postinstall` report carries the same field for the same cases, and keeps it, with `outcome: "skipped"` and `script: null`, when `--postinstall` in a workspace member adds only the `prisma` dev dependency and leaves the hook to the workspace root; its `dependency` field reports the dependency. A project where at least one installed package ships skills keeps the ordinary summaries even when another installed package ships none.

A target directory that already holds a `SKILL.md` this CLI did not write is `unmanaged`: sync refuses to replace it, reports each refusal as a `SKILLS.UNMANAGED_DIRECTORY` diagnostic and in the `refused` array of the JSON result, and `skills list` shows `unmanaged` in its State column. An unmanaged directory does not count as out of date — the staleness notice stays silent about it — but the human summary of `skills sync` and `skills list` names it instead of over-claiming: `Agent skills are up to date; 1 directory is not managed by this CLI.` A directory that merely exists without a `SKILL.md` is treated as absent and is written by the next sync.

## Human Output

Human-facing output should follow `cli-style-guide.md` and optimize for:

- clarity
- scanability
- obvious target context
- obvious next step

Human output patterns are shared across commands. If two commands perform the same kind of action, they must use the same structural pattern and differ only in nouns, values, and documented annotations.

### Plan-limit recovery

When a database operation returns the structured `planLimitReached`
discriminator, human output on stderr identifies the workspace plan limit,
states that it is not a Prisma outage, and prints the current plan and canonical
workspace upgrade URL when the subscription lookup succeeds. If that lookup
fails, the diagnosis remains `PLAN_LIMIT_REACHED` and the CLI gives generic
Prisma Console guidance without constructing a URL.

In `--json` mode, stdout contains one standard failure envelope. Its `error.meta` object always includes `workspaceId`, `blockedFeature`, `planName`, `usageBlocked`, and `upgradeUrl`; unavailable optional values are `null`. These `null` values change before 8.0: under ADR 0008 an absent value is left out. Agents and CI branch on these structured fields, not the human prose.

### Pattern Mapping

Current MVP commands map to patterns like this:

| Command | Pattern |
| --- | --- |
| `version` | `show` |
| `feedback` | `show` (send confirmation card) |
| `auth login` | `mutate` |
| `auth logout` | `mutate` |
| `auth whoami` | `show` |
| `auth workspace list` | `list` |
| `auth workspace use` | `mutate` |
| `auth workspace logout` | `mutate` |
| `project list` | `list` |
| `project show` | `show` |
| `git connect` | `mutate` |
| `git disconnect` | `mutate` |
| `branch list` | `list` |
| `database list` | `list` |
| `database show` | `show` |
| `database create` | compact mutate stderr + raw secret stdout + JSON envelope |
| `database delete` | `mutate` |
| `database connection list` | `list` |
| `database connection create` | compact mutate stderr + raw secret stdout + JSON envelope; with `--service`, `mutate`, and the secret is never printed |
| `database connection delete` | `mutate` |
| `bucket list` | `list` |
| `bucket create` | `mutate` |
| `bucket delete` | `mutate` |
| `bucket key list` | `list` |
| `bucket key create` | compact mutate stderr + S3 env-block stdout + JSON envelope |
| `bucket key delete` | `mutate` |

No current MVP command uses `verify` or `inspect`, but new commands must still choose one existing pattern rather than inventing a new one casually.

`auth logout` reports the number of ended workspace sessions in its success
summary, not as a second `ended` field. The structured result retains
`endedCount` and `workspaceIds` for automation.

### Workspace session identity

`auth login --ui-context prisma-plugin` changes only the browser completion
guidance for an invocation started by the Prisma plugin. Its success page says
“You’re connected to Prisma. Return to your ChatGPT conversation.” Its failure
page says “Sign-in couldn’t be completed. Return to your ChatGPT conversation to
try again.” The plugin completion page omits the skills-install command.
Omitting the flag preserves the terminal guidance and skills-install prompt.
The only accepted explicit value is `prisma-plugin`; other values fail argument
validation before login starts. The context is never inferred or stored and
does not change OAuth, consent, scopes, credential storage, or terminal output.

Each `auth login` authorizes one workspace and stores one local session. Two
sessions can belong to different Prisma users. `auth workspace list` shows the
sessions authorized on this machine. It is not the full list of workspaces the
user can see in Console.

Human output shows the user next to every workspace session: the email when it
is known, then the name, then the id. Selection prompts show the same identity.
A table renders the standard unknown-value marker when no identity is known,
and a prompt leaves it out.

The plain stdout rows of `auth workspace list` carry the table's four columns,
tab-separated: workspace, user, id, status. The user and the status are empty
fields when absent, so scripts can read the columns by position.

Structured output carries a nullable `user` object on every item, and `context.scope` is `"local-sessions"`. The `null` values here change before 8.0: under ADR 0008 an absent value is left out.

```json
{
  "context": { "scope": "local-sessions" },
  "items": [
    {
      "workspaceId": "workspace_123",
      "workspaceName": "Acme Inc",
      "user": { "id": "usr_123", "email": "developer@example.com", "name": null },
      "current": true,
      "expiresAt": "2026-08-19T09:10:49.000Z"
    }
  ]
}
```

`user` is `null` when neither stored metadata nor token claims name a user. A
user field is `null` when it is unknown. Tokens never appear in any output.

The CLI reads the workspace name and the user from one best-effort `/v1/me`
request at login and stores them with the session. Sessions saved before this
existed get the same lookup once, from `auth workspace list` and the
`auth workspace use` picker. `auth workspace use <workspace>` is a local switch:
it looks metadata up only when the argument matches no stored session. Logout
never waits for a lookup.

### One-Time Secret Output

Commands that create one-time-view secrets print the secret bare in the human card and write the raw value to stdout. The card is the only place an interactive user ever sees the secret — when stdout and stderr render to one screen the stdout mirror is skipped, so masking the card would hide the secret from everyone including its owner (operator ruling, 2026-08-26). The stdout line is machine-readable output for pipes and redirection.

Rules:

- show the bare secret in the human card on stderr
- write exactly one raw secret value per successful create command to stdout
- do not wrap the stdout secret in labels such as `DATABASE_URL=`
- the exception is a set of credentials used together, such as a bucket key's access key id, secret and endpoint: write them as a dotenv document (see [Documents](#documents))
- use `--verbose` for human metadata such as resource ids; keep generated names and opaque ids out of default human output unless they are the user-selected target
- `--quiet` suppresses successful human stderr output and still writes the raw secret to stdout
- list and show commands must never print or return secret values
- in `--json`, include the secret exactly once in the result object
- when one credential comes as two URLs, such as a Prisma Postgres connection's pooled and direct URLs, stdout gets the one an app connects with, and the card and `--json` show both, each once

### Shared Patterns

#### `list`

Use for commands that retrieve and display a collection of items.

Structure:

```text
<command> → Listing <object-plural> for the <parent scope>.

│  <parent-key>:   <parent-value>
│  ⚬ <item-noun>:  <item-label> (<annotation>)
│  ⚬ <item-noun>:  <item-label>
│
│  Read more       <docs-link>
```

Rules:

- the title uses a present participle such as `Listing`
- the first row in the card is the parent scope
- each list row uses `⚬` and repeats the same item noun
- `project list` may render a compact name/id table instead of bullet rows because project errors and recovery commands use ids as stable handles
- annotations are limited to one per row and use:
  - `(active)` for current context
  - `(default)` when the command defines a default item
- `build list` may print, under its table and in text output only, why one failed build failed: the newest that no newer listed build of its branch replaced
- human output prefers display labels over opaque ids
- empty lists render a single dim sentence in the item area such as `No projects found.`

In `--json`, all list commands use this result shape:

```json
{
  "context": {
    "<parent-key>": "<parent-value>"
  },
  "items": [
    {
      "name": "<label>",
      "id": "<identifier>",
      "status": "active"
    }
  ],
  "count": 1
}
```

`status` may be `"active"`, `"default"`, or `null`. The `null` changes before 8.0: under ADR 0008 an absent value is left out.

#### `show`

Use for commands that display one resource or one current context.

Structure:

```text
<command> → <description>.

│  <key>:    <value>
│  <key>:    <value>
│
│  Read more  <docs-link>
```

Rules:

- use a flat aligned key-value card with no bullets
- keys use the accent color and values use the default foreground unless status coloring applies
- values print bare; a secret the command exists to hand over is never masked (operator ruling, 2026-08-26)
- human output prefers display labels, URLs, and statuses over opaque ids

#### `mutate`

Use for commands that change local or remote state.

Structure:

```text
<command> → <description>.

│  <context-key>:  <context-value>
│  <context-key>:  <context-value>
│
│  Read more       <docs-link>

◇ <operation description>...
✔ Applied <N> operation(s)
  <detail line>
```

Rules:

- the header card shows execution context
- the body uses `◇` while describing the operation and `✔` or `✘` for the final summary
- detail lines are indented two spaces below the summary
- warnings may follow the operation block when they materially affect the next user action

#### `verify`

Use for commands that validate state without changing it.

#### `inspect`

Use for commands that read and display external system state without validation side effects.

### Recommended Shape

For most human-facing commands in TTY mode:

1. compact command header
2. one blank line
3. body content such as fields, rows, trees, or progress
4. next useful commands when relevant

For mutating commands:

1. short progress lines for long-running work
2. final success or failure block
3. key resource context
4. next useful commands

For list commands:

- use scan-friendly rows
- keep ordering stable
- show the fields a user needs to act next

For show commands:

- use a compact field/value block
- identify the resource clearly

Human output should:

- use symbols rather than emojis
- prefer relative paths when a path is explanatory text
- keep ceremony low
- reserve banners for first-run flows such as `auth login`
- keep header metadata compact and aligned
- avoid placeholder rows for unknown values

Recommended header shape for a bound Project:

```text
project show → This directory is linked to the following platform project.

│  local repo  ~/code/apple
│  platform    Edith / orange
│
│  → https://prisma.build/edith/orange
```

Recommended recovery shape for an unbound Project:

```text
project show → This directory is not linked to a Prisma Project.

│  workspace:  Acme Inc
│  project:    Not linked

Next steps:
- Link an existing Project you choose: prisma project link <id-or-name>
- Create a new Project: prisma project create billing-api
```

Rules:

- use a dim left rail such as `│`
- use accent color for keys and default text for values
- show only metadata that is relevant to the current invocation
- include `Read more` when a stable repo doc reference exists
- prefer display labels in default human output and keep opaque ids in JSON unless a later verbose mode explicitly asks for them
- do not expose agent-only reasoning in human output when a clear status and next step is enough
- for bound `project show`, show the local repo, platform project label, and Project URL instead of the internal resolution source
- keep explicit recovery examples when a command has a distinct not-linked or setup-required state

Recommended summary lines:

```text
✔ Project resolved
✘ Authentication required [AUTH_REQUIRED]
```

Rules:

- success and failure summaries should be easy to spot
- stable error codes should remain visible on human failures
- next steps may appear after the summary block when they materially help recovery or continuation

Recommended tree shape for nested or hierarchical output:

```text
✘ contract
├─ ✘ table user
│  └─ ✔ primary key: id
```

## Target Context Must Be Visible

When a command acts on a project, branch, app, or deployment, the output should make that resolved target visible.

Examples:

- `app deploy` should state the resolved target that matters in the current slice
- first local `app deploy` binding should make the Project choice explicit before work begins
- subsequent `app deploy` calls should use a compact target header such as `Deploying ./j1 to j1 / main / j1`
- `app logs` should state the deployment it resolved
- `app list-deploys` should state which app or branch is being listed

The CLI must not make users guess which target a command acted on.

For `app deploy`, Project setup is a one-time local binding surface, not a
per-run summary. If no Project is resolved in interactive mode, ask which
Project the directory should use with an arrow-key selection prompt. The picker
lists existing Projects, then `Create a new Project`, then `Cancel`; do not add
a manual id/name entry to the picker. If the user chooses to create a Project,
prompt for a Project name using the package/directory name as an editable
suggestion. Once `.prisma/local.json` has been written, retries and later
deploys should feel like deploys, not setup.

After setup, keep the confirmation compact:

```text
✔ Linked "./my-app" to Project "Acme Dashboard"
Saved .prisma/local.json

Deploying to Acme Dashboard / feat-login / my-app

Detected Next.js
│  framework:  Next.js
│  runtime:    HTTP 3000

? Customize build settings? No
```

Deploy progress should describe phases without claiming runtime success before
health is known. Do not print `Status: running` or `Deployment is running at ...`.
Use short stage copy such as `Building locally...`, `Built <size>`,
`Uploading...`, `Uploaded`, `Deploying...`, and `Deployed`.
On success, print `Live in <duration>`, the URL on its own line, and
`Logs   prisma app logs`.
Human deploy output is stderr; `--json` is the machine-readable stdout path.

Deploy result rows use one compact style: labels start two spaces from the left
margin and values align in one column. Avoid repeating a full Workspace /
Project / Branch / App / Framework / Runtime table in the setup path unless a
future command needs that extra detail.

## Action and Data Commands

Action commands and data commands follow the same stream rules, but not every command needs the same stdout behavior.

- action commands produce no stdout payload unless `--json` is requested
- data commands write their data lines to stdout (see [Data Lines](#data-lines))
- in human TTY mode, both kinds may still show status and next steps on stderr

For automation, commands should prefer explicit `--json` rather than relying on human stderr output.

`--quiet` suppresses successful human output and should not hide actionable failures. `--quiet`, `--verbose` and `--log-level` change human output only: they never change JSON output, and a stream under `--json` carries every event whatever the log level.

## `--json`

Every command except a server command supports `--json`. A server command, such as `lsp`, speaks its own protocol on stdin and stdout, such as the Language Server Protocol. `--json` or `--format` on it is a usage error, `CLI.INVALID_ARGUMENTS` with exit code 2, reported in human form on stderr, because stdout belongs to the client program.

Rules:

- JSON mode is explicit
- stdout must contain only JSON
- no human prose may be mixed into stdout in JSON mode
- human-oriented decoration should be suppressed in JSON mode
- an absent value is left out, never `null` and never a placeholder string; an empty collection the command computed is `[]`, and one it did not compute is left out; where a reader needs to know why a value is absent (unknown, or not applicable), a field with named values says so
- a result is always an object, never a bare array, string or `null`; a command with nothing to report returns `{}`

ADR 0008 lists the other rules each command's result follows: one name for one concept (see [output names](../reference/output-names.md)), one result type per command, and findings in `diagnostics` rather than in the result.

## `--format markdown`

`--format markdown` renders the same blocks a command describes for human output as plain Markdown: a summary line, `label: value` rows, GFM pipe tables, bullet lists, nested bullets for trees, and fenced code for drawings, followed by `### Next` for the suggested next actions and `### Diagnostics` for any findings. It exists for an agent that reads CLI output as text rather than parsing JSON: every value is labelled, nothing is padded, wrapped, aligned, or coloured, and no tokens go to envelope keys. Every part of the run's output — blocks, next actions, diagnostics, structured errors, help, `--version`, and live events — lands on stdout, and the engine writes nothing to stderr. The notices about [Prisma 7's client in a new app](#prisma-7-client-in-a-new-app) and [out-of-date agent skills](#out-of-date-agent-skills) follow the same rule: under this format each is a trailing `### Notice` section on stdout rather than stderr output. The format is only ever explicit: without `--format markdown` or `--json`, a terminal and a pipe both get human output.

A script may rely on three parts of the Markdown output: an error starts with a line `[error] CODE: summary`, and the headings `### Next` and `### Diagnostics`. The rest is human text and may change; a reader that needs fields uses `--json`. Markdown output does not include the command's data lines.

## Non-Streaming JSON Shape

A result command (`defineCommand`) that does not declare that it streams prints exactly one JSON object on stdout under `--json`, on one line: the envelope. It prints none of its events. A failure before its handler runs (a usage error, an unknown flag, a missing sign-in) prints the same single envelope. So does a run that reaches no command, such as an unknown command, `--version` or a retired command path.

```json
{
  "formatVersion": 1,
  "ok": true,
  "commandId": "project.list",
  "exitCode": 0,
  "result": {},
  "diagnostics": [],
  "nextActions": []
}
```

The fields, always in this order:

- `formatVersion` is the version of the envelope, event and diagnostic shapes. It is `1`, and changes only in a major release.
- `ok` is `true` when the command did its job and `result` holds its answer. It is `false` when the command could not: `result` is absent and `error` holds one diagnostic. A finding the command exists to report, such as drift found by a check, is part of its answer: `ok` stays `true`, and the command exits with the code it declares for that finding.
- `commandId` is the command's path joined by dots, such as `project.list`. `prisma --help --json` uses `help`, and `prisma --version --json` uses `version`. A run that reached no command, such as an unknown command, reports the words typed joined by dots, which name no command.
- `exitCode` is the process's exit code. See [error conventions](error-conventions.md#exit-codes).
- `result`, when `ok` is `true`, is the command's answer. It is always an object, and `{}` when there is nothing to report.
- `error`, when `ok` is `false`, is the diagnostic that stopped the command, in the shape [error conventions](error-conventions.md#json-error-shape) describes.
- `diagnostics` holds the command's findings, each in the same diagnostic shape. Always present, even if empty.
- `nextActions` holds the suggested follow-up actions. Always present, even if empty. On a failure it repeats `error.nextActions`.

Human-readable guidance that matters to automation should also be represented in structured fields, not only on stderr.

A next action has this shape:

```ts
type NextAction = {
  kind: "run-command" | "open-url" | "user-choice" | "edit-file" | "done"
  label: string
  command?: string
  commands?: string[]
  url?: string
  reason?: string
}
```

`kind` is an open set: a reader must expect new kinds. `label` is text for people and is not promised. An address to visit is an `open-url` action with `url`, never a `command`.

Use `user-choice` when the next move requires the caller or user to choose a target. Do not encode local package names, directory names, or nearby matches as a selected target; put them in command-specific suggestion fields instead.

## Streaming JSON Shape

A command prints a stream of events under `--json` only when its definition says so. It streams for one of two reasons: it runs until stopped, or a reader needs something from it before it ends. These commands stream:

- a result command declared with `streams: true`, because a reader needs something before it ends: `auth login` and `git connect` report the address the user must visit as an `endpoint` event while they wait, and ADR 0008 names Composer's `deploy`
- a result command declared with `runsUntilStopped: true`, which runs until a signal stops it, such as Composer's `dev` without `--detach`
- every session command (`defineSessionCommand`), such as `studio` and `service logs`

A stream is one JSON object per line. The first line is a `start` event carrying `formatVersion`, so a reader can check the format before reading on. The last line is a `result` event holding the envelope under the key `envelope`. The lines between are the command's events. A failure before the handler runs, such as a usage error, prints a stream too, so a reader of a command always gets one form.

```json
{"kind":"start","formatVersion":1,"commandId":"deploy","timestamp":"2026-12-15T09:00:00.000Z"}
{"kind":"message","severity":"info","text":"Building locally...","commandId":"deploy","timestamp":"2026-12-15T09:00:01.000Z"}
{"kind":"result","envelope":{"formatVersion":1,"ok":true,"commandId":"deploy","exitCode":0,"result":{},"diagnostics":[],"nextActions":[]},"commandId":"deploy","timestamp":"2026-12-15T09:00:42.000Z"}
```

Required conventions:

- one JSON object per line
- every event has `kind`, `commandId` and `timestamp` (ISO 8601 UTC)
- the first event is `start` and the last is `result`
- `kind` is an open set: a reader ignores a kind it does not know
- promised: those fields, the `result` event, the shape of each kind of event, and the event kinds a command lists in its `promisedEvents` declaration, which it prints before it ends (`auth login` and `git connect` declare `["endpoint"]`); removing a kind from it is a breaking change; not promised: which other events appear, how many, or in what order, because that follows how the command is built inside
- a second SIGINT or SIGTERM with no child process running ends the run at once: no `result` event (and, for a command that does not stream, no envelope) is printed, and the exit code is 130 or 143
- changing whether a command streams is a breaking change
- a command that does not declare that it streams prints a single envelope, not a stream

The event kinds and their fields are listed in [output names](../reference/output-names.md#stream-events).

A command that runs until stopped ends normally when SIGINT or SIGTERM stops it: its envelope says `ok: true`, and the exit code is 130 for SIGINT or 143 for SIGTERM. When a stop ends its handler with the abort, its result is `{}`, so its result schema must accept `{}`. If it fails while shutting down, its envelope says `ok: false` with its own error, and the exit code is still 130 or 143. Any other command stopped by a signal did not finish its job: its envelope says `ok: false` with `CLI.ABORTED` and the same exit code, whatever its handler did afterwards; a failure it reported after the signal is kept in `diagnostics`.

In human mode, `app logs` is a special case: raw app log lines are the primary streamed payload and go to stdout so they can be piped or redirected. CLI context, status, decoration, and errors stay on stderr.

## The Command List and JSON Schemas

`prisma --help --json` prints one envelope, with `commandId` `help`, whose `result` lists the commands as data. Run on a group or a command (`prisma project --help --json`, or a bare group such as `prisma project --json`), it lists only that part. The result has three fields:

- `sharedFlags`: the flags every command except a server command takes, such as `--json`, `--format`, `--quiet` and `--help`, listed once rather than on every command
- `groups`: each group's `groupPath` and `brief`
- `commands`: for each command, its `commandPath`, its `commandId` (as on the envelope), its `kind` (`result`, `session` or `server`), its `maturity`, whether it streams, the event kinds it promises (`promisedEvents`), whether it runs until stopped, may start a child process, prints a document, and takes the shared flags, its result schema file (`outputSchema`) when it declares one, its flags, its positional arguments, and the exit codes from 4 to 99 it declares

Each field is listed in [output names](../reference/output-names.md#command-list). Summaries and briefs are help text, written for people, and are not promised. A command's `kind`, and a flag's and a positional's `type`, are open sets: a reader treats an unknown flag type as a string. A plain boolean flag takes no `--no-` form; a flag that does is listed with `negatable: true`.

The engine ships its JSON Schemas (draft 2020-12) as files, so a reader in any language can read them without running code:

- `@prisma/cli-engine/schemas/envelope.schema.json`: a bare envelope, or the `envelope` of a stream's `result` event
- `@prisma/cli-engine/schemas/stream-event.schema.json`: one line of a stream
- `@prisma/cli-engine/schemas/diagnostic.schema.json`: one diagnostic
- `@prisma/cli-engine/schemas/command-list.schema.json`: the `result` of `--help --json`

The same four documents are exported as values from `@prisma/cli-engine/schemas` (`envelopeSchema`, `streamEventSchema`, `diagnosticSchema`, `commandListSchema`). They accept fields they do not declare, because a later 8.x release may add one, and accept any value in the open sets: a diagnostic's `code`, a next action's `kind`, and an event's `kind`. Each command's own result schema is a JSON Schema file that the package owning the command exports, such as `@prisma/orm-toolchain/cli/orm-init-output.schema.json`, and the command list names it in `outputSchema`. This repository's commands publish theirs from both `prisma` and `@prisma/cli`, and each package's `outputSchema` names its own copy, because an install of one holds no other: `prisma/cli/project-list-output.schema.json` from `prisma`, `@prisma/cli/cli/project-list-output.schema.json` from `@prisma/cli` (the `prisma-cli` binary). Each is generated at build from the command's named result type, so it cannot drift from the code: every field's doc comment becomes its description, a field holding platform text for people says it is not promised, a set of values the Management API owns is a plain string, and objects accept fields a later release adds. The unit tests check each command's real `--json` output against a closed copy of its schema, so a field the type does not declare fails, and fail when a schema uses a field name that is not in the first column of the "Command results" tables in [output names](../reference/output-names.md). They cannot tell whether a listed name is used for the concept the list gives it; that stays a job for review. `deploy` prints Composer's deploy result and names Composer's schema, `@prisma/composer-cli/cli/deploy-output.schema.json`. The engine's `telemetry` commands name the engine's: `@prisma/cli-engine/cli/telemetry-status-output.schema.json`, and the same for `telemetry-enable` and `telemetry-disable`. The session commands `studio` and `service logs` publish a schema for their result, which is `{}`. Every mounted command names a result schema except `lsp`, a server command that prints no envelope; `packages/cli/tests/output-schema-coverage.test.ts` fails when another names none.

## Data Conventions

- ids are opaque and stable
- URLs are absolute
- timestamps are ISO 8601 UTC
- branch names are returned exactly as resolved when the command resolves a branch
- app names are returned exactly as resolved when the command resolves an app
- list results are newest first unless the command says otherwise

## Example Success Payload

`prisma project list --json`, run in a directory not linked to a Project:

```json
{
  "formatVersion": 1,
  "ok": true,
  "commandId": "project.list",
  "exitCode": 0,
  "result": {
    "context": { "workspace": "Acme Inc" },
    "items": [
      { "name": "billing-api", "id": "proj_cm3x8b2k10001", "status": null }
    ],
    "count": 1,
    "localBinding": null
  },
  "diagnostics": [],
  "nextActions": [
    {
      "kind": "user-choice",
      "label": "Ask the user whether to link an existing Project or create a new one",
      "commands": ["prisma project list", "prisma project link <id-or-name>"],
      "reason": "This directory is not linked to a Prisma Project. Project list shows available Projects, but none is selected for this directory."
    },
    {
      "kind": "run-command",
      "label": "Link the chosen Project",
      "command": "prisma project link <id-or-name>",
      "reason": "Linking writes the durable local Project binding for this directory."
    },
    {
      "kind": "run-command",
      "label": "Create and link a new Project",
      "command": "prisma project create <name>",
      "reason": "Use this when the user wants a new Prisma Project instead of an existing one."
    }
  ]
}
```

The `null` values in this result change before 8.0: under ADR 0008 an absent value is left out.

## Design Rule

Delegated commands must support installed Windows `.cmd` shims as well as
native executables and POSIX shebang scripts. The host uses cross-spawn for
platform-specific resolution and argument escaping; callers still pass a
command and argument array, not a shell command string. Human stdio inheritance,
structured diagnostic forwarding, and child exit status remain unchanged.

Human output and JSON output should describe the same underlying model.

The CLI should never require users or agents to learn different meanings for the same command.

Human output should stay optimized for people. JSON should carry the same model
with enough explicit structure for agents to recognize stop points, user-choice
moments, and safe recovery actions.
