const NUMBER = "(?:0|[1-9]\\d*)";
const PRE_RELEASE_PART = `(?:${NUMBER}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
const VERSION = new RegExp(
  `^${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-${PRE_RELEASE_PART}(?:\\.${PRE_RELEASE_PART})*)?$`,
);

export function isVersion(value: string): boolean {
  return VERSION.test(value);
}

export function compareVersions(a: string, b: string): number {
  const [aCore, aPre] = splitVersion(a);
  const [bCore, bPre] = splitVersion(b);
  const core = compareIdentifiers(aCore.split("."), bCore.split("."));
  if (core !== 0) return core;
  if (aPre === bPre) return 0;
  if (aPre === undefined) return 1;
  if (bPre === undefined) return -1;
  return compareIdentifiers(aPre.split("."), bPre.split("."));
}

export function splitVersion(version: string): [string, string | undefined] {
  const dash = version.indexOf("-");
  return dash === -1
    ? [version, undefined]
    : [version.slice(0, dash), version.slice(dash + 1)];
}

const NUMERIC = /^\d+$/;

function compareIdentifiers(
  a: readonly string[],
  b: readonly string[],
): number {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const order = compareIdentifier(a[i], b[i]);
    if (order !== 0) return order;
  }
  return 0;
}

function compareIdentifier(
  x: string | undefined,
  y: string | undefined,
): number {
  if (x === undefined) return y === undefined ? 0 : -1;
  if (y === undefined) return 1;
  if (NUMERIC.test(x) && NUMERIC.test(y)) return Number(x) - Number(y);
  if (x === y) return 0;
  return x < y ? -1 : 1;
}
