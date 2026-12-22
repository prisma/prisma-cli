import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const printer = ts.createPrinter({
  removeComments: true,
  newLine: ts.NewLineKind.LineFeed,
});

const LEADING_EXPORT = /^export (?:default )?/;

export function packageCompilerOptions(packageDir: string): ts.CompilerOptions {
  const configFile = path.join(packageDir, "tsconfig.json");
  const { config, error } = ts.readConfigFile(configFile, ts.sys.readFile);
  if (error) {
    throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));
  }
  return ts.parseJsonConfigFileContent(
    config,
    ts.sys,
    packageDir,
    undefined,
    configFile,
  ).options;
}

/**
 * Every export of a declaration file, followed by the text of every
 * declaration those exports reach, in whichever package it lives.
 * TypeScript's own library is left out.
 */
export function describeTypes(
  entry: string,
  options: ts.CompilerOptions,
): string {
  const program = ts.createProgram([entry], options);
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(entry);
  const moduleSymbol = source && checker.getSymbolAtLocation(source);
  if (!moduleSymbol) {
    throw new Error(`${entry} is missing or exports nothing`);
  }

  const exported = checker
    .getExportsOfModule(moduleSymbol)
    .map((symbol) => ({ name: symbol.name, target: resolve(symbol, checker) }))
    .sort((a, b) => compare(a.name, b.name));

  const reached = new Map<ts.Symbol, string>();
  const visit = (symbol: ts.Symbol) => {
    const declarations = topLevelDeclarations(symbol).filter(
      (declaration) =>
        !program.isSourceFileDefaultLibrary(declaration.getSourceFile()),
    );
    if (reached.has(symbol) || declarations.length === 0) {
      return;
    }
    const references = declarations.flatMap((declaration) =>
      referencesIn(declaration, checker),
    );
    // Overloads resolve in declaration order, so they are never sorted.
    const texts = declarations.map((declaration) => print(declaration, source));
    reached.set(symbol, [...renamedImports(references), ...texts].join("\n\n"));
    for (const { target } of references) {
      visit(target);
    }
  };
  for (const { target } of exported) {
    visit(target);
  }

  for (const { name, target } of exported) {
    if (target.declarations?.some(ts.isSourceFile)) {
      throw new Error(
        `Cannot record the export ${name}: it is a whole module. Export its members by name.`,
      );
    }
  }

  const exportLines = exported.map(({ name, target }) =>
    name === target.name ? `export ${name}` : `export ${name} = ${target.name}`,
  );
  const declarations = [...reached.values()].sort(compare);
  return [exportLines.join("\n"), ...declarations].join("\n\n");
}

export function typeErrors(
  file: string,
  options: ts.CompilerOptions,
): string | undefined {
  const program = ts.createProgram([file], options);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length === 0) {
    return undefined;
  }
  return ts.formatDiagnostics(diagnostics, {
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => process.cwd(),
    getNewLine: () => "\n",
  });
}

function compare(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

function resolve(symbol: ts.Symbol, checker: ts.TypeChecker): ts.Symbol {
  const target =
    symbol.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  if (!target.declarations?.length) {
    throw new Error(`Cannot find the declaration of ${symbol.name}`);
  }
  return target;
}

function topLevelDeclarations(symbol: ts.Symbol): ts.Declaration[] {
  return (symbol.declarations ?? []).filter((declaration) => {
    const statement = ts.isVariableDeclaration(declaration)
      ? declaration.parent.parent
      : declaration;
    return statement.parent && ts.isSourceFile(statement.parent);
  });
}

interface Reference {
  readonly localName: string;
  readonly target: ts.Symbol;
}

function referencesIn(
  declaration: ts.Declaration,
  checker: ts.TypeChecker,
): Reference[] {
  const references: Reference[] = [];
  const walk = (node: ts.Node) => {
    if (ts.isImportTypeNode(node)) {
      throw new Error(
        `Cannot record the type ${node.getText()}: import the type by name.`,
      );
    }
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      if (symbol?.declarations) {
        references.push({
          localName: symbol.name,
          target: resolve(symbol, checker),
        });
      }
    }
    ts.forEachChild(node, walk);
  };
  walk(declaration);
  return references;
}

function renamedImports(references: readonly Reference[]): string[] {
  const lines = references.flatMap(({ localName, target }) => {
    const [declaration] = target.declarations ?? [];
    return !declaration ||
      ts.isSourceFile(declaration) ||
      localName === target.name
      ? []
      : `// ${localName} is ${target.name} from ${packageName(declaration.getSourceFile().fileName)}`;
  });
  return [...new Set(lines)].sort(compare);
}

function print(declaration: ts.Declaration, entry: ts.SourceFile): string {
  const source = declaration.getSourceFile();
  const statement = ts.isVariableDeclaration(declaration)
    ? declaration.parent.parent
    : declaration;
  const text = printer
    .printNode(ts.EmitHint.Unspecified, statement, source)
    .replace(LEADING_EXPORT, "");
  return source === entry
    ? text
    : `// from ${packageName(source.fileName)}\n${text}`;
}

function packageName(file: string): string {
  const dir = path.dirname(file);
  const manifest = ts.findConfigFile(dir, ts.sys.fileExists, "package.json");
  if (!manifest) {
    throw new Error(`${file} is in no package`);
  }
  const { name } = JSON.parse(readFileSync(manifest, "utf8")) as {
    name?: string;
  };
  return name ?? packageName(path.dirname(path.dirname(manifest)));
}
