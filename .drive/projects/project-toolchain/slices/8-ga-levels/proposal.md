# Proposal: which `prisma` commands are GA at release 8.0

Status: decided on 2026-12-17, as proposed. This repository's levels and the test that checks them are in the pull request that carries this proposal: 28 commands Preview (group D and the `deploy` wrapper). Composer's levels and the policy page follow in their own repositories. Of the 33 Preview commands counted below, 28 are this repository's and 5 are Composer's own.

## Decision (2026-12-17)

- The ORM's commands are GA, as the ORM's own policy already says.
- A command of this repository that uses the management API has the level of the endpoints that produce its result: GA when none of them is marked `x-prisma-stability: experimental` in pdp-control-plane's OpenAPI spec (as generated into `@prisma/management-api-sdk`), Preview otherwise. An endpoint used only to look something up, such as resolving an address to an id, does not count. The aim is to be pragmatic, not prescriptive.
- A command of this repository that calls no platform endpoint is GA.
- Composer's commands are not GA, because Composer is not GA. They are Preview.

This gives the grouping below: 64 GA, 33 Preview. A Preview command moves to GA in the `prisma` release that first carries an SDK in which its endpoints are no longer experimental.

## The decision in one paragraph

From release 8.0, `prisma` promises that a script calling a Generally Available (GA) command keeps working across every 8.x release: its flags, exit codes, `--json` result and data lines (the tab-separated plain lines a command prints when piped). A command below GA says so in its help and in `prisma --help --json`, and may change in any release. Today every command counts as GA, because none declares a level. I propose four groups, so the decision is four choices, not 97:

| Group | Commands | Proposed level at 8.0 | Main reason |
| --- | --- | --- | --- |
| A. The ORM's commands | 26 | GA | They come from `@prisma/orm-toolchain`, which is GA at 8.0, and the ORM's published policy already promises them |
| B. Composer's commands | 6 | Preview | Composer is at `0.x` and not GA; a command cannot be GA in a package that is not |
| C. The tool's own commands for accounts, projects, databases, buckets and local work | 38 | GA | Their results rest on platform endpoints the platform calls stable |
| D. The tool's own commands for services, builds, branches, GitHub connections and environment variables | 27 | Preview | Every call they make goes to endpoints the platform marks "may change at any time without notice" |

So 64 commands would be GA and 33 Preview. Group D can become GA in any 8.x release once the platform marks its endpoints stable: raising a level breaks nothing.

## What a level means for a command

Our decision record on what scripts may depend on (ADR 0008) takes its levels from the Prisma versioning and support policy on prisma.io and from the ORM's ADR 330. Every command and flag has a `maturity` field with one of four values:

- `ga`: Generally Available. Within a major version, what works in one release works in every later one.
- `rc`: Release Candidate. "We consider it finished and expect no breaking change, but one is still possible before it becomes GA."
- `preview`: "It works for the features it supports … Any release may break it."
- `ea`: Early Access. "Published so you can try it, and it may have known bugs. Any release may break it."

A command or flag that declares no level is GA. Help on a command below GA prints a notice such as "Maturity: Preview. This command may change or be removed in any release. See https://www.prisma.io/docs/versioning-and-support" The CI check `CLI Compatibility` fails on a breaking change to a GA command unless `packages/cli/cli-breaks.json` records it; for a command below GA it reports the change and passes.

Three facts constrain the choice:

1. **A command's level can be no higher than its package's** (ADR 0008). The policy page adds: "If a package is below GA, so is everything in it."
2. **A breaking change to a GA command waits for the ORM's next major.** From 8.0, `prisma` takes the ORM's major and minor version (decided 2026-12-16, `docs/oss/versioning.md`), so it has no major of its own to break in. The ORM aims at one major a year. This is the main cost of making a command GA.
3. **Some things stay promised even below GA.** The JSON wrapper around every result (the envelope), the shapes of events and errors, and what each exit code means come from the shared engine and its published schemas. A Preview command's own result, flags and exit codes may change; that wrapper does not.

## Group A: the ORM's 26 commands, GA

`contract emit`, `contract format`, `contract infer`, `contract print`, `db init`, `db migrate`, `db schema`, `db sign`, `db update`, `db verify`, `lsp`, `migration check`, `migration graph`, `migration list`, `migration log`, `migration new`, `migration plan`, `migration ref delete`, `migration ref list`, `migration ref policy delete`, `migration ref policy set`, `migration ref policy show`, `migration ref set`, `migration show`, `migration status`, `orm init`.

One reason covers all of them: each is code in `@prisma/orm-toolchain`, which is GA at 8.0, and the ORM has already promised it. The policy page says the ORM commands "come from `@prisma/orm-toolchain`, so they have its level", and its section "What stays compatible" covers a GA package's commands, flags, error codes and `--json` output. `lsp`, the language server, promises little: two flags and the Language Server Protocol, which grows by adding capabilities.

`orm init --target` accepts databases that are at Early Access (MySQL, MariaDB, SQLite, MongoDB). The flag and its values are GA; what each database does follows its own package's level. No flag needs a level of its own.

**Must land before 8.0, because changing them later breaks:** `orm init` gives each warning its own diagnostic code instead of one shared code; `migration graph --dot` declares on its flag that it prints a document rather than data lines. Allowed after 8.0, because it only adds a field: `db migrate` reporting its tie-breaks as data. The ORM's error `meta` names were made consistent in prisma/orm#31456.

**What users lose if it is not GA.** CI jobs that run `db migrate`, `migration status` or `db verify` and read the result lose a promise the ORM's policy, ADR 330 and `versioning.md` already give. Going below GA here would reverse a published decision. Recommendation: GA.

## Group B: Composer's 6 commands, Preview

`deploy`, `deploy list`, `dev`, `dev stop`, `dev url`, `emulator list`. They come from `@prisma/composer-cli`, which is at `0.x` and not GA (Composer ADR-0072), so they cannot be GA.

The only choice is which level below GA. The policy page says Composer "has no maturity level", but the field needs one of four values. I propose `preview`: Composer works for what it supports and deploys real apps, which matches Preview, while Early Access suggests "try it only". Both say any release may break it, which is what ADR-0072 promises today. Composer chooses its own levels, so this needs Composer's agreement. Its six command definitions would declare `maturity: "preview"` in the Composer release that `prisma` 8.0 carries.

`deploy` also deploys a repository with no Composer config as one Service (prisma/prisma-cli#419). That path is this repository's code, but it runs inside Composer's command and calls experimental endpoints, so it is Preview either way.

**What users lose.** Nothing they have today: an app that uses Composer already lists `prisma`, Composer and the ORM at exact versions. ADR-0072 says the envelope and exit codes of Composer's commands are covered by `prisma`'s promise, which stays true under fact 3. Recommendation: Preview.

## Group C: 38 of the tool's own commands, GA

| Commands | Level | Reason |
| --- | --- | --- |
| `auth login`, `auth logout`, `auth whoami`, `auth workspace list`, `auth workspace use`, `auth workspace logout` | GA | Stable `/v1/me` and `/v1/workspaces` plus sessions stored on the machine. create-prisma (our project scaffolder, which runs `prisma` and reads its JSON) reads `whoami` and `workspace list` |
| `project create`, `project list`, `project show`, `project link`, `project rename`, `project delete`, `project transfer` | GA | Stable `/v1/projects`; create-prisma reads `list` and `show` |
| `postgres create`, `list`, `show`, `delete`, `usage`, `backup list`, `backup restore`, `connection create`, `connection list`, `connection rotate`, `connection delete` (11) | GA | Stable database, connection and backup endpoints; the commands a CI job runs to create a database |
| `bucket create`, `list`, `delete`, `key create`, `key list`, `key delete` (6) | GA | Stable bucket endpoints |
| `init`, `skills list`, `skills sync`, `studio`, `telemetry status`, `telemetry enable`, `telemetry disable`, `feedback` (8) | GA | Work on this machine, or one feedback request; small results. create-prisma runs `init` |

**One exception you should know about.** A `postgres` or `bucket` command can name its database or bucket by an address (such as `@pr-42:shop.db`) instead of an id. Resolving an address looks up the branch through `GET /v1/projects/{projectId}/branches`, which is experimental. With an id or `--branch`, only stable endpoints are called. I still propose GA: the address lookup feeds nothing into the result, so a platform change there could make an address fail to resolve, which we would fix in a `prisma` release, but could not change what a script reads. An argument cannot carry its own level, so marking only the address form below GA is not possible.

**Must land before 8.0:** `studio` publishes no result schema yet (it needs the next engine). `telemetry status` prints its data line as a string the engine does not escape; moving it to escaped fields changes the line for a Windows config path, which contains backslashes. Both are done (2026-12-18): `studio` publishes a schema for its `{}` result, and engine 0.12.4 prints `telemetry status`'s line as fields the engine escapes. After 8.0: no known change that removes or renames anything. Recent changes since this repository's results were brought in line (prisma/prisma-cli#452, #455, #456) only added fields: #460 (direct connection URL) and #466 (point-in-time recovery window). A rename found after 8.0 waits for ORM 9.

**What users lose if it is not GA.** create-prisma, and users' CI scripts that sign in, create a project or database and read the connection string, would have no promise and would have to pin `prisma` to an exact version. The ORM's plan for this work says a user who sees `prisma` 8.4 "reads that number as one promise for every command in it"; these are the commands where we can keep it. Recommendation: GA.

## Group D: 27 of the tool's own commands, Preview

Each of these calls endpoints the management API marks "⚠️ Experimental endpoint: this API is in active development and may change at any time without notice": `/v1/services`, `/v1/deployments`, `/v1/builds`, `/v1/projects/{projectId}/branches`, `/v1/domains`, `/v1/urls`, `/v1/environment-variables`, `/v1/source-repositories` and `/v1/scm-installations`. Unlike the address lookup in group C, these calls produce the command's result.

| Commands | Level | Reason |
| --- | --- | --- |
| `service create`, `list`, `show`, `open`, `delete`, `logs` (6) | Preview | Experimental `/v1/services` and `/v1/deployments` |
| `service version list`, `show`, `promote`, `rollback`, `start`, `stop`, `delete` (7) | Preview | Experimental `/v1/deployments`, and service promote and rollback |
| `service domain add`, `show`, `retry`, `wait`, `delete` (5) | Preview | Experimental `/v1/domains`, `/v1/urls` and domain ownership endpoints |
| `build list`, `build logs` | Preview | Experimental `/v1/builds` |
| `branch list` | Preview | Experimental branch endpoints |
| `git connect`, `git disconnect` | Preview | Experimental source repository and GitHub installation endpoints |
| `project env add`, `list`, `update`, `delete` | Preview | Experimental `/v1/environment-variables` |

The reason is the one Composer ADR-0072 gives for staying `0.x`: the platform serves one live API to every installed version. If an experimental endpoint changes its response or goes away, every installed `prisma` is affected at once, whatever we promised. A GA label would promise what we cannot keep. `rc` has the same problem: it says "we consider it finished". The platform has already changed these endpoints under us: the domain commands moved off a deprecated API in prisma/prisma-cli#400 (2026-11-23), and `/v1/apps` is deprecated for `/v1/services`. `service logs` publishes no result schema yet.

**What users lose.** Applications list `prisma` with a caret range (`^8.3.0`) beside a GA database, so a routine update can bring a release that changes a Preview command's output, with no warning except the help notice. The only protection is to pin `prisma` to an exact version, and a user cannot pin only the Preview commands. Scripts that create services, promote versions or set environment variables in CI carry that risk. Under GA they would carry it too, through the platform, but with a promise that says otherwise. Recommendation: Preview, moving to GA when the platform marks these endpoints stable.

## Alternatives

- **Every command GA.** Simplest to explain. Not possible for Composer's commands (fact 1), and for group D it promises what a platform change can break.
- **Only the ORM's commands GA**, which you raised as a possible outcome. It keeps every option open for the tool's own commands, at the cost of no promise for the commands create-prisma and CI jobs use most (`auth`, `project`, `postgres`). Their results were brought in line for 8.0 and their endpoints are stable, so I see no reason to hold them back. Choose this if you expect to reshape the tool's own commands during 8.x.
- **Group D at `rc`.** Its meaning is "finished", which an experimental endpoint contradicts.
- **Split groups further, for example the read-only Compute commands (`service list`, `service show`, `build list`) as GA.** They depend on the same experimental endpoints as the commands that change things, so the same reason applies. I kept the groups whole for that reason, not for neatness.

## What happens once you decide

1. In this repository: group D's 27 commands declare `maturity: "preview"`, and so does the `deploy` command's wrapper here, whose path for a repository without Composer config calls experimental endpoints (done in the pull request that carries this proposal). The check counts a lowered level as a break, but it compares with the last release, and today that is `prisma` 8.0.0-rc.43, which runs engine 0.10.4 and prints no command list, so there is nothing to compare and nothing to record. If a release on engine 0.11.0 or later is published first, the same pull request records the 27 lowered levels in `packages/cli/cli-breaks.json`, which is allowed before 8.0.
2. In prisma/composer: its six commands declare `maturity: "preview"` in the release `prisma` 8.0 carries, and ADR-0072 says so. The ORM changes nothing: its commands are GA by default.
3. The compatibility check refuses a recorded break to a GA command until the ORM's next major. This is already on the project's deferred list.
4. prisma/web's `versioning-and-support.mdx` changes: the tool's own commands have levels, each stated in help, and Composer's commands show Preview.
5. The items marked "must land before 8.0" above land before release 8.0.

Commands were counted from `prisma --help --json` of the dev build `8.0.0-rc.43-dev.251` (2026-12-17): 97 in all. Earlier documents say 91; commands added since, such as `studio` (prisma/prisma-cli#441), account for the difference.

## What I read

- This repository: ADR 0008 in full; `docs/oss/versioning.md`; the project's `plan.md` and `deferred.md`; the specs for the engine work and the compatibility check (their parts on levels and on what counts as breaking); the audit of this repository's results (`slices/3-own-commands/audit.md`); the engine's `maturity` field (`packages/cli-engine/src/args.ts`, `commands.ts`, `execution/help.ts`); issue prisma/prisma-cli#416; `git log` of each command group since 2026-09-15; which endpoints each command calls under `packages/cli/src`.
- prisma/orm (`main`, 2026-12-17): `docs/oss/versioning.md`; ADR 330's sections on what has a level; section 13 of `projects/ga-compatibility/plan.md` (branch `ga-compatibility`); `git log` of the ORM's command code since 2026-09-15; prisma/orm#31456.
- prisma/composer: ADR-0072 in full.
- prisma/web: `apps/docs/content/docs/(index)/versioning-and-support.mdx` in full.
- `@prisma/management-api-sdk` as installed by the dev build: which endpoints carry the experimental notice. The dev build's `prisma --help --json` for the command list.
