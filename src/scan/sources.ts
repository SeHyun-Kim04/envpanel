import * as fs from 'node:fs';
import type { Binding, CandidateResult, Context, FlowCache, Info, Node, Value } from './types';
import { MAX_DEPTH } from './types';
import type { AliasConfig } from './modules';
import { isFunction, isObjectMethod, memberName, parentOf, pushChildren, resolveBinding, unwrap } from './parse';
import { resolveSpecifier } from './modules';
import { isNonEnvironmentLiteral, makeContext, makeFlowCache, markCacheState, markCycleTruncated, markTruncated, readFlowCache, valueString } from './values';
import { callbackParameterValues, enclosingClass, findClassProperty, resolveExport } from './index';
import { functionFromExpression, functionKey } from './calls';
import { bindingType, evalExpr, extractPath } from './values';

function isRequireCall(node: Node | undefined): boolean {
  if (!node || (node.type !== 'CallExpression' && node.type !== 'OptionalCallExpression')) return false;
  const callee = unwrap(node.callee) || node.callee;
  return callee?.type === 'Identifier' && callee.name === 'require';
}

function knownEnvironmentImportMember(file: Info, object: Node, name: string, root: string, aliases: AliasConfig): boolean {
  if (object.type !== 'Identifier') return false;
  const binding = resolveBinding(file, object);
  if (binding?.kind !== 'import' || !binding.importSource || binding.importSource === 'process' || binding.importSource === 'node:process') return false;
  const target = resolveSpecifier(root, file.abs, binding.importSource, aliases, file.state);
  const exportName = binding.importName === '*' ? name : binding.importName || 'default';
  if (!target) return false;
  if (file.state.environmentExports.has(target + '\0' + exportName)) return true;
  const graph = file.state.moduleGraph;
  const origin = graph?.get(target) || file.state.ensureFile?.(target);
  if (!origin || binding.importName === '*') return false;
  const exported = resolveExport(origin, exportName, graph || new Map([[origin.abs, origin]]), root, aliases);
  if (exported?.value?.kind !== 'module') return false;
  const nestedFile = exported.value.file;
  const nested = resolveExport(nestedFile, name, graph || new Map([[nestedFile.abs, nestedFile]]), root, aliases);
  if (nested && (file.state.environmentExports.has(nested.file.abs + '\0' + (nested.binding?.name || name)) ||
    nested.file.state.environmentFlowFiles.has(nested.file.abs))) return true;
  let source = nested?.binding?.init || nested?.binding?.node || nested?.node;
  if (!source) {
    for (const statement of nestedFile.ast.program.body as Node[]) {
      if (statement.type !== 'ExportNamedDeclaration' || statement.declaration?.type !== 'VariableDeclaration') continue;
      const declaration = (statement.declaration.declarations || []).find((item: Node) => item.id?.type === 'Identifier' && item.id.name === name);
      if (declaration?.init) { source = declaration.init; break; }
    }
  }
  return !!source && nestedFile.environmentHintOffsets.some((offset) => offset >= source.start && offset < source.end);
}

export function isConfigType(file: Info, typeNode: Node | undefined): boolean {
  if (!typeNode) return false;
  let type = typeNode.type === 'TSTypeAnnotation' ? typeNode.typeAnnotation : typeNode;
  if (type.type === 'TSUnionType') return type.types.some((item: Node) => isConfigType(file, item));
  if (type.type === 'TSTypeReference' && type.typeName?.type === 'Identifier') {
    const binding = resolveBinding(file, type.typeName);
    if (binding?.kind === 'import' && binding.importSource === '@nestjs/config' && binding.importName === 'ConfigService') return true;
    if (binding?.kind === 'type' && binding.init?.type === 'TSTypeAliasDeclaration') return isConfigType(file, binding.init.typeAnnotation);
  }
  return false;
}

function typeQueryKind(file: Info, query: Node, root: string | undefined, graph: Map<string, Info> | undefined,
  aliases: AliasConfig | undefined): 'env' | 'process' | undefined {
  const expression = unwrap(query.exprName) || query.exprName;
  if (!expression) return undefined;
  if (expression.type === 'TSQualifiedName') {
    const left = expression.left;
    const right = expression.right?.name;
    if (left?.type === 'Identifier') {
      const binding = resolveBinding(file, left);
      const processObject = (!binding && left.name === 'process') ||
        (binding?.kind === 'import' && ['process', 'node:process'].includes(binding.importSource || '') &&
          ['default', '*'].includes(binding.importName || ''));
      if (processObject && right === 'env') return 'env';
    }
    if (left?.type === 'Identifier' && left.name === 'NodeJS' && right === 'Process') return 'process';
  }
  if (expression.type === 'MemberExpression' || expression.type === 'OptionalMemberExpression') {
    if (memberName(expression) === 'env') {
      const object = unwrap(expression.object) || expression.object;
      if (object?.type === 'Identifier') {
        const binding = resolveBinding(file, object);
        if (!binding && object.name === 'process') return 'env';
        if (binding?.kind === 'import' && ['process', 'node:process'].includes(binding.importSource || '') &&
          ['default', '*'].includes(binding.importName || '')) return 'env';
      }
    }
  }
  if (expression.type !== 'Identifier') return undefined;
  const binding = resolveBinding(file, expression);
  if (!binding && expression.name === 'process') return 'process';
  if (binding?.kind === 'import' && ['process', 'node:process'].includes(binding.importSource || '') &&
    ['default', '*'].includes(binding.importName || '')) return 'process';
  const state = file.state;
  if (state.activeTypeQueries.has(query) || !state.rootDir || !state.moduleGraph || !state.moduleAliases) return undefined;
  state.activeTypeQueries.add(query);
  try {
    if (potentialSource(file, expression, 'env', state.moduleGraph, state.rootDir, state.moduleAliases)) return 'env';
    if (potentialSource(file, expression, 'process', state.moduleGraph, state.rootDir, state.moduleAliases)) return 'process';
  } finally {
    state.activeTypeQueries.delete(query);
  }
  return undefined;
}

export function isEnvironmentType(file: Info, typeNode: Node | undefined, seen = new Set<string>()): boolean {
  if (!typeNode) return false;
  const state = file.state;
  const cacheable = !state.reference && seen.size === 0;
  const cached = cacheable ? state.environmentTypeValues.get(typeNode) : undefined;
  if (cached && cached.version === state.flowVersion && cached.cycleVersion === state.cycleVersion &&
    cached.sourceCycleVersion === state.sourceCycleVersion && cached.truncationVersion === state.truncationVersion) return cached.value;
  const version = state.flowVersion;
  const cycleVersion = state.cycleVersion;
  const sourceCycleVersion = state.sourceCycleVersion;
  const truncationVersion = state.truncationVersion;
  const found = isEnvironmentTypeUncached(file, typeNode, seen);
  if (cacheable && version === state.flowVersion && cycleVersion === state.cycleVersion &&
    sourceCycleVersion === state.sourceCycleVersion && truncationVersion === state.truncationVersion) {
    state.environmentTypeValues.set(typeNode, { version, value: found, cycleVersion, sourceCycleVersion, truncationVersion });
  }
  return found;
}

function isEnvironmentTypeUncached(file: Info, typeNode: Node | undefined, seen = new Set<string>()): boolean {
  if (!typeNode) return false;
  const type = typeNode.type === 'TSTypeAnnotation' ? typeNode.typeAnnotation : typeNode;
  if (type.type === 'TSUnionType' || type.type === 'TSIntersectionType') {
    return (type.types || []).some((item: Node) => isEnvironmentType(file, item, seen));
  }
  if (type.type === 'TSParenthesizedType') return isEnvironmentType(file, type.typeAnnotation, seen);
  if (type.type === 'TSTypeQuery') {
    return typeQueryKind(file, type, file.state.rootDir, file.state.moduleGraph, file.state.moduleAliases) === 'env';
  }
  if (type.type !== 'TSTypeReference') return false;
  const nameNode = type.typeName;
  const name = nameNode?.type === 'Identifier' ? nameNode.name
    : nameNode?.type === 'TSQualifiedName' ? nameNode.right?.name : '';
  if (name === 'ProcessEnv' || name === 'ImportMetaEnv') return true;
  if (['Partial', 'Readonly', 'Required', 'NonNullable'].includes(name)) {
    return isEnvironmentType(file, type.typeParameters?.params?.[0], seen);
  }
  if (name === 'Process' && type.typeParameters?.params?.some((item: Node) => {
    const inner = item.type === 'TSTypeReference' ? item.typeName : item;
    return inner?.name === 'ProcessEnv' || inner?.right?.name === 'ProcessEnv';
  })) return true;

  const binding = nameNode?.type === 'Identifier' ? resolveBinding(file, nameNode) : undefined;
  if (!binding) return false;
  const identity = file.abs + ':' + (binding.node.start ?? binding.name);
  if (seen.has(identity)) return false;
  seen.add(identity);
  try {
    if (binding.kind === 'type' && binding.init?.type === 'TSTypeAliasDeclaration') {
      return isEnvironmentType(file, binding.init.typeAnnotation, seen);
    }
    if (binding.kind === 'type' && binding.init?.type === 'TSInterfaceDeclaration') {
      return (binding.init.extends || []).some((parent: Node) => isEnvironmentType(file,
        { type: 'TSTypeReference', typeName: parent.expression }, seen));
    }
    if (binding.kind === 'import' && binding.importSource && file.state.rootDir && file.state.moduleGraph && file.state.moduleAliases) {
      const targetPath = resolveSpecifier(file.state.rootDir, file.abs, binding.importSource, file.state.moduleAliases, file.state);
      const target = targetPath ? file.state.moduleGraph.get(targetPath) : undefined;
      const exported = target ? resolveExport(target, binding.importName || 'default', file.state.moduleGraph,
        file.state.rootDir, file.state.moduleAliases) : undefined;
      if (exported?.binding?.kind === 'type' && exported.binding.init?.type === 'TSTypeAliasDeclaration') {
        return isEnvironmentType(exported.file, exported.binding.init.typeAnnotation, seen);
      }
      if (exported?.binding?.kind === 'type' && exported.binding.init?.type === 'TSInterfaceDeclaration') {
        return (exported.binding.init.extends || []).some((parent: Node) => isEnvironmentType(exported.file,
          { type: 'TSTypeReference', typeName: parent.expression }, seen));
      }
    }
    return false;
  } finally {
    seen.delete(identity);
  }
}

export function typePathIsEnvironment(file: Info, typeNode: Node | undefined, path: string[], root: string,
  graph: Map<string, Info>, aliases: AliasConfig, seen = new Set<string>()): boolean {
  if (!typeNode) return false;
  const state = file.state;
  const cacheKey = path.join('\0');
  let cache = !state.reference && seen.size === 0 ? state.typePathValues.get(typeNode) : undefined;
  const cached = cache?.get(cacheKey);
  if (cached && cached.version === state.flowVersion && cached.cycleVersion === state.cycleVersion &&
    cached.sourceCycleVersion === state.sourceCycleVersion && cached.truncationVersion === state.truncationVersion) return cached.value;
  const version = state.flowVersion;
  const cycleVersion = state.cycleVersion;
  const sourceCycleVersion = state.sourceCycleVersion;
  const truncationVersion = state.truncationVersion;
  const found = typePathIsEnvironmentUncached(file, typeNode, path, root, graph, aliases, seen);
  if (!state.reference && seen.size === 0 && version === state.flowVersion && cycleVersion === state.cycleVersion &&
    sourceCycleVersion === state.sourceCycleVersion && truncationVersion === state.truncationVersion) {
    if (!cache) { cache = new Map(); state.typePathValues.set(typeNode, cache); }
    cache.set(cacheKey, { version, value: found, cycleVersion, sourceCycleVersion, truncationVersion });
  }
  return found;
}

function typePathIsEnvironmentUncached(file: Info, typeNode: Node | undefined, path: string[], root: string,
  graph: Map<string, Info>, aliases: AliasConfig, seen = new Set<string>()): boolean {
  if (!typeNode) return false;
  const type = typeNode.type === 'TSTypeAnnotation' ? typeNode.typeAnnotation : typeNode;
  if (type.type === 'TSUnionType' || type.type === 'TSIntersectionType') {
    return (type.types || []).some((item: Node) => typePathIsEnvironment(file, item, path, root, graph, aliases, seen));
  }
  if (type.type === 'TSParenthesizedType') return typePathIsEnvironment(file, type.typeAnnotation, path, root, graph, aliases, seen);
  if (type.type === 'TSTypeLiteral' || type.type === 'TSInterfaceBody') {
    if (!path.length) return false;
    const members = type.type === 'TSTypeLiteral' ? type.members || [] : type.body || [];
    return members.some((member: Node) => {
      const key = member.key?.name || member.key?.value;
      return key === path[0] && typePathIsEnvironment(file, member.typeAnnotation, path.slice(1), root, graph, aliases, seen);
    });
  }
  if (type.type === 'TSTypeQuery') {
    const queried = typeQueryKind(file, type, root, graph, aliases);
    if (queried === 'env') return path.length === 0;
    if (queried === 'process') return path.length === 1 && path[0] === 'env';
    return false;
  }
  if (type.type !== 'TSTypeReference') return false;
  const nameNode = type.typeName;
  const name = nameNode?.type === 'Identifier' ? nameNode.name : nameNode?.right?.name || '';
  if (['Partial', 'Readonly', 'Required', 'NonNullable'].includes(name)) {
    return typePathIsEnvironment(file, type.typeParameters?.params?.[0], path, root, graph, aliases, seen);
  }
  if (name === 'ProcessEnv' || name === 'ImportMetaEnv') return path.length === 0;
  if (name === 'Process' && nameNode?.type === 'TSQualifiedName' && nameNode.left?.name === 'NodeJS') {
    return path[0] === 'env' && typePathIsEnvironment(file,
      { type: 'TSTypeReference', typeName: { type: 'Identifier', name: 'ProcessEnv' } }, path.slice(1), root, graph, aliases, seen);
  }
  const binding = nameNode?.type === 'Identifier' ? resolveBinding(file, nameNode) : undefined;
  if (!binding) return false;
  const identity = file.abs + ':' + binding.name;
  if (seen.has(identity)) return false;
  seen.add(identity);
  try {
    if (binding.kind === 'type' && binding.init?.type === 'TSTypeAliasDeclaration') {
      return typePathIsEnvironment(file, binding.init.typeAnnotation, path, root, graph, aliases, seen);
    }
    if (binding.kind === 'type' && binding.init?.type === 'TSInterfaceDeclaration') {
      if (typePathIsEnvironment(file, binding.init.body, path, root, graph, aliases, seen)) return true;
      return (binding.init.extends || []).some((parent: Node) => typePathIsEnvironment(file,
        { type: 'TSTypeReference', typeName: parent.expression }, path, root, graph, aliases, seen));
    }
    if (binding.kind === 'import' && binding.importSource) {
      const targetPath = resolveSpecifier(root, file.abs, binding.importSource, aliases, file.state);
      const target = targetPath ? graph.get(targetPath) : undefined;
      const exported = target ? resolveExport(target, binding.importName || 'default', graph, root, aliases) : undefined;
      if (exported?.binding?.kind === 'type') {
        const exportedIdentity = exported.file.abs + ':' + (exported.binding.node.start ?? exported.binding.name);
        if (seen.has(exportedIdentity)) return false;
        seen.add(exportedIdentity);
        try {
          if (exported.binding.init?.type === 'TSTypeAliasDeclaration') {
            return typePathIsEnvironment(exported.file, exported.binding.init.typeAnnotation, path, root, graph, aliases, seen);
          }
          if (exported.binding.init?.type === 'TSInterfaceDeclaration') {
            if (typePathIsEnvironment(exported.file, exported.binding.init.body, path, root, graph, aliases, seen)) return true;
            return (exported.binding.init.extends || []).some((parent: Node) => typePathIsEnvironment(exported.file,
              { type: 'TSTypeReference', typeName: parent.expression }, path, root, graph, aliases, seen));
          }
        } finally { seen.delete(exportedIdentity); }
      }
    }
    return false;
  } finally { seen.delete(identity); }
}

function hasEnvironmentPropertyType(file: Info, object: Node, name: string, graph: Map<string, Info>, root: string,
  aliases: AliasConfig): boolean {
  if (object?.type !== 'Identifier') return false;
  const binding = resolveBinding(file, object);
  return !!binding && typePathIsEnvironment(file, bindingType(file, binding), [name], root, graph, aliases);
}

function thisTypeHasEnvironmentProperty(file: Info, node: Node, name: string, root: string, graph: Map<string, Info>, aliases: AliasConfig): boolean {
  let current = parentOf(file, node);
  while (current && !isFunction(current)) current = parentOf(file, current);
  if (!current) return false;
  const parameter = (current.params || []).find((item: Node) => {
    const target = item.type === 'TSParameterProperty' ? item.parameter : item;
    return target?.name === 'this';
  });
  const target = parameter?.type === 'TSParameterProperty' ? parameter.parameter : parameter;
  return !!target?.typeAnnotation && typePathIsEnvironment(file, target.typeAnnotation, [name], root, graph, aliases);
}

export function isProcessType(file: Info, typeNode: Node | undefined): boolean {
  if (!typeNode) return false;
  const type = typeNode.type === 'TSTypeAnnotation' ? typeNode.typeAnnotation : typeNode;
  if (type.type === 'TSUnionType') return type.types.some((item: Node) => isProcessType(file, item));
  if (type.type === 'TSTypeQuery') {
    return typeQueryKind(file, type, file.state.rootDir, file.state.moduleGraph, file.state.moduleAliases) === 'process';
  }
  if (type.type !== 'TSTypeReference') return false;
  const name = type.typeName?.type === 'Identifier' ? type.typeName.name
    : type.typeName?.type === 'TSQualifiedName'
      ? (type.typeName.left?.name === 'NodeJS' ? type.typeName.right?.name : '') : '';
  return name === 'Process';
}

export function mayBeEnvironmentSource(
  file: Info,
  original: Node | undefined,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  seen = new Set<Binding>(),
  depth = 0,
  allowUnknownParameter = false,
): boolean {
  if (!original) return false;
  const node = unwrap(original) || original;
  if (isNonEnvironmentLiteral(node)) return false;
  if (depth > MAX_DEPTH) { markTruncated(file); return false; }
  const contextFree = seen.size === 0 && !allowUnknownParameter;
  const cacheable = !allowUnknownParameter && !file.state.reference;
  const binding = node.type === 'Identifier' ? resolveBinding(file, node) : undefined;
  if (cacheable) {
    const cached = binding ? file.maybeEnvironmentBindings.get(binding) : file.maybeEnvironmentSources.get(node);
    const value = readFlowCache(file, cached, depth);
    if (value !== undefined && (value || contextFree)) return value;
  }
  const mark = markCacheState(file);
  const found = mayBeEnvironmentSourceUncached(file, node, graph, root, aliases, seen, depth, allowUnknownParameter);
  if (cacheable && (found || contextFree)) {
    const entry = makeFlowCache(file, found, depth, mark);
    if (!entry) return found;
    file.maybeEnvironmentSources.set(node, entry);
    if (binding) file.maybeEnvironmentBindings.set(binding, entry);
  }
  return found;
}

function mayBeEnvironmentSourceUncached(
  file: Info,
  original: Node | undefined,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  seen: Set<Binding>,
  depth: number,
  allowUnknownParameter: boolean,
): boolean {
  if (!original) return false;
  const node = unwrap(original) || original;
  if (isNonEnvironmentLiteral(node)) return false;
  if (depth > MAX_DEPTH) { markTruncated(file); return false; }
  if (isFunction(node)) return functionMayReturnEnvironment(file, node, graph, root, aliases, seen, depth + 1);
  if (node.type === 'Identifier') {
    const binding = resolveBinding(file, node);
    if (!binding) return node.name === 'process';
    if (seen.has(binding)) { markCycleTruncated(file, true); return false; }
    seen.add(binding);
    try {
      if (binding.kind === 'import') {
        if (binding.importSource === 'process' || binding.importSource === 'node:process') {
          return binding.importName === 'default' || binding.importName === '*' || binding.importName === 'env';
        }
        if (binding.importSource) {
          const target = resolveSpecifier(root, file.abs, binding.importSource, aliases, file.state);
          if (target && file.state.environmentExports.has(target + '\0' + (binding.importName || 'default'))) return true;
        }
      }
      const annotation = bindingType(file, binding);
      if (binding.kind === 'parameter' && callbackParameterEnvironment(file, binding, 'env', graph, root, aliases, seen, new Set())) return true;
      if (binding.kind === 'parameter' && binding.path.length && typePathIsEnvironment(file, annotation,
        binding.path.map((item) => item.key?.name || item.key?.value || '*'), root, graph, aliases)) return true;
      if (binding.kind === 'parameter' && binding.path.length) {
        const first = binding.path[0];
        const key = first?.key?.value ?? first?.key?.name;
        return first?.kind === 'object' && key === 'env' && binding.path.length === 1 && isProcessType(file, annotation);
      }
      if (file.state.flowBindings.get('env')?.has(binding)) return true;
      if (file.state.environmentPaths.has(binding)) return true;
      if (isEnvironmentType(file, annotation) && binding.path.length === 0) return true;
      if (isProcessType(file, annotation)) return false;
      if (binding.kind === 'variable' && binding.init && binding.path.length &&
        potentialSource(file, node, 'env', graph, root, aliases, new Set(), new Set(), allowUnknownParameter)) return true;
      if (binding.kind === 'parameter') {
        if (binding.path.length) return false;
        if (binding.defaults.some((value) => mayBeEnvironmentSource(file, value.node, graph, root, aliases, seen, depth + 1, allowUnknownParameter))) return true;
        const callback = callbackParameterValues(file, binding, graph, root, aliases, makeContext(), depth + 1);
        if (callback.values.some((value) => value.kind === 'env' || value.kind === 'process')) return true;
        return allowUnknownParameter;
      }
      if (binding.kind === 'variable' && binding.init) {
        const first = binding.path[0];
        if (first?.kind === 'object' && first.key) {
          const key = first.key.type === 'StringLiteral' ? [first.key.value]
            : evalExpr(file, first.key, graph, root, aliases, makeContext()).values.map(valueString);
          if (key.includes('env') && mayBeProcessSource(file, binding.init)) return true;
        } else if (first?.kind === 'object' && !first.key &&
          mayBeEnvironmentSource(file, binding.init, graph, root, aliases, seen, depth + 1, allowUnknownParameter)) return true;
        if (!binding.path.length && mayBeEnvironmentSource(file, binding.init, graph, root, aliases, seen, depth + 1, allowUnknownParameter)) return true;
      }
      if (binding.kind === 'function' && binding.init && functionMayReturnEnvironment(file, binding.init, graph, root, aliases, seen, depth + 1)) return true;
      return false;
    } finally {
      seen.delete(binding);
    }
  }
  if (node.type === 'MetaProperty' && node.meta?.name === 'import' && node.property?.name === 'meta') return false;
  if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
    const object = unwrap(node.object) || node.object;
    const name = memberName(node);
    // A property read from an env object is a scalar value, not another env
    // object. Keep object containers such as { env: process.env } flowing,
    // but do not promote config[key] into an env source when it is passed to
    // a helper.
    if (name !== 'env' && potentialSource(file, node.object, 'env', graph, root, aliases, seen, new Set()) &&
      environmentPaths(file, node.object, graph, root, aliases).some((item) => item.length === 0)) return false;
    if (flowedEnvironmentMember(file, node)) return true;
    if (object.type === 'Identifier') {
      const binding = resolveBinding(file, object);
      if (binding?.kind === 'parameter' && callbackMemberEnvironment(file, binding, name, graph, root, aliases, seen, new Set())) return true;
    }
    if (object.type === 'MetaProperty' && object.meta?.name === 'import' && name === 'env') return true;
    if (name === 'env' && mayBeProcessSource(file, node.object)) return true;
    if (potentialSource(file, node, 'env', graph, root, aliases)) return true;
    if (object.type === 'ThisExpression') {
      if (thisTypeHasEnvironmentProperty(file, node, name, root, graph, aliases)) return true;
      const cls = enclosingClass(file, node);
      const property = cls && findClassProperty(file, cls, name);
      if (cls && classPropertyIsEnvironment(file, cls, property, name, graph, root, aliases, seen, new Set())) return true;
      if (property?.typeAnnotation && isEnvironmentType(file, property.typeAnnotation)) return true;
      const value = property?.type === 'AssignmentPattern' ? property.right : property?.value;
      if (value) return environmentCandidate(file, value, graph, root, aliases, seen, depth + 1);
    }
    if (object.type === 'Identifier' && resolveBinding(file, object)?.kind === 'class') {
      return evalExpr(file, node, graph, root, aliases, makeContext()).values.some((value) => value.kind === 'env');
    }
    if (object.type === 'Identifier') {
      const binding = resolveBinding(file, object);
      if (binding?.kind === 'class' || knownEnvironmentImportMember(file, object, name, root, aliases) ||
        (binding?.kind === 'variable' && (binding.init?.type === 'ObjectExpression' || isRequireCall(binding.init)))) {
        if (evalExpr(file, node, graph, root, aliases, makeContext()).values.some((value) => value.kind === 'env')) return true;
      }
    }
    if ((object.type === 'CallExpression' || object.type === 'OptionalCallExpression') &&
      evalExpr(file, node, graph, root, aliases, makeContext()).values.some((value) => value.kind === 'env')) return true;
    if (name === 'env' && (object.type === 'Identifier' || object.type === 'ObjectExpression')) {
      return evalExpr(file, node, graph, root, aliases, makeContext(), depth + 1)
        .values.some((value) => value.kind === 'env');
    }
    if ((object.type === 'Identifier' || object.type === 'ObjectExpression' || object.type === 'ArrayExpression') &&
      environmentCandidate(file, object, graph, root, aliases) &&
      mayBeEnvironmentSource(file, object, graph, root, aliases, seen, depth + 1, allowUnknownParameter)) {
      return evalExpr(file, node, graph, root, aliases, makeContext(), depth + 1)
        .values.some((value) => value.kind === 'env');
    }
    if (object.type === 'ThisExpression') {
      const cls = enclosingClassNode(file, node);
      const property = cls && findClassProperty(file, cls, name);
      if (cls && property && classPropertyIsEnvironment(file, cls, property, name, graph, root, aliases, seen, new Set())) return true;
      if (property?.typeAnnotation && isEnvironmentType(file, property.typeAnnotation)) return true;
      const value = property?.type === 'AssignmentPattern' ? property.right : property?.value;
      if (value && mayBeEnvironmentSource(file, value, graph, root, aliases, seen, depth + 1, allowUnknownParameter)) return true;
    }
    return false;
  }
  if (node.type === 'ImportExpression') {
    return node.source?.type === 'StringLiteral' &&
      (node.source.value === 'process' || node.source.value === 'node:process');
  }
  if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
    const callee = unwrap(node.callee) || node.callee;
    if ((callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') &&
      memberName(callee) === 'valueOf' && mayBeEnvironmentSource(file, callee.object, graph, root, aliases, seen, depth + 1, allowUnknownParameter)) return true;
    if (callee.type === 'Identifier') {
      const binding = resolveBinding(file, callee);
      if (binding?.kind === 'import' && binding.importSource === 'vite' && binding.importName === 'loadEnv') return true;
    }
    if (isFunction(callee) && functionMayReturnEnvironment(file, callee, graph, root, aliases, seen, depth + 1)) return true;
    if ((callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') &&
      callee.object?.type === 'Identifier') {
      const receiver = resolveBinding(file, callee.object);
      if (receiver?.kind === 'import' && receiver.importName === '*' && receiver.importSource) {
        const targets = functionFromExpression(file, callee, graph, root, aliases);
        if (targets.some((target) => functionMayReturnEnvironment(target.file, target.node, graph, root, aliases, seen, depth + 1))) return true;
      }
    }
    if (callee.type === 'Identifier') {
      const binding = resolveBinding(file, callee);
      if (binding?.kind === 'import' && binding.importSource) {
        const target = resolveSpecifier(root, file.abs, binding.importSource, aliases, file.state);
        if (target && file.state.environmentExports.has(target + '\0' + binding.importName)) return true;
      }
      if (binding?.kind === 'function' && binding.init &&
        functionMayReturnEnvironment(file, binding.init, graph, root, aliases, seen, depth + 1)) return true;
      if (binding?.kind === 'variable' && binding.init && isFunction(binding.init) &&
        functionMayReturnEnvironment(file, binding.init, graph, root, aliases, seen, depth + 1)) return true;
    } else if ((callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') &&
      callee.object?.type === 'ThisExpression') {
      const cls = enclosingClassNode(file, callee);
      const method = cls && (cls.body?.body || []).find((item: Node) =>
        (item.type === 'ClassMethod' || item.type === 'ClassPrivateMethod') &&
        (item.key?.type === 'PrivateName' ? '#' + (item.key.id?.name || '') : item.key?.name || item.key?.value) === memberName(callee));
      if (method && functionMayReturnEnvironment(file, method, graph, root, aliases, seen, depth + 1)) return true;
    }
    if ((node.arguments || []).some((argument: Node) => {
      const value = unwrap(argument) || argument;
      if ((value.type === 'MemberExpression' || value.type === 'OptionalMemberExpression') &&
        memberName(value) === 'env') return true;
      return mayBeEnvironmentSource(file, value, graph, root, aliases, seen, depth + 1, false);
    })) return true;
    return false;
  }
  if (node.type === 'ObjectExpression') {
    return containsEnvironment(file, node, graph, root, aliases);
  }
  if (node.type === 'ArrayExpression') return containsEnvironment(file, node, graph, root, aliases);
  if (node.type === 'NewExpression') {
    return containsEnvironment(file, node, graph, root, aliases);
  }
  if (node.type === 'ConditionalExpression') return mayBeEnvironmentSource(file, node.consequent, graph, root, aliases, seen, depth + 1, allowUnknownParameter) ||
    mayBeEnvironmentSource(file, node.alternate, graph, root, aliases, seen, depth + 1, allowUnknownParameter);
  if (node.type === 'LogicalExpression') return mayBeEnvironmentSource(file, node.left, graph, root, aliases, seen, depth + 1, allowUnknownParameter) ||
    mayBeEnvironmentSource(file, node.right, graph, root, aliases, seen, depth + 1, allowUnknownParameter);
  if (node.type === 'SequenceExpression') {
    const expressions = node.expressions || [];
    return expressions.length > 0 && mayBeEnvironmentSource(file, expressions[expressions.length - 1], graph, root, aliases, seen, depth + 1, allowUnknownParameter);
  }
  if (node.type === 'AssignmentExpression') {
    if (node.operator === '=') return mayBeEnvironmentSource(file, node.right, graph, root, aliases, seen, depth + 1, allowUnknownParameter);
    if (['||=', '&&=', '??='].includes(node.operator)) return mayBeEnvironmentSource(file, node.left, graph, root, aliases, seen, depth + 1, allowUnknownParameter) ||
      mayBeEnvironmentSource(file, node.right, graph, root, aliases, seen, depth + 1, allowUnknownParameter);
    return false;
  }
  if (node.type === 'AwaitExpression') return mayBeEnvironmentSource(file, node.argument, graph, root, aliases, seen, depth + 1, allowUnknownParameter);
  return false;
}

export function environmentPaths(
  file: Info,
  original: Node | undefined,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  seen = new Set<Binding>(),
  depth = 0,
): string[][] {
  if (!original) return [];
  const node = unwrap(original) || original;
  if (isNonEnvironmentLiteral(node)) return [];
  if (depth > MAX_DEPTH) { markTruncated(file); return []; }
  const cacheable = !file.state.reference && file.state.environmentPathsCacheEnabled;
  const contextual = cacheable && seen.size > 0;
  const contextKey = contextual ? environmentPathContextKey(file, seen, depth) : '';
  const binding = cacheable && !contextual && node.type === 'Identifier' ? resolveBinding(file, node) : undefined;
  if (cacheable) {
    if (!contextual) {
      const byBinding = binding && file.state.environmentPathBindings.get(binding);
      const bindingValue = readFlowCache(file, byBinding, depth);
      if (bindingValue !== undefined) return bindingValue;
    }
    const cached = contextual
      ? file.state.environmentPathsContextCache.get(node)?.get(contextKey)
      : file.state.environmentPathsCache.get(node);
    const cachedValue = readFlowCache(file, cached, depth);
    if (cachedValue !== undefined) return cachedValue;
  }
  const mark = markCacheState(file);
  const paths = environmentPathsUncached(file, node, graph, root, aliases, seen, depth);
  if (cacheable) {
    const stored = paths;
    const entry = makeFlowCache(file, stored, depth, mark);
    if (entry) {
      if (contextual) {
        let contextCache = file.state.environmentPathsContextCache.get(node);
        if (!contextCache) {
          contextCache = new Map();
          file.state.environmentPathsContextCache.set(node, contextCache);
        }
        contextCache.set(contextKey, entry);
      } else {
        file.state.environmentPathsCache.set(node, entry);
        if (binding) file.state.environmentPathBindings.set(binding, entry);
      }
    }
  }
  return paths;
}

function environmentPathContextKey(file: Info, seen: Set<Binding>, depth: number): string {
  const ids: number[] = [];
  for (const binding of seen) {
    let id = file.state.bindingIds.get(binding);
    if (id === undefined) {
      id = file.state.nextBindingId++;
      file.state.bindingIds.set(binding, id);
    }
    ids.push(id);
  }
  ids.sort((a, b) => a - b);
  return `${MAX_DEPTH - depth}:${ids.join(',')}`;
}

function environmentPathsUncached(
  file: Info,
  original: Node | undefined,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  seen: Set<Binding>,
  depth: number,
): string[][] {
  if (!original) return [];
  if (depth > MAX_DEPTH) { markTruncated(file); return []; }
  const node = unwrap(original) || original;
  const identifierBinding = node.type === 'Identifier' ? resolveBinding(file, node) : undefined;
  const followsForwardedFlow = !!identifierBinding && (identifierBinding.kind === 'import' || identifierBinding.changed ||
    file.state.environmentPaths.has(identifierBinding));
  const classStaticMember = (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') &&
    (unwrap(node.object) || node.object)?.type === 'Identifier' &&
    resolveBinding(file, unwrap(node.object) || node.object)?.kind === 'class';
  if (!followsForwardedFlow && !classStaticMember &&
    !['ObjectExpression', 'ArrayExpression', 'NewExpression', 'AssignmentExpression'].includes(node.type) &&
    potentialSource(file, node, 'env', graph, root, aliases)) return [[]];
  if (node.type === 'Identifier') {
    const binding = resolveBinding(file, node);
    if (!binding) return [];
    if (seen.has(binding)) { markCycleTruncated(file, true); return []; }
    if (binding.kind === 'import' && binding.importSource !== 'process' && binding.importSource !== 'node:process') {
      const target = resolveSpecifier(root, file.abs, binding.importSource || '', aliases, file.state);
      const parent = parentOf(file, node);
      const importedName = binding.importName === '*'
        ? parent && (parent.type === 'MemberExpression' || parent.type === 'OptionalMemberExpression') && parent.object === node
          ? memberName(parent) : ''
        : binding.importName || 'default';
      if (!target || !importedName || !file.state.environmentExports.has(target + '\0' + importedName)) return [];
      const prefix = binding.importName === '*' ? [importedName] : [];
      const withPrefix = (paths: string[][]): string[][] => paths.map((item) => [...prefix, ...item]);
      const exportedFile = graph.get(target) || file.state.ensureFile?.(target);
      const exported = exportedFile && resolveExport(exportedFile, importedName, graph, root, aliases);
      if (exported?.binding) {
        const flowed = exported.file.state.environmentPaths.get(exported.binding);
        if (flowed?.length) return withPrefix(flowed);
        if (exported.file.state.flowBindings.get('env')?.has(exported.binding)) return withPrefix([[]]);
        if (!exported.binding.changed) {
          const forwarded = environmentPaths(exported.file, exported.binding.node, graph, root, aliases, seen, depth + 1);
          if (forwarded.length) return withPrefix(forwarded);
        }
      }
    }
    const flowed = file.state.environmentPaths.get(binding);
    if (flowed) return flowed.map((item) => [...item]);
    if (file.state.flowBindings.get('env')?.has(binding)) return [[]];
    if (binding.changed) return [];
    seen.add(binding);
    try {
      if (binding.kind === 'variable' && (binding.copy || binding.init)) {
        const value = binding.copy || binding.init;
        if (binding.path.length) {
          const extracted = evalExpr(file, node, graph, root, aliases, makeContext(), depth + 1).values;
          const pathsForValue = (item: Value, valueDepth: number): string[][] => {
            if (valueDepth > MAX_DEPTH) { markTruncated(file); return []; }
            if (item.kind === 'env') return [[]];
            if (item.kind === 'array' && item.node?.type === 'SyntheticArray') {
              return (item.node.syntheticElements || []).flatMap((values: Value[], index: number) =>
                values.flatMap((value) => pathsForValue(value, valueDepth + 1)
                  .map((pathItem) => [String(index), ...pathItem])));
            }
            return item.kind === 'object' || item.kind === 'array'
              ? environmentPaths(item.file, item.node, graph, root, aliases, seen, valueDepth + 1) : [];
          };
          return extracted.flatMap((item) => pathsForValue(item, depth + 1));
        }
        return environmentPaths(file, value, graph, root, aliases, seen, depth + 1);
      }
      const evaluated = evalExpr(file, node, graph, root, aliases, makeContext(), depth + 1);
      return evaluated.values.flatMap((item) => item.kind === 'env' ? [[]]
        : item.kind === 'object' || item.kind === 'array'
          ? environmentPaths(item.file, item.node, graph, root, aliases, seen, depth + 1) : []);
    } finally { seen.delete(binding); }
  }
  if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
    // Property values read from an environment object are scalars. They must
    // not acquire the environment path when evalExpr follows an unresolved
    // property key.
    const object = unwrap(node.object) || node.object;
    if (potentialSource(file, object, 'env', graph, root, aliases) &&
      environmentPaths(file, object, graph, root, aliases, seen, depth + 1).some((item) => item.length === 0)) return [];
    const names = node.computed
      ? evalExpr(file, node.property, graph, root, aliases, makeContext(), depth + 1).values.map(valueString)
      : [memberName(node)];
    let objectPaths: string[][] = [];
    if (object.type === 'ThisExpression') {
      const cls = enclosingClass(file, node);
      const property = cls && findClassProperty(file, cls, names[0] || '');
      let target = property?.type === 'TSParameterProperty' ? property.parameter : property;
      if (target?.type === 'AssignmentPattern') target = target.left;
      const binding = target?.type === 'Identifier' ? resolveBinding(file, target) : undefined;
      const carried = binding && file.state.environmentPaths.get(binding);
      if (carried) objectPaths.push(...carried.map((item) => [...item]));
      else {
        const value = property?.type === 'AssignmentPattern' ? property.right : property?.value;
        if (value) objectPaths = environmentPaths(file, value, graph, root, aliases, seen, depth + 1);
      }
      return objectPaths;
    } else if (object.type === 'Identifier' && resolveBinding(file, object)?.kind === 'class') {
      objectPaths = environmentPaths(file, object, graph, root, aliases, seen, depth + 1);
      if (!objectPaths.length) {
        for (const value of evalExpr(file, object, graph, root, aliases, makeContext(), depth + 1).values) {
          if (value.kind !== 'class') continue;
          for (const member of value.node.body?.body || []) {
            if (member.type !== 'ClassProperty' || !member.static || !member.value) continue;
            const memberNames = member.computed
              ? evalExpr(value.file, member.key, graph, root, aliases, makeContext(), depth + 1).values.map(valueString)
              : [member.key?.name ?? member.key?.value];
            for (const name of memberNames) {
              if (typeof name !== 'string') continue;
              const memberPaths = environmentPaths(value.file, member.value, graph, root, aliases, seen, depth + 1);
              objectPaths.push(...memberPaths.map((item) => [name, ...item]));
            }
          }
        }
      }
    } else objectPaths = environmentPaths(file, object, graph, root, aliases, seen, depth + 1);
    const paths = objectPaths.flatMap((item) => names.some((name) => item[0] === name ||
      (/^\[(\d+)\]$/.exec(item[0] || '')?.[1] === name)) || item[0] === '*' ? [item.slice(1)] : []);
    if (paths.length) return paths;
    // Reading a property from the env object yields a scalar value. Do not
    // turn evalExpr's env-shaped approximation of that scalar back into an
    // environment source.
    if (objectPaths.some((item) => item.length === 0)) return [];
  }
  if (node.type === 'ObjectExpression') {
    const paths: string[][] = [];
    for (const property of node.properties || []) {
      if (property.type === 'SpreadElement') {
        paths.push(...environmentPaths(file, property.argument, graph, root, aliases, seen, depth + 1));
        continue;
      }
      if (property.type !== 'ObjectProperty') continue;
      const names = property.computed
        ? evalExpr(file, property.key, graph, root, aliases, makeContext(), depth + 1).values.map(valueString).filter((value): value is string => value !== undefined)
        : [String(property.key?.name ?? property.key?.value)];
      const nested = environmentPaths(file, property.value, graph, root, aliases, seen, depth + 1);
      if (!nested.length) continue;
      const prefix = names.length ? names : ['*'];
      for (const name of prefix) for (const pathItem of nested) paths.push([name, ...pathItem]);
    }
    return paths;
  }
  if (node.type === 'ArrayExpression') {
    const paths: string[][] = [];
    for (let index = 0; index < (node.elements || []).length; index++) {
      const element = node.elements[index];
      if (!element) continue;
      if (element.type === 'SpreadElement') {
        paths.push(...environmentPaths(file, element.argument, graph, root, aliases, seen, depth + 1));
        continue;
      }
      for (const pathItem of environmentPaths(file, element, graph, root, aliases, seen, depth + 1)) {
        paths.push([`[${index}]`, ...pathItem]);
      }
    }
    return paths;
  }
  if (node.type === 'NewExpression') {
    if (['Map', 'Set'].includes(node.callee?.name)) {
      const entries = node.arguments?.[0]?.elements || [];
      const paths: string[][] = [];
      for (let index = 0; index < entries.length; index++) {
        const entry = unwrap(entries[index]) || entries[index];
        if (node.callee.name === 'Map' && entry?.type === 'ArrayExpression') {
          const key = evalExpr(file, entry.elements?.[0], graph, root, aliases, makeContext(), depth + 1).values.map(valueString).find((value) => value !== undefined);
          const valuePaths = environmentPaths(file, entry.elements?.[1], graph, root, aliases, seen, depth + 1);
          for (const item of valuePaths) paths.push([`@map:${key ?? '*'}`, ...item]);
        } else {
          const valuePaths = environmentPaths(file, entry, graph, root, aliases, seen, depth + 1);
          for (const item of valuePaths) paths.push([`@set:${index}`, ...item]);
        }
      }
      return paths;
    }
    const paths: string[][] = (node.arguments || []).flatMap((argument: Node, index: number) =>
      environmentPaths(file, argument, graph, root, aliases, seen, depth + 1).map((item) => [`@arg:${index}`, ...item]));
    for (const cls of evalExpr(file, node.callee, graph, root, aliases, makeContext(), depth + 1).values) {
      if (cls.kind !== 'class') continue;
      for (const member of cls.node.body?.body || []) {
        const name = member.key?.name || member.key?.value;
        if (!name || member.static) continue;
        if (member.type === 'ClassProperty' && member.value) {
          paths.push(...environmentPaths(cls.file, member.value, graph, root, aliases, seen, depth + 1)
            .map((item) => [name, ...item]));
        }
        if (member.kind === 'constructor' || name === 'constructor') {
          (member.params || []).forEach((originalParam: Node, index: number) => {
            if (originalParam.type !== 'TSParameterProperty') return;
            let parameter = unwrap(originalParam.parameter) || originalParam.parameter;
            const fallback = parameter.type === 'AssignmentPattern' ? parameter.right : undefined;
            if (parameter.type === 'AssignmentPattern') parameter = parameter.left;
            const key = parameter?.name;
            const valuePaths = environmentPaths(file, node.arguments?.[index] || fallback, graph, root, aliases, seen, depth + 1);
            if (key) paths.push(...valuePaths.map((item) => [key, ...item]));
          });
          const pending = [member.body];
          while (pending.length) {
            const current = pending.pop();
            if (!current || (current !== member.body && isFunction(current))) continue;
            if (current.type === 'AssignmentExpression' && current.operator === '=' && current.left?.object?.type === 'ThisExpression') {
              const key = memberName(current.left);
              paths.push(...environmentPaths(cls.file, current.right, graph, root, aliases, seen, depth + 1)
                .map((item) => [key, ...item]));
            }
            pushChildren(current, cls.file.visitorKeys, pending);
          }
          const pendingSuper = [member.body];
          while (pendingSuper.length) {
            const current = pendingSuper.pop();
            if (!current || (current !== member.body && isFunction(current))) continue;
            if (current.type === 'CallExpression' && current.callee?.type === 'Super') {
              const seenParents = new Set<string>();
              const parents = cls.node.superClass
                ? evalExpr(cls.file, cls.node.superClass, graph, root, aliases, makeContext(), depth + 1).values
                  .filter((value): value is Extract<Value, { kind: 'class' }> => value.kind === 'class')
                : [];
              for (const parentClass of parents) {
                const parentIdentity = parentClass.file.abs + ':' + parentClass.node.start;
                if (seenParents.has(parentIdentity)) continue;
                seenParents.add(parentIdentity);
                const parentConstructor = (parentClass.node.body?.body || []).find((item: Node) =>
                  item.kind === 'constructor' || item.key?.name === 'constructor');
                for (let index = 0; index < (parentConstructor?.params || []).length; index++) {
                  const parentParam = parentConstructor.params[index];
                  if (parentParam.type !== 'TSParameterProperty') continue;
                  let property = unwrap(parentParam.parameter) || parentParam.parameter;
                  if (property.type === 'AssignmentPattern') property = property.left;
                  const key = property?.name;
                  const valuePaths = environmentPaths(cls.file, current.arguments?.[index], graph, root, aliases, seen, depth + 1);
                  if (key) paths.push(...valuePaths.map((item) => [key, ...item]));
                }
              }
            }
            pushChildren(current, cls.file.visitorKeys, pendingSuper);
          }
        }
      }
    }
    return paths;
  }
  if (node.type === 'ConditionalExpression') return [
    ...environmentPaths(file, node.consequent, graph, root, aliases, seen, depth + 1),
    ...environmentPaths(file, node.alternate, graph, root, aliases, seen, depth + 1),
  ];
  if (node.type === 'LogicalExpression') return [
    ...environmentPaths(file, node.left, graph, root, aliases, seen, depth + 1),
    ...environmentPaths(file, node.right, graph, root, aliases, seen, depth + 1),
  ];
  if (node.type === 'SequenceExpression') {
    const expressions = node.expressions || [];
    return expressions.length ? environmentPaths(file, expressions[expressions.length - 1], graph, root, aliases, seen, depth + 1) : [];
  }
  if (node.type === 'AssignmentExpression') {
    if (node.operator === '=') return environmentPaths(file, node.right, graph, root, aliases, seen, depth + 1);
    if (['||=', '&&=', '??='].includes(node.operator)) return [
      ...environmentPaths(file, node.left, graph, root, aliases, seen, depth + 1),
      ...environmentPaths(file, node.right, graph, root, aliases, seen, depth + 1),
    ];
    return [];
  }
  if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
    const callee = unwrap(node.callee) || node.callee;
    if (callee.type === 'Identifier' && callee.name === 'structuredClone') {
      return environmentPaths(file, node.arguments?.[0], graph, root, aliases, seen, depth + 1);
    }
    if (isObjectMethod(callee, 'freeze')) {
      return environmentPaths(file, node.arguments?.[0], graph, root, aliases, seen, depth + 1);
    }
    if (isObjectMethod(callee, 'assign')) {
      return (node.arguments || []).flatMap((argument: Node, index: number) =>
        index === 0 && potentialSource(file, argument, 'env', graph, root, aliases) ? []
          : environmentPaths(file, argument, graph, root, aliases, seen, depth + 1));
    }
    if (callee.type === 'MemberExpression' && callee.object?.name === 'JSON' && memberName(callee) === 'parse') {
      const inner = unwrap(node.arguments?.[0]);
      if (inner?.type === 'CallExpression' && inner.callee?.object?.name === 'JSON' && memberName(inner.callee) === 'stringify') {
        return environmentPaths(file, inner.arguments?.[0], graph, root, aliases, seen, depth + 1);
      }
    }
  }
  const evaluated = evalExpr(file, node, graph, root, aliases, makeContext(), depth + 1);
  return evaluated.values.flatMap((item) => item.kind === 'env' ? [[]]
    : item.kind === 'object' || item.kind === 'array'
      ? environmentPaths(item.file, item.node, graph, root, aliases, seen, depth + 1) : []);
}

export function mayBeProcessSource(file: Info, original: Node | undefined, seen = new Set<Binding>(), depth = 0): boolean {
  const node = original && (unwrap(original) || original);
  if (isNonEnvironmentLiteral(node)) return false;
  if (depth > MAX_DEPTH) { markTruncated(file); return false; }
  if (!node) return false;
  if (node.type === 'Identifier') {
    const binding = resolveBinding(file, node);
    if (!binding) return node.name === 'process';
    if (seen.has(binding)) { markCycleTruncated(file, true); return false; }
    if (binding.kind === 'import' &&
      (binding.importSource === 'process' || binding.importSource === 'node:process') &&
      (binding.importName === 'default' || binding.importName === '*')) return true;
    if (isProcessType(file, bindingType(file, binding))) return true;
    if (binding.kind === 'variable' && binding.init) {
      seen.add(binding);
      try { return mayBeProcessSource(file, binding.init, seen, depth + 1); }
      finally { seen.delete(binding); }
    }
    return false;
  }
  if ((node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') &&
    (node.object?.name === 'global' || node.object?.name === 'globalThis') && !resolveBinding(file, node.object)) {
    return memberName(node) === 'process';
  }
  if ((node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') &&
    node.object?.name === 'globalThis' && !resolveBinding(file, node.object) && node.computed &&
    unwrap(node.property)?.type === 'StringLiteral' && unwrap(node.property)?.value === 'process') return true;
  if ((node.type === 'CallExpression' || node.type === 'OptionalCallExpression') &&
    unwrap(node.callee)?.type === 'Identifier' && unwrap(node.callee)?.name === 'require') {
    return ['process', 'node:process'].includes(node.arguments?.[0]?.value);
  }
  if ((node.type === 'CallExpression' || node.type === 'OptionalCallExpression') &&
    unwrap(node.callee)?.type === 'Import') return ['process', 'node:process'].includes(node.arguments?.[0]?.value);
  if (node.type === 'AwaitExpression') return mayBeProcessSource(file, node.argument, seen, depth + 1);
  if (node.type === 'ImportExpression') return node.source?.value === 'process' || node.source?.value === 'node:process';
  return false;
}

function functionMayReturnEnvironment(
  file: Info,
  fn: Node,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  seen: Set<Binding>,
  depth: number,
): boolean {
  if (!fn.body) return false;
  if (depth > MAX_DEPTH) { markTruncated(file); return false; }
  const cached = file.state.reference ? undefined : readFlowCache(file, file.functionEnvReturnCache.get(fn), depth);
  if (cached !== undefined) return cached;
  const identity = file.abs + ':' + fn.start;
  const activeIndex = file.state.functionEnvReturnActive.get(identity);
  if (activeIndex !== undefined) {
    markCycleTruncated(file, true);
    for (const frame of file.state.functionEnvReturnStack.slice(activeIndex)) file.state.functionEnvReturnCycle.set(frame.key, frame);
    return false;
  }
  file.state.functionEnvReturnActive.set(identity, file.state.functionEnvReturnStack.length);
  file.state.functionEnvReturnStack.push({ file, fn, key: identity });
  const mark = markCacheState(file);
  let found = false;
  try {
    if (fn.body.type !== 'BlockStatement') {
      found = mayBeEnvironmentSource(file, fn.body, graph, root, aliases, seen, depth + 1);
    } else {
      const pending = [fn.body];
      while (pending.length && !found) {
        const node = pending.pop()!;
        if (node !== fn.body && isFunction(node)) continue;
        if (node.type === 'ReturnStatement' && node.argument &&
          mayBeEnvironmentSource(file, node.argument, graph, root, aliases, seen, depth + 1)) {
          found = true;
          continue;
        }
        pushChildren(node, file.visitorKeys, pending);
      }
    }
  } finally {
    file.state.functionEnvReturnStack.pop();
    file.state.functionEnvReturnActive.delete(identity);
    if (!file.state.functionEnvReturnCycle.has(identity) && !file.state.reference && (found || seen.size === 0)) {
      const entry = makeFlowCache(file, found, depth, mark);
      if (entry) file.functionEnvReturnCache.set(fn, entry);
    }
    if (!file.state.functionEnvReturnStack.length) {
      file.state.functionEnvReturnCycle.clear();
    }
  }
  return found;
}

function enclosingClassNode(file: Info, node: Node): Node | undefined {
  let current: Node | undefined = parentOf(file, node);
  while (current) {
    if (current.type === 'ClassDeclaration' || current.type === 'ClassExpression') return current;
    current = parentOf(file, current);
  }
  return undefined;
}

export type SourceKind = 'process' | 'env' | 'config';

function thenCallbackSource(file: Info, binding: Binding, graph: Map<string, Info>, root: string, aliases: AliasConfig): Value[] {
  const fn = binding.parameter?.fn;
  const call = fn && parentOf(file, fn);
  const callee = call && (call.type === 'CallExpression' || call.type === 'OptionalCallExpression')
    ? unwrap(call.callee) || call.callee : undefined;
  if (!callee || (callee.type !== 'MemberExpression' && callee.type !== 'OptionalMemberExpression') ||
    memberName(callee) !== 'then' || !(call.arguments || []).includes(fn)) return [];
  return evalExpr(file, callee.object, graph, root, aliases, makeContext()).values;
}

function callbackParameterEnvironment(
  file: Info,
  binding: Binding,
  kind: SourceKind,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  seenBindings: Set<Binding>,
  seenNodes: Set<Node>,
): boolean {
  const values = thenCallbackSource(file, binding, graph, root, aliases);
  const path = binding.path;
  if (kind === 'process') return false;
  for (const value of values) {
    if (value.kind === 'process' && path.length === 1) {
      const key = path[0].key && evalExpr(file, path[0].key, graph, root, aliases, makeContext()).values.map(valueString);
      if (path[0].kind === 'object' && key?.includes('env')) return true;
    }
    if (value.kind === 'module' && path.length === 1) {
      const key = path[0].key && evalExpr(file, path[0].key, graph, root, aliases, makeContext()).values.map(valueString);
      const exportName = key?.find((item: string | undefined): item is string => typeof item === 'string');
      if (!exportName) continue;
      const exported = resolveExport(value.file, exportName, graph, root, aliases);
      if (exported?.binding && potentialSource(exported.file, exported.binding.node, kind, graph, root, aliases, seenBindings, seenNodes)) return true;
      if (exported?.node && potentialSource(exported.file, exported.node, kind, graph, root, aliases, seenBindings, seenNodes)) return true;
    }
  }
  return false;
}

function callbackMemberEnvironment(
  file: Info,
  binding: Binding,
  property: string,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  seenBindings: Set<Binding>,
  seenNodes: Set<Node>,
): boolean {
  for (const value of thenCallbackSource(file, binding, graph, root, aliases)) {
    if (value.kind === 'process' && property === 'env') return true;
    if (value.kind === 'module') {
      const exported = resolveExport(value.file, property, graph, root, aliases);
      if (exported?.binding && potentialSource(exported.file, exported.binding.node, 'env', graph, root, aliases, seenBindings, seenNodes)) return true;
      if (exported?.node && potentialSource(exported.file, exported.node, 'env', graph, root, aliases, seenBindings, seenNodes)) return true;
    }
  }
  return false;
}

function isCurrent<T>(file: Info, entry: FlowCache<T> | undefined): entry is FlowCache<T> {
  return entry !== undefined && entry.version === file.state.flowVersion;
}

function sourceCache(file: Info, kind: SourceKind, followParameterCalls: boolean): WeakMap<Node, FlowCache<boolean>> {
  if (kind === 'process') return followParameterCalls ? file.potentialProcessFlow : file.potentialProcess;
  if (kind === 'env') return followParameterCalls ? file.potentialEnvFlow : file.potentialEnv;
  return followParameterCalls ? file.potentialConfigFlow : file.potentialConfig;
}

export function configServiceImport(file: Info, node: Node): boolean {
  const target = unwrap(node) || node;
  if (!target || target.type !== 'Identifier') return false;
  const binding = resolveBinding(file, target);
  return binding?.kind === 'import' && binding.importSource === '@nestjs/config' && binding.importName === 'ConfigService';
}

export function factoryConfigParameter(file: Info, fn: Node, index: number): boolean {
  const factory = parentOf(file, fn);
  if (factory?.type !== 'ObjectProperty' || (factory.key?.name || factory.key?.value) !== 'useFactory') return false;
  const object = parentOf(file, factory);
  if (object?.type !== 'ObjectExpression') return false;
  const inject = (object.properties || []).find((property: Node) =>
    property.type === 'ObjectProperty' && (property.key?.name || property.key?.value) === 'inject');
  const elements = unwrap(inject?.value)?.elements;
  return !!elements?.[index] && configServiceImport(file, elements[index]);
}

export function returnsSource(
  fn: { file: Info; node: Node },
  kind: SourceKind,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  seen: Set<Binding>,
): boolean {
  const body = fn.node.body;
  if (!body) return false;
  const state = fn.file.state;
  const flowVersion = state.flowVersion;
  const sourceCycleVersion = state.sourceCycleVersion;
  const evalCycleVersion = state.cycleVersion;
  const truncationVersion = state.truncationVersion;
  const identity = functionKey(fn) + ':' + kind;
  const cached = fn.file.state.reference ? undefined : fn.file.returnSourceCache.get(fn.node)?.get(kind);
  if (isCurrent(fn.file, cached)) return cached.value;
  const activeIndex = state.returnSourceActive.get(identity);
  if (activeIndex !== undefined) {
    for (const cycle of state.returnSourceStack.slice(activeIndex)) state.returnSourceCycle.add(cycle);
    state.returnSourceCycle.add(identity);
    markCycleTruncated(fn.file, true);
    return false;
  }
  state.returnSourceActive.set(identity, state.returnSourceStack.length);
  state.returnSourceStack.push(identity);
  let found = false;
  try {
    if (body.type !== 'BlockStatement') found = potentialSource(fn.file, body, kind, graph, root, aliases, seen);
    else {
      const pending = [body];
      while (pending.length && !found) {
        const node = pending.pop()!;
        if (node !== body && isFunction(node)) continue;
        if (node.type === 'ReturnStatement' && node.argument && potentialSource(fn.file, node.argument, kind, graph, root, aliases, seen)) {
          found = true;
          continue;
        }
        pushChildren(node, fn.file.visitorKeys, pending);
      }
    }
  } finally {
    state.returnSourceStack.pop();
    state.returnSourceActive.delete(identity);
    if (!state.reference && flowVersion === state.flowVersion && truncationVersion === state.truncationVersion && (found || (!state.returnSourceCycle.has(identity) && seen.size === 0 &&
      sourceCycleVersion === state.sourceCycleVersion && evalCycleVersion === state.cycleVersion))) {
      let values = fn.file.returnSourceCache.get(fn.node);
      if (!values) { values = new Map(); fn.file.returnSourceCache.set(fn.node, values); }
      values.set(kind, { version: flowVersion, value: found });
    }
    if (!state.returnSourceStack.length) state.returnSourceCycle.clear();
  }
  return found;
}

export function potentialSource(
  file: Info,
  original: Node | undefined,
  kind: SourceKind,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  seenBindings = new Set<Binding>(),
  seenNodes = new Set<Node>(),
  followParameterCalls = false,
): boolean {
  if (!original) return false;
  const node = unwrap(original) || original;
  if (isNonEnvironmentLiteral(node)) return false;
  const identifierBinding = node.type === 'Identifier' ? resolveBinding(file, node) : undefined;
  const cacheContextFree = !seenBindings.size && !seenNodes.size;
  const cacheable = !file.state.reference;
  const bindingCacheKey = kind + ':' + (followParameterCalls ? '1' : '0');
  const flowVersion = file.state.flowVersion;
  const cycleVersion = file.state.sourceCycleVersion;
  const evalCycleVersion = file.state.cycleVersion;
  const truncationVersion = file.state.truncationVersion;
  if (cacheable) {
    if (identifierBinding && cacheContextFree) {
      const cached = file.state.sourceBindingValues.get(identifierBinding)?.get(bindingCacheKey);
      if (isCurrent(file, cached)) return cached.value;
    }
    const known = sourceCache(file, kind, followParameterCalls).get(node);
    if (isCurrent(file, known) && (known.value || cacheContextFree)) return known.value;
  }
  if (seenNodes.has(node)) { markCycleTruncated(file, true); return false; }
  seenNodes.add(node);
  let visitedBinding: Binding | undefined;
  let found = false;
  if (isFunction(node) && (kind === 'env' || kind === 'process')) found = returnsSource({ file, node }, kind, graph, root, aliases, seenBindings);
  else if (node.type === 'Identifier') {
    const binding = resolveBinding(file, node);
    if (!binding) found = kind === 'process' && node.name === 'process';
    else if (seenBindings.has(binding)) { markCycleTruncated(file, true); found = false; }
    else {
      seenBindings.add(binding);
      visitedBinding = binding;
      if (file.state.flowBindings.get(kind)?.has(binding)) found = true;
      if (!found && binding.kind === 'import') {
        if (binding.importSource === 'process' || binding.importSource === 'node:process') {
          found = kind === 'process' ? binding.importName === 'default' || binding.importName === '*'
            : kind === 'env' && binding.importName === 'env';
        } else if (binding.importSource && kind === 'env') {
          const targetPath = resolveSpecifier(root, file.abs, binding.importSource, aliases, file.state);
          const importedName = binding.importName === '*' ? '' : binding.importName || 'default';
          if (targetPath && importedName && file.state.environmentExports.has(targetPath + '\0' + importedName)) {
            const target = graph.get(targetPath) || file.state.ensureFile?.(targetPath);
            const exported = target && resolveExport(target, importedName, graph, root, aliases);
            if (exported?.binding) {
              const flowedPaths = exported.file.state.environmentPaths.get(exported.binding);
              found = exported.file.state.flowBindings.get('env')?.has(exported.binding) === true || !!flowedPaths?.length ||
                potentialSource(exported.file, exported.binding.node, kind, graph, root, aliases, seenBindings, seenNodes);
            }
            else if (exported?.node) found = potentialSource(exported.file, exported.node, kind, graph, root, aliases, seenBindings, seenNodes);
            else found = true;
          }
        }
      }
      const annotation = bindingType(file, binding);
      if (binding.kind === 'parameter' && kind === 'env' &&
        callbackParameterEnvironment(file, binding, kind, graph, root, aliases, seenBindings, seenNodes)) found = true;
      if (!found && binding.kind === 'parameter' && kind === 'env' && binding.path.length &&
        typePathIsEnvironment(file, annotation, binding.path.map((item) => item.key?.name || item.key?.value || '*'), root, graph, aliases)) found = true;
      if (!found && kind === 'env') found = binding.path.length === 0 && isEnvironmentType(file, annotation);
      if (!found && kind === 'process') found = binding.path.length === 0 && isProcessType(file, annotation);
      if (!found && kind === 'config') found = isConfigType(file, annotation);
      if (!found && binding.kind === 'parameter') {
        if (kind === 'config' && binding.parameter && factoryConfigParameter(file, binding.parameter.fn, binding.parameter.index)) found = true;
        if (!found && kind === 'env') {
          const callback = callbackParameterValues(file, binding, graph, root, aliases, makeContext(), 1);
          found = callback.values.some((value) => value.kind === 'env');
        }
        for (const fallback of binding.defaults) {
          if (found) break;
          if (fallback.path.length) {
            const initial = evalExpr(file, fallback.node, graph, root, aliases, makeContext());
            const values = extractPath(initial.values, fallback.path, file, graph, root, aliases, makeContext(), 1);
            found = values.some((value) => value.kind === kind);
          } else found = potentialSource(file, fallback.node, kind, graph, root, aliases, seenBindings, seenNodes);
        }
      }
      if (!found && binding.kind === 'variable' && binding.copy && !binding.changed) {
        found = potentialSource(file, binding.copy, kind, graph, root, aliases, seenBindings, seenNodes, followParameterCalls);
      }
      if (!found && binding.kind === 'variable' && binding.init) {
        if (binding.path.length) {
          if (kind === 'env') {
            const source = evalExpr(file, binding.init, graph, root, aliases, makeContext());
            const values = extractPath(source.values, binding.path, file, graph, root, aliases, makeContext(), 1);
            found = values.some((value) => value.kind === 'env');
          }
          const first = binding.path[0];
          const firstKey = first?.key && evalExpr(file, first.key, graph, root, aliases, makeContext()).values.map(valueString);
          if (!found && kind === 'config' && first?.kind === 'object' && typeof firstKey?.[0] === 'string' &&
            (unwrap(binding.init) || binding.init).type === 'ThisExpression') {
            const cls = enclosingClass(file, binding.init);
            const property = cls && findClassProperty(file, cls, firstKey[0]);
            found = !!property?.typeAnnotation && isConfigType(file, property.typeAnnotation);
          }
        } else found = potentialSource(file, binding.init, kind, graph, root, aliases, seenBindings, seenNodes, followParameterCalls);
      }
      if (!found && binding.kind === 'function' && binding.init && (kind === 'env' || kind === 'process')) {
        found = returnsSource({ file, node: binding.init }, kind, graph, root, aliases, seenBindings);
      }
    }
  } else if (node.type === 'ThisExpression' && kind === 'config') {
    const cls = enclosingClass(file, node);
    found = !!cls && (cls.body?.body || []).some((member: Node) => {
      const key = member.key?.name || member.key?.value;
      const property = key && findClassProperty(file, cls, key);
      return key && property?.typeAnnotation && isConfigType(file, property.typeAnnotation);
    });
  } else if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
    const object = unwrap(node.object) || node.object;
    const name = memberName(node);
    const objectBinding = object.type === 'Identifier' ? resolveBinding(file, object) : undefined;
    const importIsNamespace = (binding: Binding | undefined): boolean => {
      if (!binding) return false;
      if (binding.kind === 'import') return binding.importName === '*';
      if (binding.kind !== 'variable' || !binding.init) return false;
      const init = unwrap(binding.init) || binding.init;
      if ((init.type === 'CallExpression' || init.type === 'OptionalCallExpression') &&
        (unwrap(init.callee) || init.callee)?.type === 'Identifier' &&
        (unwrap(init.callee) || init.callee).name === 'require') return true;
      return init.type === 'Identifier' && importIsNamespace(resolveBinding(file, init));
    };
    const objectIsModule = importIsNamespace(objectBinding);
    const scalarEnvironmentProperty = kind === 'env' && name !== 'env' &&
      !objectIsModule && mayBeEnvironmentSource(file, node.object, graph, root, aliases);
    if (scalarEnvironmentProperty) {
      found = false;
    } else {
    if (kind === 'env' && flowedEnvironmentMember(file, node)) found = true;
    if (!found && kind === 'env' && object.type === 'Identifier') {
      const receiverBinding = resolveBinding(file, object);
      if (receiverBinding?.kind === 'parameter') {
        found = callbackMemberEnvironment(file, receiverBinding, name, graph, root, aliases, seenBindings, seenNodes);
      }
    }
    if (kind === 'env' && object.type === 'MetaProperty' && object.meta?.name === 'import' && name === 'env') found = true;
    else if (kind === 'process' && object.type === 'Identifier' &&
      (object.name === 'global' || object.name === 'globalThis') && !resolveBinding(file, object) && name === 'process') found = true;
    else if (kind === 'env' && name === 'env' && potentialSource(file, node.object, 'process', graph, root, aliases, seenBindings, seenNodes, followParameterCalls)) found = true;
    else if (kind === 'env' && hasEnvironmentPropertyType(file, node.object, name, graph, root, aliases)) found = true;
    else if ((kind === 'config' || kind === 'env') && object.type === 'ThisExpression') {
      if (kind === 'env' && thisTypeHasEnvironmentProperty(file, node, name, root, graph, aliases)) found = true;
      if (!found) {
        const cls = enclosingClass(file, node);
        const property = cls && findClassProperty(file, cls, name);
        if (kind === 'config') found = !!property?.typeAnnotation && isConfigType(file, property.typeAnnotation);
        else if (cls && classPropertyIsEnvironment(file, cls, property, name, graph, root, aliases, seenBindings, seenNodes)) found = true;
        else if (property?.typeAnnotation && isEnvironmentType(file, property.typeAnnotation)) found = true;
        else {
          const value = property?.type === 'AssignmentPattern' ? property.right : property?.value;
          found = !!value && potentialSource(file, value, 'env', graph, root, aliases, seenBindings, seenNodes, followParameterCalls);
        }
      }
    }
    if (!found && kind === 'env' && name === 'env' && environmentCandidate(file, node.object, graph, root, aliases)) {
      found = evalExpr(file, node, graph, root, aliases, makeContext(), 0).values.some((value) => value.kind === 'env');
    }
    if (!found && kind === 'env' && object.type === 'Identifier' && resolveBinding(file, object)?.kind === 'class') {
      found = evalExpr(file, node, graph, root, aliases, makeContext(), 0).values.some((value) => value.kind === 'env');
    }
    if (!found && kind === 'env' &&
      (object.type === 'Identifier' || object.type === 'ObjectExpression' || object.type === 'ArrayExpression') &&
      environmentCandidate(file, object, graph, root, aliases)) {
      found = evalExpr(file, node, graph, root, aliases, makeContext()).values.some((value) => value.kind === 'env');
    }
    if (!found && kind === 'env' && object.type === 'Identifier') {
      const objectBinding = resolveBinding(file, object);
      if (objectBinding && (objectBinding.kind === 'class' ||
        knownEnvironmentImportMember(file, object, name, root, aliases) ||
        (objectBinding.kind === 'variable' && (objectBinding.init?.type === 'ObjectExpression' || isRequireCall(objectBinding.init))) ||
        bindingType(file, objectBinding))) {
        found = evalExpr(file, node, graph, root, aliases, makeContext()).values.some((value) => value.kind === 'env');
      }
    }
    if (!found && kind === 'env' && (object.type === 'CallExpression' || object.type === 'OptionalCallExpression')) {
      found = evalExpr(file, node, graph, root, aliases, makeContext()).values.some((value) => value.kind === 'env');
    }
    }
  } else if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
    const callee = unwrap(node.callee) || node.callee;
    if (kind === 'env' && (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') &&
      memberName(callee) === 'valueOf' && potentialSource(file, callee.object, 'env', graph, root, aliases, seenBindings, seenNodes, followParameterCalls)) found = true;
    if (kind === 'env' && callee.type === 'Identifier') {
      const binding = resolveBinding(file, callee);
      if (binding?.kind === 'import' && binding.importSource === 'vite' && binding.importName === 'loadEnv') found = true;
    }
    if (kind === 'process' && callee.type === 'Identifier' && callee.name === 'require' &&
      (node.arguments?.[0]?.value === 'process' || node.arguments?.[0]?.value === 'node:process')) found = true;
    if (kind === 'process' && callee.type === 'Import' &&
      (node.arguments?.[0]?.value === 'process' || node.arguments?.[0]?.value === 'node:process')) found = true;
    if (kind === 'config' && (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') &&
      ['get', 'resolve'].includes(memberName(callee)) && configServiceImport(file, node.arguments?.[0])) found = true;
    if (kind === 'env' && callee.type === 'Identifier' && callee.name === 'structuredClone') {
      found = potentialSource(file, node.arguments?.[0], 'env', graph, root, aliases, seenBindings, seenNodes);
    }
    if (kind === 'env' && isObjectMethod(callee, 'freeze')) {
      found = potentialSource(file, node.arguments?.[0], 'env', graph, root, aliases, seenBindings, seenNodes, followParameterCalls);
    }
    if (kind === 'env' && isObjectMethod(callee, 'assign')) {
      const args = node.arguments || [];
      const writesIntoEnv = args.length > 0 && potentialSource(file, args[0], 'env', graph, root, aliases, seenBindings, seenNodes);
      found = !writesIntoEnv && args.slice(1).some((argument: Node) =>
        potentialSource(file, argument, 'env', graph, root, aliases, seenBindings, seenNodes));
    }
    if (kind === 'env' && callee.type === 'MemberExpression' && callee.object?.name === 'JSON' && memberName(callee) === 'parse') {
      const inner = unwrap(node.arguments?.[0]);
      if (inner?.type === 'CallExpression' && inner.callee?.object?.name === 'JSON' && memberName(inner.callee) === 'stringify') {
        found = potentialSource(file, inner.arguments?.[0], 'env', graph, root, aliases, seenBindings, seenNodes);
      }
    }
    if (!found && (kind === 'env' || kind === 'process') && callResultCanCarrySource(file, node)) {
      let directCallee = callee.type === 'Identifier' || isFunction(callee) ||
        ((callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') &&
          (callee.object?.type === 'ThisExpression' || (callee.object?.type === 'Identifier' &&
            (resolveBinding(file, callee.object)?.kind === 'import' || isRequireCall(resolveBinding(file, callee.object)?.init)))));
      if (directCallee) {
        for (const target of functionFromExpression(file, callee, graph, root, aliases)) {
          if (returnsSource(target, kind, graph, root, aliases, seenBindings)) { found = true; break; }
        }
      }
    }
  } else if (node.type === 'ConditionalExpression') {
    found = potentialSource(file, node.consequent, kind, graph, root, aliases, seenBindings, seenNodes, followParameterCalls) ||
      potentialSource(file, node.alternate, kind, graph, root, aliases, seenBindings, seenNodes, followParameterCalls);
  } else if (node.type === 'LogicalExpression') {
    found = potentialSource(file, node.left, kind, graph, root, aliases, seenBindings, seenNodes, followParameterCalls) ||
      potentialSource(file, node.right, kind, graph, root, aliases, seenBindings, seenNodes, followParameterCalls);
  } else if (node.type === 'SequenceExpression') {
    const expressions = node.expressions || [];
    found = expressions.length > 0 && potentialSource(file, expressions[expressions.length - 1], kind, graph, root, aliases, seenBindings, seenNodes, followParameterCalls);
  } else if (node.type === 'AssignmentExpression') {
    if (node.operator === '=') found = potentialSource(file, node.right, kind, graph, root, aliases, seenBindings, seenNodes, followParameterCalls);
    else if (['||=', '&&=', '??='].includes(node.operator)) found =
      potentialSource(file, node.left, kind, graph, root, aliases, seenBindings, seenNodes, followParameterCalls) ||
      potentialSource(file, node.right, kind, graph, root, aliases, seenBindings, seenNodes, followParameterCalls);
  } else if (node.type === 'AwaitExpression') {
    found = potentialSource(file, node.argument, kind, graph, root, aliases, seenBindings, seenNodes, followParameterCalls);
  } else if (node.type === 'ObjectExpression' && kind === 'env') {
    found = (node.properties || []).some((property: Node) => property.type === 'SpreadElement' &&
      potentialSource(file, property.argument, 'env', graph, root, aliases, seenBindings, seenNodes, followParameterCalls));
  } else if (node.type === 'ImportExpression' && kind === 'process') {
    found = node.source?.type === 'StringLiteral' && ['process', 'node:process'].includes(node.source.value);
  }
  if (visitedBinding) seenBindings.delete(visitedBinding);
  seenNodes.delete(node);
  if (cacheable && flowVersion === file.state.flowVersion && truncationVersion === file.state.truncationVersion && (found || (cacheContextFree && cycleVersion === file.state.sourceCycleVersion &&
    evalCycleVersion === file.state.cycleVersion))) {
    const cached = { version: file.state.flowVersion, value: found };
    sourceCache(file, kind, followParameterCalls).set(node, cached);
    if (identifierBinding && cacheContextFree) {
      let values = file.state.sourceBindingValues.get(identifierBinding);
      if (!values) { values = new Map(); file.state.sourceBindingValues.set(identifierBinding, values); }
      values.set(bindingCacheKey, cached);
    }
  }
  return found;
}

function callResultCanCarrySource(file: Info, original: Node): boolean {
  let current = original;
  let parent = parentOf(file, current);
  while (parent && ['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'ParenthesizedExpression',
    'AwaitExpression', 'ConditionalExpression', 'LogicalExpression', 'SequenceExpression'].includes(parent.type)) {
    if ((parent.type === 'ConditionalExpression' && parent.test === current) ||
      (parent.type === 'SequenceExpression' && parent.expressions?.[parent.expressions.length - 1] !== current)) return false;
    current = parent;
    parent = parentOf(file, current);
  }
  if (!parent) return false;
  if ((parent.type === 'ArrowFunctionExpression' || parent.type === 'FunctionExpression') && parent.body === current) return true;
  if ((parent.type === 'MemberExpression' || parent.type === 'OptionalMemberExpression') && parent.object === current) return true;
  if ((parent.type === 'VariableDeclarator' && parent.init === current) ||
    (parent.type === 'AssignmentPattern' && parent.right === current) ||
    (parent.type === 'AssignmentExpression' && parent.right === current) ||
    (parent.type === 'ReturnStatement' && parent.argument === current) ||
    (parent.type === 'ExportDefaultDeclaration' && parent.declaration === current) ||
    (parent.type === 'ObjectProperty' && parent.value === current) ||
    parent.type === 'ArrayExpression' || parent.type === 'SpreadElement') return true;
  if ((parent.type === 'CallExpression' || parent.type === 'OptionalCallExpression' || parent.type === 'NewExpression') &&
    parent.arguments?.includes(current)) return true;
  if ((parent.type === 'ConditionalExpression' && parent.test !== current) || parent.type === 'LogicalExpression') return true;
  if (parent.type === 'SequenceExpression' && parent.expressions?.[parent.expressions.length - 1] === current) return true;
  return false;
}

function classPropertyIsEnvironment(
  file: Info,
  cls: Node,
  property: Node | undefined,
  name: string,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  seenBindings: Set<Binding>,
  seenNodes: Set<Node>,
  seenClasses = new Set<string>(),
): boolean {
  const identity = file.abs + ':' + cls.start;
  if (seenClasses.has(identity)) { markCycleTruncated(file, true); return false; }
  seenClasses.add(identity);
  try {
  const target = property || findClassProperty(file, cls, name);
  const identifier = target && (target.type === 'AssignmentPattern' ? target.left : target.parameter || target);
  const binding = identifier?.type === 'Identifier' ? resolveBinding(file, identifier) : undefined;
  if (binding && (file.state.flowBindings.get('env')?.has(binding) || hasDirectEnvironmentPath(file, binding))) return true;
  const annotation = target?.typeAnnotation || identifier?.typeAnnotation;
  if (annotation && isEnvironmentType(file, annotation)) return true;
  const value = target?.type === 'AssignmentPattern' ? target.right : target?.value;
  if (value && potentialSource(file, value, 'env', graph, root, aliases, seenBindings, seenNodes)) return true;
  for (const member of cls.body?.body || []) {
    if ((member.key?.name || member.key?.value) !== 'constructor' || !member.body) continue;
    const pending = [member.body];
    while (pending.length) {
      const current = pending.pop();
      if (!current || (current !== member.body && isFunction(current))) continue;
      if (current.type === 'AssignmentExpression' && current.operator === '=' &&
        (current.left?.type === 'MemberExpression' || current.left?.type === 'OptionalMemberExpression') &&
        current.left.object?.type === 'ThisExpression' && memberName(current.left) === name &&
        potentialSource(file, current.right, 'env', graph, root, aliases, seenBindings, seenNodes)) return true;
      pushChildren(current, file.visitorKeys, pending);
    }
  }
  if (target?.kind === 'get' && returnsSource({ file, node: target }, 'env', graph, root, aliases, seenBindings)) return true;
  const parents = cls.superClass ? evalExpr(file, cls.superClass, graph, root, aliases, makeContext()).values
    .filter((value): value is Extract<Value, { kind: 'class' }> => value.kind === 'class') : [];
  return parents.some((superclass) => classPropertyIsEnvironment(superclass.file, superclass.node,
    findClassProperty(superclass.file, superclass.node, name), name, graph, root, aliases, seenBindings, seenNodes, seenClasses));
  } finally {
    seenClasses.delete(identity);
  }
}

function flowedEnvironmentMember(file: Info, node: Node): boolean {
  const properties: string[] = [];
  let current = node;
  while (current?.type === 'MemberExpression' || current?.type === 'OptionalMemberExpression') {
    const name = memberName(current);
    if (!name) return false;
    properties.unshift(name);
    current = unwrap(current.object) || current.object;
  }
  if (current?.type !== 'Identifier') return false;
  const binding = resolveBinding(file, current);
  const paths = binding && file.state.environmentPaths.get(binding);
  return !!paths?.some((pathItem) => pathItem.length === properties.length &&
    pathItem.every((item, index) => item === properties[index]));
}

function hasDirectEnvironmentPath(file: Info, binding: Binding): boolean {
  return file.state.environmentPaths.get(binding)?.some((item) => item.length === 0) || false;
}

function containsEnvironment(file: Info, node: Node, graph: Map<string, Info>, root: string, aliases: AliasConfig,
  seenBindings = new Set<Binding>()): boolean {
  const normalized = unwrap(node) || node;
  if (isNonEnvironmentLiteral(normalized)) return false;
  const contextFree = seenBindings.size === 0;
  const cacheable = !file.state.reference;
  if (cacheable) {
    const cached = file.containsEnvironmentCache.get(normalized);
    const value = readFlowCache(file, cached, 0);
    if (value !== undefined && (value || contextFree)) return value;
  }
  const mark = markCacheState(file);
  const active = new Set<Node>();
  const inspect = (owner: Info, expression: Node | undefined, depth: number): boolean => {
    if (!expression) return false;
    const current = unwrap(expression) || expression;
    if (isNonEnvironmentLiteral(current)) return false;
    if (depth > MAX_DEPTH) { markTruncated(owner); return false; }
    const isContainer = current.type === 'ObjectExpression' || current.type === 'ArrayExpression' || current.type === 'NewExpression';
    const currentCacheable = isContainer && seenBindings.size === 0 && !owner.state.reference;
    if (currentCacheable) {
      const cached = owner.containsEnvironmentCache.get(current);
      const value = readFlowCache(owner, cached, depth);
      if (value !== undefined && (value || contextFree)) return value;
    }
    if (active.has(current)) { markCycleTruncated(owner, true); return false; }
    const nestedMark = markCacheState(owner);
    let found = false;
    if (current.type === 'ObjectExpression') {
      active.add(current);
      try {
        found = (current.properties || []).some((property: Node) => property.type === 'SpreadElement'
          ? inspect(owner, property.argument, depth + 1)
          : property.type === 'ObjectProperty' ? inspect(owner, property.value, depth + 1)
            : property.type === 'ObjectMethod' && property.kind === 'get'
              ? returnsSource({ file: owner, node: property }, 'env', graph, root, aliases, seenBindings) : false);
      } finally { active.delete(current); }
    } else if (current.type === 'ArrayExpression') {
      active.add(current);
      try {
        found = (current.elements || []).some((element: Node) => element &&
          inspect(owner, element.type === 'SpreadElement' ? element.argument : element, depth + 1));
      } finally { active.delete(current); }
    } else if (current.type === 'NewExpression') {
      active.add(current);
      try {
        if (['Map', 'Set'].includes(current.callee?.name)) found = (current.arguments || []).some((argument: Node) =>
          inspect(owner, argument.type === 'SpreadElement' ? argument.argument : argument, depth + 1));
        else found = instanceClasses(owner, current, graph, root, aliases).some((instance) =>
          (instance.node.body?.body || []).some((member: Node) => {
            if (member.type === 'ClassProperty' && !member.static && member.value) return inspect(instance.file, member.value, depth + 1);
            if (member.type === 'ClassMethod' && (member.key?.name || member.key?.value) === 'constructor') {
              return (member.params || []).some((parameter: Node) => {
                if (parameter.type !== 'TSParameterProperty') return false;
                const value = unwrap(parameter.parameter) || parameter.parameter;
                return value.type === 'AssignmentPattern' && inspect(instance.file, value.right, depth + 1);
              });
            }
            return false;
          }));
      } finally { active.delete(current); }
    } else found = environmentCandidate(owner, current, graph, root, aliases, seenBindings);
    if (currentCacheable && (found || contextFree)) {
      const entry = makeFlowCache(owner, found, depth, nestedMark);
      if (entry) owner.containsEnvironmentCache.set(current, entry);
    }
    return found;
  };
  const found = inspect(file, node, 0);
  if (cacheable && (found || contextFree)) {
    const entry = makeFlowCache(file, found, 0, mark);
    if (entry) file.containsEnvironmentCache.set(normalized, entry);
  }
  return found;
}

export function environmentCandidate(
  file: Info,
  original: Node | undefined,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  seen = new Set<Binding>(),
  depth = 0,
): boolean {
  if (!original) return false;
  const node = unwrap(original) || original;
  if (isNonEnvironmentLiteral(node)) return false;
  if (depth > MAX_DEPTH) { markTruncated(file); return false; }
  const contextFree = depth === 0 && seen.size === 0;
  const cacheable = !file.state.reference;
  if (cacheable) {
    const cached = file.environmentCandidateCache.get(node);
    const value = readFlowCache(file, cached, depth);
    if (value !== undefined && (value || contextFree)) return value;
  }
  const mark = markCacheState(file);
  const found = environmentCandidateUncached(file, node, graph, root, aliases, seen, depth);
  if (cacheable && (found || contextFree)) {
    const entry = makeFlowCache(file, found, depth, mark);
    if (entry) file.environmentCandidateCache.set(node, entry);
  }
  return found;
}

function environmentCandidateUncached(
  file: Info,
  original: Node | undefined,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  seen: Set<Binding>,
  depth: number,
): boolean {
  if (!original) return false;
  const node = unwrap(original) || original;
  if (isNonEnvironmentLiteral(node)) return false;
  if (depth > MAX_DEPTH) return false;
  if (node.type === 'Identifier') {
    const binding = resolveBinding(file, node);
    if (!binding) return false;
    if (seen.has(binding)) { markCycleTruncated(file, true); return false; }
    if (binding.kind === 'import') {
      if ((binding.importSource === 'process' || binding.importSource === 'node:process') && binding.importName === 'env') return true;
      if (binding.importSource) {
        const target = resolveSpecifier(root, file.abs, binding.importSource, aliases, file.state);
        if (target && file.state.environmentExports.has(target + '\0' + (binding.importName || 'default'))) return true;
      }
    }
    if (file.state.flowBindings.get('env')?.has(binding) || hasDirectEnvironmentPath(file, binding)) return true;
    if (binding.path.length) {
      const first = binding.path[0];
      const pathKey = first.key?.value ?? first.key?.name;
      if (first.kind === 'object' && !first.key) return environmentCandidate(file, binding.init, graph, root, aliases, seen, depth + 1);
      if (first.kind === 'object' && pathKey === 'env' && binding.path.length === 1 &&
        (isProcessType(file, bindingType(file, binding)) || mayBeProcessSource(file, binding.init))) return true;
      return false;
    }
    if (isEnvironmentType(file, bindingType(file, binding)) || file.state.flowBindings.get('env')?.has(binding) ||
      hasDirectEnvironmentPath(file, binding)) return true;
    seen.add(binding);
    try {
      if (binding.kind === 'parameter') return binding.defaults.some((value) =>
        environmentCandidate(file, value.node, graph, root, aliases, seen, depth + 1));
      if (binding.kind === 'variable') {
        return environmentCandidate(file, binding.copy || binding.init, graph, root, aliases, seen, depth + 1);
      }
      return false;
    } finally { seen.delete(binding); }
  }
  if (node.type === 'ObjectExpression' || node.type === 'ArrayExpression' ||
    node.type === 'NewExpression') {
    return containsEnvironment(file, node, graph, root, aliases, seen);
  }
  if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
    const object = unwrap(node.object) || node.object;
    const name = memberName(node);
    if (flowedEnvironmentMember(file, node)) return true;
    if (object.type === 'Identifier') {
      const binding = resolveBinding(file, object);
      if (binding?.kind === 'parameter' && callbackMemberEnvironment(file, binding, name, graph, root, aliases, seen, new Set())) return true;
    }
    if (object.type === 'MetaProperty' && object.meta?.name === 'import' && name === 'env') return true;
    if (name === 'env' && mayBeProcessSource(file, node.object)) return true;
    if (hasEnvironmentPropertyType(file, object, name, graph, root, aliases)) return true;
    if (object.type === 'Identifier') {
      const binding = resolveBinding(file, object);
      if (binding && (knownEnvironmentImportMember(file, object, name, root, aliases) || bindingType(file, binding))) {
        return evalExpr(file, node, graph, root, aliases, makeContext()).values.some((value) => value.kind === 'env');
      }
    }
    if ((object.type === 'Identifier' || object.type === 'ObjectExpression' || object.type === 'ArrayExpression') &&
      environmentCandidate(file, object, graph, root, aliases, seen, depth + 1)) {
      return evalExpr(file, node, graph, root, aliases, makeContext()).values.some((value) => value.kind === 'env');
    }
    return false;
  }
  if (node.type === 'ConditionalExpression') return environmentCandidate(file, node.consequent, graph, root, aliases, seen, depth + 1) ||
    environmentCandidate(file, node.alternate, graph, root, aliases, seen, depth + 1);
  if (node.type === 'LogicalExpression') return environmentCandidate(file, node.left, graph, root, aliases, seen, depth + 1) ||
    environmentCandidate(file, node.right, graph, root, aliases, seen, depth + 1);
  if (node.type === 'SequenceExpression') {
    const items = node.expressions || [];
    return items.length > 0 && environmentCandidate(file, items[items.length - 1], graph, root, aliases, seen, depth + 1);
  }
  if (node.type === 'AssignmentExpression') {
    if (node.operator === '=') return environmentCandidate(file, node.right, graph, root, aliases, seen, depth + 1);
    if (['||=', '&&=', '??='].includes(node.operator)) return environmentCandidate(file, node.left, graph, root, aliases, seen, depth + 1) ||
      environmentCandidate(file, node.right, graph, root, aliases, seen, depth + 1);
    return false;
  }
  if (node.type === 'AwaitExpression') return environmentCandidate(file, node.argument, graph, root, aliases, seen, depth + 1);
  if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
    const callee = unwrap(node.callee) || node.callee;
    return (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') &&
      memberName(callee) === 'valueOf' && environmentCandidate(file, callee.object, graph, root, aliases, seen, depth + 1);
  }
  return false;
}

function instanceClasses(file: Info, expression: Node, graph: Map<string, Info>, root: string, aliases: AliasConfig): Array<{ file: Info; node: Node }> {
  const callee = unwrap(expression.callee) || expression.callee;
  if (callee?.type !== 'Identifier') return [];
  const binding = resolveBinding(file, callee);
  if (!binding) return [];
  if (binding.kind === 'class' && binding.init) return [{ file, node: binding.init }];
  if (binding.kind === 'import' && binding.importSource) {
    const targetPath = resolveSpecifier(root, file.abs, binding.importSource, aliases, file.state);
    if (!targetPath) return [];
    let source = file.state.sources.get(targetPath);
    if (source === undefined) {
      try { source = fs.readFileSync(targetPath, 'utf8'); file.state.sources.set(targetPath, source); }
      catch { return []; }
    }
    if (!/(?:process|ProcessEnv|ImportMetaEnv|import\.meta)/i.test(source)) return [];
    const target = graph.get(targetPath) || file.state.ensureFile?.(targetPath);
    const exported = target && resolveExport(target, binding.importName || 'default', graph, root, aliases);
    const value = exported?.binding?.init || exported?.node;
    if (value && (value.type === 'ClassDeclaration' || value.type === 'ClassExpression')) return [{ file: exported!.file, node: value }];
  }
  return [];
}

