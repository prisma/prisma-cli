/** Tokens before a bare `--`; everything after it is positional data,
 *  never a flag. */
export function flagTokens(argv: readonly string[]): readonly string[] {
  const end = argv.indexOf("--");
  return end === -1 ? argv : argv.slice(0, end);
}

/** The file an explicit --config names. Discovery otherwise anchors at
 *  cwd. */
export function configPathFromArgv(
  argv: readonly string[],
): string | undefined {
  const tokens = flagTokens(argv);
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] as string;
    if (token === "--config") {
      return tokens[index + 1];
    }
    if (token.startsWith("--config=")) {
      return token.slice("--config=".length);
    }
  }
  return undefined;
}

export function isFormat(tokens: readonly string[], format: string): boolean {
  return tokens.some(
    (token, index) =>
      token === `--format=${format}` ||
      (token === "--format" && tokens[index + 1] === format),
  );
}

/** The shared flags that take a separate value, so the word after them
 *  is that value rather than part of the command being invoked. */
const FLAGS_TAKING_A_VALUE = new Set([
  "--format",
  "--log-level",
  "--config",
  "--confirm",
]);

/** The words of the invocation that are neither a flag nor a shared
 *  flag's value: the command's path, then its positional arguments. */
export function commandWords(argv: readonly string[]): readonly string[] {
  const tokens = flagTokens(argv);
  return tokens.filter(
    (token, index) =>
      !token.startsWith("-") &&
      !FLAGS_TAKING_A_VALUE.has(tokens[index - 1] ?? ""),
  );
}
