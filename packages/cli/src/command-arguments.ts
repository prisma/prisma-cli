// biome-ignore-all lint/performance/useTopLevelRegex: Existing shell quoting regexes are kept inline for readability.
export function formatCommandArgument(value: string): string {
  return /^[A-Za-z0-9._/-]+$/.test(value) && !value.startsWith("-")
    ? value
    : `'${value.replace(/'/g, "'\\''")}'`;
}

/** ` --project <value>` for a suggested command, quoted for the shell, or
 *  nothing when the user gave no --project: the suggested command then
 *  finds the project through the same directory link. */
export function projectArgument(project: string | undefined): string {
  return project === undefined
    ? ""
    : ` --project ${formatCommandArgument(project)}`;
}

export function formatShellCommand(command: readonly string[]): string {
  return command.map(formatShellCommandWord).join(" ");
}

function formatShellCommandWord(value: string): string {
  return /^[A-Za-z0-9_./:@=-]+$/.test(value)
    ? value
    : `'${value.replace(/'/g, "'\\''")}'`;
}
