# Glossary

This glossary keeps contributor terminology aligned across docs, help text,
output, and implementation.

## Core Terms

| Term | Meaning | Source |
| --- | --- | --- |
| Workspace | Account, membership, and billing boundary. | Resource model |
| Project | Remote Prisma resource linked to a local repo. | Resource model |
| Branch | Project-scoped isolation boundary for app and database work. | Resource model |
| Local | Local-only CLI context. It is not a branch or remote deploy target. | Resource model |
| Preview branch | Any named branch other than `production` by default. Not a maturity level. | Resource model |
| Maturity level | How far a package, command or flag can be relied on: Early Access, Preview, Release Candidate or GA, as the [versioning and support policy](https://www.prisma.io/docs/versioning-and-support) defines them. A command or flag is never at a higher level than its package. Help always writes it as a maturity level (`maturity: Preview`), never a bare "Preview". | [Help standard](../product/cli-help-standard.md#maturity) |
| Production branch | Protected durable branch that requires explicit user intent. | Resource model |
| Durable branch | Branch with explicit recovery guarantees. | Resource model |
| App | Deployable runtime workload for a project branch. | Resource model |
| Deployment | One build-and-release instance of an app. | Resource model |
| Source revision | Code state a deployment was built from. | Resource model |
| Schema | Local data model in the codebase. Out of scope for the current beta package. | Resource model |
| Database | Branch-bound Prisma Postgres data store managed by the `database` command group. | Resource model |
| Bucket | Branch-scoped Tigris object-store resource managed by the `bucket` command group. | Resource model |
| Variable group | A named set of branch variables in a project. The built-in groups are `production` and `preview`; a custom group has one rule (`equals` or `startsWith`) on the branch's git name. Each branch receives exactly one group. | `prisma project variable group` |
| Branch variable | A key and value stored in a variable group. Every branch that receives the group gets it. The recommended kind of variable. | `prisma project variable` |
| Service variable | A key and value stored on one service. It wins over branch variables for that service only, and changes only with a deploy of that service. | `prisma project variable list --service` |
| Override | Will soon be deprecated, together with `prisma project env`. A value for one preview branch, set with `prisma project env --branch`. Existing overrides still apply. Use a branch variable in a custom group that matches the branch instead, or a service variable for a value that only one service reads. | `prisma project env` |
| Bucket key | One-time-credential access key for a bucket, with role `read` or `read_write`. | Resource model |
| Command group | First command segment after `prisma`, such as `auth` or `app`. | Command spec |
| Action | Operation inside a command group, such as `deploy` or `whoami`. | Command spec |
| Structured output | Explicit `--json` output intended for automation. | [Output conventions](../product/output-conventions.md) |
| Human output | Status, prompts, summaries, and decoration intended for terminal users. | [Output conventions](../product/output-conventions.md) |
| Error code | Stable machine-readable failure code. | [Error conventions](../product/error-conventions.md) |
| Beta package | Public prerelease package line for `@prisma/cli`; the RC line publishes on the `next` dist-tag and moves to `latest` once checked (see [versioning](../oss/versioning.md)). | [ADR 0001](../architecture/adrs/0001-preview-package-and-publishing.md) |
| Dev package | Latest successful `main` build of `@prisma/cli` on the `dev` dist-tag. | [ADR 0001](../architecture/adrs/0001-preview-package-and-publishing.md) |
| PR preview package | Installable pkg.pr.new package for a trusted same-repo pull request commit. | [ADR 0001](../architecture/adrs/0001-preview-package-and-publishing.md) |

## Terminology Alignment

| Use This | Avoid This | Reason |
| --- | --- | --- |
| Project | App, site, service | A project is the remote Prisma resource linked to a repo; app is a deployable workload. |
| App | Project | App and project have different lifecycle and selection rules. |
| Branch | Legacy target wording | Branch is the project-scoped isolation boundary; `env` is reserved for environment variables. |
| Variable, branch variable, service variable | Env var, class, scope | `prisma project variable` and Console say "variable"; class and scope are terms from `prisma project env`, which manages per-branch overrides. |
| Preview branch | Legacy preview target wording | Preview branch is the documented product term. |
| `@prisma/cli` | `@prisma/cli@preview` | The primary package line now resolves to the official beta CLI. |
| `@prisma/cli@dev` | Branch-specific npm tags | The dev dist-tag means latest integrated `main`; PR previews cover exact unmerged commits. |
| `prisma-cli` binary | `prisma` binary | The beta package binary coexists with the existing Prisma CLI. |
| Structured output | Agent output | JSON output is for all automation, not only agents. |
| Error code | Error message string | Automation should branch on stable codes, not prose. |
