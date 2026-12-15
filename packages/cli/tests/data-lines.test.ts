/**
 * With no format flag a pipe gets each command's stdout data lines and
 * nothing else, so a command that writes none prints nothing to a pipe.
 * That must be a decision, not an omission: every presentation either
 * writes data lines or uses `noDataLines(reason)` to say why it has none
 * (docs/product/output-conventions.md, Data Lines).
 *
 * The check parses the source of this package and of the engine (whose
 * telemetry commands are mounted here) and finds every `stdout` a
 * presentation defines. A `stdout` that can return an empty array
 * literal, in any form (an arrow, a method, a ternary branch, a cast, a
 * function it names), fails unless it is a `noDataLines` call. It reads
 * the source rather than running each command because running them all
 * would need a fixture per command; per-command tests pin the lines
 * themselves. The Composer and ORM families define their own data lines
 * in their own repositories.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SOURCE_DIRS = [
  path.resolve(import.meta.dirname, "../src"),
  path.resolve(import.meta.dirname, "../../cli-engine/src"),
];
const SENTENCE = /^[A-Za-z].{10,}\.$/;

interface Finding {
  readonly where: string;
  readonly reason?: string;
}

async function sourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        return sourceFiles(full);
      }
      return Promise.resolve(entry.name.endsWith(".ts") ? [full] : []);
    }),
  );
  return nested.flat();
}

function withoutWrappers(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function canBeEmptyArray(expression: ts.Expression): boolean {
  const inner = withoutWrappers(expression);
  if (ts.isArrayLiteralExpression(inner)) {
    return inner.elements.length === 0;
  }
  if (ts.isConditionalExpression(inner)) {
    return canBeEmptyArray(inner.whenTrue) || canBeEmptyArray(inner.whenFalse);
  }
  if (ts.isBinaryExpression(inner)) {
    return canBeEmptyArray(inner.right);
  }
  return false;
}

function returnsEmptyArray(fn: ts.SignatureDeclaration): boolean {
  const body = (fn as ts.FunctionLikeDeclarationBase).body;
  if (body === undefined) {
    return false;
  }
  if (!ts.isBlock(body)) {
    return canBeEmptyArray(body);
  }
  let found = false;
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) {
      return;
    }
    if (
      ts.isReturnStatement(node) &&
      node.expression !== undefined &&
      canBeEmptyArray(node.expression)
    ) {
      found = true;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  return found;
}

/** The function an identifier names in the same file, if any. */
function declaredFunction(
  file: ts.SourceFile,
  name: string,
): ts.SignatureDeclaration | undefined {
  let match: ts.SignatureDeclaration | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) {
      match = node;
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      node.initializer !== undefined
    ) {
      const initializer = withoutWrappers(node.initializer);
      if (
        ts.isArrowFunction(initializer) ||
        ts.isFunctionExpression(initializer)
      ) {
        match = initializer;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return match;
}

function noDataLinesCall(
  expression: ts.Expression,
): ts.CallExpression | undefined {
  const inner = withoutWrappers(expression);
  return ts.isCallExpression(inner) &&
    ts.isIdentifier(inner.expression) &&
    inner.expression.text === "noDataLines"
    ? inner
    : undefined;
}

function reasonOf(call: ts.CallExpression): string | undefined {
  const [first] = call.arguments;
  return first !== undefined && ts.isStringLiteralLike(first)
    ? first.text
    : undefined;
}

/** An expression that makes one line a single string. A property read
 *  such as `result.url` is the old one-value line; a one-value line is
 *  now `[result.url]`. */
function isStringLine(expression: ts.Expression): boolean {
  const inner = withoutWrappers(expression);
  if (
    ts.isStringLiteralLike(inner) ||
    ts.isPropertyAccessExpression(inner) ||
    ts.isTemplateExpression(inner) ||
    (ts.isBinaryExpression(inner) &&
      inner.operatorToken.kind === ts.SyntaxKind.PlusToken)
  ) {
    return true;
  }
  if (ts.isConditionalExpression(inner)) {
    return isStringLine(inner.whenTrue) || isStringLine(inner.whenFalse);
  }
  if (ts.isCallExpression(inner)) {
    const callee = inner.expression;
    return (
      (ts.isIdentifier(callee) && callee.text === "String") ||
      (ts.isPropertyAccessExpression(callee) && callee.name.text === "join")
    );
  }
  return false;
}

/** Whether an expression for a list of lines holds a string line. */
function holdsStringLines(expression: ts.Expression): boolean {
  const inner = withoutWrappers(expression);
  if (ts.isArrayLiteralExpression(inner)) {
    return inner.elements.some((element) =>
      ts.isSpreadElement(element)
        ? holdsStringLines(element.expression)
        : isStringLine(element),
    );
  }
  if (ts.isConditionalExpression(inner)) {
    return (
      holdsStringLines(inner.whenTrue) || holdsStringLines(inner.whenFalse)
    );
  }
  if (
    ts.isCallExpression(inner) &&
    ts.isPropertyAccessExpression(inner.expression) &&
    inner.expression.name.text === "map"
  ) {
    const [callback] = inner.arguments;
    return (
      callback !== undefined &&
      (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) &&
      returnedExpressions(callback).some(isStringLine)
    );
  }
  return false;
}

function returnedExpressions(fn: ts.SignatureDeclaration): ts.Expression[] {
  const body = (fn as ts.FunctionLikeDeclarationBase).body;
  if (body === undefined) {
    return [];
  }
  if (!ts.isBlock(body)) {
    return [body];
  }
  const found: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) {
      return;
    }
    if (ts.isReturnStatement(node) && node.expression !== undefined) {
      found.push(node.expression);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  return found;
}

/** A file that defines a command declaring `printsDocument: true`,
 *  whose lines are strings written as they are. */
function declaresDocument(file: ts.SourceFile): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "printsDocument" &&
      node.initializer.kind === ts.SyntaxKind.TrueKeyword
    ) {
      found = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function isStdoutMethod(node: ts.Node): node is ts.MethodDeclaration {
  return (
    ts.isMethodDeclaration(node) &&
    ts.isIdentifier(node.name) &&
    node.name.text === "stdout"
  );
}

/** The function a stdout value is or names. */
function functionOf(
  file: ts.SourceFile,
  value: ts.Expression,
): ts.SignatureDeclaration | undefined {
  const inner = withoutWrappers(value);
  if (ts.isArrowFunction(inner) || ts.isFunctionExpression(inner)) {
    return inner;
  }
  return ts.isIdentifier(inner)
    ? declaredFunction(file, inner.text)
    : undefined;
}

/** Every stdout that can return an empty array without saying why, and
 *  every noDataLines reason, in one file. */
function inspect(file: ts.SourceFile, label: string) {
  const silent: Finding[] = [];
  const reasons: Finding[] = [];
  const stringLines: Finding[] = [];
  const document = declaresDocument(file);
  const where = (node: ts.Node): string =>
    `${label}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`;
  const check = (node: ts.Node, value: ts.Expression | undefined): void => {
    if (value === undefined) {
      return;
    }
    const call = noDataLinesCall(value);
    if (call !== undefined) {
      reasons.push({ where: where(node), reason: reasonOf(call) });
      return;
    }
    const fn = functionOf(file, value);
    if (fn !== undefined && returnsEmptyArray(fn)) {
      silent.push({ where: where(node) });
    }
    if (
      !document &&
      fn !== undefined &&
      returnedExpressions(fn).some(holdsStringLines)
    ) {
      stringLines.push({ where: where(node) });
    }
  };
  const checkMethod = (node: ts.MethodDeclaration): void => {
    if (returnsEmptyArray(node)) {
      silent.push({ where: where(node) });
    }
    if (!document && returnedExpressions(node).some(holdsStringLines)) {
      stringLines.push({ where: where(node) });
    }
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "stdout"
    ) {
      check(node, node.initializer);
    }
    if (ts.isShorthandPropertyAssignment(node) && node.name.text === "stdout") {
      check(node, node.name);
    }
    if (isStdoutMethod(node)) {
      checkMethod(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { silent, reasons, stringLines };
}

async function inspectSources() {
  const files = (await Promise.all(SOURCE_DIRS.map(sourceFiles))).flat();
  const results = await Promise.all(
    files.map(async (file) => {
      const text = await readFile(file, "utf8");
      const label = path.relative(
        path.resolve(import.meta.dirname, "../.."),
        file,
      );
      return inspect(
        ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true),
        label,
      );
    }),
  );
  return {
    silent: results.flatMap((result) => result.silent),
    reasons: results.flatMap((result) => result.reasons),
    stringLines: results.flatMap((result) => result.stringLines),
  };
}

describe("stdout data lines", () => {
  it("no presentation can write an empty stdout without saying why", async () => {
    const { silent } = await inspectSources();

    expect(
      silent.map((finding) => finding.where),
      "Give each presentation data lines, or write stdout: noDataLines(<why it has none>)",
    ).toEqual([]);
  });

  it("every noDataLines call gives its reason as a sentence", async () => {
    const { reasons } = await inspectSources();
    const unexplained = reasons.filter(
      ({ reason }) => reason === undefined || !SENTENCE.test(reason),
    );

    expect(reasons.length).toBeGreaterThan(0);
    expect(unexplained).toEqual([]);
  });

  it("finds an empty stdout in every form a presentation can write it", () => {
    const forms = [
      "const a = { stdout: () => [] };",
      "const b = { stdout: () => [] as string[] };",
      "const c = { stdout() { return []; } };",
      "const d = { stdout: () => (x ? [x] : []) };",
      "const none = () => [];\nconst e = { stdout: none };",
      "function none2() { return []; }\nconst f = { stdout: none2 };",
    ];
    for (const form of forms) {
      const file = ts.createSourceFile(
        "probe.ts",
        form,
        ts.ScriptTarget.Latest,
        true,
      );
      expect(inspect(file, "probe.ts").silent, form).toHaveLength(1);
    }
    const allowed = ts.createSourceFile(
      "probe.ts",
      'const g = { stdout: noDataLines("A delete has no data."), next: () => [] };',
      ts.ScriptTarget.Latest,
      true,
    );
    expect(inspect(allowed, "probe.ts")).toEqual({
      silent: [],
      reasons: [{ where: "probe.ts:1", reason: "A delete has no data." }],
      stringLines: [],
    });
  });
});

/** Source text for a template literal that substitutes `name`. */
function template(name: string): string {
  return `\`$\{${name}}\``;
}

describe("data lines are fields", () => {
  it("no presentation outside a document returns a line as one string", async () => {
    const { stringLines } = await inspectSources();

    expect(
      stringLines.map((finding) => finding.where),
      "Return each line as an array of fields, which the engine escapes; only a command that declares printsDocument writes string lines",
    ).toEqual([]);
  });

  it("finds a string line in every form a presentation can write it", () => {
    const forms = [
      `const a = { stdout: () => [${template("x")}] };`,
      'const b = { stdout: () => ["x"] };',
      "const c = { stdout() { return [x + y]; } };",
      'const d = { stdout: () => rows.map((row) => row.join("\\t")) };',
      `const e = { stdout: () => [...rows.map((row) => ${template("row")})] };`,
      'function lines() { return [x.join("\\t")]; }\nconst f = { stdout: lines };',
      `const g = { stdout: () => (x ? [${template("x")}] : [[y]]) };`,
      "const m = { stdout: () => [result.url] };",
    ];
    for (const form of forms) {
      const file = ts.createSourceFile(
        "probe.ts",
        form,
        ts.ScriptTarget.Latest,
        true,
      );
      expect(inspect(file, "probe.ts").stringLines, form).toHaveLength(1);
    }
    const allowed = [
      "const h = { stdout: () => [[x, y]] };",
      "const i = { stdout: () => rows };",
      "const j = { stdout: () => fieldLines(rows) };",
      `const k = defineCommand({ printsDocument: true });\nconst l = { stdout: () => [${template("x")}] };`,
    ];
    for (const form of allowed) {
      const file = ts.createSourceFile(
        "probe.ts",
        form,
        ts.ScriptTarget.Latest,
        true,
      );
      expect(inspect(file, "probe.ts").stringLines, form).toEqual([]);
    }
  });
});
