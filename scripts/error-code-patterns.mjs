/** The namespaces this repository owns, and how a code is found in text. Kept apart from list-error-codes.mjs, an executable script whose `#!` line breaks importing it on Windows. */

export const NAMESPACES = [
  "ADDRESS",
  "AUTH",
  "BRANCH",
  "BUCKET",
  "BUILD",
  "CLI",
  "DEPLOY",
  "FEEDBACK",
  "GIT",
  "INIT",
  "POSTGRES",
  "PROJECT",
  "SERVICE",
  "SKILLS",
  "STUDIO",
  "VARIABLE",
];

export const CODE = `(?:${NAMESPACES.join("|")})\\.[A-Z][A-Z0-9_]*`;
const CODE_RE = new RegExp(`["'](${CODE})["']`, "g");
const BUILT_CODE_RE = new RegExp(`(["'\`])(${CODE})\\1`, "g");

export function codesInBuiltText(text) {
  return [...text.matchAll(BUILT_CODE_RE)].map((match) => match[2]);
}
