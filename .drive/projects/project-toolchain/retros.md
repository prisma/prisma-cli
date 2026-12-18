# Retros

## 2026-12-18: final retro at project close

**Trigger:** mandatory final retro at project close.

**What happened.** The project's first pass brought every command's results in line with ADR 0008, and left catch-all codes in place or added new ones: this repository kept `<GROUP>.USAGE_ERROR` for every kind of bad input in each command group (prisma/prisma-cli#455; the slice's reviews never mention them), and in the ORM `CLI.INIT_WARNING` and `CLI.INIT_NOTE` for every `prisma orm init` warning and note, and `MIGRATION.PLANNER_WARNING` for every planner warning, with undocumented refusal reasons (prisma/orm#31446). Both pull requests passed a system-design review and a code review. The catch-alls were found only later, when the version policy page was written to promise that a script can tell outcomes apart by code, and were split in prisma/prisma-cli#482 and prisma/orm#31488, on the last day before 8.0's freeze.

**What was supposed to happen.** ADR 0008 says a script relies on `error.code` and each diagnostic's `code`. A code that covers several situations defeats that, so the first review should have refused it.

**Root cause.** No document the implementer or the reviewers read said that a code must name one situation. The error conventions had two rules for codes ("assign at origin" and "a server's code is data") and neither covers granularity. The reviewers checked the change against the written rules, and the change met them. The rule existed only as an assumption behind ADR 0008, so it surfaced only when someone wrote the promise down for users.

**Where the lesson landed.**

- `docs/product/error-conventions.md`, "Error Codes": a third rule, "A code names one situation", with the test to apply (name the one situation; if the answer is a list, split it) and the exception (`*.API_ERROR`, whose detail is in `meta`). The drive code review reads the repository's conventions, so the next review checks it.
- `AGENTS.md`, "Error and Diagnostic Codes": points every agent that adds or reviews a code at that rule, with the reason.

**Second lesson: write the user-facing promise early.** The catch-alls, the missing `studio` and `telemetry` result schemas and the API-failure `meta` gaps all became "required before 8.0" late, once the version policy page wrote down what scripts may rely on. Each promise named a property nothing had checked until then. This is already the purpose of the compatibility check and its error-code extension (prisma/prisma-cli#484), which now test the promises in CI; no further landing needed.

**What went well.** The deferred ledger was kept current as the repository's health rules ask, so close-out found 15 entries, all with enough context to decide in minutes. The compatibility check caught the five Composer commands that drop to Preview before any release did.

**The release gap.** No release yet carries all of the work. The operator accepted that on 2026-12-18; see the close-out pull request.
