import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';

type SourceModule = { file: string; specifier: string; line: number };

function filesWithin(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) return filesWithin(target);
    return entry.isFile() && entry.name.endsWith('.ts') ? [target] : [];
  });
}

function moduleSpecifiers(file: string): SourceModule[] {
  const source = fs.readFileSync(file, 'utf8');
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const modules: SourceModule[] = [];
  const add = (specifier: ts.StringLiteralLike, node: ts.Node): void => {
    modules.push({
      file,
      specifier: specifier.text,
      line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
    });
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier))
        add(node.moduleSpecifier, node);
    } else if (ts.isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      const argument = node.arguments[0];
      if ((isDynamicImport || isRequire) && argument && ts.isStringLiteralLike(argument))
        add(argument, node);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      if (ts.isStringLiteralLike(node.argument.literal)) add(node.argument.literal, node);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const expression = node.moduleReference.expression;
      if (expression && ts.isStringLiteralLike(expression)) add(expression, node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return modules;
}

function packageName(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

describe('SDK package boundary', () => {
  const packageRoot = path.resolve(__dirname, '..');
  const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const runtimePackages = new Set(Object.keys(manifest.dependencies ?? {}));
  const testPackages = new Set([...runtimePackages, ...Object.keys(manifest.devDependencies ?? {})]);

  it('keeps source and test imports inside the SDK and declares external packages', () => {
    const sourceFiles = filesWithin(path.join(packageRoot, 'src'));
    const testFiles = filesWithin(path.join(packageRoot, 'test'));
    const failures: string[] = [];

    for (const [kind, files] of [['src', sourceFiles], ['test', testFiles]] as const) {
      const declared = kind === 'src' ? runtimePackages : testPackages;
      for (const file of files) {
        for (const imported of moduleSpecifiers(file)) {
          const relativeFile = path.relative(packageRoot, file);
          if (imported.specifier.startsWith('.')) {
            const resolved = path.resolve(path.dirname(file), imported.specifier);
            const relativeTarget = path.relative(packageRoot, resolved);
            if (relativeTarget === '..' || relativeTarget.startsWith(`..${path.sep}`) || path.isAbsolute(relativeTarget))
              failures.push(`${relativeFile}:${imported.line} imports outside the SDK: ${imported.specifier}`);
            continue;
          }
          if (imported.specifier.startsWith('node:')) continue;
          const name = packageName(imported.specifier);
          if (!declared.has(name))
            failures.push(`${relativeFile}:${imported.line} imports undeclared package ${imported.specifier}`);
        }
      }
    }

    expect(failures).toEqual([]);
  });
});
