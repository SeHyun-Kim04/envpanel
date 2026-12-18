import type { Binding, CandidateResult, Context, FlowCache, Info, Node, Value } from './types';
import { MAX_DEPTH, MAX_VALUES } from './types';
import type { AliasConfig } from './modules';
import { getImportBinding, moduleFor, sourceMayExportName } from './modules';
import { isFunction, isObjectMethod, memberName, parentOf, resolveBinding, sourceText, unwrap } from './parse';
import { callbackParameterValues, classPropertyResolution, enclosingClass, findClassProperty, invokeFunction, resolveExport } from './index';
import { configServiceImport, factoryConfigParameter, isConfigType, isEnvironmentType, isProcessType, potentialSource } from './sources';

export function makeContext(): Context {
  return { args: new Map(), depth: 0 };
}

export function contextValue(context: Context, binding: Binding): Value[] | undefined {
  let current: Context | undefined = context;
  while (current) {
    const value = current.args.get(binding);
    if (value) return value;
    current = current.parent;
  }
  return undefined;
}

export function contextHasValues(context: Context): boolean {
  let current: Context | undefined = context;
  while (current) {
    if (current.args.size) return true;
    current = current.parent;
  }
  return false;
}

export function childContext(parent: Context): Context {
  return { parent, args: new Map(), depth: parent.depth + 1 };
}

export function unknownValue(): Value {
  return { kind: 'unknown' };
}

export function valueString(value: Value): string | undefined {
  if (value.kind === 'string') return value.value;
  if (value.kind === 'number') return String(value.value);
  return undefined;
}

export function isNonEnvironmentLiteral(original: Node | undefined): boolean {
  const node = original && (unwrap(original) || original);
  return !!node && (
    node.type === 'StringLiteral' || node.type === 'DirectiveLiteral' || node.type === 'NumericLiteral' ||
    node.type === 'BooleanLiteral' || node.type === 'NullLiteral' || node.type === 'BigIntLiteral' ||
    node.type === 'RegExpLiteral' || (node.type === 'TemplateLiteral' && !(node.expressions || []).length)
  );
}

function literalResult(node: Node): CandidateResult | undefined {
  if (node.type === 'StringLiteral' || node.type === 'DirectiveLiteral') {
    return { values: [{ kind: 'string', value: node.value }], incomplete: false };
  }
  if (node.type === 'NumericLiteral' || node.type === 'BigIntLiteral') {
    return { values: [{ kind: 'number', value: Number(node.value) }], incomplete: false };
  }
  if (node.type === 'BooleanLiteral') return { values: [{ kind: 'boolean', value: node.value }], incomplete: false };
  if (node.type === 'NullLiteral' || node.type === 'RegExpLiteral') return { values: [], incomplete: false };
  if (node.type === 'TemplateLiteral' && !(node.expressions || []).length) {
    return { values: [{ kind: 'string', value: node.quasis?.[0]?.value?.cooked || '' }], incomplete: false };
  }
  return undefined;
}

function directLiteralBindingResult(file: Info, binding: Binding): CandidateResult | undefined {
  if (binding.kind !== 'variable' || binding.path.length || binding.changed || binding.mutated || binding.copy || !binding.init) return undefined;
  const init = unwrap(binding.init) || binding.init;
  return isNonEnvironmentLiteral(init) ? literalResult(init) : undefined;
}

export function bounded(values: Value[], incomplete = false, file?: Info): CandidateResult {
  if (values.length < 2) return { values, incomplete };
  const unique: Value[] = [];
  const primitiveSeen = new Map<string, Set<string>>();
  const nodeSeen = new WeakMap<Info, WeakMap<Node, Set<string>>>();
  const moduleSeen = new Map<Info, Set<string>>();
  const labelSeen = new Map<string, Set<string>>();
  let unknownSeen = false;
  for (const value of values) {
    let duplicate = false;
    if (value.kind === 'string' || value.kind === 'number' || value.kind === 'boolean') {
      let seen = primitiveSeen.get(value.kind);
      if (!seen) { seen = new Set(); primitiveSeen.set(value.kind, seen); }
      const key = String(value.value);
      duplicate = seen.has(key);
      seen.add(key);
    } else if (value.kind === 'object' || value.kind === 'array' || value.kind === 'function' ||
      value.kind === 'class' || value.kind === 'enum' || value.kind === 'enum-member') {
      let byNode = nodeSeen.get(value.file);
      if (!byNode) { byNode = new WeakMap(); nodeSeen.set(value.file, byNode); }
      let kinds = byNode.get(value.node);
      if (!kinds) { kinds = new Set(); byNode.set(value.node, kinds); }
      duplicate = kinds.has(value.kind);
      kinds.add(value.kind);
    } else if (value.kind === 'module') {
      let seen = moduleSeen.get(value.file);
      if (!seen) { seen = new Set(); moduleSeen.set(value.file, seen); }
      duplicate = seen.has(value.specifier);
      seen.add(value.specifier);
    } else if (value.kind === 'env' || value.kind === 'config') {
      let seen = labelSeen.get(value.kind);
      if (!seen) { seen = new Set(); labelSeen.set(value.kind, seen); }
      duplicate = seen.has(value.label);
      seen.add(value.label);
    } else {
      duplicate = unknownSeen;
      unknownSeen = true;
    }
    if (duplicate) continue;
    unique.push(value);
    if (unique.length >= MAX_VALUES) {
      if (file) markTruncated(file, 'values');
      return { values: unique, incomplete: true };
    }
  }
  return { values: unique, incomplete };
}

type Expanded<T> = T[] & { incomplete?: boolean };

function expansionResult<T>(values: T[], incomplete: boolean): Expanded<T> {
  Object.defineProperty(values, 'incomplete', { value: incomplete, configurable: true });
  return values as Expanded<T>;
}

export type CacheMark = {
  flowVersion: number;
  cycleVersion: number;
  sourceCycleVersion: number;
  truncationVersion: number;
  depthTruncationVersion: number;
  valueTruncationVersion: number;
};

export function markCacheState(file: Info): CacheMark {
  const state = file.state;
  return {
    flowVersion: state.flowVersion,
    cycleVersion: state.cycleVersion,
    sourceCycleVersion: state.sourceCycleVersion,
    truncationVersion: state.truncationVersion,
    depthTruncationVersion: state.depthTruncationVersion,
    valueTruncationVersion: state.valueTruncationVersion,
  };
}

export function readFlowCache<T>(file: Info, entry: FlowCache<T> | undefined, depth: number): T | undefined {
  if (!entry || entry.version !== file.state.flowVersion) return undefined;
  const budget = MAX_DEPTH - depth;
  if (entry.depthBudget !== undefined) {
    const truncated = !!entry.depthTruncated || !!entry.valueTruncated;
    if (truncated ? entry.depthBudget !== budget : budget < entry.depthBudget) return undefined;
  }
  if (entry.depthTruncated) markTruncated(file, 'depth');
  if (entry.valueTruncated) markTruncated(file, 'values');
  return entry.value;
}

export function makeFlowCache<T>(file: Info, value: T, depth: number, mark: CacheMark): FlowCache<T> | undefined {
  const state = file.state;
  if (mark.flowVersion !== state.flowVersion || mark.cycleVersion !== state.cycleVersion ||
    mark.sourceCycleVersion !== state.sourceCycleVersion) return undefined;
  const depthTruncated = mark.depthTruncationVersion !== state.depthTruncationVersion;
  const valueTruncated = mark.valueTruncationVersion !== state.valueTruncationVersion;
  if (!depthTruncated && !valueTruncated && mark.truncationVersion !== state.truncationVersion) return undefined;
  if (!depthTruncated && !valueTruncated && isIncompleteResult(value)) return undefined;
  return {
    version: state.flowVersion,
    value,
    depthBudget: MAX_DEPTH - depth,
    ...(depthTruncated || valueTruncated ? {
      depthTruncated,
      valueTruncated,
    } : {}),
  };
}

function isIncompleteResult(value: unknown): boolean {
  return !!value && typeof value === 'object' && 'incomplete' in value && (value as CandidateResult).incomplete;
}

export function markTruncated(file: Info, kind: 'depth' | 'values' = 'depth'): void {
  file.state.truncationVersion++;
  if (kind === 'depth') file.state.depthTruncationVersion++;
  else file.state.valueTruncationVersion++;
}

export function markCycleTruncated(file: Info, source = false): void {
  file.state.truncationVersion++;
  file.state.cycleVersion++;
  if (source) file.state.sourceCycleVersion++;
}

function appendExpansion<T>(target: T[], values: T[], file: Info): boolean {
  if (!values.length) return true;
  const remaining = MAX_VALUES - target.length;
  if (remaining <= 0) {
    markTruncated(file, 'values');
    return false;
  }
  const count = Math.min(remaining, values.length);
  for (let index = 0; index < count; index++) target.push(values[index]);
  if (count < values.length || target.length >= MAX_VALUES) {
    markTruncated(file, 'values');
    return false;
  }
  return true;
}

function collectValues(file: Info, groups: Value[][]): Value[] {
  const values: Value[] = [];
  for (const group of groups) if (!appendExpansion(values, group, file)) break;
  return values;
}

export function concatResults(results: CandidateResult[], file?: Info): CandidateResult {
  return bounded(results.flatMap((result) => result.values), results.some((result) => result.incomplete), file);
}


export function importValue(binding: Binding, file: Info, graph: Map<string, Info>, root: string, aliases: AliasConfig, depth: number): CandidateResult {
  const cached = file.state.reference ? undefined : readFlowCache(file, file.state.importValues.get(binding), depth);
  if (cached !== undefined) return cached;
  const mark = markCacheState(file);
  const result = importValueUncached(binding, file, graph, root, aliases, depth);
  const incomplete = result.incomplete || mark.truncationVersion !== file.state.truncationVersion;
  const complete = incomplete === result.incomplete ? result : { ...result, incomplete };
  const entry = !file.state.reference ? makeFlowCache(file, complete, depth, mark) : undefined;
  if (entry) file.state.importValues.set(binding, entry);
  return complete;
}

function importValueUncached(binding: Binding, file: Info, graph: Map<string, Info>, root: string, aliases: AliasConfig, depth: number): CandidateResult {
  const imported = getImportBinding(binding);
  if (!imported) return { values: [unknownValue()], incomplete: false };
  if (imported.source === 'process' || imported.source === 'node:process') {
    if (imported.name === 'default' || imported.name === '*') return { values: [{ kind: 'process' }], incomplete: false };
    if (imported.name === 'env') return { values: [{ kind: 'env', label: binding.name }], incomplete: false };
  }
  if (!sourceMayExportName(root, file, imported.source, imported.name, aliases)) {
    return { values: [unknownValue()], incomplete: false };
  }
  const target = moduleFor(root, file, imported.source, graph, aliases);
  if (!target) return { values: [{ kind: 'module', file, specifier: imported.source }], incomplete: false };
  if (imported.name === '*') return { values: [{ kind: 'module', file: target, specifier: imported.source }], incomplete: false };
  const exported = resolveExport(target, imported.name, graph, root, aliases);
  if (!exported) return { values: [unknownValue()], incomplete: false };
  if (exported.value) return { values: [exported.value], incomplete: false };
  if (exported.binding) return evalBinding(exported.file, exported.binding, graph, root, aliases, makeContext(), depth + 1);
  return exported.node ? evalExpr(exported.file, exported.node, graph, root, aliases, makeContext(), depth + 1)
    : { values: [unknownValue()], incomplete: false };
}

function enumValues(file: Info, node: Node, graph: Map<string, Info>, root: string, aliases: AliasConfig, context: Context, depth: number): Value[] {
  const members = node.members || [];
  let previous: Value = { kind: 'number', value: -1 };
  const values: Value[] = [];
  for (const member of members) {
    let value: Value | undefined;
    if (member.initializer) value = evalExpr(file, member.initializer, graph, root, aliases, context, depth + 1).values
      .map((candidate) => candidate.kind === 'string' || candidate.kind === 'number' ? candidate : undefined)
      .find(Boolean);
    if (!value) value = previous.kind === 'number' ? { kind: 'number', value: previous.value + 1 } : unknownValue();
    values.push(value);
    previous = value;
  }
  return values;
}

function typeValues(file: Info, typeNode: Node | undefined, graph: Map<string, Info>, root: string, aliases: AliasConfig, context: Context, depth: number, active = new Set<string>()): CandidateResult {
  if (!typeNode) return { values: [], incomplete: true };
  if (depth > MAX_DEPTH) { markTruncated(file); return { values: [], incomplete: true }; }
  const cacheable = !file.state.reference && active.size === 0 && !contextHasValues(context);
  let fileCache = file.state.typeValues.get(file);
  if (!fileCache) { fileCache = new WeakMap(); file.state.typeValues.set(file, fileCache); }
  if (cacheable) {
    const cached = readFlowCache(file, fileCache.get(typeNode), depth);
    if (cached !== undefined) return cached;
  }
  const mark = markCacheState(file);
  const result = typeValuesUncached(file, typeNode, graph, root, aliases, context, depth, active);
  const incomplete = result.incomplete || mark.truncationVersion !== file.state.truncationVersion;
  const complete = incomplete === result.incomplete ? result : { ...result, incomplete };
  const entry = cacheable ? makeFlowCache(file, complete, depth, mark) : undefined;
  if (entry) fileCache.set(typeNode, entry);
  return complete;
}

function typeValuesUncached(file: Info, typeNode: Node | undefined, graph: Map<string, Info>, root: string, aliases: AliasConfig, context: Context, depth: number, active: Set<string>): CandidateResult {
  if (!typeNode || depth > MAX_DEPTH) return { values: [], incomplete: true };
  const type = typeNode.type === 'TSTypeAnnotation' ? typeNode.typeAnnotation : typeNode;
  if (type.type === 'TSLiteralType') {
    const literal = type.literal;
    if (literal.type === 'StringLiteral') return { values: [{ kind: 'string', value: literal.value }], incomplete: false };
    if (literal.type === 'NumericLiteral') return { values: [{ kind: 'number', value: literal.value }], incomplete: false };
    return { values: [], incomplete: false };
  }
  if (type.type === 'TSUnionType' || type.type === 'TSIntersectionType') {
    return concatResults((type.types || []).map((item: Node) => typeValues(file, item, graph, root, aliases, context, depth + 1, active)), file);
  }
  if (type.type === 'TSTemplateLiteralType') {
    let candidates: string[] = [type.quasis?.[0]?.value?.cooked || ''];
    let incomplete = false;
    for (let index = 0; index < (type.types || []).length; index++) {
      const part = typeValues(file, type.types[index], graph, root, aliases, context, depth + 1, active);
      incomplete ||= part.incomplete;
      const texts = part.values.map(valueString).filter((value): value is string => value !== undefined);
      if (!texts.length) { incomplete = true; return { values: [], incomplete }; }
      const expanded = candidates.flatMap((prefix) => texts.map((text) => prefix + text + (type.quasis[index + 1]?.value?.cooked || '')));
      if (expanded.length > MAX_VALUES) incomplete = true;
      candidates = expanded.slice(0, MAX_VALUES);
    }
    return bounded(candidates.map((value) => ({ kind: 'string', value })), incomplete || candidates.length >= MAX_VALUES, file);
  }
  if (type.type === 'TSTypeOperator' && type.operator === 'keyof') {
    const operand = type.typeAnnotation;
    if (operand.type === 'TSTypeQuery') {
      const value = evalExpr(file, operand.exprName, graph, root, aliases, context, depth + 1);
      return bounded(value.values.flatMap((item) => item.kind === 'object'
        ? objectProperties(item.file, item.node, graph, root, aliases, context, depth + 1).flatMap((property) => property.name ? [{ kind: 'string', value: property.name } as Value] : [])
        : []), value.incomplete, file);
    }
  }
  if (type.type === 'TSTypeQuery') {
    const expression = type.exprName;
    if (expression.type === 'Identifier') {
      const binding = resolveBinding(file, expression);
      if (binding) return evalBinding(file, binding, graph, root, aliases, context, depth + 1);
    }
    return evalExpr(file, expression, graph, root, aliases, context, depth + 1);
  }
  if (type.type === 'TSIndexedAccessType') {
    const objectType = type.objectType;
    if (objectType.type === 'TSTypeQuery') {
      const value = evalExpr(file, objectType.exprName, graph, root, aliases, context, depth + 1);
      const index = type.indexType;
      if (index.type === 'TSNumberKeyword') {
        return bounded(value.values.flatMap((item) => item.kind === 'array'
          ? arrayElements(item.file, item.node, graph, root, aliases, context, depth + 1).flat() : []), false, file);
      }
      if (index.type === 'TSTypeOperator' && index.operator === 'keyof') {
        return bounded(value.values.flatMap((item) => item.kind === 'object'
          ? objectProperties(item.file, item.node, graph, root, aliases, context, depth + 1).flatMap((property) => property.values)
          : []), false, file);
      }
    }
    return { values: [], incomplete: true };
  }
  if (type.type === 'TSTypeReference') {
    const nameNode = type.typeName;
    const name = nameNode.type === 'Identifier' ? nameNode.name
      : nameNode.type === 'TSQualifiedName' ? nameNode.right?.name || '' : '';
    const binding = name && nameNode.type === 'Identifier' ? resolveBinding(file, nameNode, name) : undefined;
    if (name === 'Process' && type.typeName?.type === 'TSQualifiedName' && type.typeName.left?.name === 'NodeJS') {
      return { values: [{ kind: 'process' }], incomplete: false };
    }
    if (name === 'ProcessEnv' || name === 'ImportMetaEnv' || (name === 'Process' && type.typeParameters)) {
      return { values: [{ kind: 'env', label: name }], incomplete: false };
    }
    if (binding?.kind === 'import' && binding.importSource === '@nestjs/config' && binding.importName === 'ConfigService') {
      return { values: [{ kind: 'config', label: name }], incomplete: false };
    }
    if (binding?.kind === 'type' && binding.init?.type === 'TSTypeAliasDeclaration') {
      const key = file.abs + ':' + binding.name;
      if (active.has(key)) { markCycleTruncated(file); return { values: [], incomplete: true }; }
      const next = new Set(active); next.add(key);
      return typeValues(file, binding.init.typeAnnotation, graph, root, aliases, context, depth + 1, next);
    }
    if (binding?.kind === 'enum') {
      return { values: enumValues(file, binding.init!, graph, root, aliases, context, depth + 1), incomplete: false };
    }
    if (binding?.kind === 'import') {
      const imported = getImportBinding(binding);
      if (imported) {
        const target = moduleFor(root, file, imported.source, graph, aliases);
        const found = target && resolveExport(target, imported.name, graph, root, aliases);
        if (found?.binding?.kind === 'type' && found.binding.init?.type === 'TSTypeAliasDeclaration') {
          return typeValues(found.file, found.binding.init.typeAnnotation, graph, root, aliases, context, depth + 1, active);
        }
        if (found?.binding?.kind === 'enum') return { values: enumValues(found.file, found.binding.init!, graph, root, aliases, context, depth + 1), incomplete: false };
      }
    }
    if (name === 'Uppercase' || name === 'Lowercase' || name === 'Capitalize' || name === 'Uncapitalize') {
      const inner = type.typeParameters?.params?.[0];
      const base = typeValues(file, inner, graph, root, aliases, context, depth + 1, active);
      return bounded(base.values.map((value) => {
        const text = valueString(value);
        if (text === undefined) return value;
        const transformed = name === 'Uppercase' ? text.toUpperCase()
          : name === 'Lowercase' ? text.toLowerCase()
            : name === 'Capitalize' ? text.charAt(0).toUpperCase() + text.slice(1)
              : text.charAt(0).toLowerCase() + text.slice(1);
        return { kind: 'string', value: transformed } as Value;
      }), base.incomplete, file);
    }
  }
  return { values: [], incomplete: true };
}

function typeOfBinding(file: Info, binding: Binding): Node | undefined {
  if (binding.parameter) {
    const param = binding.parameter.fn.params[binding.parameter.index];
    let target = param?.type === 'TSParameterProperty' ? param.parameter : param;
    while (target?.type === 'AssignmentPattern') target = target.left;
    return target?.typeAnnotation;
  }
  const declaration = binding.node;
  if (declaration.typeAnnotation) return declaration.typeAnnotation;
  const parent = parentOf(file, declaration);
  if (parent?.type === 'VariableDeclarator' && parent.id?.typeAnnotation) return parent.id.typeAnnotation;
  return undefined;
}

function classTypeValues(file: Info, typeNode: Node | undefined, graph: Map<string, Info>, root: string, aliases: AliasConfig, context: Context, depth: number): Value[] {
  if (!typeNode) return [];
  if (depth > MAX_DEPTH) { markTruncated(file); return []; }
  const cacheable = !file.state.reference && !contextHasValues(context);
  let fileCache = file.state.classTypeValues.get(file);
  if (!fileCache) { fileCache = new WeakMap(); file.state.classTypeValues.set(file, fileCache); }
  if (cacheable) {
    const cached = readFlowCache(file, fileCache.get(typeNode), depth);
    if (cached !== undefined) return cached.values;
  }
  const mark = markCacheState(file);
  const values = classTypeValuesUncached(file, typeNode, graph, root, aliases, context, depth);
  const incomplete = mark.truncationVersion !== file.state.truncationVersion;
  const entry = cacheable ? makeFlowCache(file, { values, incomplete }, depth, mark) : undefined;
  if (entry) fileCache.set(typeNode, entry);
  return values;
}

function classTypeValuesUncached(file: Info, typeNode: Node | undefined, graph: Map<string, Info>, root: string, aliases: AliasConfig, context: Context, depth: number): Value[] {
  if (!typeNode || depth > MAX_DEPTH) return [];
  const type = typeNode.type === 'TSTypeAnnotation' ? typeNode.typeAnnotation : typeNode;
  if (type.type === 'TSUnionType') return type.types.flatMap((item: Node) => classTypeValues(file, item, graph, root, aliases, context, depth + 1));
  if (type.type !== 'TSTypeReference' || type.typeName?.type !== 'Identifier') return [];
  const binding = resolveBinding(file, type.typeName);
  if (!binding) return [];
  const resolved = evalBinding(file, binding, graph, root, aliases, context, depth + 1).values;
  return resolved.filter((value) => value.kind === 'class');
}

export function bindingType(file: Info, binding: Binding): Node | undefined {
  return typeOfBinding(file, binding);
}

export function evalBinding(file: Info, binding: Binding, graph: Map<string, Info>, root: string, aliases: AliasConfig, context: Context, depth: number): CandidateResult {
  if (depth > MAX_DEPTH) {
    const literal = directLiteralBindingResult(file, binding);
    if (literal) return literal;
    markTruncated(file);
    return { values: [], incomplete: true };
  }
  const overridden = contextValue(context, binding);
  if (overridden) return bounded(overridden, false, file);
  const state = file.state;
  const cacheable = !state.reference && !contextHasValues(context);
  if (cacheable) {
    const cached = readFlowCache(file, state.bindingValues.get(binding), depth);
    if (cached !== undefined) return cached;
  }
  const activeIndex = state.activeBindingIndex.get(binding);
  if (activeIndex !== undefined) {
    markCycleTruncated(file);
    return { values: [], incomplete: true };
  }
  const stackIndex = state.activeBindings.length;
  const mark = markCacheState(file);
  state.activeBindingIndex.set(binding, stackIndex);
  state.activeBindings.push(binding);
  let result: CandidateResult;
  try {
    result = evalBindingUncached(file, binding, graph, root, aliases, context, depth);
  } finally {
    state.activeBindings.pop();
    state.activeBindingIndex.delete(binding);
  }
  const incomplete = result.incomplete || mark.truncationVersion !== state.truncationVersion;
  const complete = incomplete === result.incomplete ? result : { ...result, incomplete };
  const entry = cacheable ? makeFlowCache(file, complete, depth, mark) : undefined;
  if (entry) state.bindingValues.set(binding, entry);
  return complete;
}

function evalBindingUncached(file: Info, binding: Binding, graph: Map<string, Info>, root: string, aliases: AliasConfig, context: Context, depth: number): CandidateResult {
  if (depth > MAX_DEPTH) return { values: [], incomplete: true };
  if (binding.kind === 'import') {
    if (binding.importSource === 'process' || binding.importSource === 'node:process') return importValue(binding, file, graph, root, aliases, depth);
    return importValue(binding, file, graph, root, aliases, depth);
  }
  if (binding.changed || (binding.mutated && !binding.copy)) {
    const type = bindingType(file, binding);
    if (isEnvironmentType(file, type)) return { values: [{ kind: 'env', label: binding.name }], incomplete: true };
    if (isConfigType(file, type)) return { values: [{ kind: 'config', label: binding.name }], incomplete: true };
    if (binding.kind === 'variable' && binding.init) {
      const initial = evalExpr(file, binding.init, graph, root, aliases, context, depth + 1);
      const values = binding.path.length
        ? extractPath(initial.values, binding.path, file, graph, root, aliases, context, depth + 1)
        : initial.values;
      const defaults = binding.defaults.flatMap((item) => {
        const fallback = evalExpr(file, item.node, graph, root, aliases, context, depth + 1).values;
        return item.path.length
          ? extractPath(fallback, item.path, file, graph, root, aliases, context, depth + 1) : fallback;
      });
      const sources = [...values, ...defaults].filter((value) => value.kind === 'env' || value.kind === 'process' || value.kind === 'config');
      if (sources.length) return bounded(sources, true, file);
    }
    return { values: [], incomplete: true };
  }
  if (binding.kind === 'parameter') {
    const parameter = binding.parameter!;
    const type = bindingType(file, binding);
    if (binding.path.length === 0 && isProcessType(file, type)) return { values: [{ kind: 'process' }], incomplete: false };
    if (binding.path.length === 0 && isEnvironmentType(file, type)) return { values: [{ kind: 'env', label: binding.name }], incomplete: false };
    if (binding.path.length === 0 && isConfigType(file, type)) return { values: [{ kind: 'config', label: binding.name }], incomplete: false };
    if (factoryConfigParameter(file, parameter.fn, parameter.index)) return { values: [{ kind: 'config', label: binding.name }], incomplete: false };
    const typeResult = binding.path.length === 0
      ? typeValues(file, type, graph, root, aliases, context, depth + 1)
      : { values: [], incomplete: false };
    if (typeResult.values.length) return typeResult;
    const defaults = binding.defaults.flatMap((item) => {
      const values = evalExpr(file, item.node, graph, root, aliases, context, depth + 1).values;
      return item.path.length
        ? extractPath(values, item.path, file, graph, root, aliases, context, depth + 1) : values;
    });
    if (defaults.length) return bounded(defaults, false, file);
    const callback = callbackParameterValues(file, binding, graph, root, aliases, context, depth + 1);
    if (callback.values.length) return callback;
    for (const kind of ['process', 'env', 'config'] as const) {
      if (file.state.flowBindings.get(kind)?.has(binding)) return { values: [{ kind, label: binding.name } as Value], incomplete: false };
    }
    return { values: [], incomplete: true };
  }
  if (binding.kind === 'enum') return { values: [{ kind: 'enum', file, node: binding.init! }], incomplete: false };
  if (binding.kind === 'class') return { values: [{ kind: 'class', file, node: binding.init! }], incomplete: false };
  if (binding.kind === 'function') return { values: [{ kind: 'function', file, node: binding.init! }], incomplete: false };
  if (binding.kind === 'type') return typeValues(file, binding.init?.typeAnnotation, graph, root, aliases, context, depth + 1);
  if (binding.kind === 'variable' && binding.init) {
    const next = childContext(context);
    if (binding.copy) return evalExpr(file, binding.copy, graph, root, aliases, next, depth + 1);
    const initial = evalExpr(file, binding.init, graph, root, aliases, next, depth + 1);
    const resolved = binding.path.length ? extractPath(initial.values, binding.path, file, graph, root, aliases, next, depth + 1) : initial.values;
    const defaults = binding.defaults.flatMap((item) => {
      const values = evalExpr(file, item.node, graph, root, aliases, next, depth + 1).values;
      return item.path.length ? extractPath(values, item.path, file, graph, root, aliases, next, depth + 1) : values;
    });
    return bounded([...resolved, ...defaults], initial.incomplete, file);
  }
  if (binding.init) return evalExpr(file, binding.init, graph, root, aliases, context, depth + 1);
  let declaration = parentOf(file, binding.node);
  while (declaration && declaration.type !== 'VariableDeclaration') declaration = parentOf(file, declaration);
  const loop = declaration && parentOf(file, declaration);
  if (loop?.type === 'ForOfStatement' && loop.left === declaration) {
    const source = evalExpr(file, loop.right, graph, root, aliases, context, depth + 1);
    const values = source.values.flatMap((item) => item.kind === 'array'
      ? arrayElements(item.file, item.node, graph, root, aliases, context, depth + 1).flatMap((element) =>
        binding.path.length ? extractPath(element, binding.path, file, graph, root, aliases, context, depth + 1) : element)
      : []);
    return bounded(values, source.incomplete, file);
  }
  if (loop?.type === 'ForInStatement' && loop.left === declaration) {
    const source = evalExpr(file, loop.right, graph, root, aliases, context, depth + 1);
    return bounded(source.values.flatMap((item) => item.kind === 'object'
      ? objectProperties(item.file, item.node, graph, root, aliases, context, depth + 1)
        .flatMap((property) => property.name ? [{ kind: 'string', value: property.name } as Value] : [])
      : []), false, file);
  }
  return { values: [], incomplete: true };
}

export function extractPath(values: Value[], pathItems: Binding['path'], file: Info, graph: Map<string, Info>, root: string, aliases: AliasConfig, context: Context, depth: number): Value[] {
  if (depth > MAX_DEPTH) { markTruncated(file); return []; }
  let current = values;
  for (const item of pathItems) {
    const next: Value[] = [];
    for (const value of current) {
      if (item.kind === 'object') {
        if (item.rest) {
          if (value.kind === 'object' || value.kind === 'env' || value.kind === 'process') next.push(value);
          continue;
        }
        const wanted = item.key ? evalExpr(file, item.key, graph, root, aliases, context, depth + 1).values.map(valueString).filter((text): text is string => text !== undefined) : [];
        if (value.kind === 'object') {
          const props = objectProperties(value.file, value.node, graph, root, aliases, context, depth + 1);
          for (const prop of props) if (!wanted.length || wanted.includes(prop.name || '')) {
            if (!appendExpansion(next, prop.values, file)) break;
          }
        } else if (value.kind === 'module') {
          for (const key of wanted) if (!appendExpansion(next, propertyCandidates(file, value, key, graph, root, aliases, context, depth + 1), file)) break;
        } else if (value.kind === 'class') {
          for (const key of wanted) if (!appendExpansion(next, propertyCandidates(file, value, key, graph, root, aliases, context, depth + 1), file)) break;
        } else if (value.kind === 'process' && wanted.includes('env')) {
          next.push({ kind: 'env', label: 'process.env' });
        } else if (value.kind === 'env' && !item.key) {
          next.push(value);
        }
      } else {
        const elements = value.kind === 'array' ? arrayElements(value.file, value.node, graph, root, aliases, context, depth + 1) : [];
        if (item.rest) {
          const start = item.index ?? 0;
          next.push({ kind: 'array', file: value.kind === 'array' ? value.file : file, node: {
            type: 'SyntheticArray', syntheticElements: elements.slice(start),
          } });
        } else if (item.index !== undefined) appendExpansion(next, elements[item.index] || [], file);
        else for (const element of elements) if (!appendExpansion(next, element, file)) break;
      }
    }
    current = next;
    if (current.length >= MAX_VALUES) break;
  }
  return current;
}

export function objectProperties(file: Info, node: Node, graph: Map<string, Info>, root: string, aliases: AliasConfig, context: Context, depth: number): Array<{ name?: string; values: Value[] }> {
  if (depth > MAX_DEPTH) { markTruncated(file); return expansionResult([], true); }
  const target = unwrap(node) || node;
  if (target.type !== 'ObjectExpression' && target.type !== 'ObjectPattern') return expansionResult([], false);
  let active = file.state.activeContainerExpansions.get(file);
  if (!active) { active = new WeakSet(); file.state.activeContainerExpansions.set(file, active); }
  if (active.has(target)) { markCycleTruncated(file); return expansionResult([], true); }
  active.add(target);
  const version = file.state.truncationVersion;
  const result: Array<{ name?: string; values: Value[] }> = [];
  let incomplete = false;
  try {
    for (const property of target.properties || []) {
      if (result.length >= MAX_VALUES) { markTruncated(file, 'values'); incomplete = true; break; }
      if (property.type === 'SpreadElement' || property.type === 'RestElement') {
        const spreadResult = evalExpr(file, property.argument, graph, root, aliases, context, depth + 1);
        incomplete ||= spreadResult.incomplete;
        for (const value of spreadResult.values) {
          if (value.kind !== 'object') continue;
          const expanded = objectProperties(value.file, value.node, graph, root, aliases, context, depth + 1);
          incomplete ||= !!(expanded as Expanded<{ name?: string; values: Value[] }>).incomplete;
          for (const item of expanded) {
            if (result.length >= MAX_VALUES) { markTruncated(file, 'values'); incomplete = true; break; }
            result.push(item);
          }
          if (result.length >= MAX_VALUES) break;
        }
        continue;
      }
      let names: string[] = [];
      if (!property.computed) names = [property.key.name ?? property.key.value ?? String(property.key.value)];
      else {
        const keyResult = evalExpr(file, property.key, graph, root, aliases, context, depth + 1);
        incomplete ||= keyResult.incomplete;
        names = keyResult.values.map(valueString).filter((name): name is string => name !== undefined);
      }
      const valueNode = property.type === 'ObjectMethod' ? property : property.value;
      const valueResult = evalExpr(file, valueNode, graph, root, aliases, context, depth + 1);
      incomplete ||= valueResult.incomplete;
      const values = valueResult.values;
      if (names.length) for (const name of names) {
        if (result.length >= MAX_VALUES) { markTruncated(file, 'values'); incomplete = true; break; }
        result.push({ name, values });
      }
      else result.push({ values });
    }
  } finally {
    active.delete(target);
  }
  return expansionResult(result, incomplete || version !== file.state.truncationVersion);
}

export function explicitObjectProperty(file: Info, expression: Node, key: string, graph: Map<string, Info>, root: string, aliases: AliasConfig, context: Context, depth: number, seen = new Set<Binding>()): Node | undefined {
  const object = unwrap(expression) || expression;
  if (depth > MAX_DEPTH) { markTruncated(file); return undefined; }
  if (object.type === 'Identifier') {
    const binding = resolveBinding(file, object);
    if (!binding || binding.changed || binding.mutated || !binding.init) return undefined;
    if (seen.has(binding)) { markCycleTruncated(file); return undefined; }
    const next = new Set(seen); next.add(binding);
    return explicitObjectProperty(file, binding.init, key, graph, root, aliases, context, depth + 1, next);
  }
  if (object.type !== 'ObjectExpression') return undefined;
  let found: Node | undefined;
  for (const property of object.properties || []) {
    if (property.type !== 'ObjectProperty') continue;
    const names = property.computed
      ? evalExpr(file, property.key, graph, root, aliases, context, depth + 1).values.map(valueString)
      : [property.key?.name ?? property.key?.value];
    if (names.includes(key)) found = property.value;
  }
  return found;
}

export function arrayElements(file: Info, node: Node, graph: Map<string, Info>, root: string, aliases: AliasConfig, context: Context, depth: number): Value[][] {
  if (depth > MAX_DEPTH) { markTruncated(file); return expansionResult([], true); }
  const target = unwrap(node) || node;
  if (target.type === 'SyntheticArray') {
    const elements = target.syntheticElements || [target.syntheticValues || []];
    if (elements.length > MAX_VALUES) { markTruncated(file, 'values'); return expansionResult(elements.slice(0, MAX_VALUES), true); }
    return expansionResult(elements, false);
  }
  if (target.type !== 'ArrayExpression' && target.type !== 'ArrayPattern') return expansionResult([], false);
  let active = file.state.activeContainerExpansions.get(file);
  if (!active) { active = new WeakSet(); file.state.activeContainerExpansions.set(file, active); }
  if (active.has(target)) { markCycleTruncated(file); return expansionResult([], true); }
  active.add(target);
  const version = file.state.truncationVersion;
  const result: Value[][] = [];
  let incomplete = false;
  try {
    for (const element of target.elements || []) {
      if (result.length >= MAX_VALUES) { markTruncated(file, 'values'); incomplete = true; break; }
      if (!element) { result.push([]); continue; }
      if (element.type === 'SpreadElement' || element.type === 'RestElement') {
        const spreadResult = evalExpr(file, element.argument, graph, root, aliases, context, depth + 1);
        incomplete ||= spreadResult.incomplete;
        for (const value of spreadResult.values) {
          if (value.kind !== 'array') continue;
          const expanded = arrayElements(value.file, value.node, graph, root, aliases, context, depth + 1);
          incomplete ||= !!(expanded as Expanded<Value[]>).incomplete;
          for (const item of expanded) {
            if (result.length >= MAX_VALUES) { markTruncated(file, 'values'); incomplete = true; break; }
            result.push(item);
          }
          if (result.length >= MAX_VALUES) break;
        }
      } else {
        const evaluated = evalExpr(file, element, graph, root, aliases, context, depth + 1);
        incomplete ||= evaluated.incomplete;
        result.push(evaluated.values);
      }
    }
  } finally {
    active.delete(target);
  }
  return expansionResult(result, incomplete || version !== file.state.truncationVersion);
}

export function propertyCandidates(file: Info, object: Value, key: string | undefined, graph: Map<string, Info>, root: string, aliases: AliasConfig, context: Context, depth: number): Value[] {
  if (depth > MAX_DEPTH) { markTruncated(file); return []; }
  if (object.kind === 'module') {
    const target = object.file;
    const exported = resolveExport(target, key || 'default', graph, root, aliases);
    if (!exported) return [];
    if (exported.binding) return evalBinding(exported.file, exported.binding, graph, root, aliases, context, depth + 1).values;
    return exported.node ? evalExpr(exported.file, exported.node, graph, root, aliases, context, depth + 1).values : [];
  }
  if (object.kind === 'process' && key === 'env') return [{ kind: 'env', label: 'process.env' }];
  if (object.kind === 'enum') {
    const members = object.node.members || [];
    const member = members.find((item: Node) => (item.id?.name || item.id?.value) === key);
    if (!member) return [];
    if (member.initializer) return evalExpr(object.file, member.initializer, graph, root, aliases, context, depth + 1).values;
    const index = members.indexOf(member);
    return [{ kind: 'number', value: index }];
  }
  if (object.kind === 'enum-member') {
    const initializer = object.node.initializer;
    return initializer ? evalExpr(object.file, initializer, graph, root, aliases, context, depth + 1).values : [];
  }
  if (object.kind === 'class') {
    const member = findClassProperty(object.file, object.node, key || '');
    if (!member) return [];
    if (member.kind === 'get' && isFunction(member)) {
      return invokeFunction({ kind: 'function', file: object.file, node: member }, [], graph, root, aliases, context, depth + 1).values;
    }
    if (isFunction(member)) return [{ kind: 'function', file: object.file, node: member }];
    if (member.typeAnnotation && isConfigType(object.file, member.typeAnnotation)) return [{ kind: 'config', label: 'this.' + key }];
    if (member.typeAnnotation && isEnvironmentType(object.file, member.typeAnnotation)) return [{ kind: 'env', label: 'this.' + key }];
    if (member.typeAnnotation) {
      const typed = classTypeValues(object.file, member.typeAnnotation, graph, root, aliases, context, depth + 1);
      if (typed.length) return typed;
    }
    if (member.value) {
      if (isFunction(member.value)) return [{ kind: 'function', file: object.file, node: member.value }];
      return evalExpr(object.file, member.value, graph, root, aliases, context, depth + 1).values;
    }
    return classPropertyResolution(object.file, object.node, key || '', graph, root, aliases, context, depth + 1).values;
  }
  if (object.kind === 'object') {
    if (object.node.type === 'NewExpression') {
      const classes = evalExpr(object.file, object.node.callee, graph, root, aliases, context, depth + 1).values
        .filter((value) => value.kind === 'class');
      const resolved: Value[] = [];
      for (const cls of classes) {
        if (cls.kind !== 'class') continue;
        const member = findClassProperty(cls.file, cls.node, key || '');
        if (member?.type === 'TSParameterProperty') {
          const parameter = unwrap(member.parameter) || member.parameter;
          if (parameter.type === 'AssignmentPattern') resolved.push(...evalExpr(cls.file, parameter.right, graph, root, aliases, context, depth + 1).values);
          else if (parameter.typeAnnotation && isEnvironmentType(cls.file, parameter.typeAnnotation)) resolved.push({ kind: 'env', label: key || '' });
        } else if (member?.type === 'AssignmentPattern') {
          resolved.push(...evalExpr(cls.file, member.right, graph, root, aliases, context, depth + 1).values);
        } else if (member?.value) resolved.push(...evalExpr(cls.file, member.value, graph, root, aliases, context, depth + 1).values);
      }
      if (resolved.length) return resolved;
    }
    const values: Value[] = [];
    for (const property of objectProperties(object.file, object.node, graph, root, aliases, context, depth + 1)) {
      if (key !== undefined && property.name !== key && property.name !== undefined) continue;
      for (const value of property.values) {
        const resolved = value.kind === 'function' && value.node.kind === 'get'
          ? invokeFunction(value, [], graph, root, aliases, context, depth + 1).values : [value];
        if (!appendExpansion(values, resolved, file)) return values;
      }
    }
    return values;
  }
  if (object.kind === 'array') {
    const elements = arrayElements(object.file, object.node, graph, root, aliases, context, depth + 1);
    if (key === undefined || !/^\d+$/.test(key)) return collectValues(file, elements);
    return elements[Number(key)] || [];
  }
  return [];
}

export function evalExpr(file: Info, original: Node | undefined, graph: Map<string, Info>, root: string, aliases: AliasConfig, context: Context, depth = 0): CandidateResult {
  const node = original && (unwrap(original) || original);
  if (!node) return { values: [], incomplete: true };
  const literal = literalResult(node);
  if (literal) return literal;
  if (depth > MAX_DEPTH) {
    if (node.type === 'Identifier') {
      const binding = resolveBinding(file, node);
      const boundLiteral = binding && directLiteralBindingResult(file, binding);
      if (boundLiteral) return boundLiteral;
    }
    markTruncated(file);
    return { values: [], incomplete: true };
  }
  if (file.state.reference || contextHasValues(context) || file.state.activeBindings.length || file.state.activeFunctions.size) {
    const truncationVersion = file.state.truncationVersion;
    const result = evalExprUncached(file, original, graph, root, aliases, context, depth);
    return truncationVersion === file.state.truncationVersion ? result : { ...result, incomplete: true };
  }
  let fileCache = file.state.expressionValues.get(file);
  if (!fileCache) { fileCache = new WeakMap(); file.state.expressionValues.set(file, fileCache); }
  const cached = readFlowCache(file, fileCache.get(node), depth);
  if (cached !== undefined) return cached;
  const mark = markCacheState(file);
  const result = evalExprUncached(file, original, graph, root, aliases, context, depth);
  const incomplete = result.incomplete || mark.truncationVersion !== file.state.truncationVersion;
  const complete = incomplete === result.incomplete ? result : { ...result, incomplete };
  const entry = makeFlowCache(file, complete, depth, mark);
  if (entry) fileCache.set(node, entry);
  return complete;
}

function evalExprUncached(file: Info, original: Node | undefined, graph: Map<string, Info>, root: string, aliases: AliasConfig, context: Context, depth = 0): CandidateResult {
  if (!original) return { values: [], incomplete: true };
  const node = unwrap(original) || original;
  const literal = literalResult(node);
  if (literal) return literal;
  if (depth > MAX_DEPTH) { markTruncated(file); return { values: [], incomplete: true }; }
  if (node.type === 'StringLiteral' || node.type === 'DirectiveLiteral') return { values: [{ kind: 'string', value: node.value }], incomplete: false };
  if (node.type === 'NumericLiteral' || node.type === 'BigIntLiteral') return { values: [{ kind: 'number', value: Number(node.value) }], incomplete: false };
  if (node.type === 'BooleanLiteral') return { values: [{ kind: 'boolean', value: node.value }], incomplete: false };
  if (node.type === 'NullLiteral') return { values: [], incomplete: false };
  if (node.type === 'TemplateLiteral') {
    let candidates = [''];
    let incomplete = false;
    for (let index = 0; index < (node.quasis || []).length; index++) {
      const quasi = node.quasis[index]?.value?.cooked ?? node.quasis[index]?.value?.raw ?? '';
      candidates = candidates.map((text) => text + quasi).slice(0, MAX_VALUES);
      if (index < node.expressions.length) {
        const expression = evalExpr(file, node.expressions[index], graph, root, aliases, context, depth + 1);
        incomplete ||= expression.incomplete;
        const strings = expression.values.map(valueString).filter((text): text is string => text !== undefined);
        if (!strings.length) return { values: [], incomplete: true };
        const expanded = candidates.flatMap((prefix) => strings.map((text) => prefix + text));
        if (expanded.length > MAX_VALUES) incomplete = true;
        candidates = expanded.slice(0, MAX_VALUES);
      }
    }
    return bounded(candidates.map((value) => ({ kind: 'string', value })), incomplete || candidates.length >= MAX_VALUES, file);
  }
  if (node.type === 'Identifier') {
    const binding = resolveBinding(file, node);
    if (!binding) {
      if (node.name === 'process') return { values: [{ kind: 'process' }], incomplete: false };
      return { values: [], incomplete: true };
    }
    const overridden = contextValue(context, binding);
    if (overridden) return bounded(overridden);
    const annotation = bindingType(file, binding);
    if (binding.path.length === 0 && isEnvironmentType(file, annotation)) return { values: [{ kind: 'env', label: node.name }], incomplete: false };
    if (binding.path.length === 0 && isConfigType(file, annotation)) return { values: [{ kind: 'config', label: node.name }], incomplete: false };
    return evalBinding(file, binding, graph, root, aliases, context, depth + 1);
  }
  if (node.type === 'ThisExpression') {
    const cls = enclosingClass(file, node);
    return cls ? { values: [{ kind: 'class', file, node: cls }], incomplete: false } : { values: [], incomplete: true };
  }
  if (node.type === 'MetaProperty' && node.meta?.name === 'import' && node.property?.name === 'meta') return { values: [], incomplete: true };
  if (node.type === 'ImportExpression') {
    const request = node.source?.value;
    if (request === 'process' || request === 'node:process') return { values: [{ kind: 'process' }], incomplete: false };
    const target = typeof request === 'string' ? moduleFor(root, file, request, graph, aliases) : undefined;
    return target ? { values: [{ kind: 'module', file: target, specifier: request }], incomplete: false }
      : { values: [], incomplete: true };
  }
  if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
    const objectNode = unwrap(node.object);
    if (objectNode?.type === 'MetaProperty' && objectNode.meta?.name === 'import' && node.property?.name === 'env') {
      return { values: [{ kind: 'env', label: 'import.meta.env' }], incomplete: false };
    }
    const staticProperty = node.computed
      ? evalExpr(file, node.property, graph, root, aliases, context, depth + 1).values.map(valueString)[0]
      : node.property?.name;
    if ((objectNode?.type === 'Identifier' && (objectNode.name === 'globalThis' || objectNode.name === 'global') &&
      !resolveBinding(file, objectNode)) && staticProperty === 'process') {
      return { values: [{ kind: 'process' }], incomplete: false };
    }
    const object = evalExpr(file, node.object, graph, root, aliases, context, depth + 1);
    let keys: Array<string | undefined>;
    let computedIncomplete = false;
    if (node.computed) {
      const keyResult = evalExpr(file, node.property, graph, root, aliases, context, depth + 1);
      computedIncomplete = keyResult.incomplete;
      keys = keyResult.values.map(valueString);
      if (!keys.length) keys = [undefined];
    } else keys = [node.property?.name || node.property?.value];
    const results: Value[] = [];
    let resultIncomplete = object.incomplete || computedIncomplete;
    for (const item of object.values) {
      if (item.kind === 'env') {
        for (const key of keys) {
          if (key === undefined) continue;
          const explicit = explicitObjectProperty(file, node.object, key, graph, root, aliases, context, depth + 1);
          if (explicit) results.push(...evalExpr(file, explicit, graph, root, aliases, context, depth + 1).values);
        }
        continue;
      }
      if (item.kind === 'class') {
        const method = findClassProperty(item.file, item.node, keys[0] || '');
        if (method?.kind === 'get' && isFunction(method)) {
          results.push(...invokeFunction({ kind: 'function', file: item.file, node: method }, [], graph, root, aliases, context, depth + 1).values);
        } else if (method && isFunction(method)) {
          results.push({ kind: 'function', file: item.file, node: method });
        } else if (method?.value && isFunction(method.value)) results.push({ kind: 'function', file: item.file, node: method.value });
        else if (method?.typeAnnotation && isConfigType(item.file, method.typeAnnotation)) results.push({ kind: 'config', label: 'this.' + (keys[0] || '') });
        else if (method?.typeAnnotation && isEnvironmentType(item.file, method.typeAnnotation)) results.push({ kind: 'env', label: 'this.' + (keys[0] || '') });
        else {
          const typed = method?.typeAnnotation
            ? classTypeValues(item.file, method.typeAnnotation, graph, root, aliases, context, depth + 1) : [];
          if (typed.length) results.push(...typed);
          else {
            const resolved = classPropertyResolution(item.file, item.node, keys[0] || '', graph, root, aliases, context, depth + 1);
            results.push(...resolved.values);
            resultIncomplete ||= resolved.incomplete;
          }
        }
        continue;
      }
      for (const key of keys) results.push(...propertyCandidates(file, item, key, graph, root, aliases, context, depth + 1));
    }
    return bounded(results, resultIncomplete, file);
  }
  if (node.type === 'ObjectExpression') {
    for (const property of node.properties || []) {
      if (property.type === 'SpreadElement') {
        if (evalExpr(file, property.argument, graph, root, aliases, context, depth + 1).values.some((value) => value.kind === 'env')) {
          return { values: [{ kind: 'env', label: sourceText(file, original) }], incomplete: false };
        }
      }
    }
    return { values: [{ kind: 'object', file, node }], incomplete: false };
  }
  if (node.type === 'ArrayExpression') return { values: [{ kind: 'array', file, node }], incomplete: false };
  if (node.type === 'NewExpression') {
    if (['Map', 'Set'].includes(node.callee?.name) ||
      evalExpr(file, node.callee, graph, root, aliases, context, depth + 1).values.some((value) => value.kind === 'class')) {
      return { values: [{ kind: 'object', file, node }], incomplete: false };
    }
  }
  if (node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression' ||
    node.type === 'ObjectMethod' || node.type === 'ClassMethod' || node.type === 'ClassPrivateMethod') {
    return { values: [{ kind: 'function', file, node }], incomplete: false };
  }
  if (node.type === 'ClassExpression' || node.type === 'ClassDeclaration') return { values: [{ kind: 'class', file, node }], incomplete: false };
  if (node.type === 'AssignmentExpression') {
    if (node.operator === '=') return evalExpr(file, node.right, graph, root, aliases, context, depth + 1);
    if (['||=', '&&=', '??='].includes(node.operator)) return concatResults([
      evalExpr(file, node.left, graph, root, aliases, context, depth + 1),
      evalExpr(file, node.right, graph, root, aliases, context, depth + 1),
    ], file);
    return { values: [], incomplete: true };
  }
  if (node.type === 'ConditionalExpression') return concatResults([
    evalExpr(file, node.consequent, graph, root, aliases, context, depth + 1),
    evalExpr(file, node.alternate, graph, root, aliases, context, depth + 1),
  ], file);
  if (node.type === 'LogicalExpression') {
    if (node.operator === '&&') return evalExpr(file, node.right, graph, root, aliases, context, depth + 1);
    const left = evalExpr(file, node.left, graph, root, aliases, context, depth + 1);
    const right = evalExpr(file, node.right, graph, root, aliases, context, depth + 1);
    const leftNode = unwrap(node.left) || node.left;
    const isEnvironmentRead = (leftNode.type === 'MemberExpression' || leftNode.type === 'OptionalMemberExpression') &&
      potentialSource(file, leftNode.object, 'env', graph, root, aliases) &&
      !explicitObjectProperty(file, leftNode.object, memberName(leftNode), graph, root, aliases, context, depth + 1);
    return concatResults([left, isEnvironmentRead ? { ...right, incomplete: true } : right], file);
  }
  if (node.type === 'SequenceExpression') {
    const expressions = node.expressions || [];
    return expressions.length ? evalExpr(file, expressions[expressions.length - 1], graph, root, aliases, context, depth + 1) : { values: [], incomplete: true };
  }
  if (node.type === 'UnaryExpression' && node.operator === 'typeof') return { values: [], incomplete: false };
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = evalExpr(file, node.left, graph, root, aliases, context, depth + 1);
    const right = evalExpr(file, node.right, graph, root, aliases, context, depth + 1);
    const values: Value[] = [];
    for (const leftValue of left.values) {
      for (const rightValue of right.values) {
        if (leftValue.kind === 'string' || rightValue.kind === 'string') {
          const leftText = valueString(leftValue);
          const rightText = valueString(rightValue);
          if (leftText !== undefined && rightText !== undefined) values.push({ kind: 'string', value: leftText + rightText });
        } else if (leftValue.kind === 'number' && rightValue.kind === 'number') {
          values.push({ kind: 'number', value: leftValue.value + rightValue.value });
        }
      }
    }
    return bounded(values, left.incomplete || right.incomplete, file);
  }
  if (node.type === 'BinaryExpression' && node.operator === 'in') return { values: [], incomplete: true };
  if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
    const callee = unwrap(node.callee);
    if ((callee?.type === 'MemberExpression' || callee?.type === 'OptionalMemberExpression') &&
      memberName(callee) === 'valueOf') {
      const receiver = evalExpr(file, callee.object, graph, root, aliases, context, depth + 1);
      if (receiver.values.some((value) => value.kind === 'env')) return receiver;
    }
    if (callee?.type === 'Identifier') {
      const binding = resolveBinding(file, callee);
      if (binding?.kind === 'import' && binding.importSource === 'vite' && binding.importName === 'loadEnv') {
        return { values: [{ kind: 'env', label: sourceText(file, original) }], incomplete: false };
      }
    }
    if (callee?.type === 'Import' && node.arguments?.[0]?.type === 'StringLiteral') {
      const request = node.arguments[0].value;
      if (request === 'process' || request === 'node:process') return { values: [{ kind: 'process' }], incomplete: false };
      const target = moduleFor(root, file, request, graph, aliases);
      return target ? { values: [{ kind: 'module', file: target, specifier: request }], incomplete: false }
        : { values: [], incomplete: true };
    }
    if (callee?.type === 'Identifier' && callee.name === 'require' && node.arguments?.[0]?.type === 'StringLiteral') {
      const request = node.arguments[0].value;
      if (request === 'process' || request === 'node:process') return { values: [{ kind: 'process' }], incomplete: false };
      const target = moduleFor(root, file, request, graph, aliases);
      return target ? { values: [{ kind: 'module', file: target, specifier: request }], incomplete: false } : { values: [], incomplete: true };
    }
    if ((callee?.type === 'MemberExpression' || callee?.type === 'OptionalMemberExpression') &&
      ['get', 'resolve'].includes(memberName(callee)) && configServiceImport(file, node.arguments?.[0])) {
      return { values: [{ kind: 'config', label: sourceText(file, original) }], incomplete: false };
    }
    if (callee?.type === 'Identifier' && callee.name === 'structuredClone') {
      const copied = evalExpr(file, node.arguments?.[0], graph, root, aliases, context, depth + 1);
      if (copied.values.some((value) => value.kind === 'env')) return { values: [{ kind: 'env', label: sourceText(file, original) }], incomplete: copied.incomplete };
    }
    if (isObjectMethod(callee || {}, 'assign')) {
      const copied: CandidateResult[] = (node.arguments || []).map((argument: Node): CandidateResult => evalExpr(file, argument, graph, root, aliases, context, depth + 1));
      if (copied.some((result) => result.values.some((value) => value.kind === 'env'))) {
        return { values: [{ kind: 'env', label: sourceText(file, original) }], incomplete: copied.some((result) => result.incomplete) };
      }
    }
    if (callee?.type === 'MemberExpression' && callee.object?.name === 'JSON' && memberName(callee) === 'parse') {
      const inner = unwrap(node.arguments?.[0]);
      if (inner?.type === 'CallExpression' && inner.callee?.object?.name === 'JSON' && memberName(inner.callee) === 'stringify') {
        const copied = evalExpr(file, inner.arguments?.[0], graph, root, aliases, context, depth + 1);
        if (copied.values.some((value) => value.kind === 'env')) return { values: [{ kind: 'env', label: sourceText(file, original) }], incomplete: copied.incomplete };
      }
    }
    const member = callee?.type === 'MemberExpression' || callee?.type === 'OptionalMemberExpression' ? memberName(callee) : '';
    if (member === 'toUpperCase' || member === 'toLowerCase' || member === 'toLocaleUpperCase' ||
      member === 'toLocaleLowerCase' || member === 'trim') {
      const receiver = evalExpr(file, callee.object, graph, root, aliases, context, depth + 1);
      return bounded(receiver.values.flatMap((value) => {
        const text = valueString(value);
        if (text === undefined) return [];
        const transformed = member === 'toUpperCase' || member === 'toLocaleUpperCase' ? text.toUpperCase()
          : member === 'toLowerCase' || member === 'toLocaleLowerCase' ? text.toLowerCase() : text.trim();
        return [{ kind: 'string', value: transformed } as Value];
      }), receiver.incomplete, file);
    }
    if (callee?.type === 'Identifier' && callee.name === 'String') {
      const arg = evalExpr(file, node.arguments?.[0], graph, root, aliases, context, depth + 1);
      return bounded(arg.values.map((value) => ({ kind: 'string', value: valueString(value) ?? '' })), arg.incomplete, file);
    }
    if (isObjectMethod(callee || {}, 'freeze')) return node.arguments?.[0]
      ? evalExpr(file, node.arguments[0], graph, root, aliases, context, depth + 1) : { values: [], incomplete: true };
    if (isObjectMethod(callee || {}, 'keys') || isObjectMethod(callee || {}, 'values') || isObjectMethod(callee || {}, 'entries')) {
      const object = evalExpr(file, node.arguments?.[0], graph, root, aliases, context, depth + 1);
      const arrays: Value[] = [];
      for (const item of object.values) {
        if (item.kind !== 'object') continue;
        const properties = objectProperties(item.file, item.node, graph, root, aliases, context, depth + 1);
        let elements: Value[][];
        if (memberName(callee) === 'keys') elements = properties.map((property) => property.name
          ? [{ kind: 'string', value: property.name } as Value] : []);
        else if (memberName(callee) === 'values') elements = properties.map((property) => property.values);
        else elements = properties.filter((property) => !!property.name).map((property) => [{ kind: 'array', file: item.file, node: {
          type: 'SyntheticArray', start: item.node.start, end: item.node.end,
          syntheticValues: [{ kind: 'string', value: property.name }, ...property.values],
        } as Node } as Value]);
        arrays.push({ kind: 'array', file: item.file, node: {
          type: 'SyntheticArray', start: item.node.start, end: item.node.end,
          syntheticElements: elements,
        } as Node });
        }
      return bounded(arrays, object.incomplete, file);
    }
    if (node.arguments?.length === 1 && callee?.type === 'MemberExpression') {
      const array = evalExpr(file, callee.object, graph, root, aliases, context, depth + 1);
      const method = memberName(callee);
      if (['map', 'forEach', 'every', 'some', 'filter', 'find', 'findLast', 'findIndex', 'findLastIndex', 'flatMap', 'reduce', 'reduceRight', 'at', 'slice', 'concat', 'flat', 'reverse', 'sort', 'toSorted', 'toReversed'].includes(method)) {
        const elems = array.values.flatMap((value) => value.kind === 'array'
          ? arrayElements(value.file, value.node, graph, root, aliases, context, depth + 1) : []);
        if (method === 'map' || method === 'flatMap') {
          const callback = evalExpr(file, node.arguments[0], graph, root, aliases, context, depth + 1).values.find((value) => value.kind === 'function');
          if (callback?.kind === 'function') {
            const mapped = elems.flatMap((element) => invokeFunction(callback, [element], graph, root, aliases, context, depth + 1).values);
            return bounded(mapped, array.incomplete || !!(elems as Expanded<Value[]>).incomplete, file);
          }
          return { values: [], incomplete: true };
        }
        if (method === 'find' || method === 'findLast' || method === 'at') return bounded(elems.flat(), array.incomplete || !!(elems as Expanded<Value[]>).incomplete, file);
        if (method === 'filter' || method === 'slice' || method === 'concat' || method === 'flat' ||
          method === 'reverse' || method === 'sort' || method === 'toSorted' || method === 'toReversed') {
          return bounded(array.values, array.incomplete || !!(elems as Expanded<Value[]>).incomplete, file);
        }
      }
    }
    if (node.arguments?.length === 1 && callee?.type === 'MemberExpression' && memberName(callee) === 'get') {
      const receiver = evalExpr(file, callee.object, graph, root, aliases, context, depth + 1);
      if (receiver.values.some((value) => value.kind === 'array')) {
        const elements = receiver.values.filter((value) => value.kind === 'array')
          .flatMap((value) => arrayElements(value.file, value.node, graph, root, aliases, context, depth + 1));
        return bounded(elements.flat(), receiver.incomplete || !!(elements as Expanded<Value[]>).incomplete, file);
      }
    }
    const functions = evalExpr(file, callee, graph, root, aliases, context, depth + 1).values.filter((value) => value.kind === 'function');
    if (functions.length) return concatResults(functions.map((fn) => invokeFunction(fn as Extract<Value, {kind:'function'}>,
      (node.arguments || []).filter((argument: Node) => argument.type !== 'SpreadElement'), graph, root, aliases, context, depth + 1)), file);
    return { values: [], incomplete: true };
  }
  if (node.type === 'AwaitExpression') return evalExpr(file, node.argument, graph, root, aliases, context, depth + 1);
  if (node.type === 'TSAsExpression' || node.type === 'TSSatisfiesExpression') return evalExpr(file, node.expression, graph, root, aliases, context, depth + 1);
  if (node.type === 'TSNonNullExpression') return evalExpr(file, node.expression, graph, root, aliases, context, depth + 1);
  return { values: [], incomplete: true };
}

