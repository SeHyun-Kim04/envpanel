import type { Binding, CallbackArgumentSite, CallSite, Context, FlowCache, Info, Node, ScanState, Value } from './types';
import type { AliasConfig } from './modules';
import { isFunction, memberName, nodesOf, parentOf, pushChildren, resolveBinding, unwrap } from './parse';
import { getImportBinding, moduleFor, resolveSpecifier } from './modules';
import { arrayElements, bindingType, childContext, contextHasValues, evalExpr, makeContext, makeFlowCache, markCacheState, markCycleTruncated, markTruncated, propertyCandidates, readFlowCache } from './values';
import { collectPatternIdentifiers, enclosingClass, findClassProperty, resolveExport } from './index';

export function enclosingFunction(file: Info, node: Node): Node | undefined {
  let current: Node | undefined = node;
  while (current) {
    if (isFunction(current)) return current;
    current = parentOf(file, current);
  }
  return undefined;
}

export function dependsOnParameter(file: Info, expression: Node | undefined, fn: Node, seen = new Set<Binding>()): boolean {
  if (!expression) return false;
  const node = unwrap(expression) || expression;
  if (node.type === 'Identifier') {
    const binding = resolveBinding(file, node);
    if (!binding || seen.has(binding)) return false;
    if (binding.parameter?.fn === fn) return true;
    if (binding.init) {
      const next = new Set(seen); next.add(binding);
      return dependsOnParameter(file, binding.init, fn, next);
    }
    return false;
  }
  if (node.type === 'TemplateLiteral') return (node.expressions || []).some((item: Node) => dependsOnParameter(file, item, fn, seen));
  if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
    return dependsOnParameter(file, node.object, fn, seen) || (node.computed && dependsOnParameter(file, node.property, fn, seen));
  }
  if (node.type === 'ConditionalExpression') return dependsOnParameter(file, node.consequent, fn, seen) || dependsOnParameter(file, node.alternate, fn, seen);
  if (node.type === 'LogicalExpression' || node.type === 'BinaryExpression') return dependsOnParameter(file, node.left, fn, seen) || dependsOnParameter(file, node.right, fn, seen);
  if (node.type === 'CallExpression') return (node.arguments || []).some((item: Node) => dependsOnParameter(file, item, fn, seen)) ||
    dependsOnParameter(file, node.callee, fn, seen);
  return false;
}

export function parameterIndexForExpression(file: Info, expression: Node | undefined, fn: Node, seen = new Set<Binding>()): number | undefined {
  if (!expression) return undefined;
  const node = unwrap(expression) || expression;
  if (node.type === 'Identifier') {
    const binding = resolveBinding(file, node);
    if (!binding || seen.has(binding)) return undefined;
    const parameter = binding.parameter;
    if (parameter && parameter.fn === fn) return parameter.index;
    if (binding.init) {
      const next = new Set(seen); next.add(binding);
      return parameterIndexForExpression(file, binding.init, fn, next);
    }
    return undefined;
  }
  if (node.type === 'TemplateLiteral') {
    for (const item of node.expressions || []) {
      const index = parameterIndexForExpression(file, item, fn, seen);
      if (index !== undefined) return index;
    }
  }
  if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
    return parameterIndexForExpression(file, node.object, fn, seen) ??
      (node.computed ? parameterIndexForExpression(file, node.property, fn, seen) : undefined);
  }
  if (node.type === 'ConditionalExpression') return parameterIndexForExpression(file, node.consequent, fn, seen) ??
    parameterIndexForExpression(file, node.alternate, fn, seen);
  if (node.type === 'LogicalExpression' || node.type === 'BinaryExpression') return parameterIndexForExpression(file, node.left, fn, seen) ??
    parameterIndexForExpression(file, node.right, fn, seen);
  if (node.type === 'CallExpression') {
    for (const argument of node.arguments || []) {
      const index = parameterIndexForExpression(file, argument, fn, seen);
      if (index !== undefined) return index;
    }
  }
  return undefined;
}

function classValuesForInstance(file: Info, expression: Node, graph: Map<string, Info>, root: string, aliases: AliasConfig,
  seen = new Set<string>()): Array<Extract<Value, { kind: 'class' }>> {
  const node = unwrap(expression) || expression;
  if (node.type === 'NewExpression') {
    return evalExpr(file, node.callee, graph, root, aliases, makeContext()).values
      .filter((value): value is Extract<Value, { kind: 'class' }> => value.kind === 'class');
  }
  if (node.type !== 'Identifier') return [];
  const binding = resolveBinding(file, node);
  if (!binding) return [];
  const identity = file.abs + ':' + binding.node.start;
  if (seen.has(identity)) return [];
  seen.add(identity);
  try {
    if (binding.init) {
      const init = unwrap(binding.init) || binding.init;
      if (init.type === 'NewExpression' || init.type === 'Identifier') {
        return classValuesForInstance(file, init, graph, root, aliases, seen);
      }
      return [];
    }
    const annotation = bindingType(file, binding);
    if (annotation?.type === 'TSTypeAnnotation') {
      const type = annotation.typeAnnotation;
      if (type?.type === 'TSTypeReference' && type.typeName) {
        const typeBinding = type.typeName.type === 'Identifier' ? resolveBinding(file, type.typeName) : undefined;
        if (typeBinding?.kind !== 'class' && typeBinding?.kind !== 'import') return [];
          if (typeBinding.kind === 'import') {
            const imported = getImportBinding(typeBinding);
            if (!imported || !resolveSpecifier(root, file.abs, imported.source, aliases, file.state)) return [];
          }
        return evalExpr(file, type.typeName, graph, root, aliases, makeContext()).values
          .filter((value): value is Extract<Value, { kind: 'class' }> => value.kind === 'class');
      }
    }
    return [];
  } finally { seen.delete(identity); }
}

function findClassMethod(file: Info, cls: Node, name: string, graph: Map<string, Info>, root: string, aliases: AliasConfig,
  seen = new Set<string>()): { file: Info; node: Node } | undefined {
  const identity = file.abs + ':' + cls.start;
  if (seen.has(identity)) return undefined;
  seen.add(identity);
  try {
    const method = (cls.body?.body || []).find((member: Node) => {
      const key = member.key?.type === 'PrivateName' ? '#' + (member.key.id?.name || '') : member.key?.name || member.key?.value;
      return key === name && isFunction(member);
    });
    if (method) return { file, node: method };
    if (!cls.superClass) return undefined;
    const parents = evalExpr(file, cls.superClass, graph, root, aliases, makeContext()).values
      .filter((value): value is Extract<Value, { kind: 'class' }> => value.kind === 'class');
    for (const parent of parents) {
      const inherited = findClassMethod(parent.file, parent.node, name, graph, root, aliases, seen);
      if (inherited) return inherited;
    }
    return undefined;
  } finally { seen.delete(identity); }
}

export type NormalizedInvocation = { callee: Node; arguments: Node[]; callbackValues?: Value[][]; resolvable: boolean };

type BoundFunction = { target: Node; args: Node[]; direct: boolean };

function boundFunction(file: Info, expression: Node): BoundFunction | undefined {
  const node = unwrap(expression) || expression;
  const direct = node.type === 'CallExpression' || node.type === 'OptionalCallExpression';
  const binding = node.type === 'Identifier' ? resolveBinding(file, node) : undefined;
  const init = direct ? node : binding?.init && (unwrap(binding.init) || binding.init);
  if (!init || (init.type !== 'CallExpression' && init.type !== 'OptionalCallExpression')) return undefined;
  const callee = unwrap(init.callee) || init.callee;
  if ((callee.type !== 'MemberExpression' && callee.type !== 'OptionalMemberExpression') || memberName(callee) !== 'bind') return undefined;
  return { target: callee.object, args: (init.arguments || []).slice(1), direct };
}

function constantLiteralBinding(file: Info, binding: Binding | undefined, kind: 'ObjectExpression' | 'ArrayExpression'): boolean {
  if (!binding || binding.kind !== 'variable' || binding.changed || binding.mutated || binding.path.length || !binding.init) return false;
  const init = unwrap(binding.init) || binding.init;
  const declarator = parentOf(file, binding.node);
  const declaration = declarator?.type === 'VariableDeclarator' ? parentOf(file, declarator) : undefined;
  return init.type === kind && declarator?.type === 'VariableDeclarator' && declarator.id === binding.node &&
    declaration?.type === 'VariableDeclaration' && declaration.kind === 'const';
}

function staticArrayIndex(node: Node): number | undefined {
  if (node.type !== 'MemberExpression' && node.type !== 'OptionalMemberExpression') return undefined;
  if (!node.computed) return undefined;
  const property = unwrap(node.property) || node.property;
  if (property.type !== 'NumericLiteral' && property.type !== 'StringLiteral') return undefined;
  const index = Number(property.value);
  return Number.isInteger(index) && index >= 0 ? index : undefined;
}

function simpleFunctionReturn(node: Node): Node | undefined {
  if (node.type === 'ArrowFunctionExpression' && node.body?.type !== 'BlockStatement') return node.body;
  const body = node.body;
  if (body?.type !== 'BlockStatement' || body.body?.length !== 1 || body.body[0]?.type !== 'ReturnStatement') return undefined;
  return body.body[0].argument;
}

export function normalizeInvocation(
  file: Info,
  call: Node,
  fn: Node | undefined,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
): NormalizedInvocation {
  const originalCallee = unwrap(call.callee) || call.callee;
  const originalArguments = call.arguments || [];
  const hasExplicitThis = fn?.params?.[0]?.type === 'Identifier' && fn.params[0].name === 'this';
  const placeholder = { type: 'NumericLiteral', value: 0, start: call.start, end: call.start };
  const bound = boundFunction(file, originalCallee);
  const withBound = (args: Node[]): Node[] => [
    ...(hasExplicitThis ? [placeholder] : []),
    ...(bound?.args || []),
    ...args,
  ];
  if ((originalCallee.type === 'MemberExpression' || originalCallee.type === 'OptionalMemberExpression') &&
    memberName(originalCallee) === 'call') {
    const args = originalArguments.slice(1);
    return { callee: originalCallee.object, arguments: withBound(args), resolvable: true };
  }
  if ((originalCallee.type === 'MemberExpression' || originalCallee.type === 'OptionalMemberExpression') &&
    memberName(originalCallee) === 'apply') {
    const parameterCount = fn?.params?.length || 0;
    const arrayExpression = originalArguments[1];
    if (!arrayExpression) return { callee: originalCallee.object, arguments: [], callbackValues: [], resolvable: true };
    const evaluated = evalExpr(file, arrayExpression, graph, root, aliases, makeContext());
    const arrays = evaluated.values.filter((value): value is Extract<Value, { kind: 'array' }> => value.kind === 'array');
    if (evaluated.incomplete || !arrays.length) {
      return { callee: originalCallee.object, arguments: [], resolvable: false };
    }
    const elements = arrays.flatMap((value) => arrayElements(value.file, value.node, graph, root, aliases, makeContext(), 0));
    const callbackValues = Array.from({ length: parameterCount }, (_, index) => {
      if (hasExplicitThis && index === 0) return [];
      const boundIndex = index - (hasExplicitThis ? 1 : 0);
      if (bound && boundIndex < bound.args.length) {
        return evalExpr(file, bound.args[boundIndex], graph, root, aliases, makeContext()).values;
      }
      const arrayIndex = boundIndex - (bound?.args.length || 0);
      return arrayIndex < 0 ? [] : elements.flatMap((item) => item[arrayIndex] || []);
    });
    const args = Array.from({ length: parameterCount }, () => placeholder);
    return { callee: originalCallee.object, arguments: args, callbackValues, resolvable: true };
  }
  if (bound) return { callee: bound.target, arguments: withBound(originalArguments), resolvable: true };
  return { callee: originalCallee, arguments: withBound(originalArguments), resolvable: true };
}

export function functionFromExpression(file: Info, expression: Node, graph: Map<string, Info>, root: string, aliases: AliasConfig, seen = new Set<string>()): Array<{ file: Info; node: Node }> {
  const targetGeneration = callIndexGenerations.get(file.state) || 0;
  const cacheable = !file.state.reference && seen.size === 0;
  const revisions = revisionsFor(file.state);
  const indexRevision = targetGeneration;
  const expressionNode = unwrap(expression) || expression;
  const binding = expressionNode.type === 'Identifier' ? resolveBinding(file, expressionNode) : undefined;
  if (!file.state.reference) {
    const staticBinding = binding && staticBindingFunctionTargets.get(file.state)?.get(binding);
    if (staticBinding?.generation === targetGeneration) return staticBinding.value;
    const staticNode = staticFunctionTargets.get(file.state)?.get(expression);
    if (staticNode?.generation === targetGeneration) return staticNode.value;
  }
  if (cacheable && binding) {
    const cachedBinding = readFlowCache(file, file.state.bindingFunctionTargets.get(binding), 0);
    if (cachedBinding !== undefined && revisions.bindings.get(binding) === indexRevision) return cachedBinding;
  }
  let fileCache = file.state.functionTargets.get(file);
  if (!fileCache) { fileCache = new WeakMap(); file.state.functionTargets.set(file, fileCache); }
  if (cacheable) {
    const cached = readFlowCache(file, fileCache.get(expression), 0);
    if (cached !== undefined && revisions.nodes.get(expression) === indexRevision) return cached;
  }
  const mark = markCacheState(file);
  const parameterReadVersion = parameterFunctionWorklists.get(file.state)?.readVersion || 0;
  const result = functionFromExpressionUncached(file, expression, graph, root, aliases, seen);
  const readsParameterTargets = (parameterFunctionWorklists.get(file.state)?.readVersion || 0) !== parameterReadVersion;
  const entry = cacheable && targetGeneration === (callIndexGenerations.get(file.state) || 0)
    && !readsParameterTargets ? makeFlowCache(file, result, 0, mark) : undefined;
  if (entry) {
    fileCache.set(expression, entry);
    revisions.nodes.set(expression, indexRevision);
    if (binding) file.state.bindingFunctionTargets.set(binding, entry);
    if (binding) revisions.bindings.set(binding, indexRevision);
    if (!file.state.reference && targetGeneration === (callIndexGenerations.get(file.state) || 0)) {
      let nodeCache = staticFunctionTargets.get(file.state);
      if (!nodeCache) { nodeCache = new WeakMap(); staticFunctionTargets.set(file.state, nodeCache); }
      nodeCache.set(expression, { generation: targetGeneration, value: result });
      if (binding) {
        let bindingCache = staticBindingFunctionTargets.get(file.state);
        if (!bindingCache) { bindingCache = new WeakMap(); staticBindingFunctionTargets.set(file.state, bindingCache); }
        bindingCache.set(binding, { generation: targetGeneration, value: result });
      }
    }
  }
  return result;
}

function functionFromExpressionUncached(file: Info, expression: Node, graph: Map<string, Info>, root: string, aliases: AliasConfig, seen: Set<string>): Array<{ file: Info; node: Node }> {
  const node = unwrap(expression) || expression;
  if (isFunction(node)) return [{ file, node }];
  if ((node.type === 'CallExpression' || node.type === 'OptionalCallExpression') &&
    (unwrap(node.callee)?.type === 'MemberExpression' || unwrap(node.callee)?.type === 'OptionalMemberExpression') &&
    memberName(unwrap(node.callee)) === 'bind') {
    return functionFromExpression(file, unwrap(node.callee).object, graph, root, aliases, seen);
  }
  if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
    const requireCallee = unwrap(node.callee) || node.callee;
    const requireArgument = node.arguments?.[0] && unwrap(node.arguments[0]);
    if (requireCallee?.type === 'Identifier' && requireCallee.name === 'require' && !resolveBinding(file, requireCallee) &&
      requireArgument?.type === 'StringLiteral') {
      const target = moduleFor(root, file, requireArgument.value, graph, aliases);
      const exported = target && resolveExport(target, 'default', graph, root, aliases);
      if (exported?.binding) return functionFromExpression(exported.file, exported.binding.node, graph, root, aliases, seen);
      if (exported?.node) return functionFromExpression(exported.file, exported.node, graph, root, aliases, seen);
    }
    const returned = new Map<string, { file: Info; node: Node }>();
    for (const getter of functionFromExpression(file, node.callee, graph, root, aliases, seen)) {
      const binding = functionBinding(getter.file, getter.node);
      if (!binding || binding.changed || binding.mutated) continue;
      const value = simpleFunctionReturn(getter.node);
      if (!value) continue;
      for (const target of functionFromExpression(getter.file, value, graph, root, aliases, seen)) {
        returned.set(functionKey(target), target);
      }
    }
    if (returned.size) return [...returned.values()];
  }
  if (node.type === 'SequenceExpression') {
    const items = node.expressions || [];
    return items.length ? functionFromExpression(file, items[items.length - 1], graph, root, aliases, seen) : [];
  }
  if (node.type === 'Identifier') {
    const binding = resolveBinding(file, node);
    if (!binding) return [];
    const key = file.abs + ':' + binding.node.start;
    if (binding.kind === 'parameter' && binding.parameter) {
      const worklist = parameterFunctionWorklist(file.state);
      worklist.owners.set(binding, { file, fn: binding.parameter.fn });
      worklist.readVersion++;
      if (worklist.currentSite) addParameterDependency(worklist, worklist.currentSite, binding);
      for (const consumer of functionConsumersFor({ file, node: binding.parameter.fn }, graph, root, aliases)) {
        file.state.scanRelevantFiles.add(consumer.abs);
      }
      if (!worklist.processing) {
        drainParameterFunctionWorklist(file.state, graph, root, aliases);
      }
      return [...(worklist.targets.get(binding)?.values() || [])];
    }
    if (seen.has(key)) { markCycleTruncated(file); return []; }
    seen.add(key);
    if (binding.kind === 'function' && binding.init) return [{ file, node: binding.init }];
    if (binding.kind === 'variable' && binding.init) {
      if (binding.path.length) {
        const evaluated = evalExpr(file, node, graph, root, aliases, makeContext()).values;
        return evaluated
          .filter((value): value is Extract<Value, { kind: 'function' }> => value.kind === 'function')
          .map((value) => ({ file: value.file, node: value.node }));
      }
      return functionFromExpression(file, binding.init, graph, root, aliases, seen);
    }
    if (binding.kind === 'import') {
      const imported = getImportBinding(binding);
      const target = imported && moduleFor(root, file, imported.source, graph, aliases);
      const exported = target && resolveExport(target, imported.name, graph, root, aliases);
      if (exported?.binding) {
        if (exported.binding.init && isFunction(exported.binding.init)) return [{ file: exported.file, node: exported.binding.init }];
        return functionFromExpression(exported.file, exported.binding.node, graph, root, aliases, seen);
      }
      if (exported?.node && isFunction(exported.node)) return [{ file: exported.file, node: exported.node }];
      if (exported?.node) return functionFromExpression(exported.file, exported.node, graph, root, aliases, seen);
    }
    return [];
  }
  if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
    const key = memberName(node);
    const objectNode = unwrap(node.object) || node.object;
    const containerBinding = objectNode.type === 'Identifier' ? resolveBinding(file, objectNode) : undefined;
    const arrayIndex = staticArrayIndex(node);
    if (arrayIndex !== undefined && constantLiteralBinding(file, containerBinding, 'ArrayExpression')) {
      const arrays = evalExpr(file, node.object, graph, root, aliases, makeContext()).values
        .filter((value): value is Extract<Value, { kind: 'array' }> => value.kind === 'array');
      const values = arrays.flatMap((array) => arrayElements(array.file, array.node, graph, root, aliases, makeContext(), 0)[arrayIndex] || []);
      const functions = values.filter((value): value is Extract<Value, { kind: 'function' }> => value.kind === 'function');
      if (functions.length) return functions.map(({ file: targetFile, node: targetNode }) => ({ file: targetFile, node: targetNode }));
    }
    if (objectNode.type === 'Identifier') {
      const objectBinding = resolveBinding(file, objectNode);
      const imported = objectBinding && getImportBinding(objectBinding);
      if (imported?.name === '*') {
        const module = moduleFor(root, file, imported.source, graph, aliases);
        const exported = module && resolveExport(module, key, graph, root, aliases);
        if (exported?.binding) return functionFromExpression(exported.file, exported.binding.node, graph, root, aliases, seen);
        if (exported?.node && isFunction(exported.node)) return [{ file: exported.file, node: exported.node }];
        if (exported?.node) return functionFromExpression(exported.file, exported.node, graph, root, aliases, seen);
      }
    }
    const receiver = evalExpr(file, node.object, graph, root, aliases, makeContext()).values;
    for (const item of receiver) {
      if (item.kind === 'module') {
        const exported = resolveExport(item.file, key, graph, root, aliases);
        if (exported?.binding) return functionFromExpression(exported.file, exported.binding.node, graph, root, aliases, seen);
        if (exported?.node && isFunction(exported.node)) return [{ file: exported.file, node: exported.node }];
        if (exported?.node) return functionFromExpression(exported.file, exported.node, graph, root, aliases, seen);
      }
      if (item.kind === 'object') {
        const values = propertyCandidates(file, item, key, graph, root, aliases, makeContext(), 0);
        for (const value of values) if (value.kind === 'function') return [{ file: value.file, node: value.node }];
      }
      if (item.kind === 'class') {
        const method = findClassMethod(item.file, item.node, key, graph, root, aliases);
        if (method) return [method];
      }
    }
    for (const instance of classValuesForInstance(file, node.object, graph, root, aliases)) {
      const method = findClassMethod(instance.file, instance.node, key, graph, root, aliases);
      if (method) return [method];
    }
    const cls = enclosingClass(file, node);
    if (node.object.type === 'ThisExpression' && cls) {
      const method = findClassMethod(file, cls, key, graph, root, aliases);
      if (method) return [method];
    }
    // Constructor property type can identify a method on an imported class.
    const object = unwrap(node.object);
    if (object?.type === 'ThisExpression') {
      const currentClass = enclosingClass(file, node);
      if (currentClass) {
        for (const member of currentClass.body?.body || []) {
          if (member.type !== 'ClassMethod' || member.kind !== 'constructor') continue;
          for (const param of member.params || []) {
            if (param.type !== 'TSParameterProperty') continue;
            const property = param.parameter;
            const propName = property.parameter?.name || property.name;
            if (propName !== key || !property.typeAnnotation) continue;
            const typeRef = property.typeAnnotation.typeAnnotation?.typeName?.name;
            const binding = typeRef && resolveBinding(file, property.typeAnnotation.typeAnnotation.typeName);
            if (binding?.kind === 'import') {
              const imported = getImportBinding(binding);
              const target = imported && moduleFor(root, file, imported.source, graph, aliases);
              const exported = target && resolveExport(target, 'default', graph, root, aliases);
              const clsNode = exported?.node || exported?.binding?.init;
              const method = clsNode && findClassMethod(exported!.file, clsNode, memberName(node), graph, root, aliases);
              if (method) return [method];
            }
          }
        }
      }
    }
  }
  return [];
}

function declaredFunctionName(file: Info, node: Node): string | undefined {
  if (node.id?.name) return node.id.name;
  if (node.key?.type === 'PrivateName') return '#' + (node.key.id?.name || '');
  if (node.key?.name || node.key?.value) return node.key.name || node.key.value;
  const parent = parentOf(file, node);
  if (parent?.type === 'VariableDeclarator' && parent.id?.type === 'Identifier') return parent.id.name;
  if (parent?.type === 'ObjectProperty') return parent.key?.name || parent.key?.value;
  if (parent?.type === 'AssignmentExpression') {
    const left = unwrap(parent.left);
    if (left?.type === 'Identifier') return left.name;
    if (left?.type === 'MemberExpression') return memberName(left);
  }
  return undefined;
}

export function functionKey(fn: { file: Info; node: Node }): string {
  return fn.file.abs + ':' + fn.node.start;
}

const callIndexGenerations = new WeakMap<ScanState, number>();
const callSiteFileGenerations = new WeakMap<ScanState, number>();
const functionCacheRevisions = new WeakMap<ScanState, {
  nodes: WeakMap<Node, number>;
  bindings: WeakMap<Binding, number>;
}>();
const callSiteCacheRevisions = new WeakMap<ScanState, Map<string, number>>();
const functionConsumerCache = new WeakMap<ScanState, WeakMap<Node, { generation: number; files: Info[] }>>();
const activeFunctionConsumerSearches = new WeakMap<ScanState, Set<string>>();
type FunctionAliasCallTargets = { generation: number; calls: CallSite[]; names: string[]; exportReferences: Node[] };
const functionAliasCallCache = new WeakMap<ScanState, Map<string, FunctionAliasCallTargets>>();
const staticFunctionTargets = new WeakMap<ScanState, WeakMap<Node, { generation: number; value: Array<{ file: Info; node: Node }> }>>();
const staticBindingFunctionTargets = new WeakMap<ScanState, WeakMap<Binding, { generation: number; value: Array<{ file: Info; node: Node }> }>>();
const staticCallSites = new WeakMap<ScanState, Map<string, { generation: number; value: CallSite[] }>>();
const callSiteCompleteness = new WeakMap<ScanState, Map<string, FlowCache<boolean>>>();
const callSiteCompletenessRevisions = new WeakMap<ScanState, Map<string, number>>();
type FunctionReferenceIndex = {
  identifiers: Map<string, Node[]>;
  members: Map<string, Node[]>;

};
const functionReferenceIndexes = new WeakMap<Info, FunctionReferenceIndex>();
const parameterCallCandidates = new WeakMap<ScanState, Map<string, CallSite>>();
const arrayCallbackNames = new Set(['map', 'forEach', 'flatMap', 'filter', 'find', 'findIndex', 'some', 'every']);

type ParameterFunctionWorklist = {
  targets: WeakMap<Binding, Map<string, { file: Info; node: Node }>>;
  targetCalls: Map<string, Map<string, CallSite>>;
  dependencies: Map<string, Set<Binding>>;
  dependents: Map<Binding, Set<string>>;
  sites: Map<string, CallSite>;
  pending: CallSite[];
  head: number;
  queued: Set<string>;
  registered: Set<string>;
  initialized: boolean;
  argumentDependents: WeakMap<Binding, Set<string>>;
  indexedParameters: WeakSet<Binding>;
  owners: WeakMap<Binding, { file: Info; fn: Node }>;
  processing: boolean;
  currentSite?: string;
  readVersion: number;
};

const parameterFunctionWorklists = new WeakMap<ScanState, ParameterFunctionWorklist>();

type ConstFunctionAlias = { file: Info; binding: Binding; init: Node };

function hasDirectEnvironmentKeyRead(fn: { file: Info; node: Node }): boolean {
  const body = fn.node.body;
  if (!body) return false;
  const pending = [body];
  while (pending.length) {
    const node = pending.pop();
    if (!node) continue;
    if ((node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') && node.computed) {
      const environment = unwrap(node.object) || node.object;
      if ((environment.type === 'MemberExpression' || environment.type === 'OptionalMemberExpression') &&
        memberName(environment) === 'env' && (unwrap(environment.object) || environment.object).type === 'Identifier' &&
        (unwrap(environment.object) || environment.object).name === 'process') return true;
    }
    if (node !== body && isFunction(node)) continue;
    pushChildren(node, fn.file.visitorKeys, pending);
  }
  return false;
}

function constFunctionAliases(files: Iterable<Info>, fn: { file: Info; node: Node }, graph: Map<string, Info>, root: string,
  aliases: AliasConfig): ConstFunctionAlias[] {
  if (!hasDirectEnvironmentKeyRead(fn)) return [];
  const output: ConstFunctionAlias[] = [];
  for (const file of files) {
    for (const node of nodesOf(file)) {
      if (node.type !== 'VariableDeclarator' || node.id?.type !== 'Identifier' || !node.init) continue;
      const declaration = parentOf(file, node);
      if (declaration?.type !== 'VariableDeclaration' || declaration.kind !== 'const') continue;
      const init = unwrap(node.init) || node.init;
      if (init.type !== 'Identifier' && init.type !== 'MemberExpression' && init.type !== 'OptionalMemberExpression' &&
        !((init.type === 'CallExpression' || init.type === 'OptionalCallExpression') && boundFunction(file, init))) continue;
      const binding = resolveBinding(file, node.id);
      if (!binding || binding.kind !== 'variable' || binding.changed || binding.path.length || binding.init !== node.init) continue;
      if (!functionFromExpression(file, node.init, graph, root, aliases)
        .some((target) => target.file === fn.file && target.node === fn.node)) continue;
      output.push({ file, binding, init: node.init });
    }
  }
  return output;
}

const explicitExportNameCache = new WeakMap<Info, string[]>();

function explicitExportNames(file: Info): string[] {
  const cached = file.state.reference ? undefined : explicitExportNameCache.get(file);
  if (cached) return cached;
  const names = new Set<string>();
  for (const statement of file.ast.program.body as Node[]) {
    if (statement.type === 'ExportDefaultDeclaration') names.add('default');
    if (statement.type !== 'ExportNamedDeclaration') continue;
    const declaration = statement.declaration;
    if (declaration?.id?.name) names.add(declaration.id.name);
    if (declaration?.type === 'VariableDeclaration') {
      for (const item of declaration.declarations || []) {
        const identifiers: Node[] = [];
        collectPatternIdentifiers(item.id, identifiers);
        for (const identifier of identifiers) if (identifier.name) names.add(identifier.name);
      }
    }
    for (const specifier of statement.specifiers || []) {
      const name = specifier.exported?.name || specifier.exported?.value;
      if (name) names.add(name);
    }
  }
  if (file.source.includes('exports')) {
    for (const node of nodesOf(file)) {
      if (node.type !== 'AssignmentExpression' || node.operator !== '=') continue;
      const left = unwrap(node.left) || node.left;
      if ((left?.type === 'MemberExpression' || left?.type === 'OptionalMemberExpression') &&
        left.object?.type === 'Identifier' && left.object.name === 'module' && memberName(left) === 'exports') {
        names.add('default');
        const right = unwrap(node.right) || node.right;
        if (right?.type === 'ObjectExpression') {
          for (const property of right.properties || []) {
            if (property.type !== 'ObjectProperty' || property.computed) continue;
            const key = property.key?.name ?? property.key?.value;
            if (typeof key === 'string') names.add(key);
          }
        }
      } else if ((left?.type === 'MemberExpression' || left?.type === 'OptionalMemberExpression') &&
        ((left.object?.type === 'Identifier' && left.object.name === 'exports') ||
          ((left.object?.type === 'MemberExpression' || left.object?.type === 'OptionalMemberExpression') &&
            left.object.object?.type === 'Identifier' && left.object.object.name === 'module' && memberName(left.object) === 'exports'))) {
        names.add(memberName(left));
      }
    }
  }
  const result = [...names];
  if (!file.state.reference) explicitExportNameCache.set(file, result);
  return result;
}

type ExportFunctionInfo = { functions: Set<string>; namespace?: Info };
type FileExportFunctionIndex = {
  generation: number;
  names: string[];
  exports: Map<string, ExportFunctionInfo | null>;
  namesByFunction: Map<string, Set<string>>;
};

const fileExportFunctionIndexes = new WeakMap<Info, FileExportFunctionIndex>();
const activeFileExportFunctionIndexes = new WeakSet<Info>();

function namespaceModuleForExport(file: Info, exported: ReturnType<typeof resolveExport>, graph: Map<string, Info>,
  root: string, aliases: AliasConfig): Info | undefined {
  if (!exported) return undefined;
  if (exported.value?.kind === 'module') return exported.value.file;
  const initializer = exported.binding?.init && (unwrap(exported.binding.init) || exported.binding.init);
  if (initializer && ['ArrayExpression', 'BigIntLiteral', 'BooleanLiteral', 'DecimalLiteral', 'NullLiteral',
    'NumericLiteral', 'ObjectExpression', 'RegExpLiteral', 'StringLiteral'].includes(initializer.type)) return undefined;
  const expression = exported.binding?.node || exported.node;
  if (!expression) return undefined;
  return evalExpr(exported.file, expression, graph, root, aliases, makeContext()).values
    .find((value): value is Extract<Value, { kind: 'module' }> => value.kind === 'module')?.file;
}

function fileExportFunctionIndex(file: Info, graph: Map<string, Info>, root: string, aliases: AliasConfig): FileExportFunctionIndex {
  const generation = callSiteFileGenerations.get(file.state) || 0;
  const cached = file.state.reference ? undefined : fileExportFunctionIndexes.get(file);
  if (cached?.generation === generation) return cached;
  if (activeFileExportFunctionIndexes.has(file)) {
    return cached || { generation, names: explicitExportNames(file), exports: new Map(), namesByFunction: new Map() };
  }
  const index: FileExportFunctionIndex = {
    generation,
    names: explicitExportNames(file),
    exports: new Map(),
    namesByFunction: new Map(),
  };
  activeFileExportFunctionIndexes.add(file);
  try {
    for (const name of index.names) {
      const exported = resolveExport(file, name, graph, root, aliases);
      if (!exported) { index.exports.set(name, null); continue; }
      const expression = exported.binding?.node || exported.node;
      const functions = new Set<string>();
      if (expression) {
        for (const target of functionFromExpression(exported.file, expression, graph, root, aliases)) {
          const key = functionKey(target);
          functions.add(key);
          const names = index.namesByFunction.get(key) || new Set<string>();
          names.add(name);
          index.namesByFunction.set(key, names);
        }
      }
      const namespace = functions.size ? undefined : namespaceModuleForExport(file, exported, graph, root, aliases);
      index.exports.set(name, { functions, namespace });
    }
    if (!file.state.reference) fileExportFunctionIndexes.set(file, index);
    return index;
  } finally {
    activeFileExportFunctionIndexes.delete(file);
  }
}

function exportFunctionInfo(file: Info, name: string, graph: Map<string, Info>, root: string, aliases: AliasConfig,
  index = fileExportFunctionIndex(file, graph, root, aliases)): ExportFunctionInfo | undefined {
  if (index.exports.has(name)) return index.exports.get(name) || undefined;
  const exported = resolveExport(file, name, graph, root, aliases);
  if (!exported) { index.exports.set(name, null); return undefined; }
  const expression = exported.binding?.node || exported.node;
  const functions = new Set<string>();
  if (expression) {
    for (const target of functionFromExpression(exported.file, expression, graph, root, aliases)) {
      const key = functionKey(target);
      functions.add(key);
      const names = index.namesByFunction.get(key) || new Set<string>();
      names.add(name);
      index.namesByFunction.set(key, names);
    }
  }
  const info = { functions, namespace: functions.size ? undefined : namespaceModuleForExport(file, exported, graph, root, aliases) };
  index.exports.set(name, info);
  return info;
}

function moduleCarriesFunction(module: Info, fnKey: string, graph: Map<string, Info>, root: string, aliases: AliasConfig,
  seen = new Set<string>()): boolean {
  if (seen.has(module.abs)) return false;
  const nextSeen = new Set(seen); nextSeen.add(module.abs);
  const index = fileExportFunctionIndex(module, graph, root, aliases);
  if (index.namesByFunction.has(fnKey)) return true;
  for (const info of index.exports.values()) {
    if (info?.namespace && moduleCarriesFunction(info.namespace, fnKey, graph, root, aliases, nextSeen)) return true;
  }
  for (const statement of module.ast.program.body as Node[]) {
    if (statement.type !== 'ExportAllDeclaration' || !statement.source?.value) continue;
    const target = moduleFor(root, module, statement.source.value, graph, aliases);
    if (target && moduleCarriesFunction(target, fnKey, graph, root, aliases, nextSeen)) return true;
  }
  return false;
}

function functionReferenceNodesInExpression(file: Info, expression: Node, fn: { file: Info; node: Node },
  graph: Map<string, Info>, root: string, aliases: AliasConfig): Node[] {
  const output = new Set<Node>();
  const rootNode = unwrap(expression) || expression;
  const pending = [expression];
  while (pending.length) {
    const current = pending.pop();
    if (!current) continue;
    const node = unwrap(current) || current;
    if ((node.type === 'Identifier' || node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression' ||
      node.type === 'CallExpression' || node.type === 'OptionalCallExpression' || isFunction(node)) &&
      functionFromExpression(file, node, graph, root, aliases)
        .some((target) => target.file === fn.file && target.node === fn.node)) output.add(node);
    if (isFunction(node) && node !== rootNode) continue;
    pushChildren(current, file.visitorKeys, pending);
  }
  return [...output];
}

type ConstContainerFunctionAlias = {
  file: Info;
  binding: Binding;
  kind: 'object' | 'array';
  entries: Array<{ key: string | number; references: Node[] }>;
};

function simpleFunctionValueReference(file: Info, expression: Node, seen = new Set<Binding>()): boolean {
  const node = unwrap(expression) || expression;
  if (isFunction(node)) return true;
  if (node.type !== 'Identifier') return false;
  const binding = resolveBinding(file, node);
  if (!binding || seen.has(binding)) return false;
  if (binding.kind === 'function' || binding.kind === 'import') return true;
  if (binding.kind !== 'variable' || binding.path.length || !binding.init) return false;
  const init = unwrap(binding.init) || binding.init;
  if (init.type !== 'Identifier') return false;
  const next = new Set(seen); next.add(binding);
  return simpleFunctionValueReference(file, init, next);
}

function constContainerFunctionAliases(files: Iterable<Info>, fn: { file: Info; node: Node }, graph: Map<string, Info>,
  root: string, aliases: AliasConfig): ConstContainerFunctionAlias[] {
  const output: ConstContainerFunctionAlias[] = [];
  for (const file of files) {
    for (const node of nodesOf(file)) {
      if (node.type !== 'VariableDeclarator' || node.id?.type !== 'Identifier' || !node.init) continue;
      const init = unwrap(node.init) || node.init;
      const kind = init.type === 'ObjectExpression' ? 'ObjectExpression' : init.type === 'ArrayExpression' ? 'ArrayExpression' : undefined;
      if (!kind) continue;
      const binding = resolveBinding(file, node.id);
      if (!constantLiteralBinding(file, binding, kind)) continue;
      const entries: ConstContainerFunctionAlias['entries'] = [];
      if (kind === 'ObjectExpression') {
        for (const property of init.properties || []) {
          if (property.type !== 'ObjectProperty') continue;
          const keyNode = unwrap(property.key) || property.key;
          const key = property.computed
            ? keyNode.type === 'StringLiteral' ? String(keyNode.value) : undefined
            : String(keyNode.name ?? keyNode.value ?? '');
          if (key === undefined || !simpleFunctionValueReference(file, property.value) || !functionFromExpression(file, property.value, graph, root, aliases)
            .some((target) => target.file === fn.file && target.node === fn.node)) continue;
          const references = functionReferenceNodesInExpression(file, property.value, fn, graph, root, aliases);
          if (references.length) entries.push({ key, references });
        }
      } else {
        (init.elements || []).forEach((element: Node | null, index: number) => {
          if (!element || element.type === 'SpreadElement') return;
          if (!simpleFunctionValueReference(file, element) || !functionFromExpression(file, element, graph, root, aliases)
            .some((target) => target.file === fn.file && target.node === fn.node)) return;
          const references = functionReferenceNodesInExpression(file, element, fn, graph, root, aliases);
          if (references.length) entries.push({ key: index, references });
        });
      }
      if (entries.length) output.push({ file, binding: binding!, kind: kind === 'ObjectExpression' ? 'object' : 'array', entries });
    }
  }
  return output;
}

function containerReferenceIsCall(alias: ConstContainerFunctionAlias, reference: Node,
  fn: { file: Info; node: Node }, graph: Map<string, Info>, root: string, aliases: AliasConfig): boolean {
  const member = parentOf(alias.file, reference);
  if ((member?.type !== 'MemberExpression' && member?.type !== 'OptionalMemberExpression') || member.object !== reference) return false;
  const call = parentOf(alias.file, member);
  if ((call?.type !== 'CallExpression' && call?.type !== 'OptionalCallExpression') || call.callee !== member) return false;
  const key = alias.kind === 'array' ? staticArrayIndex(member) : memberName(member);
  if (key === undefined || !alias.entries.some((entry) => entry.key === key)) return false;
  return functionFromExpression(alias.file, member, graph, root, aliases)
    .some((target) => target.file === fn.file && target.node === fn.node);
}

function functionBinding(file: Info, node: Node): Binding | undefined {
  if (node.type === 'FunctionDeclaration' && node.id?.type === 'Identifier') return resolveBinding(file, node.id);
  const declarator = parentOf(file, node);
  if (declarator?.type !== 'VariableDeclarator' || declarator.init !== node || declarator.id?.type !== 'Identifier') return undefined;
  const declaration = parentOf(file, declarator);
  if (declaration?.type !== 'VariableDeclaration' || declaration.kind !== 'const') return undefined;
  const binding = resolveBinding(file, declarator.id);
  return binding?.init === node ? binding : undefined;
}

function returnedFunctionReferenceIsComplete(file: Info, reference: Node, fn: { file: Info; node: Node },
  graph: Map<string, Info>, root: string, aliases: AliasConfig, processed: Set<Node>): boolean {
  const getterNode = enclosingFunction(file, reference);
  if (!getterNode) return false;
  const returned = simpleFunctionReturn(getterNode);
  if (!returned || !functionFromExpression(file, returned, graph, root, aliases)
    .some((target) => target.file === fn.file && target.node === fn.node)) return false;
  const binding = functionBinding(file, getterNode);
  if (!binding || binding.changed || binding.mutated) return false;
  const index = functionReferenceIndex(file);
  const getterReferences = index.identifiers.get(binding.name) || [];
  const callReferences: Node[] = [];
  for (const getterReference of getterReferences) {
    if (resolveBinding(file, getterReference) !== binding || isNonValueIdentifier(file, getterReference)) continue;
    if (isHarmlessFunctionReference(file, getterReference)) continue;
    const innerCall = parentOf(file, getterReference);
    const outerCall = innerCall && parentOf(file, innerCall);
    if ((innerCall?.type !== 'CallExpression' && innerCall?.type !== 'OptionalCallExpression') || innerCall.callee !== getterReference ||
      (outerCall?.type !== 'CallExpression' && outerCall?.type !== 'OptionalCallExpression') || outerCall.callee !== innerCall ||
      !functionFromExpression(file, outerCall.callee, graph, root, aliases)
        .some((target) => target.file === fn.file && target.node === fn.node)) return false;
    callReferences.push(getterReference);
  }
  if (!callReferences.length) return false;
  for (const callReference of callReferences) processed.add(callReference);
  for (const returnedReference of functionReferenceNodesInExpression(file, returned, fn, graph, root, aliases)) {
    processed.add(returnedReference);
  }
  return true;
}

function parameterCallKey(site: CallSite): string {
  return site.file.abs + ':' + site.call.start;
}

function parameterFunctionWorklist(state: ScanState): ParameterFunctionWorklist {
  let worklist = parameterFunctionWorklists.get(state);
  if (!worklist) {
    worklist = {
      targets: new WeakMap(),
      targetCalls: new Map(),
      dependencies: new Map(),
      dependents: new Map(),
      sites: new Map(),
      pending: [],
      head: 0,
      queued: new Set(),
      registered: new Set(),
      initialized: false,
      argumentDependents: new WeakMap(),
      indexedParameters: new WeakSet(),
      owners: new WeakMap(),
      processing: false,
      readVersion: 0,
    };
    parameterFunctionWorklists.set(state, worklist);
  }
  return worklist;
}

function enqueueParameterCall(worklist: ParameterFunctionWorklist, site: CallSite): void {
  const key = parameterCallKey(site);
  worklist.sites.set(key, site);
  worklist.registered.add(key);
  if (worklist.queued.has(key)) return;
  worklist.queued.add(key);
  worklist.pending.push(site);
}

function parameterCalleeExpression(file: Info, expression: Node, seen = new Set<Binding>()): boolean {
  const value = unwrap(expression) || expression;
  if (value.type === 'Identifier') {
    const binding = resolveBinding(file, value);
    if (!binding || seen.has(binding)) return false;
    if (binding.kind === 'parameter') return true;
    if (binding.kind === 'variable' && binding.init) {
      const next = new Set(seen); next.add(binding);
      return parameterCalleeExpression(file, binding.init, next);
    }
    return false;
  }
  if (value.type === 'MemberExpression' || value.type === 'OptionalMemberExpression') {
    return parameterCalleeExpression(file, value.object, seen);
  }
  if ((value.type === 'CallExpression' || value.type === 'OptionalCallExpression') &&
    ((unwrap(value.callee)?.type === 'MemberExpression' || unwrap(value.callee)?.type === 'OptionalMemberExpression') &&
      memberName(unwrap(value.callee)) === 'bind')) {
    const callee = unwrap(value.callee);
    return parameterCalleeExpression(file, callee.object, seen) ||
      (value.arguments || []).slice(1).some((argument: Node) => collectParameterBindings(file, argument).size > 0);
  }
  return false;
}

function registerParameterCallCandidate(state: ScanState, site: CallSite): void {
  let candidates = parameterCallCandidates.get(state);
  if (!candidates) { candidates = new Map(); parameterCallCandidates.set(state, candidates); }
  const key = parameterCallKey(site);
  candidates.set(key, site);
  const worklist = parameterFunctionWorklists.get(state);
  if (worklist) enqueueParameterCall(worklist, site);
}

function collectParameterBindings(file: Info, expression: Node, output = new Set<Binding>(), seen = new Set<Binding>()): Set<Binding> {
  const node = unwrap(expression) || expression;
  if (!node) return output;
  if (node.type === 'Identifier') {
    const binding = resolveBinding(file, node);
    if (!binding || seen.has(binding)) return output;
    if (binding.kind === 'parameter') {
      output.add(binding);
    } else if (binding.kind === 'variable' && binding.init) {
      const next = new Set(seen); next.add(binding);
      collectParameterBindings(file, binding.init, output, next);
    }
    return output;
  }
  if (node.type === 'SequenceExpression') {
    const expressions = node.expressions || [];
    if (expressions.length) collectParameterBindings(file, expressions[expressions.length - 1], output, seen);
    return output;
  }
  if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
    collectParameterBindings(file, node.object, output, seen);
    if (node.computed) collectParameterBindings(file, node.property, output, seen);
    return output;
  }
  if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
    const callee = unwrap(node.callee) || node.callee;
    if ((callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') && memberName(callee) === 'bind') {
      collectParameterBindings(file, callee.object, output, seen);
      for (const argument of (node.arguments || []).slice(1)) collectParameterBindings(file, argument, output, seen);
    }
    return output;
  }
  if (node.type === 'ConditionalExpression') {
    collectParameterBindings(file, node.consequent, output, seen);
    collectParameterBindings(file, node.alternate, output, seen);
  } else if (node.type === 'LogicalExpression' || node.type === 'BinaryExpression') {
    collectParameterBindings(file, node.left, output, seen);
    collectParameterBindings(file, node.right, output, seen);
  } else if (node.type === 'ArrayExpression') {
    for (const item of node.elements || []) if (item) collectParameterBindings(file, item, output, seen);
  } else if (node.type === 'ObjectExpression') {
    for (const property of node.properties || []) {
      if (property.type === 'ObjectProperty') collectParameterBindings(file, property.value, output, seen);
    }
  }
  return output;
}

function hasKnownFunctionValue(file: Info, expression: Node, seen = new Set<Binding>()): boolean {
  const node = unwrap(expression) || expression;
  if (!node) return false;
  if (isFunction(node)) return true;
  if (node.type === 'Identifier') {
    const binding = resolveBinding(file, node);
    if (!binding || seen.has(binding)) return false;
    if (binding.kind === 'function' || binding.kind === 'import') return true;
    if (binding.kind === 'variable') {
      if (binding.path.length) return true;
      if (!binding.init) return false;
      const next = new Set(seen); next.add(binding);
      return hasKnownFunctionValue(file, binding.init, next);
    }
    return false;
  }
  if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') return true;
  if (node.type === 'SequenceExpression') {
    const expressions = node.expressions || [];
    return expressions.length ? hasKnownFunctionValue(file, expressions[expressions.length - 1], seen) : false;
  }
  if ((node.type === 'CallExpression' || node.type === 'OptionalCallExpression') &&
    ((unwrap(node.callee)?.type === 'MemberExpression' || unwrap(node.callee)?.type === 'OptionalMemberExpression') &&
      memberName(unwrap(node.callee)) === 'bind')) {
    return hasKnownFunctionValue(file, unwrap(node.callee).object, seen);
  }
  return false;
}

function arrayMayContainFunction(file: Info, expression: Node, seen = new Set<Binding>()): boolean {
  const node = unwrap(expression) || expression;
  if (node.type === 'ArrayExpression') return (node.elements || []).some((item: Node) => item && hasKnownFunctionValue(file, item));
  if (node.type !== 'Identifier') return false;
  const binding = resolveBinding(file, node);
  if (!binding || seen.has(binding)) return false;
  if (binding.kind !== 'variable' || !binding.init) return binding.kind === 'import';
  const next = new Set(seen); next.add(binding);
  return arrayMayContainFunction(file, binding.init, next);
}

function addParameterArgumentDependent(worklist: ParameterFunctionWorklist, binding: Binding, site: CallSite): void {
  let dependents = worklist.argumentDependents.get(binding);
  if (!dependents) { dependents = new Set(); worklist.argumentDependents.set(binding, dependents); }
  const key = parameterCallKey(site);
  dependents.add(key);
  worklist.sites.set(key, site);
}

function indexParameterForwardingCalls(state: ScanState, worklist: ParameterFunctionWorklist, binding: Binding): void {
  if (worklist.indexedParameters.has(binding)) return;
  worklist.indexedParameters.add(binding);
  const owner = worklist.owners.get(binding);
  if (!owner) return;
  for (const site of state.callsByFile.get(owner.file.abs) || []) {
    if (site.call.start < owner.fn.start || site.call.end > owner.fn.end) continue;
    const expressions = [site.call.callee, ...(site.call.arguments || [])];
    if (expressions.some((expression: Node) => collectParameterBindings(site.file, expression).has(binding))) {
      addParameterArgumentDependent(worklist, binding, site);
    }
  }
}

function addParameterDependency(worklist: ParameterFunctionWorklist, callKey: string, binding: Binding): void {
  const dependencies = worklist.dependencies.get(callKey) || new Set<Binding>();
  if (dependencies.has(binding)) return;
  dependencies.add(binding);
  worklist.dependencies.set(callKey, dependencies);
  const dependents = worklist.dependents.get(binding) || new Set<string>();
  dependents.add(callKey);
  worklist.dependents.set(binding, dependents);
}

function clearParameterDependencies(worklist: ParameterFunctionWorklist, callKey: string): void {
  const dependencies = worklist.dependencies.get(callKey);
  if (!dependencies) return;
  for (const binding of dependencies) {
    const dependents = worklist.dependents.get(binding);
    dependents?.delete(callKey);
    if (dependents?.size === 0) worklist.dependents.delete(binding);
  }
  worklist.dependencies.delete(callKey);
}

function addParameterFunctionTargets(
  state: ScanState,
  worklist: ParameterFunctionWorklist,
  binding: Binding,
  targets: Array<{ file: Info; node: Node }>,
): void {
  if (!targets.length) return;
  let current = worklist.targets.get(binding);
  if (!current) { current = new Map(); worklist.targets.set(binding, current); }
  let changed = false;
  for (const target of targets) {
    const key = functionKey(target);
    if (current.has(key)) continue;
    current.set(key, target);
    changed = true;
  }
  if (!changed) return;

  // Parameter targets are part of the function and call-site cache version.
  callIndexGenerations.set(state, (callIndexGenerations.get(state) || 0) + 1);
  indexParameterForwardingCalls(state, worklist, binding);
  for (const dependent of worklist.dependents.get(binding) || []) {
    const site = worklist.sites.get(dependent);
    if (site) enqueueParameterCall(worklist, site);
  }
  for (const dependent of worklist.argumentDependents.get(binding) || []) {
    const site = worklist.sites.get(dependent);
    if (site) enqueueParameterCall(worklist, site);
  }
}

function targetsFromValues(values: Value[] | undefined): Array<{ file: Info; node: Node }> {
  return (values || []).filter((value): value is Extract<Value, { kind: 'function' }> => value.kind === 'function')
    .map(({ file, node }) => ({ file, node }));
}

function addFunctionArgumentTargets(
  state: ScanState,
  worklist: ParameterFunctionWorklist,
  target: { file: Info; node: Node },
  index: number,
  targets: Array<{ file: Info; node: Node }>,
): void {
  if (!targets.length) return;
  const parameter = target.node.params?.[index];
  if (!parameter) return;
  const pattern = unwrap(parameter.type === 'TSParameterProperty' ? parameter.parameter : parameter) || parameter;
  const identifiers: Node[] = [];
  collectPatternIdentifiers(pattern, identifiers);
  for (const identifier of identifiers) {
    const binding = resolveBinding(target.file, identifier);
    if (binding?.kind === 'parameter' && binding.parameter?.fn === target.node && binding.parameter?.index === index) {
      worklist.owners.set(binding, { file: target.file, fn: target.node });
      addParameterFunctionTargets(state, worklist, binding, targets);
    }
  }
}

function propagateFunctionArguments(
  state: ScanState,
  worklist: ParameterFunctionWorklist,
  site: CallSite,
  target: { file: Info; node: Node },
  args: Node[],
  callbackValues: Value[][] | undefined,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
): void {
  for (let index = 0; index < (target.node.params || []).length; index++) {
    let targets: Array<{ file: Info; node: Node }>;
    if (callbackValues) {
      targets = targetsFromValues(callbackValues[index]);
    } else {
      const argument = args[index];
      if (!argument || argument.type === 'SpreadElement') continue;
      targets = functionFromExpression(site.file, argument, graph, root, aliases);
    }
    addFunctionArgumentTargets(state, worklist, target, index, targets);
  }
}

function processParameterCall(
  state: ScanState,
  worklist: ParameterFunctionWorklist,
  site: CallSite,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
): void {
  const originalCallee = unwrap(site.call.callee) || site.call.callee;
  const callApply = (originalCallee.type === 'MemberExpression' || originalCallee.type === 'OptionalMemberExpression') &&
    ['call', 'apply'].includes(memberName(originalCallee));
  const targetExpression = callApply ? originalCallee.object : site.call.callee;
  const targets = functionFromExpression(site.file, targetExpression, graph, root, aliases);
  for (const target of targets) {
    const invocation = normalizeInvocation(site.file, site.call, target.node, graph, root, aliases);
    if (!invocation.resolvable) continue;
    if (parameterCalleeExpression(site.file, targetExpression)) {
      const calls = worklist.targetCalls.get(functionKey(target)) || new Map<string, CallSite>();
      const callKey = parameterCallKey(site);
      if (!calls.has(callKey)) callIndexGenerations.set(state, (callIndexGenerations.get(state) || 0) + 1);
      calls.set(callKey, {
        file: site.file,
        call: { ...site.call, type: 'CallExpression', callee: invocation.callee, arguments: invocation.arguments },
        ownerCall: site.call,
        callbackValues: invocation.callbackValues,
      });
      worklist.targetCalls.set(functionKey(target), calls);
    }
    propagateFunctionArguments(state, worklist, site, target, invocation.arguments,
      invocation.callbackValues, graph, root, aliases);
  }

  if ((originalCallee.type !== 'MemberExpression' && originalCallee.type !== 'OptionalMemberExpression') ||
    !arrayCallbackNames.has(memberName(originalCallee))) return;
  const callback = site.call.arguments?.[0];
  if (!callback || callback.type === 'SpreadElement') return;
  const callbackTargets = functionFromExpression(site.file, callback, graph, root, aliases);
  if (!callbackTargets.length) return;
  const elements = arrayElements(site.file, originalCallee.object, graph, root, aliases, makeContext(), 0);
  for (const element of elements) {
    for (const target of callbackTargets) {
      propagateFunctionArguments(state, worklist, site, target,
        [{ type: 'NumericLiteral', value: 0, start: site.call.start, end: site.call.start }], [element], graph, root, aliases);
    }
  }
}

function drainParameterFunctionWorklist(
  state: ScanState,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
): void {
  const worklist = parameterFunctionWorklist(state);
  if (worklist.processing) return;
  if (!worklist.initialized) {
    for (const site of parameterCallCandidates.get(state)?.values() || []) {
      const key = parameterCallKey(site);
      if (!worklist.registered.has(key)) enqueueParameterCall(worklist, site);
    }
    worklist.initialized = true;
  }
  worklist.processing = true;
  try {
    while (worklist.head < worklist.pending.length) {
      const site = worklist.pending[worklist.head++];
      const key = parameterCallKey(site);
      worklist.queued.delete(key);
      clearParameterDependencies(worklist, key);
      worklist.currentSite = key;
      try { processParameterCall(state, worklist, site, graph, root, aliases); }
      finally { worklist.currentSite = undefined; }
    }
    worklist.pending.length = 0;
    worklist.head = 0;
  } finally {
    worklist.processing = false;
  }
}

function revisionsFor(state: ScanState): { nodes: WeakMap<Node, number>; bindings: WeakMap<Binding, number> } {
  let revisions = functionCacheRevisions.get(state);
  if (!revisions) {
    revisions = { nodes: new WeakMap(), bindings: new WeakMap() };
    functionCacheRevisions.set(state, revisions);
  }
  return revisions;
}

function callSiteRevisionsFor(state: ScanState): Map<string, number> {
  let revisions = callSiteCacheRevisions.get(state);
  if (!revisions) { revisions = new Map(); callSiteCacheRevisions.set(state, revisions); }
  return revisions;
}

function functionConsumersFor(fn: { file: Info; node: Node }, graph?: Map<string, Info>, root?: string,
  aliases?: AliasConfig): Info[] {
  const state = fn.file.state;
  const key = functionKey(fn);
  let cache = functionConsumerCache.get(state);
  if (!cache) { cache = new WeakMap(); functionConsumerCache.set(state, cache); }
  const generation = callSiteFileGenerations.get(state) || 0;
  const cached = state.reference ? undefined : cache.get(fn.node);
  if (cached?.generation === generation) return cached.files;
  if (!state.moduleConsumers.get(fn.file.abs)?.length) {
    const files: Info[] = [];
    if (!state.reference) cache.set(fn.node, { generation, files });
    return files;
  }
  let active = activeFunctionConsumerSearches.get(state);
  if (!active) { active = new Set(); activeFunctionConsumerSearches.set(state, active); }
  if (active.has(key)) return cached?.files || [];
  active.add(key);
  try {
    if (!graph || !root || !aliases) {
      const files = state.ensureFunctionConsumers?.(fn) || [];
      if (!state.reference) cache.set(fn.node, { generation: callSiteFileGenerations.get(state) || 0, files });
      return files;
    }
    const fnKey = functionKey(fn);
    const targetIndex = fileExportFunctionIndex(fn.file, graph, root, aliases);
    const targetNames = [...(targetIndex.namesByFunction.get(fnKey) || [])];
    if (!targetNames.length) {
      const files = state.ensureFunctionConsumers?.(fn) || [];
      if (!state.reference) cache.set(fn.node, { generation: callSiteFileGenerations.get(state) || 0, files });
      return files;
    }
    const output = new Map<string, Info>();
    const pending: Array<{ file: Info; names: string[] }> = targetNames.length ? [{ file: fn.file, names: targetNames }] : [];
    const visited = new Map<string, Set<string>>();
    while (pending.length) {
      const item = pending.pop()!;
      const seenNames = visited.get(item.file.abs) || new Set<string>();
      const names = item.names.filter((name) => !seenNames.has(name));
      if (!names.length) continue;
      for (const name of names) seenNames.add(name);
      visited.set(item.file.abs, seenNames);
      for (const consumer of state.ensureModuleConsumers?.(item.file.abs, names) || []) {
        output.set(consumer.abs, consumer);
        const consumerIndex = fileExportFunctionIndex(consumer, graph, root, aliases);
        const forwarded = new Set<string>();
        for (const name of consumerIndex.namesByFunction.get(fnKey) || []) forwarded.add(name);
        for (const name of names) {
          const info = exportFunctionInfo(consumer, name, graph, root, aliases, consumerIndex);
          if (info?.functions.has(fnKey) || (info?.namespace && moduleCarriesFunction(info.namespace, fnKey, graph, root, aliases))) {
            forwarded.add(name);
          }
        }
        for (const name of consumerIndex.names) {
          const info = consumerIndex.exports.get(name);
          if (info?.namespace && moduleCarriesFunction(info.namespace, fnKey, graph, root, aliases)) forwarded.add(name);
        }
        if (forwarded.size) pending.push({ file: consumer, names: [...forwarded] });
      }
    }
    const expanded = [...output.values()];
    if (!state.reference) cache.set(fn.node, { generation: callSiteFileGenerations.get(state) || 0, files: expanded });
    return expanded;
  } finally {
    active.delete(key);
  }
}

export function callSitesFor(fn: { file: Info; node: Node }, graph: Map<string, Info>, root: string, aliases: AliasConfig): CallSite[] {
  const state = fn.file.state;
  const functionName = declaredFunctionName(fn.file, fn.node);
  const cacheKey = functionKey(fn);
  const currentIndexGeneration = callIndexGenerations.get(state) || 0;
  const staticCached = !state.reference ? staticCallSites.get(state)?.get(cacheKey) : undefined;
  if (staticCached?.generation === currentIndexGeneration) return staticCached.value;
  const cached = state.reference ? undefined : readFlowCache(fn.file, state.callSites.get(cacheKey), 0);
  if (cached !== undefined && callSiteRevisionsFor(state).get(cacheKey) === (callIndexGenerations.get(state) || 0)) {
    return cached;
  }
  if (state.activeCallSiteSearch.has(cacheKey)) { markCycleTruncated(fn.file); return []; }
  state.activeCallSiteSearch.add(cacheKey);
  try {
    const consumers = functionConsumersFor(fn, graph, root, aliases);
    for (const file of consumers) state.scanRelevantFiles.add(file.abs);
    const currentGeneration = callIndexGenerations.get(state) || 0;
    const refreshed = state.reference ? undefined : readFlowCache(fn.file, state.callSites.get(cacheKey), 0);
    if (refreshed !== undefined && callSiteRevisionsFor(state).get(cacheKey) === currentGeneration) return refreshed;
  const mark = markCacheState(fn.file);
  const result: CallSite[] = [];
  const already = new Set<string>();
  const callbackNames = new Set(['map', 'forEach', 'flatMap', 'filter', 'find', 'findIndex', 'some', 'every']);
  const matchesTarget = (file: Info, expression: Node): boolean =>
    functionFromExpression(file, expression, graph, root, aliases)
      .some((target) => target.file === fn.file && target.node === fn.node);
  const candidates = new Set<CallSite>();
  if (functionName) {
    for (const candidate of state.callIndex.get(functionName) || []) candidates.add(candidate);
    for (const candidate of state.importedCallIndex.get(fn.file.abs + '\0' + functionName) || []) candidates.add(candidate);
  }
  let aliasCache = functionAliasCallCache.get(state);
  if (!aliasCache) { aliasCache = new Map(); functionAliasCallCache.set(state, aliasCache); }
  const aliasCacheKey = functionKey(fn);
  const aliasGeneration = callIndexGenerations.get(state) || 0;
  let aliasTargets = aliasCache.get(aliasCacheKey);
  if (aliasTargets?.generation !== aliasGeneration) {
    const aliasCalls = new Set<CallSite>();
    const aliasNames = new Set<string>();
    const matches = new Set<string>();
    const usedMatches = new Set<string>();
    const exportFiles = new Map<string, Info>([[fn.file.abs, fn.file]]);
    for (const consumer of consumers) exportFiles.set(consumer.abs, consumer);
    if (functionName) matches.add(fn.file.abs + '\0' + functionName);
    if (parentOf(fn.file, fn.node)?.type === 'ExportDefaultDeclaration') matches.add(fn.file.abs + '\0default');
    const fnKey = functionKey(fn);
    for (const file of exportFiles.values()) {
      const index = fileExportFunctionIndex(file, graph, root, aliases);
      for (const name of index.namesByFunction.get(fnKey) || []) matches.add(file.abs + '\0' + name);
      for (const name of index.names) {
        const info = index.exports.get(name);
        if (info?.namespace && moduleCarriesFunction(info.namespace, fnKey, graph, root, aliases)) {
          matches.add(file.abs + '\0' + name);
        }
      }
    }
    const importTarget = (file: Info, expression: Node, seen = new Set<Binding>()): string | undefined => {
      const node = unwrap(expression) || expression;
      if (node?.type === 'MemberExpression' || node?.type === 'OptionalMemberExpression') {
        const objectTarget = importTarget(file, node.object, seen);
        if (objectTarget?.endsWith('\0*')) return objectTarget.slice(0, -1) + memberName(node);
        return undefined;
      }
      if ((node?.type === 'CallExpression' || node?.type === 'OptionalCallExpression') &&
        ((unwrap(node.callee)?.type === 'MemberExpression' || unwrap(node.callee)?.type === 'OptionalMemberExpression') &&
          memberName(unwrap(node.callee)) === 'bind')) {
        return importTarget(file, unwrap(node.callee).object, seen);
      }
      if ((node?.type === 'CallExpression' || node?.type === 'OptionalCallExpression') &&
        (unwrap(node.callee)?.type === 'Identifier' && unwrap(node.callee)?.name === 'require' && !resolveBinding(file, unwrap(node.callee))) &&
        node.arguments?.[0]?.type === 'StringLiteral') {
        const target = resolveSpecifier(root, file.abs, node.arguments[0].value, aliases, state);
        return target ? target + '\0*' : undefined;
      }
      if (node?.type !== 'Identifier') return undefined;
      const binding = resolveBinding(file, node);
      if (!binding || seen.has(binding)) return undefined;
      if (binding.kind === 'import') {
        const imported = getImportBinding(binding);
        const target = imported && resolveSpecifier(root, file.abs, imported.source, aliases, state);
        if (!target || !imported) return undefined;
        if (imported.name === '*') return target + '\0*';
        const importedFile = moduleFor(root, file, imported.source, graph, aliases);
        const namespace = importedFile && exportFunctionInfo(importedFile, imported.name, graph, root, aliases)?.namespace;
        return namespace ? namespace.abs + '\0*' : target + '\0' + imported.name;
      }
      if (binding.kind === 'variable' && binding.init) {
        seen.add(binding);
        try {
          const target = importTarget(file, binding.init, seen);
          if (target?.endsWith('\0*') && binding.path.length) {
            const key = binding.path.reduce((last: string | undefined, item: any) => {
              const property = unwrap(item.key) || item.key;
              return item.kind === 'object' && (property?.name || property?.value)
                ? String(property.name ?? property.value) : last;
            }, undefined);
            return key ? target.slice(0, -1) + key : target;
          }
          return target;
        }
        finally { seen.delete(binding); }
      }
      return undefined;
    };
    let changed = true;
    while (changed) {
      changed = false;
      for (const consumer of consumers) {
        for (const declaration of consumer.ast.program.body as Node[]) {
          if (declaration.type === 'ExportAllDeclaration' && declaration.source?.value) {
            const targetPath = resolveSpecifier(root, consumer.abs, declaration.source.value, aliases, state);
            if (!targetPath) continue;
            for (const match of matches) {
              if (!match.startsWith(targetPath + '\0')) continue;
              const name = match.slice(targetPath.length + 1);
              const key = consumer.abs + '\0' + name;
              if (!matches.has(key)) { matches.add(key); changed = true; }
            }
            continue;
          }
          if (declaration.type === 'ExportNamedDeclaration') {
            if (declaration.source?.value) {
              const targetPath = resolveSpecifier(root, consumer.abs, declaration.source.value, aliases, state);
              if (!targetPath) continue;
              for (const specifier of declaration.specifiers || []) {
                const exportedName = specifier.exported?.name || specifier.exported?.value;
                if (specifier.type === 'ExportNamespaceSpecifier') {
                  if (!exportedName || ![...matches].some((match) => match.startsWith(targetPath + '\0'))) continue;
                  const key = consumer.abs + '\0' + exportedName;
                  if (!matches.has(key)) { matches.add(key); changed = true; }
                  continue;
                }
                const localName = specifier.local?.name || specifier.local?.value;
                if (localName && exportedName && matches.has(targetPath + '\0' + localName)) {
                  const key = consumer.abs + '\0' + exportedName;
                  if (!matches.has(key)) { matches.add(key); changed = true; }
                }
              }
            } else {
              for (const specifier of declaration.specifiers || []) {
                const localName = specifier.local?.name || specifier.local?.value;
                const exportedName = specifier.exported?.name || specifier.exported?.value;
                const binding = localName && resolveBinding(consumer, specifier.local);
                const target = binding && importTarget(consumer, binding.node);
                const carriesMatch = target && (matches.has(target) ||
                  (target.endsWith('\0*') && [...matches].some((match) => match.startsWith(target.slice(0, -1)))));
                if (target && exportedName && carriesMatch) {
                  const key = consumer.abs + '\0' + exportedName;
                  if (!matches.has(key)) { matches.add(key); changed = true; }
                }
              }
              for (const item of declaration.declaration?.declarations || []) {
                if (item.id?.type !== 'Identifier' || !item.init) continue;
                const target = importTarget(consumer, item.init);
                const key = consumer.abs + '\0' + item.id.name;
                const carriesMatch = target && (matches.has(target) ||
                  (target.endsWith('\0*') && [...matches].some((match) => match.startsWith(target.slice(0, -1)))));
                if (target && carriesMatch && !matches.has(key)) { matches.add(key); changed = true; }
              }
            }
          }
          if (declaration.type !== 'ImportDeclaration' || !declaration.source?.value) continue;
          const targetPath = resolveSpecifier(root, consumer.abs, declaration.source.value, aliases, state);
          if (!targetPath) continue;
          for (const specifier of declaration.specifiers || []) {
            if (specifier.type === 'ImportNamespaceSpecifier') {
              for (const match of matches) {
                if (!match.startsWith(targetPath + '\0')) continue;
                const importedName = match.slice(targetPath.length + 1);
                for (const candidate of state.importedCallIndex.get(targetPath + '\0' + importedName) || []) aliasCalls.add(candidate);
                aliasNames.add(importedName);
              }
              continue;
            }
            const importedName = specifier.type === 'ImportDefaultSpecifier' ? 'default'
              : specifier.imported?.name || specifier.imported?.value;
            if (!importedName || !matches.has(targetPath + '\0' + importedName)) continue;
            for (const candidate of state.importedCallIndex.get(targetPath + '\0' + importedName) || []) aliasCalls.add(candidate);
            if (specifier.local?.name) aliasNames.add(specifier.local.name);
          }
        }
      }
    }

    const functionAliases = constFunctionAliases(exportFiles.values(), fn, graph, root, aliases);
    for (const alias of functionAliases) {
      aliasNames.add(alias.binding.name);
      for (const candidate of state.callIndex.get(alias.binding.name) || []) {
        if (candidate.file === alias.file) aliasCalls.add(candidate);
      }
      for (const candidate of state.targetNameCallIndex.get(`name:${alias.binding.name}`) || []) {
        if (candidate.file === alias.file) aliasCalls.add(candidate);
      }
    }
    for (const consumer of consumers) {
      for (const declaration of consumer.ast.program.body as Node[]) {
        if (declaration.type !== 'ImportDeclaration' || !declaration.source?.value) continue;
        const targetPath = resolveSpecifier(root, consumer.abs, declaration.source.value, aliases, state);
        if (!targetPath) continue;
        const importedNames = new Set<string>();
        for (const specifier of declaration.specifiers || []) {
          if (specifier.type === 'ImportNamespaceSpecifier') {
            for (const match of matches) {
              if (match.startsWith(targetPath + '\0')) importedNames.add(match.slice(targetPath.length + 1));
            }
            if (specifier.local?.name) aliasNames.add(specifier.local.name);
            continue;
          }
          const importedName = specifier.type === 'ImportDefaultSpecifier' ? 'default'
            : specifier.imported?.name || specifier.imported?.value;
          if (importedName && matches.has(targetPath + '\0' + importedName)) {
            importedNames.add(importedName);
            if (specifier.local?.name) aliasNames.add(specifier.local.name);
          }
        }
        for (const importedName of importedNames) {
          const key = targetPath + '\0' + importedName;
          for (const candidate of state.importedCallIndex.get(key) || []) aliasCalls.add(candidate);
          for (const candidate of state.targetNameCallIndex.get(`export:${key}`) || []) aliasCalls.add(candidate);
        }
      }
    }
    for (const consumer of consumers) {
      for (const node of nodesOf(consumer)) {
        if (node.type !== 'VariableDeclarator' || !node.init) continue;
        const identifiers: Node[] = [];
        collectPatternIdentifiers(node.id, identifiers);
        for (const identifier of identifiers) {
          const target = importTarget(consumer, identifier);
          if (target && (matches.has(target) || (target.endsWith('\0*') &&
            [...matches].some((match) => match.startsWith(target.slice(0, -1)))))) aliasNames.add(identifier.name);
        }
      }
    }
    for (const consumer of consumers) {
      for (const name of new Set([...(functionName ? [functionName] : []), ...aliasNames])) {
        for (const candidate of state.callIndex.get(name) || []) {
          if (candidate.file === consumer) aliasCalls.add(candidate);
        }
      }
    }
    const importTargetForCall = (site: CallSite): string | undefined => {
      const callee = unwrap(site.call.callee) || site.call.callee;
      const target = (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') &&
        (memberName(callee) === 'call' || memberName(callee) === 'apply') ? callee.object : site.call.callee;
      const imported = importTarget(site.file, target);
      return imported?.endsWith('\0*') && target === site.call.callee
        ? imported.slice(0, -1) + 'default' : imported;
    };
    for (const candidate of aliasCalls) {
      const target = importTargetForCall(candidate);
      if (target && matches.has(target)) usedMatches.add(target);
    }
    changed = true;
    const markUsedTarget = (target: string | undefined): boolean => {
      if (!target) return false;
      const keys = target.endsWith('\0*')
        ? [...matches].filter((match) => match.startsWith(target.slice(0, -1))) : [target];
      let added = false;
      for (const key of keys) if (matches.has(key) && !usedMatches.has(key)) {
        usedMatches.add(key); added = true;
      }
      return added;
    };
    const targetIsUsed = (target: string | undefined): boolean => !!target &&
      (usedMatches.has(target) || (target.endsWith('\0*') &&
        [...matches].some((match) => match.startsWith(target.slice(0, -1)) && usedMatches.has(match))));
    while (changed) {
      changed = false;
      for (const consumer of consumers) {
        for (const declaration of consumer.ast.program.body as Node[]) {
          if (declaration.type === 'ExportDefaultDeclaration') {
            const target = importTarget(consumer, declaration.declaration);
            const key = consumer.abs + '\0default';
            if (target && targetIsUsed(target) && matches.has(key) && !usedMatches.has(key)) {
              usedMatches.add(key); changed = true;
            }
            if (usedMatches.has(key) && markUsedTarget(target)) changed = true;
          }
          if (declaration.type === 'ExportAllDeclaration' && declaration.source?.value) {
            const targetPath = resolveSpecifier(root, consumer.abs, declaration.source.value, aliases, state);
            if (!targetPath) continue;
            for (const match of [...matches]) {
              if (!match.startsWith(targetPath + '\0')) continue;
              const exportKey = consumer.abs + '\0' + match.slice(targetPath.length + 1);
              if (usedMatches.has(match) && matches.has(exportKey) && !usedMatches.has(exportKey)) {
                usedMatches.add(exportKey); changed = true;
              }
              if (usedMatches.has(exportKey) && !usedMatches.has(match)) {
                usedMatches.add(match); changed = true;
              }
            }
            continue;
          }
          if (declaration.type !== 'ExportNamedDeclaration') continue;
          if (declaration.source?.value) {
            const targetPath = resolveSpecifier(root, consumer.abs, declaration.source.value, aliases, state);
            if (!targetPath) continue;
            for (const specifier of declaration.specifiers || []) {
              const localName = specifier.local?.name || specifier.local?.value;
              const exportedName = specifier.exported?.name || specifier.exported?.value;
              const sourceKey = localName && targetPath + '\0' + localName;
              const exportKey = exportedName && consumer.abs + '\0' + exportedName;
              if (specifier.type === 'ExportNamespaceSpecifier') {
                if (exportKey && matches.has(exportKey) && targetIsUsed(targetPath + '\0*') && !usedMatches.has(exportKey)) {
                  usedMatches.add(exportKey); changed = true;
                }
                if (exportKey && usedMatches.has(exportKey)) {
                  for (const match of matches) if (match.startsWith(targetPath + '\0') && !usedMatches.has(match)) {
                    usedMatches.add(match); changed = true;
                  }
                }
                continue;
              }
              if (sourceKey && exportKey && usedMatches.has(sourceKey) && matches.has(exportKey) && !usedMatches.has(exportKey)) {
                usedMatches.add(exportKey); changed = true;
              }
              if (sourceKey && exportKey && usedMatches.has(exportKey) && matches.has(sourceKey) && !usedMatches.has(sourceKey)) {
                usedMatches.add(sourceKey); changed = true;
              }
            }
            continue;
          }
          for (const specifier of declaration.specifiers || []) {
            const exportedName = specifier.exported?.name || specifier.exported?.value;
            const binding = specifier.local && resolveBinding(consumer, specifier.local);
            const target = binding && importTarget(consumer, binding.node);
            const key = exportedName && consumer.abs + '\0' + exportedName;
            if (target && key && targetIsUsed(target) && matches.has(key) && !usedMatches.has(key)) {
              usedMatches.add(key); changed = true;
            }
            if (key && usedMatches.has(key) && markUsedTarget(target)) changed = true;
          }
          for (const item of declaration.declaration?.declarations || []) {
            if (item.id?.type !== 'Identifier' || !item.init) continue;
            const target = importTarget(consumer, item.init);
            const key = consumer.abs + '\0' + item.id.name;
            if (target && targetIsUsed(target) && matches.has(key) && !usedMatches.has(key)) {
              usedMatches.add(key); changed = true;
            }
            if (usedMatches.has(key) && markUsedTarget(target)) changed = true;
          }
        }
      }
    }
    const exportReferences = new Set<Node>();
    for (const file of exportFiles.values()) {
      for (const declaration of file.ast.program.body as Node[]) {
        if (declaration.type === 'ExportDefaultDeclaration' && usedMatches.has(file.abs + '\0default')) {
          for (const reference of functionReferenceNodesInExpression(file, declaration.declaration, fn, graph, root, aliases)) {
            exportReferences.add(reference);
          }
        }
        if (declaration.type !== 'ExportNamedDeclaration' || declaration.source?.value) continue;
        for (const item of declaration.declaration?.declarations || []) {
          if (item.id?.type !== 'Identifier' || !item.init || !usedMatches.has(file.abs + '\0' + item.id.name)) continue;
          for (const reference of functionReferenceNodesInExpression(file, item.init, fn, graph, root, aliases)) {
            exportReferences.add(reference);
          }
        }
        for (const specifier of declaration.specifiers || []) {
          const exportedName = specifier.exported?.name || specifier.exported?.value;
          if (!exportedName || !usedMatches.has(file.abs + '\0' + exportedName)) continue;
          for (const reference of functionReferenceNodesInExpression(file, specifier.local, fn, graph, root, aliases)) {
            exportReferences.add(reference);
          }
          if (specifier.local && expressionCarriesFunction(file, specifier.local, fn, graph, root, aliases)) {
            exportReferences.add(specifier.local);
          }
        }
      }
      for (const node of nodesOf(file)) {
        if (node.type !== 'AssignmentExpression' || node.operator !== '=') continue;
        const left = unwrap(node.left) || node.left;
        const isModuleExports = (target: Node | undefined): boolean => {
          const value = target && (unwrap(target) || target);
          return !!value && (value.type === 'MemberExpression' || value.type === 'OptionalMemberExpression') &&
            value.object?.type === 'Identifier' && value.object.name === 'module' && memberName(value) === 'exports';
        };
        if (isModuleExports(left)) {
          const right = unwrap(node.right) || node.right;
          if (right.type === 'ObjectExpression') {
            for (const property of right.properties || []) {
              if (property.type !== 'ObjectProperty') continue;
              const keyNode = unwrap(property.key) || property.key;
              const key = property.computed
                ? keyNode.type === 'StringLiteral' ? String(keyNode.value) : undefined
                : String(keyNode.name ?? keyNode.value ?? '');
              if (!key || !usedMatches.has(file.abs + '\0' + key)) continue;
              for (const reference of functionReferenceNodesInExpression(file, property.value, fn, graph, root, aliases)) {
                exportReferences.add(reference);
              }
            }
          } else if (usedMatches.has(file.abs + '\0default')) {
            for (const reference of functionReferenceNodesInExpression(file, node.right, fn, graph, root, aliases)) {
              exportReferences.add(reference);
            }
          }
          continue;
        }
        if ((left.type !== 'MemberExpression' && left.type !== 'OptionalMemberExpression') ||
          !(left.object?.type === 'Identifier' && left.object.name === 'exports') && !isModuleExports(left.object)) continue;
        const key = memberName(left);
        if (!usedMatches.has(file.abs + '\0' + key)) continue;
        for (const reference of functionReferenceNodesInExpression(file, node.right, fn, graph, root, aliases)) {
          exportReferences.add(reference);
        }
      }
    }
    aliasTargets = {
      generation: callIndexGenerations.get(state) || 0,
      calls: [...aliasCalls],
      names: [...aliasNames],
      exportReferences: [...exportReferences],
    };
    aliasCache.set(aliasCacheKey, aliasTargets);
  }
  for (const candidate of aliasTargets.calls) candidates.add(candidate);
  const targetKeys = [
    ...(functionName ? [`name:${functionName}`, `export:${fn.file.abs}\0${functionName}`] : []),
    ...(parentOf(fn.file, fn.node)?.type === 'ExportDefaultDeclaration' ? [`export:${fn.file.abs}\0default`] : []),
    ...aliasTargets.names.map((name) => `name:${name}`),
    `node:${fn.file.abs}:${fn.node.start}`,
    `module:${fn.file.abs}`,
  ];
  for (const key of targetKeys) {
    for (const candidate of state.targetNameCallIndex.get(key) || []) candidates.add(candidate);
  }
  for (const candidate of parameterFunctionWorklists.get(state)?.targetCalls.get(cacheKey)?.values() || []) {
    candidates.add(candidate);
  }
  for (const candidate of candidates) {
    const { file: info, call: node } = candidate;
    if (already.has(info.abs + ':' + node.start)) continue;
    const callee = unwrap(node.callee) || node.callee;
    const invocation = ((callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') &&
      (memberName(callee) === 'call' || memberName(callee) === 'apply')) || !!boundFunction(info, callee)
      ? normalizeInvocation(info, node, fn.node, graph, root, aliases) : undefined;
    if (invocation && !invocation.resolvable) continue;
    const targetExpression = invocation?.callee || node.callee;
    const targets = functionFromExpression(info, targetExpression, graph, root, aliases);
    const matches = targets.some((target) => target.file === fn.file && target.node === fn.node) ||
      (!invocation && !!functionName && info === fn.file && (callee.type === 'Identifier'
        ? callee.name === functionName
        : (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') &&
          memberName(callee) === functionName));
    if (matches) {
      if (invocation) {
        const normalized = { ...node, type: 'CallExpression', callee: invocation.callee, arguments: invocation.arguments };
        result.push({ file: info, call: normalized, ownerCall: node, callbackValues: invocation.callbackValues });
      } else result.push({ file: info, call: node, ownerCall: candidate.ownerCall, callbackValues: candidate.callbackValues });
      already.add(info.abs + ':' + node.start);
    }
  }
  const callbackCandidates = new Map<string, CallbackArgumentSite>();
  for (const key of targetKeys) {
    for (const site of state.callbackArgumentIndex.get(key) || []) {
      callbackCandidates.set(site.file.abs + ':' + site.call.start + ':' + site.index, site);
    }
  }
  const callbackInvocations = new Map<string, Map<number, Node[]>>();
  const invocationsFor = (wrapper: { file: Info; node: Node }): Map<number, Node[]> => {
    const key = functionKey(wrapper);
    const cached = callbackInvocations.get(key);
    if (cached) return cached;
    const output = new Map<number, Node[]>();
    const pending = [wrapper.node.body];
    while (pending.length) {
      const inner = pending.pop();
      if (!inner) continue;
      if (inner !== wrapper.node.body && isFunction(inner)) continue;
      if (inner.type === 'CallExpression' || inner.type === 'OptionalCallExpression') {
        const innerCallee = unwrap(inner.callee) || inner.callee;
        const innerBinding = innerCallee.type === 'Identifier' ? resolveBinding(wrapper.file, innerCallee) : undefined;
        const callbackParameter = innerBinding?.parameter;
        if (innerBinding?.kind === 'parameter' && callbackParameter && callbackParameter.fn === wrapper.node) {
          const calls = output.get(callbackParameter.index) || [];
          calls.push(inner);
          output.set(callbackParameter.index, calls);
        }
      }
      pushChildren(inner, wrapper.file.visitorKeys, pending);
    }
    callbackInvocations.set(key, output);
    return output;
  };
  for (const site of callbackCandidates.values()) {
    if (site.call.type === 'NewExpression') continue;
    const callback = site.call.arguments?.[site.index];
    if (!callback || callback.type === 'SpreadElement') continue;
    const parameter = parameterAliasForExpression(site.file, callback);
    if (parameter && !parameterFunctionWorklists.get(state)?.targets.get(parameter)?.has(functionKey(fn))) continue;
    if (!matchesTarget(site.file, callback)) continue;
    const originalCallee = unwrap(site.call.callee) || site.call.callee;
    if ((originalCallee.type === 'MemberExpression' || originalCallee.type === 'OptionalMemberExpression') &&
      callbackNames.has(memberName(originalCallee))) {
      const elements = arrayElements(site.file, originalCallee.object, graph, root, aliases, makeContext(), 0);
      for (const item of elements) {
        const normalized = { ...site.call, type: 'CallExpression', callee: callback, arguments: [], start: site.call.start };
        result.push({ file: site.file, call: normalized, ownerCall: site.call, callbackValues: [item] });
      }
    }
    const wrappers = functionFromExpression(site.file, site.call.callee, graph, root, aliases);
    for (const wrapper of wrappers) {
      const innerCalls = invocationsFor(wrapper).get(site.index) || [];
      if (!innerCalls.length) continue;
      const callbackContext = valuesForCall(wrapper, site.file, site.call, graph, root, aliases, makeContext());
      for (const inner of innerCalls) {
        const callbackValues = (inner.arguments || []).map((arg: Node) =>
          evalExpr(wrapper.file, arg.type === 'SpreadElement' ? arg.argument : arg, graph, root, aliases, callbackContext, 0).values);
        const normalized = { ...inner, type: 'CallExpression', callee: callback, arguments: callbackValues.map(() => ({
          type: 'NumericLiteral', value: 0, start: site.call.start, end: site.call.start,
        })), start: site.call.start };
        const key = site.file.abs + ':' + site.call.start + ':' + site.index + ':' + inner.start;
        if (!already.has(key)) {
          result.push({ file: site.file, call: normalized, ownerCall: site.call, callbackValues });
          already.add(key);
        }
      }
    }
  }
  const entry = !state.reference && currentGeneration === (callIndexGenerations.get(state) || 0)
    ? makeFlowCache(fn.file, result, 0, mark) : undefined;
  if (entry) {
    state.callSites.set(cacheKey, entry);
    const generation = callIndexGenerations.get(state) || 0;
    callSiteRevisionsFor(state).set(cacheKey, generation);
    let cache = staticCallSites.get(state);
    if (!cache) { cache = new Map(); staticCallSites.set(state, cache); }
    cache.set(cacheKey, { generation, value: result });
  }
  return result;
  } finally {
    state.activeCallSiteSearch.delete(cacheKey);
  }
}


function isFunctionTypeReference(file: Info, node: Node): boolean {
  let current = node;
  let parent = parentOf(file, current);
  const types = new Set([
    'TSTypeAnnotation', 'TSTypeAliasDeclaration', 'TSInterfaceDeclaration', 'TSTypeLiteral',
    'TSPropertySignature', 'TSMethodSignature', 'TSFunctionType', 'TSUnionType', 'TSIntersectionType',
    'TSTypeReference', 'TSTypeQuery', 'TSImportType', 'TSIndexedAccessType', 'TSArrayType',
    'TSConditionalType', 'TSMappedType', 'TSParenthesizedType', 'TSLiteralType', 'TSExpressionWithTypeArguments',
    'TypeAnnotation', 'TypeAlias', 'InterfaceDeclaration', 'ObjectTypeAnnotation', 'ObjectTypeProperty',
    'GenericTypeAnnotation', 'UnionTypeAnnotation', 'IntersectionTypeAnnotation', 'NullableTypeAnnotation',
    'TypeofTypeAnnotation', 'QualifiedTypeIdentifier', 'TypeParameter', 'TSTypeParameter', 'TSTypeParameterDeclaration',
  ]);
  while (parent) {
    if (types.has(parent.type)) return true;
    if (['TSAsExpression', 'TSSatisfiesExpression', 'TSTypeAssertion', 'TypeCastExpression', 'TSInstantiationExpression', 'TypeScriptTypeAssertion'].includes(parent.type)) {
      if (parent.expression !== current) return true;
    }
    if ((parent.type === 'CallExpression' || parent.type === 'OptionalCallExpression' || parent.type === 'NewExpression') &&
      (parent.typeParameters === current || parent.typeArguments === current || parent.typeParameters?.params?.includes(current))) return true;
    current = parent;
    parent = parentOf(file, current);
  }
  return false;
}

function isNonValueIdentifier(file: Info, node: Node): boolean {
  if (file.declarations.has(node) || isFunctionTypeReference(file, node)) return true;
  const parent = parentOf(file, node);
  if ((isFunction(parent) && parent.key === node) ||
    (parent?.type === 'ExportSpecifier' && parent.exported === node) || parent?.type === 'ImportSpecifier' ||
    parent?.type === 'ImportDefaultSpecifier' || parent?.type === 'ImportNamespaceSpecifier') return true;
  if ((parent?.type === 'MemberExpression' || parent?.type === 'OptionalMemberExpression') &&
    parent.property === node && !parent.computed) return true;
  if (parent?.type === 'ObjectProperty' && parent.key === node && parent.value !== node && !parent.computed) return true;
  return false;
}

function isHarmlessFunctionReference(file: Info, node: Node): boolean {
  if (isFunctionTypeReference(file, node)) return true;
  const parent = parentOf(file, node);
  if (parent?.type === 'UnaryExpression' && parent.argument === node && (parent.operator === 'typeof' || parent.operator === '!')) return true;
  if (parent?.type === 'BinaryExpression' && (parent.left === node || parent.right === node) &&
    ['===', '!==', '==', '!='].includes(parent.operator)) return true;
  if ((parent?.type === 'MemberExpression' || parent?.type === 'OptionalMemberExpression') && parent.object === node &&
    ['name', 'length'].includes(memberName(parent))) return true;
  if (parent?.type === 'IfStatement' && parent.test === node) return true;
  if (parent?.type === 'ImportSpecifier' || parent?.type === 'ImportDefaultSpecifier' || parent?.type === 'ImportNamespaceSpecifier') return true;
  return false;
}

function functionReferenceIndex(file: Info): FunctionReferenceIndex {
  if (!file.state.reference) {
    const cached = functionReferenceIndexes.get(file);
    if (cached) return cached;
  }
  const index: FunctionReferenceIndex = {
    identifiers: new Map(), members: new Map(),
  };
  const add = (map: Map<string, Node[]>, key: string, node: Node): void => {
    const items = map.get(key) || [];
    items.push(node);
    map.set(key, items);
  };
  for (const node of nodesOf(file)) {
    if (node.type === 'Identifier') add(index.identifiers, node.name, node);
    if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
      const name = memberName(node);
      if (name) add(index.members, name, node);
    }
  }
  if (!file.state.reference) functionReferenceIndexes.set(file, index);
  return index;
}

function functionReferenceCandidates(file: Info, fn: { file: Info; node: Node }, name: string | undefined,
  aliasNames: string[], referenceBindings: Set<Binding>): Node[] {
  const index = functionReferenceIndex(file);
  const candidates = new Set<Node>();
  for (const candidateName of new Set([...(name ? [name] : []), ...aliasNames])) {
    for (const node of index.identifiers.get(candidateName) || []) candidates.add(node);
    for (const node of index.members.get(candidateName) || []) candidates.add(node);
  }
  for (const binding of referenceBindings) {
    for (const node of index.identifiers.get(binding.name) || []) {
      if (resolveBinding(file, node) === binding) candidates.add(node);
    }
  }
  if (file === fn.file && fn.node.type !== 'ObjectMethod' && fn.node.type !== 'ClassMethod' &&
    fn.node.type !== 'ClassPrivateMethod' && !declaredFunctionName(file, fn.node)) candidates.add(fn.node);
  return [...candidates];
}

function expressionResolvesToFunction(file: Info, expression: Node | undefined, fn: { file: Info; node: Node },
  graph: Map<string, Info>, root: string, aliases: AliasConfig): boolean {
  if (!expression) return false;
  return functionFromExpression(file, expression, graph, root, aliases)
    .some((target) => target.file === fn.file && target.node === fn.node);
}

function expressionCarriesFunction(file: Info, expression: Node | undefined, fn: { file: Info; node: Node },
  graph: Map<string, Info>, root: string, aliases: AliasConfig, seen = new Set<string>()): boolean {
  if (!expression) return false;
  if (expressionResolvesToFunction(file, expression, fn, graph, root, aliases)) return true;
  const values = evalExpr(file, expression, graph, root, aliases, makeContext()).values;
  const fnKey = functionKey(fn);
  const exportedNames = fileExportFunctionIndex(fn.file, graph, root, aliases).names;
  const moduleHasFunction = (module: Info): boolean => {
    if (module === fn.file) return true;
    if (seen.has(module.abs)) return false;
    seen.add(module.abs);
    for (const name of exportedNames) {
      const info = exportFunctionInfo(module, name, graph, root, aliases);
      if (info?.functions.has(fnKey)) return true;
      if (info?.namespace && moduleHasFunction(info.namespace)) return true;
    }
    return false;
  };
  if (values.some((value) => value.kind === 'module' && moduleHasFunction(value.file))) return true;
  const names = new Set([declaredFunctionName(fn.file, fn.node), ...exportedNames].filter((name): name is string => !!name));
  for (const value of values) {
    if (value.kind !== 'object') continue;
    for (const name of names) {
      if (propertyCandidates(file, value, name, graph, root, aliases, makeContext(), 0)
        .some((item) => item.kind === 'function' && item.file === fn.file && item.node === fn.node)) return true;
    }
  }
  return false;
}

function markFunctionReference(file: Info, expression: Node | undefined, fn: { file: Info; node: Node },
  graph: Map<string, Info>, root: string, aliases: AliasConfig, processed: Set<Node>): void {
  if (!expression) return;
  const node = unwrap(expression) || expression;
  if (expressionResolvesToFunction(file, node, fn, graph, root, aliases)) processed.add(node);
}

export function callSitesComplete(fn: { file: Info; node: Node }, graph: Map<string, Info>, root: string,
  aliases: AliasConfig): boolean {
  const state = fn.file.state;
  const cacheKey = functionKey(fn);
  const generationBefore = callIndexGenerations.get(state) || 0;
  const cached = state.reference ? undefined : readFlowCache(fn.file, callSiteCompleteness.get(state)?.get(cacheKey), 0);
  if (cached !== undefined && callSiteCompletenessRevisions.get(state)?.get(cacheKey) === generationBefore) return cached;

  const mark = markCacheState(fn.file);
  let complete = false;
  let stableGeneration = callIndexGenerations.get(state) || 0;
  while (true) {
    const calls = callSitesFor(fn, graph, root, aliases);
    const generationAfterSites = callIndexGenerations.get(state) || 0;
    const consumers = functionConsumersFor(fn, graph, root, aliases);
    const files = new Map<string, Info>([[fn.file.abs, fn.file]]);
    for (const file of consumers) files.set(file.abs, file);
    const processed = new Set<Node>();
    const namespaceCarrierIsCall = (file: Info, reference: Node): boolean => {
      let current = reference;
      let parent = parentOf(file, current);
      while ((parent?.type === 'MemberExpression' || parent?.type === 'OptionalMemberExpression') && parent.object === current) {
        current = parent;
        parent = parentOf(file, current);
      }
      return processed.has(current) || (!!parent && (parent.type === 'CallExpression' || parent.type === 'OptionalCallExpression') &&
        parent.callee === current && expressionResolvesToFunction(file, current, fn, graph, root, aliases));
    };
    for (const reference of functionAliasCallCache.get(state)?.get(cacheKey)?.exportReferences || []) processed.add(reference);
    const referenceBindingsByFile = new Map<Info, Set<Binding>>();
    const addReferenceBinding = (file: Info, expression: Node | undefined): void => {
      const node = expression && (unwrap(expression) || expression);
      const binding = node?.type === 'Identifier' ? resolveBinding(file, node) : undefined;
      if (!binding) return;
      const bindings = referenceBindingsByFile.get(file) || new Set<Binding>();
      bindings.add(binding);
      referenceBindingsByFile.set(file, bindings);
    };
    for (const site of calls) {
      markFunctionReference(site.file, site.call.callee, fn, graph, root, aliases, processed);
      addReferenceBinding(site.file, site.call.callee);
      if (site.ownerCall && site.ownerCall !== site.call) {
        markFunctionReference(site.file, site.ownerCall.callee, fn, graph, root, aliases, processed);
        for (const reference of functionReferenceNodesInExpression(site.file, site.ownerCall.callee, fn, graph, root, aliases)) {
          processed.add(reference);
        }
      }
      if (!site.ownerCall || site.ownerCall === site.call) continue;
      for (const receiver of functionFromExpression(site.file, site.ownerCall.callee, graph, root, aliases)) {
        (receiver.node.params || []).forEach((param: Node, index: number) => {
          const passed = site.ownerCall.arguments?.[index];
          if (!passed || passed.type === 'SpreadElement' ||
            !expressionResolvesToFunction(site.file, passed, fn, graph, root, aliases)) return;
          const target = unwrap(param.type === 'TSParameterProperty' ? param.parameter : param) || param;
          const identifiers: Node[] = [];
          collectPatternIdentifiers(target, identifiers);
          for (const identifier of identifiers) {
            const binding = resolveBinding(receiver.file, identifier);
            if (binding?.kind !== 'parameter' || binding.parameter?.fn !== receiver.node) continue;
            const bindings = referenceBindingsByFile.get(receiver.file) || new Set<Binding>();
            bindings.add(binding);
            referenceBindingsByFile.set(receiver.file, bindings);
          }
        });
      }
      const innerCallee = unwrap(site.call.callee) || site.call.callee;
      const receiver = enclosingFunction(site.file, innerCallee);
      const parameterIndex = receiver && parameterIndexForExpression(site.file, innerCallee, receiver);
      if (parameterIndex === undefined) continue;
      addReferenceBinding(site.file, innerCallee);
      const argument = site.ownerCall.arguments?.[parameterIndex];
      if (argument?.type !== 'SpreadElement') markFunctionReference(site.file, argument, fn, graph, root, aliases, processed);
    }

    const aliasRecords = new Map<Binding, ConstFunctionAlias>();
    for (const file of files.values()) {
      for (const alias of constFunctionAliases([file], fn, graph, root, aliases)) aliasRecords.set(alias.binding, alias);
    }
    const aliasResults = new Map<Binding, boolean>();
    const aliasesChecking = new Set<Binding>();
    const aliasIsComplete = (alias: ConstFunctionAlias): boolean => {
      const cached = aliasResults.get(alias.binding);
      if (cached !== undefined) return cached;
      if (aliasesChecking.has(alias.binding)) return false;
      aliasesChecking.add(alias.binding);
      let result = true;
      const index = functionReferenceIndex(alias.file);
      for (const reference of index.identifiers.get(alias.binding.name) || []) {
        if (resolveBinding(alias.file, reference) !== alias.binding || isNonValueIdentifier(alias.file, reference)) continue;
        if (!expressionResolvesToFunction(alias.file, reference, fn, graph, root, aliases)) continue;
        if (processed.has(reference) || isHarmlessFunctionReference(alias.file, reference)) continue;
        let current = reference;
        let parent = parentOf(alias.file, current);
        let downstream: ConstFunctionAlias | undefined;
        while (parent) {
          if (parent.type === 'VariableDeclarator' && parent.init === current && parent.id?.type === 'Identifier') {
            downstream = aliasRecords.get(resolveBinding(alias.file, parent.id)!);
            break;
          }
          if (isFunction(parent)) break;
          current = parent;
          parent = parentOf(alias.file, current);
        }
        if (downstream && aliasIsComplete(downstream)) {
          processed.add(reference);
          continue;
        }
        result = false;
        break;
      }
      if (result) {
        for (const declaration of alias.file.ast.program.body as Node[]) {
          if (declaration.type !== 'ExportNamedDeclaration' || declaration.declaration?.type !== 'VariableDeclaration') continue;
          for (const item of declaration.declaration.declarations || []) {
            if (item.id?.type !== 'Identifier' || resolveBinding(alias.file, item.id) !== alias.binding || !item.init) continue;
            if (!functionFromExpression(alias.file, item.init, graph, root, aliases)
              .some((target) => target.file === fn.file && target.node === fn.node)) continue;
            if (functionReferenceNodesInExpression(alias.file, item.init, fn, graph, root, aliases)
              .some((reference) => !processed.has(reference) && !isHarmlessFunctionReference(alias.file, reference))) {
              result = false;
              break;
            }
          }
          if (!result) break;
        }
      }
      if (result) {
        for (const reference of functionReferenceNodesInExpression(alias.file, alias.init, fn, graph, root, aliases)) {
          processed.add(reference);
        }
        const pending = [alias.init];
        while (pending.length) {
          const current = pending.pop();
          if (!current) continue;
          const node = unwrap(current) || current;
          if (node.type === 'Identifier' && expressionCarriesFunction(alias.file, node, fn, graph, root, aliases)) {
            let outer: Node = node;
            let parent = parentOf(alias.file, outer);
            while ((parent?.type === 'MemberExpression' || parent?.type === 'OptionalMemberExpression') && parent.object === outer) {
              outer = parent;
              parent = parentOf(alias.file, outer);
            }
            if (expressionResolvesToFunction(alias.file, outer, fn, graph, root, aliases)) processed.add(node);
          }
          if (isFunction(node) && node !== (unwrap(alias.init) || alias.init)) continue;
          pushChildren(current, alias.file.visitorKeys, pending);
        }
      }
      aliasesChecking.delete(alias.binding);
      aliasResults.set(alias.binding, result);
      return result;
    };
    for (const alias of aliasRecords.values()) aliasIsComplete(alias);

    const functionName = declaredFunctionName(fn.file, fn.node);
    const aliasNames = functionAliasCallCache.get(state)?.get(cacheKey)?.names || [];
    for (const alias of constContainerFunctionAliases(files.values(), fn, graph, root, aliases)) {
      let completeContainer = true;
      let sawCall = false;
      const index = functionReferenceIndex(alias.file);
      for (const reference of index.identifiers.get(alias.binding.name) || []) {
        if (resolveBinding(alias.file, reference) !== alias.binding || isNonValueIdentifier(alias.file, reference)) continue;
        if (isHarmlessFunctionReference(alias.file, reference)) continue;
        if (!containerReferenceIsCall(alias, reference, fn, graph, root, aliases)) {
          completeContainer = false;
          break;
        }
        sawCall = true;
      }
      if (completeContainer && sawCall) {
        for (const entry of alias.entries) for (const reference of entry.references) processed.add(reference);
      }
    }
    for (const file of files.values()) {
      for (const reference of functionReferenceCandidates(file, fn, functionName, aliasNames, new Set())) {
        if (processed.has(reference) || !expressionResolvesToFunction(file, reference, fn, graph, root, aliases)) continue;
        returnedFunctionReferenceIsComplete(file, reference, fn, graph, root, aliases, processed);
      }
    }
    complete = true;
    for (const file of files.values()) {
      for (const node of functionReferenceCandidates(file, fn, functionName, aliasNames, referenceBindingsByFile.get(file) || new Set())) {
        if (node.type === 'Identifier' && isNonValueIdentifier(file, node)) continue;
        if (node === fn.node && !declaredFunctionName(file, node)) {
          if (!processed.has(node) && !isHarmlessFunctionReference(file, node)) { complete = false; break; }
          continue;
        }
        if (!expressionResolvesToFunction(file, node, fn, graph, root, aliases) &&
          !expressionCarriesFunction(file, node, fn, graph, root, aliases)) continue;
        if (namespaceCarrierIsCall(file, node)) continue;
        if (processed.has(node) || isHarmlessFunctionReference(file, node)) continue;
        complete = false;
        break;
      }
      if (!complete) break;
    }

    stableGeneration = callIndexGenerations.get(state) || 0;
    if (stableGeneration === generationAfterSites) break;
  }

  if (mark.cycleVersion !== state.cycleVersion || mark.depthTruncationVersion !== state.depthTruncationVersion ||
    mark.valueTruncationVersion !== state.valueTruncationVersion) complete = false;

  if (!state.reference) {
    const entry = makeFlowCache(fn.file, complete, 0, mark);
    if (entry && stableGeneration === (callIndexGenerations.get(state) || 0)) {
      let cache = callSiteCompleteness.get(state);
      if (!cache) { cache = new Map(); callSiteCompleteness.set(state, cache); }
      cache.set(cacheKey, entry);
      let revisions = callSiteCompletenessRevisions.get(state);
      if (!revisions) { revisions = new Map(); callSiteCompletenessRevisions.set(state, revisions); }
      revisions.set(cacheKey, stableGeneration);
    }
  }
  return complete;
}

export function valuesForCall(fn: { file: Info; node: Node }, callFile: Info, call: Node, graph: Map<string, Info>, root: string, aliases: AliasConfig, parentContext: Context, callbackValues?: Value[][]): Context {
  const cacheable = !fn.file.state.reference && !contextHasValues(parentContext) && !callbackValues;
  const cacheKey = functionKey(fn) + '\0' + callFile.abs + ':' + call.start;
  const depth = parentContext.depth + 1;
  const cached = cacheable ? readFlowCache(fn.file, fn.file.state.wrapperValues.get(cacheKey), depth) : undefined;
  if (cached !== undefined) return cached;
  const mark = markCacheState(fn.file);
  const context = childContext(parentContext);
  const params = fn.node.params || [];
  params.forEach((param: Node, index: number) => {
    const target = unwrap(param.type === 'TSParameterProperty' ? param.parameter : param) || param;
    const args = call.arguments || [];
    const argument = args[index];
    const candidates = callbackValues?.[index] || (argument?.type === 'SpreadElement' ? [] :
      argument ? evalExpr(callFile, argument, graph, root, aliases, parentContext, parentContext.depth + 1).values : []);
    const ids: Node[] = [];
    collectPatternIdentifiers(target, ids);
    for (const id of ids) {
        const binding = resolveBinding(fn.file, id);
      if (binding) context.args.set(binding, candidates);
    }
  });
  const entry = cacheable ? makeFlowCache(fn.file, context, depth, mark) : undefined;
  if (entry) fn.file.state.wrapperValues.set(cacheKey, entry);
  return context;
}

export function inheritedCallContexts(
  fn: { file: Info; node: Node },
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  context: Context,
  depth: number,
  seen: Set<string>,
): Array<{ file: Info; call: Node; context: Context; complete: boolean }> {
  if (depth > 5) { markTruncated(fn.file); return []; }
  const identity = fn.file.abs + ':' + fn.node.start;
  if (seen.has(identity)) { markCycleTruncated(fn.file); return []; }
  const nextSeen = new Set(seen); nextSeen.add(identity);
  const functionComplete = callSitesComplete(fn, graph, root, aliases);
  const sites = callSitesFor(fn, graph, root, aliases);
  const output: Array<{ file: Info; call: Node; context: Context; complete: boolean }> = [];
  for (const site of sites) {
    const callerNode = enclosingFunction(site.file, site.ownerCall || site.call);
    const caller = callerNode ? { file: site.file, node: callerNode } : undefined;
    const mapped = valuesForCall(fn, site.file, site.call, graph, root, aliases, context, site.callbackValues);
    if (caller && callHasUnknownParameter(site.file, site.call, graph, root, aliases, context)) {
      const callers = inheritedCallContexts(caller, graph, root, aliases, mapped, depth + 1, nextSeen);
      if (callers.length) output.push(...callers.map((callerSite) => ({ ...callerSite, complete: functionComplete && callerSite.complete })));
      else output.push({ ...site, context: mapped, complete: functionComplete });
    } else output.push({ ...site, context: mapped, complete: functionComplete });
  }
  return output;
}

export function callHasUnknownParameter(file: Info, call: Node, graph: Map<string, Info>, root: string, aliases: AliasConfig, context: Context): boolean {
  return (call.arguments || []).some((argument: Node) => {
    const value = evalExpr(file, argument, graph, root, aliases, context, 0);
    return !value.values.length && enclosingFunction(file, call) !== undefined;
  });
}

export function findCallsToFunction(functionNode: Node, file: Info, graph: Map<string, Info>, root: string, aliases: AliasConfig): CallSite[] {
  return callSitesFor({ file, node: functionNode }, graph, root, aliases);
}

function addCallIndex(index: Map<string, CallSite[]>, key: string, site: CallSite): void {
  const calls = index.get(key) || [];
  calls.push(site);
  index.set(key, calls);
}

function addCallbackArgumentIndex(index: Map<string, CallbackArgumentSite[]>, key: string, site: CallbackArgumentSite): void {
  const calls = index.get(key) || [];
  calls.push(site);
  index.set(key, calls);
}

function callbackExpressionKeys(file: Info, expression: Node, root: string, aliases: AliasConfig,
  seen = new Set<string>()): string[] {
  const node = unwrap(expression) || expression;
  if (isFunction(node)) return [`node:${file.abs}:${node.start}`];
  if (node.type === 'SequenceExpression') {
    const expressions = node.expressions || [];
    return expressions.length ? callbackExpressionKeys(file, expressions[expressions.length - 1], root, aliases, seen) : [];
  }
  if (node.type === 'Identifier') {
    const binding = resolveBinding(file, node);
    if (!binding || !['import', 'function', 'variable', 'parameter'].includes(binding.kind)) return [];
    const keys = [`name:${node.name}`];
    const identity = file.abs + ':' + (binding.node.start ?? binding.name);
    if (seen.has(identity)) return keys;
    seen.add(identity);
    try {
      if (binding.kind === 'import') {
        const imported = getImportBinding(binding);
        const target = imported && resolveSpecifier(root, file.abs, imported.source, aliases, file.state);
        if (target) {
          keys.push(`module:${target}`);
          keys.push(`export:${target}\0${imported.name}`);
        }
      } else if (binding.kind === 'variable' && binding.init) {
        const init = unwrap(binding.init) || binding.init;
        if (isFunction(init) || init.type === 'Identifier' || init.type === 'MemberExpression' ||
          init.type === 'OptionalMemberExpression' || init.type === 'CallExpression' || init.type === 'OptionalCallExpression') {
          keys.push(...callbackExpressionKeys(file, init, root, aliases, seen));
        }
      } else if (binding.kind === 'parameter') {
        // A function-valued parameter can be forwarded through another wrapper.
      } else if (binding.kind === 'function' && binding.init) {
        keys.push(...callbackExpressionKeys(file, binding.init, root, aliases, seen));
      }
    } finally { seen.delete(identity); }
    return keys;
  }
  if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
    const keys = [`name:${memberName(node)}`];
    const object = unwrap(node.object) || node.object;
    if (object.type === 'Identifier') {
      const binding = resolveBinding(file, object);
      if (binding?.kind === 'import') {
        const imported = getImportBinding(binding);
        const target = imported && imported.name === '*' && resolveSpecifier(root, file.abs, imported.source, aliases, file.state);
        if (target) {
          keys.push(`module:${target}`);
          keys.push(`export:${target}\0${memberName(node)}`);
        }
      } else if (binding?.kind === 'variable' && binding.init) {
        const init = unwrap(binding.init) || binding.init;
        if (init.type === 'Identifier') keys.push(...callbackExpressionKeys(file, init, root, aliases, seen));
      }
    }
    return keys;
  }
  if ((node.type === 'CallExpression' || node.type === 'OptionalCallExpression') &&
    ((unwrap(node.callee)?.type === 'MemberExpression' || unwrap(node.callee)?.type === 'OptionalMemberExpression') &&
      memberName(unwrap(node.callee)) === 'bind')) {
    return callbackExpressionKeys(file, unwrap(node.callee).object, root, aliases, seen);
  }
  return [];
}

function parameterAliasForExpression(file: Info, expression: Node | undefined, seen = new Set<Binding>()): Binding | undefined {
  if (!expression) return undefined;
  const node = unwrap(expression) || expression;
  if (node.type === 'SequenceExpression') {
    const expressions = node.expressions || [];
    return expressions.length ? parameterAliasForExpression(file, expressions[expressions.length - 1], seen) : undefined;
  }
  if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
    const callee = unwrap(node.callee) || node.callee;
    if ((callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') && memberName(callee) === 'bind') {
      return parameterAliasForExpression(file, callee.object, seen);
    }
  }
  if (node.type !== 'Identifier') return undefined;
  const binding = resolveBinding(file, node);
  if (!binding || seen.has(binding)) return undefined;
  if (binding.kind === 'parameter') return binding;
  if (binding.kind !== 'variable' || binding.path.length || !binding.init) return undefined;
  const next = new Set(seen);
  next.add(binding);
  return parameterAliasForExpression(file, binding.init, next);
}

export function indexCallSites(files: Iterable<Info>, root: string, aliases: AliasConfig, state: ScanState): void {
  for (const file of files) {
    const initialCount = state.callsByFile.get(file.abs)?.length || 0;
    for (const node of nodesOf(file)) {
      if (node.type !== 'CallExpression' && node.type !== 'OptionalCallExpression' && node.type !== 'NewExpression') continue;
      const site = { file, call: node };
      const calls = state.callsByFile.get(file.abs) || [];
      calls.push(site);
      state.callsByFile.set(file.abs, calls);
      const callee = unwrap(node.callee);
      const name = callee?.type === 'Identifier' ? callee.name
        : callee?.type === 'MemberExpression' || callee?.type === 'OptionalMemberExpression' ? memberName(callee) : '';
      if (name) addCallIndex(state.callIndex, name, site);
      if (callee && isFunction(callee)) addCallIndex(state.targetNameCallIndex, `node:${file.abs}:${callee.start}`, site);
      const isCallApply = (callee?.type === 'MemberExpression' || callee?.type === 'OptionalMemberExpression') &&
        (memberName(callee) === 'call' || memberName(callee) === 'apply');
      const isBoundAlias = callee?.type === 'Identifier' && !!boundFunction(file, callee);
      const calleeCanResolve = callee?.type === 'Identifier' || isCallApply ||
        ((callee?.type === 'MemberExpression' || callee?.type === 'OptionalMemberExpression') &&
          (arrayCallbackNames.has(memberName(callee)) || ['Identifier', 'ThisExpression', 'MemberExpression', 'OptionalMemberExpression', 'NewExpression'].includes(
            (unwrap(callee.object) || callee.object).type)));
      const isArrayCallback = (callee?.type === 'MemberExpression' || callee?.type === 'OptionalMemberExpression') &&
        arrayCallbackNames.has(memberName(callee));
      const arrayCallbackCandidate = isArrayCallback && arrayMayContainFunction(file, callee.object);
      let parameterCallCandidate = isCallApply ||
        (callee?.type === 'Identifier' && parameterCalleeExpression(file, callee));
      const bound = isBoundAlias ? boundFunction(file, callee) : undefined;
      if (bound?.args.some((argument) => hasKnownFunctionValue(file, argument) || collectParameterBindings(file, argument).size > 0)) {
        parameterCallCandidate = true;
      }
      const binding = callee?.type === 'Identifier' ? resolveBinding(file, callee) : undefined;
      const patternTargetName = binding?.path?.length ? binding.path.reduce((name: string | undefined, item: any) => {
        const key = unwrap(item.key) || item.key;
        return item.kind === 'object' && (key?.name || key?.value) ? key.name || key.value : name;
      }, undefined) : undefined;
      const targetExpression = isCallApply ? callee.object : isBoundAlias ? node.callee : undefined;
      if (targetExpression) {
        for (const key of new Set(callbackExpressionKeys(file, targetExpression, root, aliases))) {
          addCallIndex(state.targetNameCallIndex, key, site);
        }
      }
      const memberContainer = callee?.type === 'MemberExpression' || callee?.type === 'OptionalMemberExpression'
        ? unwrap(callee.object) || callee.object : undefined;
      const memberBinding = memberContainer?.type === 'Identifier' ? resolveBinding(file, memberContainer) : undefined;
      const containerCall = !!memberContainer && (constantLiteralBinding(file, memberBinding, 'ObjectExpression') ||
        constantLiteralBinding(file, memberBinding, 'ArrayExpression'));
      const returnedOrBoundCall = callee?.type === 'CallExpression' || callee?.type === 'OptionalCallExpression';
      if (containerCall || returnedOrBoundCall) {
        for (const target of functionFromExpression(file, node.callee, state.moduleGraph || new Map(), root, aliases)) {
          addCallIndex(state.targetNameCallIndex, `node:${target.file.abs}:${target.node.start}`, site);
        }
      }
      if (patternTargetName) addCallIndex(state.targetNameCallIndex, `name:${patternTargetName}`, site);
      if (callee?.type === 'Identifier') {
        const binding = resolveBinding(file, callee);
        const imported = binding && getImportBinding(binding);
        const target = imported && resolveSpecifier(root, file.abs, imported.source, aliases, state);
        if (target && imported?.name !== '*') addCallIndex(state.importedCallIndex, target + '\0' + imported.name, site);
      } else if ((callee?.type === 'MemberExpression' || callee?.type === 'OptionalMemberExpression') &&
        callee.object?.type === 'Identifier') {
        const binding = resolveBinding(file, callee.object);
        const imported = binding && getImportBinding(binding);
        const target = imported?.name === '*' && imported && resolveSpecifier(root, file.abs, imported.source, aliases, state);
        if (target) addCallIndex(state.importedCallIndex, target + '\0' + memberName(callee), site);
      }
      for (let index = 0; index < (node.arguments || []).length; index++) {
        const argument = node.arguments[index];
        if (argument?.type === 'SpreadElement') continue;
        const callbackSite = { file, call: node, index };
        const keys = new Set(callbackExpressionKeys(file, argument, root, aliases));
        if (calleeCanResolve && (!isArrayCallback || arrayCallbackCandidate) && hasKnownFunctionValue(file, argument)) {
          parameterCallCandidate = true;
        }
        for (const key of keys) {
          addCallbackArgumentIndex(state.callbackArgumentIndex, key, callbackSite);
        }
      }
      if (parameterCallCandidate) registerParameterCallCandidate(state, site);
    }
    if ((state.callsByFile.get(file.abs)?.length || 0) > initialCount) {
      callIndexGenerations.set(state, (callIndexGenerations.get(state) || 0) + 1);
      callSiteFileGenerations.set(state, (callSiteFileGenerations.get(state) || 0) + 1);
    }
  }
  const worklist = parameterFunctionWorklists.get(state);
  if (worklist?.pending.length && state.moduleGraph && state.rootDir) {
    drainParameterFunctionWorklist(state, state.moduleGraph, state.rootDir, state.moduleAliases || aliases);
  }
}

