# Prisma CLI Error Conventions

## Purpose

This document defines how the CLI reports errors in human-readable and structured form.

Errors are part of the product surface. They are not implementation leftovers.

Use `cli-style-guide.md` for tone and presentation, and `output-conventions.md` for stream rules.

## Core Rules

A good CLI error must:

- say what failed
- identify the relevant boundary when it matters
- say what the user can do next
- fail closed around production

A bad CLI error:

- hides target context
- exposes raw internals instead of user meaning
- stops without a next step

## Taxonomy

### Expected Failure

An expected, explainable condition where the command cannot complete as requested.

Examples:

- invalid flags or conflicting arguments
- missing project context
- deploy target not allowed
- blocked protected action
- target CLI capability exists, but the current preview cannot support it yet

Expected failures should:

- have stable structured codes
- include actionable context
- return a structured envelope at the command boundary

### Operational Error

An OAuth `access_denied` callback during `auth login` is an expected authorization
refusal, reported as `AUTH.LOGIN_DENIED`, not `CLI.INTERNAL_ERROR`. It does not
create or clear stored sessions. The CLI suggests signing in again only if the
user intends to authorize access. Callback descriptions are not reflected into
diagnostics because they are untrusted input.
Both browser redirects and pasted callback URLs end login with that error;
an explicit denial must not reopen the paste prompt.

An expected external fault, not a product bug.

Examples:

- network timeout
- platform API unavailable
- permission or auth failure
- underlying runtime or build system failure

Operational errors may be translated into stable structured envelopes when that improves recovery, but they should not be disguised as programming bugs.

### Bug

An unexpected fault or invariant break where the system cannot reliably continue.

Examples:

- impossible branch reached
- unexpected `undefined`
- internal serialization or state invariant broken

Bugs should fail fast and preserve stack traces. Catch them only at the outermost boundary for crash formatting. At that boundary, `--json` runs still emit the standard error envelope with code `CLI.INTERNAL_ERROR` and exit code 1, and both output modes point at `prisma feedback` pre-filled with the failing command and error line (`--quiet` suppresses the human hint; expected failures never carry the feedback suggestion).

## Boundary Handling

- the site that detects a failure raises it as a structured error, already carrying its code and its next actions
- a structured error travels to the engine untouched; a command boundary does not catch one only to re-emit it under a different code
- an operational fault from a dependency (an API response, a child process) is raised as a structured error where it is recognized, with the underlying error kept as `cause`
- unknown errors should not be broadly wrapped into fake "expected" failures

## Human Error Shape

Without `--json` or `--format`, a failure is a human error on stderr with the
exit code below, whether stdout is a terminal, a pipe, or a file. A piped run
never switches to the JSON envelope on its own.

Human-readable errors should follow this shape:

1. first line: short summary plus stable code
2. relevant context such as project, branch, app, or deployment
3. why
4. fix
5. where when relevant
6. hint for `--log-level verbose` when helpful

A `why` that runs over several lines is indented on every line, each continuation line aligned under the text after `why: `.

Example:

```text
Build failed locally.

✗ Built       next build exited with code 1

Fix: Inspect the build output above, fix the error, and redeploy.
```

If the deployment starts but the app is not ready yet, list the deployment URL
and point to runtime logs without claiming a health-check result until the
platform exposes one:

```text
The deployment started, but the app is not ready yet.

This is usually a missing env var, a failed DB connection,
or a crash on startup.

See what happened
prisma app logs --deployment <id>

URL
https://cv-...
```

## JSON Error Shape

Under `--json`, a failure is the same envelope a success uses (see [output conventions](output-conventions.md#non-streaming-json-shape)), with `ok: false` and the error nested under `error`. A result command prints it as the one line on stdout; a command that streams prints it as the `envelope` of its closing `result` event. For example, `prisma project show billing-ap --json`:

```json
{
  "formatVersion": 1,
  "ok": false,
  "commandId": "project.show",
  "exitCode": 2,
  "error": {
    "code": "PROJECT.NOT_FOUND",
    "severity": "error",
    "summary": "Project not found",
    "why": "The project \"billing-ap\" does not exist in workspace \"Acme Inc\" or is not accessible.",
    "nextActions": [
      { "kind": "user-choice", "label": "Pass a project id or name from prisma project list." },
      { "kind": "run-command", "label": "prisma project list", "command": "prisma project list" }
    ],
    "docsUrl": "https://www.prisma.io/docs/cli/error-reference/PROJECT.NOT_FOUND"
  },
  "diagnostics": [],
  "nextActions": [
    { "kind": "user-choice", "label": "Pass a project id or name from prisma project list." },
    { "kind": "run-command", "label": "prisma project list", "command": "prisma project list" }
  ]
}
```

Rules:

- `ok` is always `false`, and `result` is absent
- `formatVersion`, `commandId` and `exitCode` are as on every envelope; `exitCode` is the process's exit code
- `error` is one diagnostic: the failure that stopped the command
- `diagnostics` holds any further findings reported with the failure, in the same shape; always present, even if empty
- `nextActions` repeats `error.nextActions`, so a reader finds next actions in the same place on success and failure
- `error.code` is a stable dotted `NAMESPACE.SUBCODE` string, listed in the error reference
- `error.severity` and `error.summary` are always present; `summary` is the short human-readable headline
- `error.why` explains the immediate cause when known
- `error.nextActions` is always present (empty when there are none). What used to be a free-text `fix` is the first action, a `user-choice`; recovery commands are `run-command` actions, and an address to visit is an `open-url` action, never a `command`
- `error.where` points to the relevant location when applicable
- `error.meta` is structured, not free-form prose — it is where a server's own error code and HTTP status belong
- `error.docsUrl` may be absent when no per-code doc exists yet
- absent optional fields are omitted rather than sent as `null`
- `summary`, `why` and each next action's `label` are text for people and are not promised; agents and CI should branch on `error.code` and the exit code, never on prose strings

A file a command writes for a program to read reports a failure in the same diagnostic shape. ADR 0008 records this for the run report's `failure`, which moves to it before 8.0.

## Error Codes

Every user-facing error carries a dotted `NAMESPACE.SUBCODE` code, assigned where the error is raised. The canonical registry of every code, with the condition that raises it, is [docs/reference/error-reference.md](../reference/error-reference.md); `pnpm check:error-reference` fails CI if a code in production source is missing from it.

Three rules govern codes:

- **A code names one situation.** A script branches on `error.code` and on each diagnostic's `code`, warnings and notes included, and the text is not promised. So when you add or review a code, list the situations that raise it and ask whether a script would act differently on any of them: a different fix, a retry, a prompt. If it would, each gets its own code. If it would not, one code is right. When the distinction comes from another system's answer, such as a Management API status and code, it is data in `meta` under the domain's one `*.API_ERROR` (see the third rule); situations the CLI itself tells apart each get a code. The object involved (which flag, which file, which resource) is detail for the summary and `meta`, not a reason for a separate code. A new kind of warning gets a new code, not a nearby one reused. A warning about a situation that already has an error code carries that code. Catch-alls such as `<GROUP>.USAGE_ERROR` passed two review rounds before this rule was written, and had to be split before 8.0 made codes stable (see [Codes removed before 8.0](../reference/error-reference.md#codes-removed-before-80)).
- **Assign at origin.** The site that detects the failure names the code. No boundary rewrites a code on the way out, and no code is built by concatenation — a code assembled from a prefix and a variable is a code the registry cannot list and a caller cannot rely on.
- **A server's code is data, not your code.** When a Management API request fails, raise the domain's registered `*.API_ERROR` and put the API's own code and status in `meta.apiCode` and `meta.status`. For a 5xx answer, [carry the status only](#errors-from-the-systems-below-the-api). A modelled code that is always raised from one API answer, such as `PROJECT.DELETE_BLOCKED` from a 400, carries that answer's `status` and `apiCode` the same way. A modelled code the CLI can also reach without an answer, such as a not-found found by looking a name up in a list, carries neither, because there is not always an answer to report.

Adding a code means adding its entry to the registry in the same change.

## Errors From The Systems Below The API

Many resources the CLI shows are kept by a system below the Management API: a custom domain and its certificate live in Foundry, a TXT record in DNS. When one of those systems fails, the failure reaches the user through the API and then the CLI. The rule for every layer is in the control plane's [Modeling errors across system boundaries](https://github.com/prisma/pdp-control-plane/blob/main/docs/ErrorsAcrossSystemBoundaries.md) (the link works once that document has merged). It is the one source; this section says only what the rule means for a command.

Will Madden, 2026-11-23: "Anytime we're modeling a resource which is maintained in a lower-level system like this, we should be treating this the same way." On why a failure happened: "This is not something we care about. We only care if we've been given instructions for the user or not."

Such a failure is one of three kinds. The CLI does not decide the kind, and does not sort failures by reading message text: the Management API has already decided, and the CLI reads the kind from how the API answers.

| Kind | How it reaches the CLI | What the command says |
| --- | --- | --- |
| Internal | A 5xx answer, or a resource that says it failed, with no detail | That the operation failed for reasons we are not sure about, and that the user can try again or contact support. Nothing from the answer is shown |
| Relayed | A field the API documents as holding a lower system's message, such as a hostname's `failureReason` (why a certificate failed) or `dnsDetail` (why its DNS was refused), often beside a modelled state. Also a 4xx answer from the Management API that the command has no handling for: the API writes its own error messages for its callers. Also a 5xx answer whose message the API documents as written for the caller, such as `build logs`' 503: "The CI provider is limiting requests, or did not answer. The message says when to retry" | The message as given. The command does not interpret it and adds no advice of its own, such as "fix it and retry" or "try again, it may work" |
| Modelled | A state, condition or error code the API defines for the case | The command's own message, with the specific thing the user must do |

A command may add a next action that follows from a field the API models, such as how to build again from a build's `source`, but never one drawn from the relayed message's text.

The reasoning: a user cannot act on an internal error, and printing it turns another system's internals into an interface nobody designed. The lower system knows more about its own refusals than the CLI does, so when it marks a message as fit for the user, passing it on unchanged gives the user something to act on without tying the CLI to that system's wording. A message of the CLI's own costs design and upkeep, and earns it only when the CLI knows exactly what the user must fix.

A command gives a failure handling of its own only when the API models it. It does not turn a lower system's fault, such as a hung job, into a state or message of its own: that fault reaches the user as a timeout or an internal failure.

For `service domain`, the modelled cases are the ones the API reports on the hostname: ownership not verified, DNS not pointing at Prisma, no live version, the service deleted, the hostname held elsewhere, and a limit reached on `retry`. A failed certificate is a modelled state that carries relayed detail: "Provisioning failed. The platform reported: …", and the platform's reason for refusing the hostname's DNS when it gave one. A failed certificate with no reason and a 5xx answer to one of these commands are internal. So is a failed platform update, where the command says only that the last update failed and is being retried. A resource the platform is still bringing up to date has not failed: the command says it is in progress, and a `wait` that times out in that state reports the state and adds that the user can contact support if it stays there.

Every command that raises an error from a Management API answer follows this section: a 4xx answer's message is relayed, and meta carries `status` and, when the API sent one, `apiCode`; a 5xx answer is internal unless the API documents its message for the caller, so the `why` says only that the request failed with that status, and meta carries the status alone. Code that throws a plain error for a command to wrap, such as the `service` commands' provider, throws an `ApiAnswerError` (`lib/management-api-error.ts`), whose message already follows the rule and which carries the meta. `packages/cli/tests/api-error-meta.test.ts` checks each site, and `service-logs.test.ts` checks `SERVICE.LOGS_FAILED`.

## Exit Codes

Every command uses these process exit codes. They are part of what a script may rely on, as [ADR 0008](../architecture/adrs/0008-what-scripts-may-depend-on.md) records:

| Code | Meaning |
| --- | --- |
| 0 | The command did its job, with or without warnings |
| 1 | An internal error: a bug in Prisma (`CLI.INTERNAL_ERROR`) |
| 2 | The command could not do its job: bad usage, bad config, a refusal, an error from a database or service |
| 3 | A prompt was cancelled (`CLI.PROMPT_CANCELLED`) |
| 4 to 99 | An outcome the command declares in its definition's `exitCodes`, of a command that did its job (`ok: true`): a check's finding, such as `db verify` finding drift, or a job done with a part a script must know about, such as Composer's `deploy` succeeding but failing to write its `--report` file |
| 130, 143 | Stopped by SIGINT (130) or SIGTERM (143). For a command that runs until stopped, such as `studio`, this is its normal end and the envelope says `ok: true`; if it fails while shutting down, the envelope says `ok: false` with its own error, and the code is still 130 or 143. Any other command stopped this way reports `ok: false` with `CLI.ABORTED`, whatever its handler did afterwards: a failure it reported after the signal is kept in `diagnostics`, and a plain exception thrown after it is kept there as `CLI.INTERNAL_ERROR` |
| the child's code | A command that starts a child process, when the child fails: `CLI.CHILD_PROCESS_FAILED`, with the child's `exitCode` and `signal` in `error.meta`. The child's code can be any number, so a reader branches on the error code, not the number |

A failure (`ok: false`) always exits 2; a script tells failures apart by `error.code`. A diagnostic of severity `error` always comes with a non-zero exit code. The command list (`prisma --help --json`) shows each command's declared codes.

A cancelled prompt exits 3, not 130: the user declined to answer, and the run did not receive a signal. A SIGTERM that arrives while a prompt waits for input still ends the run as a signal, with exit code 143 and `CLI.PROMPT_CANCELLED`. Agents and CI branch on the structured code (`CLI.PROMPT_CANCELLED`, `CLI.ABORTED`) as well as the exit code.

The envelope's `exitCode` is always the process's exit code. A second signal while a child process owns the terminal makes the process exit once the run has settled, with the code the run settled. A second SIGINT or SIGTERM with no child running ends the run at once, with exit code 130 or 143 and no envelope.

## Production Safety

Production-related failures should fail closed.

That means:

- do not guess production intent
- do not proceed when target resolution is unclear
- do not hide whether production changed

If a production action is blocked or fails, the output should make clear whether production stayed unchanged.

## Design Rule

Every error should help the user recover without opening another document first.

Custom-domain input errors preserve an explicitly supplied `--branch` in recovery
commands, even when validation fails before the service is selected. Recovery must
not silently switch a preview or staging request to production.

Custom-domain quota errors use the API's recovery hint when supplied. Without an API hint, the CLI keeps its advice to free an existing domain slot. The hourly limit of new certificates is a separate failure, raised by `service domain retry`: it requires waiting, and deleting a domain does not restore that budget.

If a condition is expected and actionable, document it as a structured failure. If it is a bug, do not hide it behind a fake user-facing success envelope.
