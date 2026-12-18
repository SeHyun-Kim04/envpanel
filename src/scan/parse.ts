import * as path from 'node:path';
import type { BabelParser, Binding, FileAst, Info, Node, ScanState, Scope } from './types';
import { toDisplayPath } from './files';

export function unwrap(node: Node | undefined): Node | undefined {
  let current = node;
  while (current) {
    if (current.type === 'ParenthesizedExpression' || current.type === 'TSAsExpression' ||
      current.type === 'TSSatisfiesExpression' || current.type === 'TSNonNullExpression' ||
      current.type === 'TSTypeAssertion' ||
      current.type === 'TypeCastExpression' || current.type === 'TSInstantiationExpression' ||
      current.type === 'TypeScriptTypeAssertion') {
      current = current.expression;
      continue;
    }
    return current;
  }
  return undefined;
}

export function isFunction(node: Node | undefined): boolean {
  return !!node && (
    node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression' || node.type === 'ObjectMethod' ||
    node.type === 'ClassMethod' || node.type === 'ClassPrivateMethod'
  );
}

export function isScopeNode(node: Node): boolean {
  return node.type === 'Program' || node.type === 'BlockStatement' || isFunction(node) ||
    node.type === 'CatchClause' || node.type === 'ForStatement' ||
    node.type === 'ForInStatement' || node.type === 'ForOfStatement' ||
    node.type === 'SwitchStatement' || node.type === 'ClassExpression' ||
    node.type === 'TSModuleBlock';
}

export function walkChildren(node: Node, visitorKeys: Record<string, string[]>, visit: (child: Node) => void): void {
  const keys = visitorKeys[node.type] || [];
  for (const key of keys) {
    const child = node[key];
    if (Array.isArray(child)) {
      for (const value of child) if (value && typeof value.type === 'string') visit(value as Node);
    } else if (child && typeof child.type === 'string') visit(child as Node);
  }
}

export function pushChildren(node: Node, visitorKeys: Record<string, string[]>, pending: Node[]): void {
  const keys = visitorKeys[node.type] || [];
  for (let index = keys.length - 1; index >= 0; index--) {
    const child = node[keys[index]];
    if (Array.isArray(child)) {
      for (let childIndex = child.length - 1; childIndex >= 0; childIndex--) {
        const value = child[childIndex];
        if (value && typeof value.type === 'string') pending.push(value);
      }
    } else if (child && typeof child.type === 'string') pending.push(child);
  }
}

export function buildInfo(abs: string, display: string, source: string, ast: FileAst, report: boolean, state: ScanState): Info {
  const visitorKeys = state.visitorKeys;
  const parents = new WeakMap<Node, Node>();
  const scopes = new WeakMap<Node, Scope>();
  const outerScopes = new WeakMap<Node, Scope>();
  const declarations = new WeakSet<Node>();
  const nodes: Node[] = [];
  const lineStarts = [0];
  for (let index = 0; index < source.length; index++) if (source.charCodeAt(index) === 10) lineStarts.push(index + 1);
  const rootScope: Scope = { kind: 'program', bindings: new Map() };
  const assignScopes = (node: Node, parent: Node | undefined, scope: Scope): void => {
    const keys = visitorKeys[node.type] || [];
    if (parent && (keys.length > 0 || ['Identifier', 'ThisExpression', 'JSXIdentifier', 'PrivateName'].includes(node.type))) {
      parents.set(node, parent);
    }
    nodes.push(node);
    const outer = scope;
    let current = scope;
    if (node.type === 'Program') current = rootScope;
    else if (isScopeNode(node)) current = { kind: node.type, parent: scope, bindings: new Map() };
    if (node.type === 'Identifier' || node.type === 'JSXIdentifier' || node.type === 'VariableDeclarator' ||
      isScopeNode(node) || ['ImportDeclaration', 'TSEnumDeclaration', 'TSTypeAliasDeclaration', 'TSInterfaceDeclaration'].includes(node.type)) {
      scopes.set(node, current);
    }
    if (['FunctionDeclaration', 'ClassDeclaration', 'ImportDeclaration', 'TSEnumDeclaration',
      'TSTypeAliasDeclaration', 'TSInterfaceDeclaration'].includes(node.type)) outerScopes.set(node, outer);
    walkChildren(node, visitorKeys, (child) => assignScopes(child, node, current));
  };
  assignScopes(ast.program as Node, undefined, rootScope);

  const declare = (id: Node, scope: Scope, data: Omit<Binding, 'name' | 'scope' | 'node'>): Binding => {
    const binding: Binding = { name: id.name || '', scope, node: id, ...data };
    if (!binding.name) return binding;
    scope.bindings.set(binding.name, binding);
    declarations.add(id);
    return binding;
  };
  const declarePattern = (
    pattern: Node,
    scope: Scope,
    data: Omit<Binding, 'name' | 'scope' | 'node' | 'pattern' | 'path' | 'defaults'>,
    pathValue: Binding['path'] = [],
    defaults: Binding['defaults'] = [],
  ): void => {
    pattern = unwrap(pattern) || pattern;
    if (pattern.type === 'Identifier') {
      declare(pattern, scope, { ...data, pattern, path: pathValue, defaults });
      return;
    }
    if (pattern.type === 'AssignmentPattern') {
      declarePattern(pattern.left, scope, data, pathValue, [...defaults, { node: pattern.right, path: [] }]);
      return;
    }
    if (pattern.type === 'RestElement') {
      declarePattern(pattern.argument, scope, data, pathValue, defaults);
      return;
    }
    if (pattern.type === 'ObjectPattern') {
      for (const property of pattern.properties || []) {
        if (property.type === 'RestElement') {
          const part = { kind: 'object' as const, rest: true };
          declarePattern(property.argument, scope, data, [...pathValue, part],
            defaults.map((item) => ({ ...item, path: [...item.path, part] })));
        } else {
          const key = property.computed ? property.key : {
            type: 'StringLiteral', value: property.key?.name ?? property.key?.value,
            start: property.key?.start, end: property.key?.end,
          };
          const part = { kind: 'object' as const, key };
          declarePattern(property.value, scope, data, [...pathValue, part],
            defaults.map((item) => ({ ...item, path: [...item.path, part] })));
        }
      }
      return;
    }
    if (pattern.type === 'ArrayPattern') {
      (pattern.elements || []).forEach((element: Node | null, index: number) => {
        if (!element) return;
        const isRest = element.type === 'RestElement';
        const part = { kind: 'array' as const, index, ...(isRest ? { rest: true } : {}) };
        declarePattern(isRest ? element.argument : element, scope, data, [...pathValue, part],
          defaults.map((item) => ({ ...item, path: [...item.path, part] })));
      });
    }
  };
  for (const node of nodes) {
    const nodeScope = scopes.get(node) || rootScope;
    const outerScope = outerScopes.get(node) || rootScope;
    if (node.type === 'VariableDeclarator') {
      const declaration = parents.get(node);
      const isVar = declaration && declaration.kind === 'var';
      let targetScope = nodeScope;
      if (isVar) while (targetScope.parent && targetScope.kind !== 'Program' &&
        !targetScope.kind.includes('Function')) targetScope = targetScope.parent;
      if (isVar) {
        while (targetScope.parent && targetScope.kind !== 'Program' &&
          targetScope.kind !== 'FunctionDeclaration' && targetScope.kind !== 'FunctionExpression' &&
          targetScope.kind !== 'ArrowFunctionExpression' && targetScope.kind !== 'ObjectMethod' &&
          targetScope.kind !== 'ClassMethod') targetScope = targetScope.parent;
      }
      declarePattern(node.id, targetScope, { kind: 'variable', init: node.init, parameter: undefined });
    } else if (node.type === 'FunctionDeclaration' && node.id) {
      declare(node.id, outerScope, { kind: 'function', init: node, path: [], defaults: [] });
    } else if (node.type === 'ClassDeclaration' && node.id) {
      declare(node.id, outerScope, { kind: 'class', init: node, path: [], defaults: [] });
    } else if (node.type === 'ClassExpression' && node.id) {
      declare(node.id, nodeScope, { kind: 'class', init: node, path: [], defaults: [] });
    } else if (node.type === 'FunctionExpression' && node.id) {
      declare(node.id, nodeScope, { kind: 'function', init: node, path: [], defaults: [] });
    } else if (node.type === 'CatchClause' && node.param) {
      declarePattern(node.param, nodeScope, { kind: 'catch', init: undefined });
    } else if (node.type === 'ImportDeclaration') {
      for (const specifier of node.specifiers || []) {
        const imported = specifier.type === 'ImportDefaultSpecifier' ? 'default'
          : specifier.type === 'ImportNamespaceSpecifier' ? '*'
            : (specifier.imported.name || specifier.imported.value);
        declare(specifier.local, outerScope, {
          kind: 'import', init: undefined, path: [], defaults: [],
          importSource: node.source.value, importName: imported,
        });
      }
    } else if (node.type === 'TSEnumDeclaration' && node.id) {
      declare(node.id, outerScope, { kind: 'enum', init: node, path: [], defaults: [] });
    } else if ((node.type === 'TSTypeAliasDeclaration' || node.type === 'TSInterfaceDeclaration') && node.id) {
      declare(node.id, outerScope, { kind: 'type', init: node, path: [], defaults: [] });
    } else if (node.type === 'ClassProperty' && node.key && !node.computed) {
      // Class properties are resolved through their owning class rather than lexical scope.
    }
    if (isFunction(node)) {
      (node.params || []).forEach((param: Node, index: number) => {
        const target = unwrap(param.type === 'TSParameterProperty' ? param.parameter : param) || param;
        declarePattern(target, nodeScope, {
          kind: 'parameter', init: undefined, parameter: { fn: node, index },
        });
      });
    }
  }
  const environmentHintOffsets = [...source.matchAll(/\b(?:process|ProcessEnv|ImportMetaEnv|loadEnv|cleanEnv|createEnv)\b|import\s*\.\s*meta|@nestjs\/config|@t3-oss\/env-|class-transformer|envalid/g)]
    .map((match) => match.index!);
  return { abs, display, source, environmentHintOffsets, lineStarts, ast, parents, scopes, declarations,
    potentialEnv: new WeakMap(), potentialConfig: new WeakMap(), potentialProcess: new WeakMap(),
    potentialEnvFlow: new WeakMap(), potentialConfigFlow: new WeakMap(), potentialProcessFlow: new WeakMap(),
    functionEnvReturnCache: new WeakMap(),
    returnSourceCache: new WeakMap(),
    functionReturns: new WeakMap(),
    fastEnvironmentCandidateCache: new WeakMap(),
    environmentCandidateCache: new WeakMap(), containsEnvironmentCache: new WeakMap(),
    maybeEnvironmentSources: new WeakMap(), maybeEnvironmentBindings: new WeakMap(),
    visitorKeys, state, report };
}

export function* nodesOf(file: Info): Generator<Node> {
  if (file.scanNodes) {
    yield* file.scanNodes;
    return;
  }
  const pending: Node[] = [file.ast.program as Node];
  while (pending.length) {
    const node = pending.pop()!;
    yield node;
    pushChildren(node, file.visitorKeys, pending);
  }
}

export function sourceText(file: Info, node: Node | undefined, max = 60): string {
  if (!node) return '';
  const text = file.source.slice(node.start ?? 0, node.end ?? node.start ?? 0).replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max) + '…' : text;
}

export function lineOf(file: Info, node: Node): number {
  const offset = node.start ?? 0;
  let low = 0;
  let high = file.lineStarts.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (file.lineStarts[middle] <= offset) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function parentOf(file: Info, node: Node): Node | undefined {
  return file.parents.get(node);
}

export function resolveBinding(file: Info, node: Node, name?: string): Binding | undefined {
  const targetName = name ?? node.name;
  let scope = file.scopes.get(node);
  while (scope) {
    const found = scope.bindings.get(targetName);
    if (found) return found;
    scope = scope.parent;
  }
  return undefined;
}

export function infoFor(root: string, abs: string, source: string, ast: FileAst, report: boolean, state: ScanState): Info {
  const info = buildInfo(abs, toDisplayPath(root, abs), source, ast, report, state);
  const recordAssignmentSource = (binding: Binding | undefined, source: Node, pathValue: Binding['path']): void => {
    if (!binding) return;
    binding.changed = true;
    (binding.assignments ||= []).push({ source, path: pathValue });
  };
  const markPatternBindings = (original: Node, source: Node, pathValue: Binding['path'] = []): void => {
    const pattern = unwrap(original) || original;
    if (pattern.type === 'Identifier') {
      const binding = resolveBinding(info, pattern);
      recordAssignmentSource(binding, source, pathValue);
      return;
    }
    if (pattern.type === 'AssignmentPattern') {
      markPatternBindings(pattern.left, source, pathValue);
      markPatternBindings(pattern.left, pattern.right);
      return;
    }
    if (pattern.type === 'RestElement') {
      markPatternBindings(pattern.argument, source, pathValue);
      return;
    }
    if (pattern.type === 'ObjectPattern') {
      for (const property of pattern.properties || []) {
        if (property.type === 'RestElement') {
          const part = { kind: 'object' as const, rest: true };
          markPatternBindings(property.argument, source, [...pathValue, part]);
        } else {
          const key = property.computed ? property.key : {
            type: 'StringLiteral', value: property.key?.name ?? property.key?.value,
            start: property.key?.start, end: property.key?.end,
          };
          markPatternBindings(property.value, source, [...pathValue, { kind: 'object', key }]);
        }
      }
      return;
    }
    if (pattern.type === 'ArrayPattern') {
      (pattern.elements || []).forEach((element: Node | null, index: number) => {
        if (!element) return;
        if (element.type === 'RestElement') {
          markPatternBindings(element.argument, source,
            [...pathValue, { kind: 'array', index, rest: true }]);
        } else {
          markPatternBindings(element, source, [...pathValue, { kind: 'array', index }]);
        }
      });
    }
  };
  // Mark reassigned identifiers and mutated object or array bindings.
  for (const node of nodesOf(info)) {
    if (node.type === 'AssignmentExpression') {
      const left = unwrap(node.left) || node.left;
      if (left.type === 'Identifier') {
        const binding = resolveBinding(info, left);
        if (binding) {
          binding.changed = true;
          if (['=', '||=', '&&=', '??='].includes(node.operator)) {
            (binding.assignments ||= []).push({ source: node.right, path: [] });
          }
        }
      } else if (left.type === 'ObjectPattern' || left.type === 'ArrayPattern') {
        markPatternBindings(left, node.right);
      } else {
        let rootNode = left;
        while (rootNode && rootNode.type !== 'Identifier') rootNode = rootNode.object;
        if (rootNode) {
          const binding = resolveBinding(info, rootNode);
          if (binding) binding.mutated = true;
        }
      }
    } else if (node.type === 'UpdateExpression') {
      const target = unwrap(node.argument) || node.argument;
      if (target.type === 'Identifier') {
        const binding = resolveBinding(info, target);
        if (binding) binding.changed = true;
      }
    } else if (node.type === 'CallExpression') {
      const callee = unwrap(node.callee);
      if (callee?.type === 'MemberExpression' && ['push', 'unshift', 'splice'].includes(memberName(callee))) {
        const object = unwrap(callee.object);
        if (object?.type === 'Identifier') {
          const binding = resolveBinding(info, object);
          if (binding) binding.mutated = true;
        }
      }
      if (callee?.type === 'MemberExpression' && isObjectMethod(callee, 'assign')) {
        const first = node.arguments?.[0];
        const object = unwrap(first);
        if (object?.type === 'Identifier') {
          const binding = resolveBinding(info, object);
          if (binding) { binding.mutated = true; binding.copy = node; }
        }
      }
    }
  }
  return info;
}

export function memberName(node: Node): string {
  if (node.property?.type === 'PrivateName') return '#' + (node.property.id?.name || '');
  if (node.computed) {
    const property = unwrap(node.property);
    return property?.type === 'StringLiteral' ? property.value : '';
  }
  return node.property?.name || '';
}

export function isObjectMethod(node: Node, name: string): boolean {
  const object = unwrap(node.object);
  return object?.type === 'Identifier' && object.name === 'Object' && memberName(node) === name;
}


export function parseSource(parser: BabelParser, abs: string, source: string, visitorKeys: Record<string, string[]>): FileAst {
  const extension = path.extname(abs);
  const plugins: string[] = ['.ts', '.mts', '.cts'].includes(extension)
    ? ['typescript', 'decorators-legacy']
    : extension === '.tsx' ? ['typescript', 'jsx', 'decorators-legacy'] : ['jsx', 'decorators-legacy'];
  const ast = parser.parse(source, {
    sourceType: 'module',
    plugins,
    errorRecovery: true,
    attachComment: false,
    allowReturnOutsideFunction: true,
    allowImportExportEverywhere: true,
    allowAwaitOutsideFunction: true,
    allowNewTargetOutsideFunction: true,
    allowSuperOutsideMethod: true,
    allowUndeclaredExports: true,
  });
  const strip = (node: Node): void => {
    for (const key of visitorKeys[node.type] || []) {
      const child = node[key];
      if (Array.isArray(child)) {
        for (const item of child) if (item && typeof item.type === 'string') strip(item);
      } else if (child && typeof child.type === 'string') strip(child);
    }
    delete node.loc;
    delete node.extra;
    delete node.leadingComments;
    delete node.innerComments;
    delete node.trailingComments;
  };
  strip(ast);
  delete ast.comments;
  delete ast.errors;
  return ast;
}
