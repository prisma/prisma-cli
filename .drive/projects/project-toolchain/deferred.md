# Deferred

## A compatibility policy for the `prisma` CLI and Composer

The ORM has a written policy for what stays compatible across releases. The `prisma` CLI and Composer have none. Without one, nobody consuming the ORM in GA can tell which `prisma` or Composer versions work with which ORM versions, or what an update may break. Will raised this on 2026-11-30. It is outside this project, but this project's engine range and its rules for loading a project's toolchain will depend on it, so it should be written before or alongside the decision record this project publishes.
