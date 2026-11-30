# Deferred

## A compatibility policy for the `prisma` CLI and Composer

The ORM has a written policy for what stays compatible across releases. The `prisma` CLI and Composer have none. Will raised this on 2026-11-30.

Since this project, `prisma` refuses an ORM or Composer command unless the project's packages are the very copy it uses. So the question that is left is not "which versions work together" at run time, but what a user is promised when they update: which `prisma` release uses which ORM and Composer versions, how a user finds the `prisma` that matches their project, and whether `prisma` may move its product versions in a patch release. That needs a written policy.

Waiting on: a GitHub issue in prisma/prisma-cli, to be filed with this pull request and linked here.
