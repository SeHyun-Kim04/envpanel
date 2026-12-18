import * as fs from 'node:fs';
import * as path from 'node:path';
import type * as t from '@babel/types';
import { Project } from '../project';
import type { EnvCodeKey, EnvCodeSite, EnvScanResult, EnvUnknownRead } from '../types';
import type { AliasConfig } from './modules';
import type { BabelParser, Binding, CallSite, CandidateResult, Context, ExportTarget, FallbackSite, FileAst, Info, Node, ReadKind, ScanState, UnaccountedSite, Value } from './types';
import { CALL_KEY, CALL_NAME, KEY_NAME, MAX_DEPTH, MAX_VALUES, createScanState } from './types';
import { compareText, readFiles, toDisplayPath } from './files';
import { infoFor, isFunction, isObjectMethod, lineOf, memberName, nodesOf, parentOf, pushChildren, resolveBinding, sourceText, unwrap, walkChildren, parseSource } from './parse';
import { arrayElements, bindingType, bounded, childContext, concatResults, contextHasValues, contextValue, evalBinding, evalExpr, explicitObjectProperty, extractPath, isNonEnvironmentLiteral, makeContext, makeFlowCache, markCacheState, markCycleTruncated, markTruncated, objectProperties, propertyCandidates, readFlowCache, unknownValue, valueString } from './values';
import { getImportBinding, moduleFor, readAliasConfig, resolveSpecifier } from './modules';
import { callHasUnknownParameter, callSitesComplete, callSitesFor, dependsOnParameter, enclosingFunction, findCallsToFunction, functionFromExpression, functionKey, indexCallSites, inheritedCallContexts, normalizeInvocation, parameterIndexForExpression, valuesForCall } from './calls';
import { formatScanReport, scanPassed } from './report';
import { configServiceImport, environmentCandidate, environmentPaths, factoryConfigParameter, isConfigType, isEnvironmentType, isProcessType, mayBeEnvironmentSource, mayBeProcessSource, potentialSource, returnsSource, typePathIsEnvironment } from './sources';
import { analyzeSchemas } from './schemas';

export { formatScanReport, scanPassed };

const trackedPropertyAssignments = new WeakMap<ScanState, WeakSet<Node>>();

function addTokenFile(index: Map<string, string[]>, token: string, file: string): void {
  const files = index.get(token) || [];
  files.push(file);
  index.set(token, files);
}

function indexTextCandidates(source: string, file: string, state: ScanState): void {
  const callNames = new Set<string>();
  const importNames = new Set<string>();
  const subclassNames = new Set<string>();
  const calls = /(?:^|[^\w$])([A-Za-z_$][\w$]*)[!?]?\s*(?:<[^>\n]*>)?\s*(?:\?\.\s*)?\(/g;
  for (const match of source.matchAll(calls)) callNames.add(match[1]);
  const named = /(?:^|\n)[ \t]*(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s*from\s*(['"])[^'"\n]*\2/g;
  const defaults = /(?:^|\n)[ \t]*import\s+(?:type\s+)?([A-Za-z_$][\w$]*)\s+from\s*(['"])[^'"\n]*\2/g;
  const commonJs = /\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\s*\(/g;
  const identifiers = /[A-Za-z_$][\w$]*/g;
  for (const pattern of [named, commonJs]) {
    for (const match of source.matchAll(pattern)) {
      for (const name of match[1].matchAll(identifiers)) importNames.add(name[0]);
    }
  }
  for (const match of source.matchAll(defaults)) importNames.add(match[1]);
  const subclasses = /\bextends\s+([A-Za-z_$][\w$]*)/g;
  for (const match of source.matchAll(subclasses)) subclassNames.add(match[1]);
  for (const name of callNames) addTokenFile(state.callTokenFiles, name, file);
  for (const name of importNames) addTokenFile(state.importTokenFiles, name, file);
  for (const name of subclassNames) addTokenFile(state.subclassTokenFiles, name, file);
}

function addSpecifierConsumers(root: string, aliases: AliasConfig, state: ScanState): void {
  for (const [file, source] of state.sources) {
    const namesBySpecifier = new Map<string, Set<string>>();
    const specifiers = new Set<string>();
    const add = (specifier: string, name?: string): void => {
      specifiers.add(specifier);
      let names = namesBySpecifier.get(specifier);
      if (!names) { names = new Set<string>(); namesBySpecifier.set(specifier, names); }
      if (name) names.add(name);
    };
    const wordChar = (code: number): boolean => (code >= 48 && code <= 57) || (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) || code === 36 || code === 95;
    const localUsedAfter = (name: string, sourceEnd: number): boolean => {
      let found = source.indexOf(name, sourceEnd);
      while (found >= 0) {
        if (!wordChar(source.charCodeAt(found - 1)) && !wordChar(source.charCodeAt(found + name.length))) return true;
        found = source.indexOf(name, found + name.length);
      }
      return false;
    };
    const importFrom = /\bimport\s+([^;\n]*?)\s+from\s*(['"])([^'"\n]+)\2/g;
    for (const match of source.matchAll(importFrom)) {
      const clause = match[1];
      if (/^\s*type\b/.test(clause)) continue;
      const specifier = match[3];
      const end = match.index! + match[0].length;
      const namespace = clause.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
      if (namespace) {
        const access = new RegExp(`\\b${namespace[1]}\\s*(?:\\?\\.)?\\.\\s*([A-Za-z_$][\\w$]*)`, 'g');
        for (const item of source.matchAll(access)) add(specifier, item[1]);
        if (localUsedAfter(namespace[1], end) && !new RegExp(`\\b${namespace[1]}\\s*(?:\\?\\.)?\\.`).test(source.slice(end))) add(specifier, '*');
      }
      const braces = clause.match(/\{([^}]*)\}/);
      if (braces) for (const item of braces[1].split(',')) {
        const parts = item.trim().split(/\s+as\s+/);
        const importedName = parts[0].replace(/^type\s+/, '').trim();
        const localName = (parts[1] || parts[0]).trim();
        if (localUsedAfter(localName, end)) add(specifier, importedName);
      }
      const defaultImport = clause.match(/^\s*(?:type\s+)?([A-Za-z_$][\w$]*)\b/);
      if (defaultImport && localUsedAfter(defaultImport[1], end)) add(specifier, 'default');
      add(specifier);
    }
    const sideEffectImport = /\bimport\s*(['"])([^'"\n]+)\1/g;
    for (const match of source.matchAll(sideEffectImport)) add(match[2]);
    const reexports = /\bexport\s+(?:type\s+)?\{([^}]*)\}\s+from\s*(['"])([^'"\n]+)\2/g;
    for (const match of source.matchAll(reexports)) {
      for (const item of match[1].split(',')) add(match[3], item.trim().split(/\s+as\s+/)[0].replace(/^type\s+/, '').trim());
    }
    const exportAll = /\bexport\s+\*\s+from\s*(['"])([^'"\n]+)\1/g;
    for (const match of source.matchAll(exportAll)) add(match[2], '*');
    const exportNamespace = /\bexport\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s*(['"])([^'"\n]+)\2/g;
    for (const match of source.matchAll(exportNamespace)) add(match[3], '*');
    const destructured = /\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\s*\(\s*(['"])([^'"\n]+)\2\s*\)/g;
    for (const match of source.matchAll(destructured)) {
      const end = match.index! + match[0].length;
      for (const item of match[1].split(',')) {
        const parts = item.trim().split(/\s*:\s*/);
        if (localUsedAfter(parts[1] || parts[0], end)) add(match[3], parts[0].replace(/^\.\.\./, '').trim());
      }
    }
    const required = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\s*\(\s*(['"])([^'"\n]+)\2\s*\)/g;
    for (const match of source.matchAll(required)) {
      const end = match.index! + match[0].length;
      const access = new RegExp(`\\b${match[1]}\\s*(?:\\?\\.)?\\.\\s*([A-Za-z_$][\\w$]*)`, 'g');
      for (const item of source.matchAll(access)) add(match[3], item[1]);
      if (localUsedAfter(match[1], end) && !new RegExp(`\\b${match[1]}\\s*(?:\\?\\.)?\\.`).test(source.slice(end))) add(match[3], '*');
    }
    const directRequire = /require\s*\(\s*(['"])([^'"\n]+)\1\s*\)\s*(?:\?\.)?\.\s*([A-Za-z_$][\w$]*)/g;
    for (const match of source.matchAll(directRequire)) add(match[2], match[3]);
    const dynamicImport = /\bimport\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g;
    for (const match of source.matchAll(dynamicImport)) add(match[2], '*');
    const importEquals = /\bimport\s+([A-Za-z_$][\w$]*)\s*=\s*require\s*\(\s*(['"])([^'"\n]+)\2\s*\)/g;
    for (const match of source.matchAll(importEquals)) {
      const access = new RegExp(`\\b${match[1]}\\s*(?:\\?\\.)?\\.\\s*([A-Za-z_$][\\w$]*)`, 'g');
      for (const item of source.matchAll(access)) add(match[3], item[1]);
      if (localUsedAfter(match[1], match.index! + match[0].length)) add(match[3], '*');
    }
    for (const specifier of specifiers) {
      const specs = state.moduleSpecifierFiles.get(specifier) || [];
      specs.push(file);
      state.moduleSpecifierFiles.set(specifier, specs);
      const target = resolveSpecifier(root, file, specifier, aliases, state);
      if (!target) continue;
      const consumers = state.moduleConsumers.get(target) || [];
      consumers.push(file);
      state.moduleConsumers.set(target, consumers);
      const exportNames = state.moduleConsumerExports.get(target) || new Map<string, Set<string>>();
      exportNames.set(file, namesBySpecifier.get(specifier) || new Set());
      state.moduleConsumerExports.set(target, exportNames);
    }
  }
}

function loadModuleGraph(
  root: string,
  scanFiles: string[],
  parser: BabelParser,
  state: ScanState,
  unread: Array<{ file: string; line: number; message: string }>,
  callNames: string[],
  parseAll = false,
): { files: Map<string, Info>; aliases: AliasConfig; scanAbs: Set<string>; scanQueue: Info[]; parsedQueue: Info[] } {
  const aliases = readAliasConfig(root);
  const scanAbs = new Set(scanFiles.map((file) => path.resolve(file)));
  const files = new Map<string, Info>();
  const scanQueue: Info[] = [];
  const parsedQueue: Info[] = [];
  const parseAttempted = new Set<string>();
  const parseErrors = new Map<string, unknown>();
  const reportedParseErrors = new Set<string>();
  state.scanFiles = scanAbs;
  for (const file of scanFiles) {
    const absolute = path.resolve(file);
    try { state.sources.set(absolute, fs.readFileSync(absolute, 'utf8')); }
    catch { continue; }
    const text = state.sources.get(absolute)!;
    indexTextCandidates(text, absolute, state);
  }
  addSpecifierConsumers(root, aliases, state);
  const initialTokens = new Set(['process', 'ProcessEnv', 'ImportMetaEnv', 'ConfigService', 'envalid', '@t3-oss/env-', 'class-transformer', 'loadEnv', ...callNames]);
  const needsInitialParse = (source: string): boolean =>
    source.includes('import.meta') || source.includes('@nestjs/config') || /\bNodeJS\s*\.\s*Process\b/.test(source) ||
    [...initialTokens].some((token) => token.includes('.') || token.includes('/') ? source.includes(token) :
      new RegExp(`(?:^|[^\\w$])${token.replace(/[$]/g, '\\$&')}(?:$|[^\\w$])`).test(source));

  const reportParseError = (absolute: string, error: unknown): void => {
    if (reportedParseErrors.has(absolute)) return;
    reportedParseErrors.add(absolute);
    const value = error as { message?: string; loc?: { line?: number } };
    const message = String(value?.message || error).replace(/\s+\(\d+:\d+\)$/, '');
    unread.push({ file: toDisplayPath(root, absolute), line: value?.loc?.line || 1, message });
  };

  state.indexParsedFile = (file) => indexCallSites([file], root, aliases, state);
  const sourceSearchQueue: Info[] = [];
  const sourceSearchQueued = new Set<string>();
  state.scheduleSourceExportSearch = (file) => {
    if (sourceSearchQueued.has(file.abs)) return;
    sourceSearchQueued.add(file.abs);
    sourceSearchQueue.push(file);
  };
  const ensureFile = (file: string, required = true): Info | undefined => {
    const absolute = path.resolve(file);
    const existing = files.get(absolute);
    if (existing) {
      if (scanAbs.has(absolute)) existing.report = true;
      return existing;
    }
    if (parseAttempted.has(absolute)) {
      if (required && parseErrors.has(absolute)) reportParseError(absolute, parseErrors.get(absolute));
      return undefined;
    }
    parseAttempted.add(absolute);
    let source = state.sources.get(absolute);
    if (source === undefined) {
      try { source = fs.readFileSync(absolute, 'utf8'); }
      catch { return undefined; }
      state.sources.set(absolute, source);
    }
    state.onParse?.(toDisplayPath(root, absolute));
    let ast: FileAst;
    try { ast = parseSource(parser, absolute, source, state.visitorKeys); }
    catch (error) {
      parseErrors.set(absolute, error);
      if (required) reportParseError(absolute, error);
      return undefined;
    }
    const info = infoFor(root, absolute, source, ast, scanAbs.has(absolute), state);
    files.set(absolute, info);
    state.flowVersion++;
    parsedQueue.push(info);
    if (info.report) scanQueue.push(info);
    state.indexParsedFile?.(info);
    discoverSourceExportConsumers(info, files, root, aliases, state);
    return info;
  };
  state.ensureFile = ensureFile;
  state.ensureTokenFiles = (token, purpose) => {
    const searchKey = token + '\0' + (purpose || 'all');
    if (!token || state.tokenSearchActive.has(searchKey) || state.tokenSearchDone.has(searchKey)) return;
    const tokenCandidates = purpose === 'call'
      ? [...new Set([...(state.callTokenFiles.get(token) || []), ...(state.importTokenFiles.get(token) || [])])]
      : purpose === 'import'
        ? state.importTokenFiles.get(token) || []
        : purpose === 'subclass'
          ? state.subclassTokenFiles.get(token) || []
          : [];
    state.tokenSearchActive.add(searchKey);
    try {
      for (const candidate of tokenCandidates) {
        ensureFile(candidate, true);
        if (purpose === 'import' || purpose === 'subclass') state.scanRelevantFiles.add(path.resolve(candidate));
      }
    } finally {
      state.tokenSearchActive.delete(searchKey);
      state.tokenSearchDone.add(searchKey);
    }
  };

  state.ensureModuleConsumers = (file, names) => {
    const output: Info[] = [];
    for (const candidate of state.moduleConsumers.get(path.resolve(file)) || []) {
      const available = state.moduleConsumerExports.get(path.resolve(file))?.get(candidate);
      if (names && available && !names.some((name) => available.has(name) || available.has('*'))) continue;
      if (names && !available) continue;
      const info = ensureFile(candidate, true);
      if (info) {
        state.scanRelevantFiles.add(info.abs);
        output.push(info);
      }
    }
    return output;
  };

  state.ensureFunctionConsumers = (fn) => {
    const output = new Map<string, Info>();
    const pending = [{ file: fn.file.abs, names: functionConsumerNames(fn, files, root, aliases) }];
    const visited = new Set<string>();
    while (pending.length) {
      const target = pending.pop()!;
      const targetPath = target.file;
      if (visited.has(targetPath)) continue;
      visited.add(targetPath);
      for (const consumer of state.ensureModuleConsumers?.(targetPath, target.names) || []) {
        output.set(consumer.abs, consumer);
        const reexportNames = exportedNames(consumer).filter((name) => {
          const exported = resolveExport(consumer, name, files, root, aliases);
          if (!exported) return false;
          const expression = exported.binding?.node || exported.node;
          if (!expression) return false;
          return functionFromExpression(exported.file, expression, files, root, aliases)
            .some((target) => target.file === fn.file && target.node === fn.node);
        });
        if (reexportNames.length) pending.push({ file: consumer.abs, names: reexportNames });
      }
    }
    return [...output.values()];
  };

  for (const file of scanFiles) {
    const absolute = path.resolve(file);
    const source = state.sources.get(absolute);
    if (source && (parseAll || needsInitialParse(source))) ensureFile(absolute, needsInitialParse(source));
    if (!files.has(absolute)) state.sources.delete(absolute);
  }
  while (sourceSearchQueue.length) {
    const info = sourceSearchQueue.shift()!;
    sourceSearchQueued.delete(info.abs);
    state.sourceExportsSearched.delete(info.abs);
    discoverSourceExportConsumers(info, files, root, aliases, state);
  }
  // Consumer discovery can mark an already parsed file as environment relevant.
  // Bump once after the graph settles so cached negative source decisions are
  // recomputed without invalidating the whole cache for every discovered edge.
  state.flowVersion++;
  return { files, aliases, scanAbs, scanQueue, parsedQueue };
}

function discoverSourceExportConsumers(
  file: Info,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  state: ScanState,
): void {
  if (state.sourceExportsSearched.has(file.abs)) return;
  state.sourceExportsSearched.add(file.abs);
  const sourceHasEnvironmentText = (() => {
    const seen = new Set<string>();
    const visit = (owner: Info, depth: number): boolean => {
      if (sourceMayContainEnvironment(owner.source)) return true;
      if (depth >= 8 || seen.has(owner.abs)) return false;
      seen.add(owner.abs);
      for (const statement of owner.ast.program.body as Node[]) {
        if ((statement.type !== 'ImportDeclaration' && statement.type !== 'ExportNamedDeclaration' &&
          statement.type !== 'ExportAllDeclaration') || typeof statement.source?.value !== 'string') continue;
        const targetPath = resolveSpecifier(root, owner.abs, statement.source.value, aliases, state);
        if (!targetPath) continue;
        const target = graph.get(targetPath);
        if (target && visit(target, depth + 1)) return true;
        const source = state.sources.get(targetPath);
        if (!target && source && sourceMayContainEnvironment(source)) return true;
      }
      return false;
    };
    return visit(file, 0);
  })();
  const classCarriesEnvironment = (owner: Info, cls: Node, seen = new Set<string>()): boolean => {
    const identity = classIdentity(owner, cls);
    if (seen.has(identity)) return false;
    seen.add(identity);
    try {
    for (const member of cls.body?.body || []) {
      const memberNameValue = member.key?.name || member.key?.value;
      if (member.type === 'ClassProperty' || member.type === 'ClassPrivateProperty' || member.type === 'PropertyDefinition') {
        if ((member.typeAnnotation && isEnvironmentType(owner, member.typeAnnotation)) ||
          (member.value && potentialSource(owner, member.value, 'env', graph, root, aliases))) return true;
      }
      if ((member.type === 'ClassMethod' || member.type === 'ClassPrivateMethod') && member.kind === 'get' &&
        returnsSource({ file: owner, node: member }, 'env', graph, root, aliases, new Set())) return true;
      if (memberNameValue === 'constructor') {
        for (const original of member.params || []) {
          if (original.type !== 'TSParameterProperty') continue;
          let parameter = original.parameter;
          if (parameter?.type === 'AssignmentPattern') parameter = parameter.left;
          if (parameter?.typeAnnotation && isEnvironmentType(owner, parameter.typeAnnotation)) return true;
          if (parameter?.type === 'AssignmentPattern' && potentialSource(owner, original.parameter.right, 'env', graph, root, aliases)) return true;
        }
        const pending = member.body ? [member.body] : [];
        while (pending.length) {
          const current = pending.pop();
          if (!current || (current !== member.body && isFunction(current))) continue;
          if (current.type === 'AssignmentExpression' && current.operator === '=' &&
            current.left?.type === 'MemberExpression' && current.left.object?.type === 'ThisExpression' &&
            potentialSource(owner, current.right, 'env', graph, root, aliases)) return true;
          pushChildren(current, owner.visitorKeys, pending);
        }
      }
    }
    if (cls.superClass) {
      const parents = evalExpr(owner, cls.superClass, graph, root, aliases, makeContext()).values;
      if (parents.some((parent) => parent.kind === 'class' && classCarriesEnvironment(parent.file, parent.node, seen))) return true;
    }
    return false;
    } finally { seen.delete(identity); }
  };
  const typeCarriesEnvironment = (owner: Info, original: Node | undefined, seen = new Set<string>()): boolean => {
    if (!original) return false;
    const type = original.type === 'TSTypeAnnotation' ? original.typeAnnotation : original;
    if (isEnvironmentType(owner, type)) return true;
    if (type.type === 'TSUnionType' || type.type === 'TSIntersectionType') {
      return (type.types || []).some((item: Node) => typeCarriesEnvironment(owner, item, seen));
    }
    if (type.type === 'TSParenthesizedType') return typeCarriesEnvironment(owner, type.typeAnnotation, seen);
    if (type.type === 'TSInterfaceDeclaration') {
      return (type.extends || []).some((parent: Node) => typeCarriesEnvironment(owner,
        { type: 'TSTypeReference', typeName: parent.expression }, seen));
    }
    if (type.type !== 'TSTypeReference' || type.typeName?.type !== 'Identifier') return false;
    const binding = resolveBinding(owner, type.typeName);
    if (!binding) return false;
    if (binding.kind === 'type' && binding.init) {
      const identity = owner.abs + ':' + binding.name;
      if (seen.has(identity)) return false;
      seen.add(identity);
      try {
        const declaration = binding.init;
        return declaration.type === 'TSTypeAliasDeclaration'
          ? typeCarriesEnvironment(owner, declaration.typeAnnotation, seen)
          : declaration.type === 'TSInterfaceDeclaration' && typeCarriesEnvironment(owner, declaration, seen);
      } finally { seen.delete(identity); }
    }
    if (binding.kind === 'import' && binding.importSource) {
      const targetPath = resolveSpecifier(root, owner.abs, binding.importSource, aliases, state);
      const target = targetPath ? graph.get(targetPath) || state.ensureFile?.(targetPath) : undefined;
      const exported = target && resolveExport(target, binding.importName || 'default', graph, root, aliases);
      const declaration = exported?.binding?.init || exported?.node;
      if (!exported || !declaration) return false;
      const identity = exported.file.abs + ':' + (exported.binding?.name || declaration.start || binding.importName);
      if (seen.has(identity)) return false;
      seen.add(identity);
      try {
        return declaration.type === 'TSTypeAliasDeclaration'
          ? typeCarriesEnvironment(exported.file, declaration.typeAnnotation, seen)
          : declaration.type === 'TSInterfaceDeclaration' && typeCarriesEnvironment(exported.file, declaration, seen);
      } finally { seen.delete(identity); }
    }
    return false;
  };
  const typeHasEnvironmentMember = (owner: Info, original: Node | undefined, seen = new Set<string>()): boolean => {
    if (!original) return false;
    const type = original.type === 'TSTypeAnnotation' ? original.typeAnnotation : original;
    if (type.type === 'TSTypeLiteral' || type.type === 'TSInterfaceBody') {
      const members = type.type === 'TSTypeLiteral' ? type.members || [] : type.body || [];
      return members.some((member: Node) => typeCarriesEnvironment(owner, member.typeAnnotation, seen));
    }
    if (type.type === 'TSInterfaceDeclaration') {
      return typeHasEnvironmentMember(owner, type.body, seen) ||
        (type.extends || []).some((parent: Node) => typeCarriesEnvironment(owner,
          { type: 'TSTypeReference', typeName: parent.expression }, seen));
    }
    if (type.type === 'TSUnionType' || type.type === 'TSIntersectionType') {
      return (type.types || []).some((item: Node) => typeHasEnvironmentMember(owner, item, seen));
    }
    if (type.type === 'TSTypeReference' && type.typeName?.type === 'Identifier') {
      const binding = resolveBinding(owner, type.typeName);
      if (!binding) return false;
      if (binding.kind === 'type' && binding.init) {
        const identity = owner.abs + ':' + binding.name;
        if (seen.has(identity)) return false;
        seen.add(identity);
        try {
          const declaration = binding.init;
          return declaration.type === 'TSTypeAliasDeclaration'
            ? typeHasEnvironmentMember(owner, declaration.typeAnnotation, seen)
            : declaration.type === 'TSInterfaceDeclaration' && typeHasEnvironmentMember(owner, declaration, seen);
        } finally { seen.delete(identity); }
      }
      if (binding.kind === 'import' && binding.importSource) {
        const targetPath = resolveSpecifier(root, owner.abs, binding.importSource, aliases, state);
        const target = targetPath ? graph.get(targetPath) || state.ensureFile?.(targetPath) : undefined;
        const exported = target && resolveExport(target, binding.importName || 'default', graph, root, aliases);
        const declaration = exported?.binding?.init || exported?.node;
        if (!exported || !declaration) return false;
        const identity = exported.file.abs + ':' + (exported.binding?.name || declaration.start || binding.importName);
        if (seen.has(identity)) return false;
        seen.add(identity);
        try {
          return declaration.type === 'TSTypeAliasDeclaration'
            ? typeHasEnvironmentMember(exported.file, declaration.typeAnnotation, seen)
            : declaration.type === 'TSInterfaceDeclaration' && typeHasEnvironmentMember(exported.file, declaration, seen);
        } finally { seen.delete(identity); }
      }
    }
    return false;
  };
  const loadClassConsumers = (name: string, origin: Info, source: Node | undefined): void => {
    const cls = source?.type === 'ClassDeclaration' || source?.type === 'ClassExpression' ? source : undefined;
    if (!cls || !classCarriesEnvironment(origin, cls)) return;
    if (cls.id?.name) state.ensureTokenFiles?.(cls.id.name, 'subclass');
    for (const consumer of state.ensureModuleConsumers?.(origin.abs, [name]) || []) {
      state.environmentFlowFiles.add(consumer.abs);
    }
  };
  const markEnvironmentExport = (name: string): void => {
    if (!name) return;
    const exportKey = file.abs + '\0' + name;
    const isNewEnvironmentExport = !state.environmentExports.has(exportKey);
    if (isNewEnvironmentExport) state.flowVersion++;
    state.environmentExports.add(exportKey);
    state.scanRelevantFiles.add(file.abs);
    const consumers = state.ensureModuleConsumers?.(file.abs, [name]) || [];
    for (const consumer of consumers) state.environmentFlowFiles.add(consumer.abs);
    if (isNewEnvironmentExport) for (const consumer of consumers) state.scheduleSourceExportSearch?.(consumer);
  };
  const markEnvironmentModule = (name: string): void => {
    state.scanRelevantFiles.add(file.abs);
    state.environmentFlowFiles.add(file.abs);
    const consumers = state.ensureModuleConsumers?.(file.abs, [name]) || [];
    for (const consumer of consumers) state.environmentFlowFiles.add(consumer.abs);
    for (const consumer of consumers) state.scheduleSourceExportSearch?.(consumer);
  };
  const search = (name: string, origin: Info, binding?: Binding, node?: Node): void => {
    const source = binding?.node || node;
    if (!source) return;
    loadClassConsumers(name, origin, node?.type === 'ClassDeclaration' || node?.type === 'ClassExpression'
      ? node : binding?.init);
    // Class and type exports are only useful here as typed consumers; evaluating
    // each exported class identifier as a possible value needlessly opens all of
    // its method and import graphs.
    if (node?.type === 'ClassDeclaration' || node?.type === 'ClassExpression' ||
      node?.type === 'TSInterfaceDeclaration' || node?.type === 'TSTypeAliasDeclaration' ||
      binding?.kind === 'class' || binding?.kind === 'type') return;
    if (!sourceHasEnvironmentText && !state.environmentFlowFiles.has(file.abs)) return;
    const candidate = origin.state.reference || fastEnvironmentCandidate(origin, source, graph, root, aliases);
    const resolvesEnvironment = () => potentialSource(origin, source, 'env', graph, root, aliases) ||
      environmentPaths(origin, source, graph, root, aliases).length > 0 ||
      functionFromExpression(origin, source, graph, root, aliases)
        .some((fn) => returnsSource(fn, 'env', graph, root, aliases, new Set()));
    const isEnvironment = candidate && resolvesEnvironment();
    if (!candidate && origin.state.onFilterMiss && resolvesEnvironment()) {
      origin.state.onFilterMiss({ file: origin.display, line: lineOf(origin, source), text: sourceText(origin, source) });
    }
    if (isEnvironment && name) {
      markEnvironmentExport(name);
    }
    const initializer = binding?.init;
    if (name && initializer?.type === 'ObjectExpression' &&
      /\bprocess\s*(?:\.\s*env|\[\s*['"]env['"]\s*\])|import\s*\.\s*meta\s*\.\s*env/.test(sourceText(origin, initializer))) {
      for (const consumer of state.ensureModuleConsumers?.(file.abs, [name]) || []) {
        state.environmentFlowFiles.add(consumer.abs);
      }
    }
    const initializerBinding = initializer?.type === 'Identifier' ? resolveBinding(origin, initializer) : undefined;
    if (name && initializerBinding?.kind === 'import' && initializerBinding.importName === '*' && initializerBinding.importSource) {
      const targetPath = resolveSpecifier(root, origin.abs, initializerBinding.importSource, aliases, state);
      const target = targetPath ? graph.get(targetPath) || state.ensureFile?.(targetPath) : undefined;
      const prefix = target ? target.abs + '\0' : '';
      if (target && [...state.environmentExports].some((entry) => entry.startsWith(prefix))) {
        for (const consumer of state.ensureModuleConsumers?.(file.abs, [name]) || []) {
          state.environmentFlowFiles.add(consumer.abs);
        }
      }
    }
  };
  for (const statement of file.ast.program.body as Node[]) {
    if (statement.type === 'ExportNamedDeclaration') {
      if (statement.declaration) {
        const declaration = statement.declaration;
        if ((declaration.type === 'TSInterfaceDeclaration' || declaration.type === 'TSTypeAliasDeclaration') &&
          (declaration.type === 'TSInterfaceDeclaration'
            ? typeCarriesEnvironment(file, declaration) || typeHasEnvironmentMember(file, declaration)
            : typeCarriesEnvironment(file, declaration.typeAnnotation) || typeHasEnvironmentMember(file, declaration.typeAnnotation))) {
          const typeName = declaration.id?.name || '';
          state.ensureTokenFiles?.(typeName, 'import');
          for (const consumer of state.importTokenFiles.get(typeName) || []) {
            state.scanRelevantFiles.add(consumer);
            state.environmentFlowFiles.add(consumer);
          }
          for (const consumer of state.ensureModuleConsumers?.(file.abs, [typeName]) || []) {
            state.environmentFlowFiles.add(consumer.abs);
          }
        }
        const ids: Node[] = [];
        if (declaration.id) ids.push(declaration.id);
        if (declaration.type === 'VariableDeclaration') {
          for (const item of declaration.declarations || []) collectPatternIdentifiers(item.id, ids);
        }
        for (const id of ids) {
          const binding = resolveBinding(file, id);
          search(id.name, file, binding, declaration);
        }
      }
      for (const specifier of statement.specifiers || []) {
        const exportedName = specifier.exported?.name || specifier.exported?.value || '';
        const localName = specifier.local?.name || specifier.local?.value || '';
        if (specifier.type === 'ExportNamespaceSpecifier' && statement.source?.value) {
          const target = moduleForEnvironmentExportSearch(file, statement.source.value, graph, root, aliases);
          const prefix = target ? target.abs + '\0' : '';
          if (target && ([...state.environmentExports].some((entry) => entry.startsWith(prefix)) ||
            state.environmentFlowFiles.has(target.abs))) markEnvironmentModule(exportedName);
          continue;
        }
        if (statement.source?.value) {
          const target = moduleForEnvironmentExportSearch(file, statement.source.value, graph, root, aliases);
          const exported = target && resolveExport(target, localName, graph, root, aliases);
          search(exportedName, exported?.file || file, exported?.binding, exported?.node);
        } else {
          search(exportedName, file, resolveBinding(file, specifier.local, localName));
        }
      }
    } else if (statement.type === 'ExportDefaultDeclaration') {
      const declaration = statement.declaration;
      search(declaration?.id?.name || 'default', file, undefined, declaration);
    } else if (statement.type === 'ExportAllDeclaration' && statement.source?.value) {
      const target = moduleForEnvironmentExportSearch(file, statement.source.value, graph, root, aliases);
      if (target) for (const name of exportedNames(target)) {
        const exported = resolveExport(target, name, graph, root, aliases);
        if (exported?.value?.kind === 'module') {
          const prefix = exported.value.file.abs + '\0';
          if ([...state.environmentExports].some((entry) => entry.startsWith(prefix)) ||
            state.environmentFlowFiles.has(exported.value.file.abs)) markEnvironmentModule(name);
          continue;
        }
        search(name, exported?.file || target, exported?.binding, exported?.node);
      }
    }
  }
  for (const node of nodesOf(file)) {
    if (node.type !== 'AssignmentExpression' || node.operator !== '=') continue;
    const left = unwrap(node.left);
    if (left?.type === 'MemberExpression' && (isExportsObject(left.object) || isModuleExports(left.object))) {
      search(memberName(left), file, undefined, node.right);
    } else if (left?.type === 'MemberExpression' && isModuleExports(left) && node.right?.type === 'ObjectExpression') {
      for (const property of node.right.properties || []) {
        const name = property.key?.name || property.key?.value;
        if (name) search(name, file, undefined, property.value);
      }
    }
  }
}

function moduleForEnvironmentExportSearch(
  from: Info,
  specifier: string,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
): Info | undefined {
  const targetPath = resolveSpecifier(root, from.abs, specifier, aliases, from.state);
  if (!targetPath) return undefined;
  const existing = graph.get(targetPath);
  if (existing) return existing;
  let source = from.state.sources.get(targetPath);
  if (source === undefined) {
    try {
      source = fs.readFileSync(targetPath, 'utf8');
      from.state.sources.set(targetPath, source);
    } catch { return undefined; }
  }
  if (!/(?:\bprocess\b|import\s*\.\s*meta|\bProcessEnv\b|\bImportMetaEnv\b|@nestjs\/config|\bConfigService\b|\bloadEnv\b|\bexport\s+(?:\*|\{)[^;\n]*\bfrom\b)/.test(source)) {
    return undefined;
  }
  return from.state.ensureFile?.(targetPath);
}

function exportedNames(file: Info): string[] {
  const names = new Set<string>();
  for (const statement of file.ast.program.body as Node[]) {
    if (statement.type === 'ExportDefaultDeclaration') names.add('default');
    if (statement.type === 'ExportNamedDeclaration') {
      const declaration = statement.declaration;
      if (declaration?.id?.name) names.add(declaration.id.name);
      if (declaration?.type === 'VariableDeclaration') {
        for (const item of declaration.declarations || []) {
          const ids: Node[] = [];
          collectPatternIdentifiers(item.id, ids);
          for (const id of ids) if (id.name) names.add(id.name);
        }
      }
      for (const specifier of statement.specifiers || []) {
        const name = specifier.exported?.name || specifier.exported?.value;
        if (name) names.add(name);
      }
    }
  }
  return [...names];
}

function functionConsumerNames(fn: { file: Info; node: Node }, graph: Map<string, Info>, root: string, aliases: AliasConfig): string[] {
  const names = new Set<string>();
  for (const name of exportedNames(fn.file)) {
    const exported = resolveExport(fn.file, name, graph, root, aliases);
    const expression = exported?.binding?.node || exported?.node;
    if (!expression) continue;
    if (functionFromExpression(exported!.file, expression, graph, root, aliases)
      .some((target) => target.file === fn.file && target.node === fn.node)) names.add(name);
  }
  let current: Node | undefined = fn.node;
  while (current) {
    if ((current.type === 'ClassDeclaration' || current.type === 'ClassExpression') && current.id?.name) {
      names.add(current.id.name);
      break;
    }
    if (current.type === 'VariableDeclarator' && current.id?.type === 'Identifier') {
      names.add(current.id.name);
      break;
    }
    current = parentOf(fn.file, current);
  }
  if (!names.size) {
    const name = fn.node.id?.name || fn.node.key?.name || fn.node.key?.value;
    if (name) names.add(name);
  }
  return [...names];
}

export function resolveExport(file: Info, name: string, graph: Map<string, Info>, root: string, aliases: AliasConfig, seen = new Set<string>()): ExportTarget | undefined {
  const cacheable = !file.state.reference && seen.size === 0;
  const cacheKey = file.abs + '\0' + name;
  const flowVersion = file.state.flowVersion;
  const cached = cacheable ? file.state.exportValues.get(cacheKey) : undefined;
  if (cached?.version === flowVersion) return cached.value || undefined;
  const truncationVersion = file.state.truncationVersion;
  const result = resolveExportUncached(file, name, graph, root, aliases, seen);
  if (cacheable && flowVersion === file.state.flowVersion && truncationVersion === file.state.truncationVersion) {
    file.state.exportValues.set(cacheKey, { version: flowVersion, value: result || null });
  }
  return result;
}

function resolveExportUncached(file: Info, name: string, graph: Map<string, Info>, root: string, aliases: AliasConfig, seen: Set<string>): ExportTarget | undefined {
  const guard = file.abs + ':' + name;
  if (seen.has(guard)) { markCycleTruncated(file); return undefined; }
  seen.add(guard);
  const body = file.ast.program.body as Node[];
  for (const statement of body) {
    if (statement.type === 'ExportDefaultDeclaration' && name === 'default') {
      return { file, node: statement.declaration };
    }
    if (statement.type === 'ExportNamedDeclaration') {
      if (statement.declaration) {
        const declaration = statement.declaration;
        const ids: Node[] = [];
        if (declaration.id) ids.push(declaration.id);
        if (declaration.type === 'VariableDeclaration') {
          for (const item of declaration.declarations || []) collectPatternIdentifiers(item.id, ids);
        }
        const id = ids.find((item) => item.name === name);
        if (id) return { file, binding: resolveBinding(file, id) };
      }
      for (const specifier of statement.specifiers || []) {
        const exported = specifier.exported?.name || specifier.exported?.value;
        if (exported !== name) continue;
        if (specifier.type === 'ExportNamespaceSpecifier' && statement.source?.value) {
          const target = moduleFor(root, file, statement.source.value, graph, aliases);
          if (target) return { file, value: { kind: 'module', file: target, specifier: statement.source.value } };
          continue;
        }
        const local = specifier.local?.name || specifier.local?.value;
        if (statement.source?.value) {
          const target = moduleFor(root, file, statement.source.value, graph, aliases);
          if (target) return resolveExport(target, local, graph, root, aliases, seen);
        }
        return { file, binding: resolveBinding(file, specifier.local, local) };
      }
    }
    if (statement.type === 'ExportAllDeclaration' && statement.source?.value) {
      const target = moduleFor(root, file, statement.source.value, graph, aliases);
      if (target) {
        const found = resolveExport(target, name, graph, root, aliases, seen);
        if (found) return found;
      }
    }
  }
  type CjsCandidate = { node: Node; order: number };
  type CjsCandidateIndex = { byName: Map<string, CjsCandidate[]>; moduleObjects: CjsCandidate[] };
  const resolver = resolveExportUncached as typeof resolveExportUncached & { cjsCandidateCache?: WeakMap<Info, CjsCandidateIndex> };
  let cjsCandidateCache = resolver.cjsCandidateCache;
  if (!cjsCandidateCache) {
    cjsCandidateCache = new WeakMap<Info, CjsCandidateIndex>();
    resolver.cjsCandidateCache = cjsCandidateCache;
  }
  let cjsIndex = file.state.reference ? undefined : cjsCandidateCache.get(file);
  if (!cjsIndex) {
    cjsIndex = { byName: new Map(), moduleObjects: [] };
    const addCandidate = (key: string, candidate: CjsCandidate): void => {
      const candidates = cjsIndex!.byName.get(key) || [];
      candidates.push(candidate);
      cjsIndex!.byName.set(key, candidates);
    };
    let order = 0;
    for (const candidate of nodesOf(file)) {
      if (candidate.type !== 'AssignmentExpression' || candidate.operator !== '=') continue;
      const candidateLeft = unwrap(candidate.left);
      if (candidateLeft?.type !== 'MemberExpression' && candidateLeft?.type !== 'OptionalMemberExpression') continue;
      const entry = { node: candidate, order: order++ };
      if (isModuleExports(candidateLeft)) {
        addCandidate('default', entry);
        if (candidate.right?.type === 'ObjectExpression') cjsIndex.moduleObjects.push(entry);
      } else if (isExportsObject(candidateLeft.object) || isModuleExports(candidateLeft.object)) {
        addCandidate(memberName(candidateLeft), entry);
      }
    }
    if (!file.state.reference) cjsCandidateCache.set(file, cjsIndex);
  }
  const cjsCandidates = [
    ...(cjsIndex.byName.get(name) || []),
    ...(name === 'default' ? [] : cjsIndex.moduleObjects),
  ].sort((a, b) => a.order - b.order);
  for (const { node } of cjsCandidates) {
    const left = unwrap(node.left);
    if (left?.type === 'MemberExpression' && memberName(left) === name &&
      (isExportsObject(left.object) || isModuleExports(left.object))) return { file, node: node.right };
    if (left?.type === 'MemberExpression' && isModuleExports(left) && node.right?.type === 'ObjectExpression') {
      const property = objectProperties(file, node.right, graph, root, aliases, makeContext(), 0)
        .find((item) => item.name === name);
      if (property) {
        const objectProperty = (node.right.properties || []).find((item: Node) =>
          (item.key?.name || item.key?.value) === name);
        if (objectProperty) return { file, node: objectProperty.value };
      }
    }
    if (name === 'default' && isModuleExports(left)) return { file, node: node.right };
  }
  return undefined;
}

function isExportsObject(node: Node): boolean {
  return node.type === 'Identifier' && node.name === 'exports';
}

function isModuleExports(node: Node): boolean {
  const target = unwrap(node);
  return target?.type === 'MemberExpression' && target.object?.name === 'module' && memberName(target) === 'exports';
}

export function collectPatternIdentifiers(pattern: Node, result: Node[]): void {
  if (!pattern) return;
  if (pattern.type === 'Identifier') result.push(pattern);
  else if (pattern.type === 'AssignmentPattern') collectPatternIdentifiers(pattern.left, result);
  else if (pattern.type === 'RestElement') collectPatternIdentifiers(pattern.argument, result);
  else if (pattern.type === 'ObjectPattern') {
    for (const property of pattern.properties || []) collectPatternIdentifiers(property.type === 'RestElement' ? property.argument : property.value, result);
  } else if (pattern.type === 'ArrayPattern') {
    for (const item of pattern.elements || []) {
      if (!item) continue;
      collectPatternIdentifiers(item, result);
    }
  }
}

export function findClassProperty(file: Info, cls: Node, name: string): Node | undefined {
  for (const member of cls.body?.body || []) {
    const key = member.key?.type === 'PrivateName' ? '#' + (member.key.id?.name || '') : member.key?.name || member.key?.value;
    if (key === name) return member;
    if (key === 'constructor') {
      const parameter = (member.params || []).find((item: Node) => {
        if (item.type !== 'TSParameterProperty') return false;
        let target = item.parameter;
        if (target?.type === 'AssignmentPattern') target = target.left;
        return target?.name === name;
      });
      if (parameter) return parameter.parameter;
    }
  }
  return undefined;
}

function classIdentity(file: Info, node: Node): string {
  return file.abs + ':' + node.start;
}

function buildClassChildren(
  parentFile: Info,
  parentClass: Node,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  state: ScanState,
): void {
  const identity = classIdentity(parentFile, parentClass);
  if (state.classParentSearchDone.has(identity)) return;
  state.classParentSearchDone.add(identity);
  const className = parentClass.id?.name;
  if (!className) return;
  state.ensureTokenFiles?.(className, 'subclass');
  const candidates = new Set(state.subclassTokenFiles.get(className) || []);
  for (const candidate of candidates) {
    const file = graph.get(candidate) || state.ensureFile?.(candidate);
    if (!file) continue;
    for (const node of nodesOf(file)) {
      if ((node.type !== 'ClassDeclaration' && node.type !== 'ClassExpression') || !node.superClass) continue;
      const parents = evalExpr(file, node.superClass, graph, root, aliases, makeContext(), 0).values
        .filter((value): value is Extract<Value, { kind: 'class' }> => value.kind === 'class');
      if (!parents.some((parent) => classIdentity(parent.file, parent.node) === identity)) continue;
      const children = state.classChildren.get(identity) || [];
      if (children.some((child) => classIdentity(child.file, child.node) === classIdentity(file, node))) continue;
      children.push({ file, node });
      state.classChildren.set(identity, children);
      state.flowVersion++;
    }
  }
}

function constructorAssignments(
  file: Info,
  cls: Node,
  name: string,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  context: Context,
  depth: number,
): CandidateResult {
  if (depth > MAX_DEPTH) { markTruncated(file); return { values: [], incomplete: true }; }
  const values: Value[] = [];
  for (const member of cls.body?.body || []) {
    if ((member.key?.name || member.key?.value) !== 'constructor' || !member.body) continue;
    const pending = [member.body];
    while (pending.length) {
      const node = pending.pop()!;
      if (node !== member.body && isFunction(node)) continue;
      if (node.type === 'AssignmentExpression' && node.operator === '=' &&
        (node.left?.type === 'MemberExpression' || node.left?.type === 'OptionalMemberExpression') &&
        node.left.object?.type === 'ThisExpression' && memberName(node.left) === name) {
        values.push(...evalExpr(file, node.right, graph, root, aliases, context, depth + 1).values);
      }
      pushChildren(node, file.state.visitorKeys, pending);
    }
  }
  return bounded(values, false, file);
}

export function classPropertyResolution(
  file: Info,
  cls: Node,
  name: string,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  context: Context,
  depth: number,
): CandidateResult {
  const state = file.state;
  const key = classIdentity(file, cls) + '\0' + name;
  const cached = state.reference ? undefined : readFlowCache(file, state.classProperties.get(key), depth);
  if (cached !== undefined) return cached;
  if (depth > MAX_DEPTH) { markTruncated(file); return { values: [], incomplete: true }; }
  const mark = markCacheState(file);
  const classes: Array<{ file: Info; node: Node }> = [{ file, node: cls }];
  const seen = new Set([classIdentity(file, cls)]);
  for (let index = 0; index < classes.length; index++) {
    const current = classes[index];
    const identity = classIdentity(current.file, current.node);
    buildClassChildren(current.file, current.node, graph, root, aliases, state);
    for (const child of state.classChildren.get(identity) || []) {
      const childIdentity = classIdentity(child.file, child.node);
      if (!seen.has(childIdentity)) { seen.add(childIdentity); classes.push(child); }
    }
  }
  const values: Value[] = [];
  let incomplete = false;
  for (const item of classes) {
    const property = findClassProperty(item.file, item.node, name);
    const propertyValues: Value[] = [];
    if (property?.typeAnnotation && isConfigType(item.file, property.typeAnnotation)) propertyValues.push({ kind: 'config', label: 'this.' + name });
    else if (property?.typeAnnotation && isEnvironmentType(item.file, property.typeAnnotation)) propertyValues.push({ kind: 'env', label: 'this.' + name });
    else if (property?.type === 'AssignmentPattern') {
      const parameter = property.left;
      if (parameter?.typeAnnotation && isConfigType(item.file, parameter.typeAnnotation)) propertyValues.push({ kind: 'config', label: 'this.' + name });
      else if (parameter?.typeAnnotation && isEnvironmentType(item.file, parameter.typeAnnotation)) propertyValues.push({ kind: 'env', label: 'this.' + name });
      propertyValues.push(...evalExpr(item.file, property.right, graph, root, aliases, context, depth + 1).values);
    }
    else if (property?.value && !isFunction(property.value)) {
      propertyValues.push(...evalExpr(item.file, property.value, graph, root, aliases, context, depth + 1).values);
    }
    const assigned = constructorAssignments(item.file, item.node, name, graph, root, aliases, context, depth + 1);
    propertyValues.push(...assigned.values);
    if (!propertyValues.length) {
      if (item.node !== cls || !item.node.abstract) incomplete = true;
    } else values.push(...propertyValues);
  }
  const result = bounded(values, incomplete || mark.truncationVersion !== state.truncationVersion, file);
  const entry = !state.reference ? makeFlowCache(file, result, depth, mark) : undefined;
  if (entry) state.classProperties.set(key, entry);
  return result;
}

export function enclosingClass(file: Info, node: Node): Node | undefined {
  let current: Node | undefined = parentOf(file, node);
  while (current) {
    if (current.type === 'ClassDeclaration' || current.type === 'ClassExpression') return current;
    current = parentOf(file, current);
  }
  return undefined;
}

export function callbackParameterValues(file: Info, binding: Binding, graph: Map<string, Info>, root: string, aliases: AliasConfig, context: Context, depth: number): CandidateResult {
  if (!binding.parameter || depth > MAX_DEPTH) return { values: [], incomplete: true };
  const fn = binding.parameter.fn;
  const parent = parentOf(file, fn);
  if (!parent) return { values: [], incomplete: true };
  let call: Node | undefined;
  let argIndex = -1;
  if (parent.type === 'CallExpression' || parent.type === 'OptionalCallExpression') {
    call = parent;
    argIndex = (call.arguments || []).indexOf(fn);
  } else if (parent.type === 'ArrayExpression') {
    const outer = parentOf(file, parent);
    if (outer?.type === 'CallExpression') {
      call = outer;
      argIndex = (call.arguments || []).indexOf(parent);
    }
  }
  if (!call) return { values: [], incomplete: true };
  const callee = unwrap(call.callee);
  const method = callee?.type === 'MemberExpression' || callee?.type === 'OptionalMemberExpression' ? memberName(callee) : '';
  const index = binding.parameter.index;
  let source: CandidateResult = { values: [], incomplete: true };
  if (['map', 'forEach', 'every', 'some', 'filter', 'find', 'findLast', 'findIndex', 'findLastIndex', 'flatMap'].includes(method) && argIndex === 0) {
    source = evalExpr(file, callee.object, graph, root, aliases, context, depth + 1);
  } else if (['reduce', 'reduceRight'].includes(method) && argIndex === 0 && index === 1) {
    source = evalExpr(file, callee.object, graph, root, aliases, context, depth + 1);
  } else if (callee?.type === 'MemberExpression' && callee.object?.name === 'Array' && memberName(callee) === 'from' && argIndex === 1) {
    source = evalExpr(file, call.arguments[0], graph, root, aliases, context, depth + 1);
  }
  const values: Value[] = [];
  for (const item of source.values) {
    if (item.kind === 'array') {
      const elems = arrayElements(item.file, item.node, graph, root, aliases, context, depth + 1);
      for (const element of elems) values.push(...extractPath(element, binding.path, file, graph, root, aliases, context, depth + 1));
    } else if (item.kind === 'object' && method === '') {
      values.push(...objectProperties(item.file, item.node, graph, root, aliases, context, depth + 1).flatMap((property) => property.values));
    }
  }
  return bounded(values, source.incomplete, file);
}

export function invokeFunction(fn: Extract<Value, { kind: 'function' }>, args: Value[][] | Value[], graph: Map<string, Info>, root: string, aliases: AliasConfig, context: Context, depth: number): CandidateResult {
  if (depth > MAX_DEPTH) { markTruncated(fn.file); return { values: [], incomplete: true }; }
  const file = fn.file;
  const node = fn.node;
  const key = file.abs + ':' + node.start;
  if (file.state.activeFunctions.has(key)) { markCycleTruncated(file); return { values: [], incomplete: true }; }
  const next = childContext(context);
  file.state.activeFunctions.add(key);
  try {
    const params = node.params || [];
    for (let index = 0; index < params.length; index++) {
      const param = unwrap(params[index].type === 'TSParameterProperty' ? params[index].parameter : params[index]) || params[index];
      const values = Array.isArray(args[index]) ? args[index] as Value[] : args[index] ? [args[index] as Value] : [];
      const ids: Node[] = [];
      collectPatternIdentifiers(param, ids);
      for (const id of ids) {
        const binding = resolveBinding(file, id);
        if (binding) next.args.set(binding, values);
      }
    }
    const body = node.body;
    if (body?.type !== 'BlockStatement') return evalExpr(file, body, graph, root, aliases, next, depth + 1);
    let returns = file.state.reference ? undefined : file.functionReturns.get(node);
    if (!returns) {
      returns = [];
      const collect = (current: Node): void => {
        if (current !== body && isFunction(current)) return;
        if (current.type === 'ReturnStatement' && current.argument) returns!.push(current.argument);
        walkChildren(current, file.state.visitorKeys, collect);
      };
      collect(body);
      if (!file.state.reference) file.functionReturns.set(node, returns);
    }
    return concatResults(returns.map((item) => evalExpr(file, item, graph, root, aliases, next, depth + 1)), file);
  } finally {
    file.state.activeFunctions.delete(key);
  }
}

function appendPatternReads(
  file: Info,
  pattern: Node,
  sourceNode: Node | undefined,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  reads: ReadKind[],
  initialKind?: 'process' | 'env',
  knownEnvSource = false,
): void {
  let sourceKind = initialKind;
  if (!sourceKind && sourceNode) {
    if (knownEnvSource || isEnvironmentValue(file, sourceNode, graph, root, aliases)) sourceKind = 'env';
    else if (mayBeProcessSource(file, sourceNode) && potentialSource(file, sourceNode, 'process', graph, root, aliases)) sourceKind = 'process';
    else {
      const carried = candidateEnvironmentPaths(file, sourceNode, graph, root, aliases);
      if (carried.length) {
        const identifiers: Node[] = [];
        collectPatternIdentifiers(pattern, identifiers);
        for (const identifier of identifiers) {
          const binding = resolveBinding(file, identifier);
          if (!binding) continue;
          if (binding.path.some((item) => item.rest)) continue;
          const bindingPath = binding.path.map((item) => item.kind === 'array' ? `[${item.index ?? '*'}]`
            : item.key ? evalExpr(file, item.key, graph, root, aliases, makeContext()).values.map(valueString).find((value) => value !== undefined) ?? '*' : '*');
          for (const envPath of carried) {
            if (envPath.length === bindingPath.length && envPath.every((part, index) => bindingPath[index] === part)) {
              const values = file.state.flowBindings.get('env')!;
              if (!values.has(binding)) {
                values.add(binding);
                file.state.flowVersion++;
              }
              continue;
            }
            if (envPath.length >= bindingPath.length || !envPath.every((part, index) => bindingPath[index] === part)) continue;
            const property = binding.path[envPath.length];
            if (!property?.key) continue;
            const keyResult = evalExpr(file, property.key, graph, root, aliases, makeContext());
            reads.push({ kind: 'env', keyNode: property.key, site: identifier,
              text: '{ ' + sourceText(file, property.key) + ' } = ' + sourceText(file, sourceNode), result: keyResult });
          }
        }
      }
    }
  }
  if (!sourceKind) return;
  const visit = (original: Node, kind: 'process' | 'env', originalSource?: Node): void => {
    let target = unwrap(original) || original;
    if (target.type === 'AssignmentPattern') target = target.left;
    if (target.type !== 'ObjectPattern') return;
    for (const element of target.properties || []) {
      if (element.type === 'RestElement') {
        if (kind === 'env') {
          const identifiers: Node[] = [];
          collectPatternIdentifiers(element.argument, identifiers);
          for (const identifier of identifiers) {
            const binding = resolveBinding(file, identifier);
            if (binding && !file.state.flowBindings.get('env')!.has(binding)) {
              file.state.flowBindings.get('env')!.add(binding);
              file.state.environmentFlowFiles.add(file.abs);
              file.state.flowVersion++;
            }
          }
        }
        continue;
      }
      const keyNode = element.key;
      const keyResult = element.computed
        ? evalExpr(file, keyNode, graph, root, aliases, makeContext())
        : { values: [{ kind: 'string', value: keyNode.name || keyNode.value } as Value], incomplete: false };
      const names = keyResult.values.map(valueString).filter((value): value is string => value !== undefined);
      if (kind === 'process') {
        if (!names.includes('env')) continue;
        let child = unwrap(element.value) || element.value;
        if (child.type === 'AssignmentPattern') child = child.left;
        visit(child, 'env', originalSource);
        continue;
      }
      reads.push({
        kind: 'env', keyNode, site: element,
        text: '{ [' + sourceText(file, keyNode) + '] } = ' + sourceText(file, originalSource),
        result: keyResult,
      });
    }
  };
  visit(pattern, sourceKind, sourceNode);
}

type ArgumentSlot = { node?: Node; values?: Value[] };
type UncertainArgument = { slot: ArgumentSlot; spread: boolean };
type ExpandedArguments = { slots: ArgumentSlot[]; unknownFrom?: number; uncertain: UncertainArgument[] };

function expandInvocationArguments(argumentsList: Node[], callbackValues?: Value[][]): ExpandedArguments {
  if (callbackValues) return {
    slots: argumentsList.map((_, index) => ({ values: callbackValues[index] || [] })),
    uncertain: [],
  };
  const result: ExpandedArguments = { slots: [], uncertain: [] };
  const add = (argument: Node | null | undefined): void => {
    if (!argument) {
      if (result.unknownFrom === undefined) result.slots.push({});
      return;
    }
    const node = unwrap(argument) || argument;
    if (node.type === 'SpreadElement') {
      const spread = unwrap(node.argument) || node.argument;
      if (spread.type === 'ArrayExpression') {
        for (const element of spread.elements || []) add(element);
        return;
      }
      if (result.unknownFrom === undefined) result.unknownFrom = result.slots.length;
      result.uncertain.push({ slot: { node: spread }, spread: true });
      return;
    }
    if (result.unknownFrom === undefined) result.slots.push({ node: argument });
    else result.uncertain.push({ slot: { node: argument }, spread: false });
  };
  for (const argument of argumentsList) add(argument);
  return result;
}

function argumentSlotPaths(
  file: Info,
  slot: ArgumentSlot,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
): string[][] {
  if (slot.node) return candidateEnvironmentPaths(file, slot.node, graph, root, aliases);
  return (slot.values || []).flatMap((value) => value.kind === 'env' ? [[]]
    : value.kind === 'object' || value.kind === 'array'
      ? environmentPaths(value.file, value.node, graph, root, aliases) : []);
}

function argumentSpreadPaths(
  file: Info,
  slot: ArgumentSlot,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
): string[][] {
  const node = slot.node && (unwrap(slot.node) || slot.node);
  if (node?.type === 'Identifier') {
    const binding = resolveBinding(file, node);
    const initializer = binding?.init && (unwrap(binding.init) || binding.init);
    if (initializer?.type === 'ArrayExpression') return environmentPaths(file, initializer, graph, root, aliases);
  }
  if (node?.type === 'ArrayExpression') return environmentPaths(file, node, graph, root, aliases);
  return argumentSlotPaths(file, slot, graph, root, aliases);
}

function argumentSlotKinds(
  file: Info,
  slot: ArgumentSlot,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  kinds: readonly ('process' | 'env' | 'config')[],
): string[] {
  if (slot.values) return slot.values.flatMap((value) =>
    value.kind === 'process' || value.kind === 'env' || value.kind === 'config' ? [value.kind] : []);
  const node = slot.node;
  if (!node || !passesEnvironmentFilter(file, node, graph, root, aliases, kinds)) return [];
  return kinds.filter((kind) => potentialSource(file, node, kind, graph, root, aliases));
}

function argumentsExpressionPaths(
  file: Info,
  original: Node | undefined,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
): { recognized: boolean; paths: string[][]; incomplete: boolean } {
  if (!original) return { recognized: false, paths: [], incomplete: false };
  let current = unwrap(original) || original;
  const suffix: string[] = [];
  let indexNode: Node | undefined;
  let suffixIncomplete = false;
  while (current.type === 'MemberExpression' || current.type === 'OptionalMemberExpression') {
    const object = unwrap(current.object) || current.object;
    if (object.type === 'Identifier' && object.name === 'arguments' && !resolveBinding(file, object)) {
      if (!current.computed) return { recognized: false, paths: [], incomplete: false };
      indexNode = current.property;
      break;
    }
    const names = current.computed
      ? evalExpr(file, current.property, graph, root, aliases, makeContext()).values.map(valueString)
        .filter((value): value is string => value !== undefined)
      : [memberName(current)];
    if (names.length !== 1 || !names[0]) {
      suffix.unshift('*');
      suffixIncomplete = true;
    } else suffix.unshift(names[0]);
    current = object;
  }
  if (!indexNode) return { recognized: false, paths: [], incomplete: false };
  let owner: Node | undefined;
  let parent = parentOf(file, original);
  while (parent) {
    if (isFunction(parent) && parent.type !== 'ArrowFunctionExpression') { owner = parent; break; }
    parent = parentOf(file, parent);
  }
  if (!owner) return { recognized: true, paths: [], incomplete: false };
  const indexValues = evalExpr(file, indexNode, graph, root, aliases, makeContext()).values.map(valueString);
  const indices = [...new Set(indexValues.filter((value): value is string => value !== undefined && /^\d+$/.test(value))
    .map(Number))];
  const dynamicIndex = indices.length !== 1;
  const calls = findCallsToFunction(owner, file, graph, root, aliases);
  const paths: string[][] = [];
  let incomplete = suffixIncomplete;
  const hasExplicitThis = owner.params?.[0]?.type === 'Identifier' && owner.params[0].name === 'this';
  const offset = hasExplicitThis ? 1 : 0;
  for (const call of calls) {
    const originalCall = call.ownerCall?.start === call.call.start ? call.ownerCall : call.call;
    const invocation = normalizeInvocation(call.file, originalCall, owner, graph, root, aliases);
    if (!invocation.resolvable) { incomplete = true; continue; }
    const callCallee = unwrap(originalCall.callee) || originalCall.callee;
    const isApplyCall = (callCallee.type === 'MemberExpression' || callCallee.type === 'OptionalMemberExpression') &&
      memberName(callCallee) === 'apply';
    const applyArguments = isApplyCall ? originalCall.arguments?.[1] : undefined;
    const applyArray = applyArguments && (unwrap(applyArguments) || applyArguments);
    const expanded = isApplyCall && applyArray?.type === 'ArrayExpression'
      ? expandInvocationArguments(applyArray.elements || [])
      : isApplyCall && applyArguments
        ? expandInvocationArguments([{ type: 'SpreadElement', argument: applyArguments }])
        : call.callbackValues
          ? expandInvocationArguments(call.call.arguments.slice(offset), call.callbackValues.slice(offset))
          : expandInvocationArguments(invocation.arguments.slice(offset), invocation.callbackValues?.slice(offset));
    const consider = (slot: ArgumentSlot): void => {
      paths.push(...argumentSlotPaths(call.file, slot, graph, root, aliases));
    };
    if (dynamicIndex) {
      for (const slot of expanded.slots) consider(slot);
      for (const { slot } of expanded.uncertain) {
        if (argumentSlotPaths(call.file, slot, graph, root, aliases).length ||
          (slot.node && passesEnvironmentFilter(call.file, slot.node, graph, root, aliases, ['process', 'env', 'config']))) incomplete = true;
      }
      if (expanded.unknownFrom !== undefined && expanded.unknownFrom < expanded.slots.length) incomplete = true;
      if (paths.length) incomplete = true;
      continue;
    }
    const slot = expanded.slots[indices[0]];
    if (slot) consider(slot);
    if (expanded.unknownFrom !== undefined && indices[0] >= expanded.unknownFrom) {
      const hasPossibleSource = expanded.uncertain.some(({ slot }) => argumentSlotPaths(call.file, slot, graph, root, aliases).length > 0 ||
        (slot.node && passesEnvironmentFilter(call.file, slot.node, graph, root, aliases, ['process', 'env', 'config'])));
      if (hasPossibleSource) incomplete = true;
    }
  }
  for (const name of suffix) {
    const remaining: string[][] = [];
    for (const item of paths) {
      if (item[0] === name || item[0] === '*') remaining.push(item.slice(1));
    }
    paths.splice(0, paths.length, ...remaining);
  }
  return { recognized: true, paths, incomplete };
}

function readCandidates(file: Info, graph: Map<string, Info>, root: string, aliases: AliasConfig, visitorKeys: Record<string, string[]>): ReadKind[] {
  const reads: ReadKind[] = [];
  for (const node of nodesOf(file)) {
    if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
      const receiver = unwrap(node.object) || node.object;
      const receiverBinding = receiver.type === 'Identifier' ? resolveBinding(file, receiver) : undefined;
      const hasForwardedPath = receiverBinding && (file.state.environmentPaths.has(receiverBinding) ||
        (receiverBinding.kind === 'import' && (() => {
          const imported = getImportBinding(receiverBinding);
          const target = imported && resolveSpecifier(root, file.abs, imported.source, aliases, file.state);
          if (!target) return false;
          if (imported.name === '*') {
            const prefix = target + '\0';
            return [...file.state.environmentExports].some((name) => name.startsWith(prefix));
          }
          return file.state.environmentExports.has(target + '\0' + imported.name);
        })()));
      if (hasForwardedPath) {
        const receiverPaths = candidateEnvironmentPaths(file, node.object, graph, root, aliases);
        if (receiverPaths.some((item) => item.length > 0 &&
          (item[0] === memberName(node) || item[0] === '*'))) continue;
      }
      const argumentSource = argumentsExpressionPaths(file, node.object, graph, root, aliases);
      const argumentsCarryEnvironment = argumentSource.paths.some((item) => item.length === 0);
      if (argumentSource.recognized && argumentSource.incomplete && !argumentsCarryEnvironment) {
        reads.push({ kind: 'env', keyNode: node.property, site: node, text: sourceText(file, node),
          result: { values: [], incomplete: true } });
        continue;
      }
      const knownEnvSource = argumentsCarryEnvironment || isEnvironmentValue(file, node.object, graph, root, aliases);
      if (!knownEnvSource) continue;
      // These names are inherited from Object.prototype. They are not env keys.
      if (ENV_PROTOTYPE_MEMBERS.has(memberName(node))) continue;
      const object = evalExpr(file, node.object, graph, root, aliases, makeContext());
      if (object.values.some((value) => value.kind === 'env') || knownEnvSource) {
        if (isWriteTarget(file, node, false)) continue;
        const evaluatedKey = node.computed
          ? evalExpr(file, node.property, graph, root, aliases, makeContext())
          : { values: [{ kind: 'string', value: memberName(node) } as Value], incomplete: false };
        const keyResult = argumentSource.incomplete
          ? { ...evaluatedKey, incomplete: true }
          : evaluatedKey;
        const hasEnv = object.values.some((value) => value.kind === 'env') || knownEnvSource;
        if (hasEnv && (node.computed || memberName(node))) {
          const keyValues = keyResult.values.map(valueString).filter((value): value is string => value !== undefined);
          const envKeys = keyValues.filter((key) => !explicitObjectProperty(
            file, node.object, key, graph, root, aliases, makeContext(), 0,
          ));
          if (keyValues.length && envKeys.length === 0 && !keyResult.incomplete) continue;
          const readText = node.computed
            ? sourceText(file, node.object) + '[' + sourceText(file, node.property) + ']'
            : sourceText(file, node.object) + '.' + memberName(node);
          reads.push({ kind: 'env', keyNode: node.property, site: node, text: readText,
            result: keyValues.length && envKeys.length !== keyValues.length
            ? bounded(envKeys.map((value) => ({ kind: 'string', value })), keyResult.incomplete, file)
            : keyResult });
        }
      }
    }
    if (node.type === 'VariableDeclarator' && node.id?.type === 'ObjectPattern' && node.init) {
      appendPatternReads(file, node.id, node.init, graph, root, aliases, reads);
    }
    if (node.type === 'AssignmentExpression' && unwrap(node.left)?.type === 'ObjectPattern') {
      appendPatternReads(file, unwrap(node.left), node.right, graph, root, aliases, reads);
    }
    if (isFunction(node)) {
      for (const param of node.params || []) {
        const parameter = unwrap(param.type === 'TSParameterProperty' ? param.parameter : param) || param;
        const pattern = parameter.type === 'AssignmentPattern' ? parameter.left : parameter;
        if (pattern.type !== 'ObjectPattern') continue;
        const annotation = pattern.typeAnnotation || parameter.typeAnnotation;
        let kind: 'process' | 'env' | undefined = isEnvironmentType(file, annotation) ? 'env'
          : isProcessType(file, annotation) ? 'process' : undefined;
        if (!kind && parameter.type === 'AssignmentPattern') {
          if (potentialSource(file, parameter.right, 'env', graph, root, aliases)) kind = 'env';
          else if (potentialSource(file, parameter.right, 'process', graph, root, aliases)) kind = 'process';
        }
        if (!kind) kind = file.state.parameterPatternFlows.get(pattern);
        appendPatternReads(file, pattern, parameter.type === 'AssignmentPattern' ? parameter.right : undefined,
          graph, root, aliases, reads, kind);
      }
    }
    if (node.type === 'BinaryExpression' && node.operator === 'in') {
      if (!isEnvironmentValue(file, node.right, graph, root, aliases)) continue;
      const result = evalExpr(file, node.left, graph, root, aliases, makeContext());
      reads.push({ kind: 'env', keyNode: node.left, site: node, text: sourceText(file, node), result });
    }
    if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
      const callee = unwrap(node.callee);
      if (callee?.type === 'MemberExpression' && memberName(callee) === 'get' &&
        callee.object?.name === 'Reflect') {
        if (!isEnvironmentValue(file, node.arguments?.[0], graph, root, aliases)) continue;
        const result = evalExpr(file, node.arguments?.[1], graph, root, aliases, makeContext());
        reads.push({ kind: 'env', keyNode: node.arguments?.[1], site: node, text: sourceText(file, node), result });
      }
      if (callee?.type === 'MemberExpression' && ['has', 'hasOwn'].includes(memberName(callee)) &&
        (callee.object?.name === 'Reflect' || callee.object?.name === 'Object')) {
        if (!isEnvironmentValue(file, node.arguments?.[0], graph, root, aliases)) continue;
        const result = evalExpr(file, node.arguments?.[1], graph, root, aliases, makeContext());
        reads.push({ kind: 'env', keyNode: node.arguments?.[1], site: node, text: sourceText(file, node), result });
      }
      if (callee?.type === 'MemberExpression' && ['hasOwnProperty', 'propertyIsEnumerable'].includes(memberName(callee))) {
        if (!isEnvironmentValue(file, callee.object, graph, root, aliases)) continue;
        const result = evalExpr(file, node.arguments?.[0], graph, root, aliases, makeContext());
        reads.push({ kind: 'env', keyNode: node.arguments?.[0], site: node, text: sourceText(file, node), result });
      }
      if (callee?.type === 'MemberExpression' && memberName(callee) === 'call' &&
        callee.object?.type === 'MemberExpression' && memberName(callee.object) === 'hasOwnProperty' &&
        callee.object.object?.type === 'MemberExpression' && callee.object.object.object?.name === 'Object') {
        const target = node.arguments?.[0];
        if (isEnvironmentValue(file, target, graph, root, aliases)) {
          const result = evalExpr(file, node.arguments?.[1], graph, root, aliases, makeContext());
          reads.push({ kind: 'env', keyNode: node.arguments?.[1], site: node, text: sourceText(file, node), result });
        }
      }
    }
  }
  return reads;
}

function isEnvironmentValue(file: Info, node: Node | undefined, graph: Map<string, Info>, root: string, aliases: AliasConfig): boolean {
  if (potentialSource(file, node, 'env', graph, root, aliases)) return true;
  if (!node) return false;
  if (!file.state.reference && !fastEnvironmentCandidate(file, node, graph, root, aliases)) {
    const onFilterMiss = file.state.onFilterMiss;
    if (!onFilterMiss) return false;
    const found = environmentPaths(file, node, graph, root, aliases).some((item) => item.length === 0);
    if (found) onFilterMiss({ file: file.display, line: lineOf(file, node), text: sourceText(file, node) });
    return found;
  }
  return environmentPaths(file, node, graph, root, aliases).some((item) => item.length === 0);
}

function candidateEnvironmentPaths(file: Info, node: Node | undefined, graph: Map<string, Info>, root: string, aliases: AliasConfig): string[][] {
  return environmentPaths(file, node, graph, root, aliases);
}

function isRequireCallExpression(node: Node | undefined): boolean {
  if (!node || (node.type !== 'CallExpression' && node.type !== 'OptionalCallExpression')) return false;
  const callee = unwrap(node.callee) || node.callee;
  return callee?.type === 'Identifier' && callee.name === 'require';
}

function passesEnvironmentFilter(file: Info, node: Node, graph: Map<string, Info>, root: string, aliases: AliasConfig,
  mode: 'paths' | readonly ('process' | 'env' | 'config')[]): boolean {
  if (file.state.reference || fastEnvironmentCandidate(file, node, graph, root, aliases)) return true;
  const onFilterMiss = file.state.onFilterMiss;
  if (!onFilterMiss) return false;
  const paths = candidateEnvironmentPaths(file, node, graph, root, aliases);
  const found = mode === 'paths' ? paths.length > 0
    : mode.some((kind) => potentialSource(file, node, kind, graph, root, aliases)) || paths.length > 0;
  if (found) onFilterMiss({ file: file.display, line: lineOf(file, node), text: sourceText(file, node) });
  return found;
}

function filteredEnvironmentPaths(file: Info, node: Node | undefined, graph: Map<string, Info>, root: string,
  aliases: AliasConfig): string[][] {
  return node && passesEnvironmentFilter(file, node, graph, root, aliases, 'paths')
    ? candidateEnvironmentPaths(file, node, graph, root, aliases) : [];
}

function patternAssignmentReceivesEnvironment(
  file: Info,
  pattern: Node,
  sourcePaths: string[][],
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
): boolean {
  const receivers: Array<{ path: string[]; rest: boolean; identifier: boolean }> = [];
  const defaults: Array<{ path: string[]; value: Node }> = [];
  const collect = (original: Node, path: string[], rest = false): void => {
    const target = unwrap(original) || original;
    if (target.type === 'Identifier') {
      receivers.push({ path, rest, identifier: true });
      return;
    }
    if (target.type === 'MemberExpression' || target.type === 'OptionalMemberExpression') {
      receivers.push({ path, rest, identifier: false });
      return;
    }
    if (target.type === 'AssignmentPattern') {
      defaults.push({ path, value: target.right });
      collect(target.left, path, rest);
      return;
    }
    if (target.type === 'RestElement') {
      collect(target.argument, path, true);
      return;
    }
    if (target.type === 'ObjectPattern') {
      for (const property of target.properties || []) {
        if (property.type === 'RestElement') {
          collect(property.argument, path, true);
          continue;
        }
        const names = property.computed
          ? evalExpr(file, property.key, graph, root, aliases, makeContext()).values
            .map(valueString).filter((value): value is string => value !== undefined)
          : [String(property.key?.name ?? property.key?.value ?? '*')];
        for (const name of names.length ? names : ['*']) collect(property.value, [...path, name]);
      }
      return;
    }
    if (target.type === 'ArrayPattern') {
      for (let index = 0; index < (target.elements || []).length; index++) {
        const element = target.elements[index];
        if (!element) continue;
        const child = element.type === 'RestElement' ? element.argument : element;
        collect(child, [...path, `[${index}]`], element.type === 'RestElement');
      }
    }
  };
  collect(pattern, []);
  const isPrefix = (prefix: string[], path: string[]): boolean => prefix.length <= path.length &&
    prefix.every((part, index) => part === '*' || path[index] === '*' || part === path[index]);
  if (receivers.some((receiver) => !receiver.identifier && sourcePaths.some((source) =>
    (source.length > 0 && isPrefix(receiver.path, source)) ||
    (receiver.path.length === 0 && source.length === 0)))) return true;
  for (const item of defaults) {
    const paths = filteredEnvironmentPaths(file, item.value, graph, root, aliases);
    for (const receiver of receivers) {
      if (receiver.identifier) continue;
      if (!isPrefix(item.path, receiver.path)) continue;
      const relativeReceiver = receiver.path.slice(item.path.length);
      if (paths.some((source) => (source.length > 0 || relativeReceiver.length === 0) &&
        isPrefix(relativeReceiver, source))) return true;
    }
  }
  return false;
}

function forOfIterablePaths(file: Info, original: Node, graph: Map<string, Info>, root: string,
  aliases: AliasConfig): string[][] {
  const right = unwrap(original) || original;
  if (right?.type === 'ArrayExpression') {
    return (right.elements || []).flatMap((element: Node | null) => element
      ? candidateEnvironmentPaths(file, element.type === 'SpreadElement' ? element.argument : element, graph, root, aliases)
      : []);
  }
  return candidateEnvironmentPaths(file, right, graph, root, aliases).flatMap((item) => {
    if (item[0]?.startsWith('[')) return [item.slice(1)];
    return item.length === 0 ? [['*']] : [];
  });
}

function fastEnvironmentCandidate(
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
  if (depth > 16) { markTruncated(file); return false; }
  const cacheable = !file.state.reference && seen.size === 0;
  if (cacheable) {
    const cached = readFlowCache(file, file.fastEnvironmentCandidateCache.get(node), depth);
    if (cached !== undefined) return cached;
  }
  const mark = markCacheState(file);
  const found = fastEnvironmentCandidateUncached(file, node, graph, root, aliases, seen, depth);
  const entry = cacheable ? makeFlowCache(file, found, depth, mark) : undefined;
  if (entry) file.fastEnvironmentCandidateCache.set(node, entry);
  return found;
}

function fastEnvironmentCandidateUncached(
  file: Info,
  original: Node | undefined,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  seen = new Set<Binding>(),
  depth = 0,
): boolean {
  if (!original || depth > 16) return false;
  const node = unwrap(original) || original;
  const hasHint = (target: Info, candidate: Node): boolean => {
    if (!candidate) return false;
    const start = candidate.start;
    const end = candidate.end;
    if (typeof start !== 'number' || typeof end !== 'number') return false;
    const offsets = target.environmentHintOffsets;
    let low = 0;
    let high = offsets.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (offsets[middle] < start) low = middle + 1;
      else high = middle;
    }
    return offsets[low] !== undefined && offsets[low] < end;
  };
  if (hasHint(file, node)) return true;
  if (node.type === 'Identifier') {
    const binding = resolveBinding(file, node);
    if (!binding) return node.name === 'process';
    if (seen.has(binding)) return node.name === 'process';
    if (binding.kind === 'parameter' && binding.parameter?.index === 0) {
      const fn = binding.parameter.fn;
      const callbackCall = fn && parentOf(file, fn);
      const callbackCallee = callbackCall?.type === 'CallExpression' ? unwrap(callbackCall.callee) : undefined;
      const dynamicImport = callbackCallee?.type === 'MemberExpression' && memberName(callbackCallee) === 'then'
        ? unwrap(callbackCallee.object) : undefined;
      if (callbackCall?.type === 'CallExpression' && callbackCall.arguments?.[0] === fn &&
        (dynamicImport?.type === 'ImportExpression' ||
          (dynamicImport?.type === 'CallExpression' && dynamicImport.callee?.type === 'Import'))) return true;
    }
    if (binding.kind === 'parameter') {
      const annotation = bindingType(file, binding);
      if (binding.path.length && typePathIsEnvironment(file, annotation,
        binding.path.map((part) => part.key?.name || part.key?.value || '*'), root, graph, aliases)) return true;
      const callbackDepth = depth + 1;
      let callback = file.state.reference ? undefined : readFlowCache(file, file.state.callbackValueCache.get(binding), callbackDepth);
      if (callback === undefined) {
        const mark = markCacheState(file);
        callback = callbackParameterValues(file, binding, graph, root, aliases, makeContext(), callbackDepth);
        const entry = !file.state.reference ? makeFlowCache(file, callback, callbackDepth, mark) : undefined;
        if (entry) file.state.callbackValueCache.set(binding, entry);
      }
      if (callback.values.some((value) => value.kind === 'env' || value.kind === 'process' || value.kind === 'config' ||
        ((value.kind === 'object' || value.kind === 'array') &&
          environmentPaths(value.file, value.node, graph, root, aliases).length > 0))) return true;
    }
    if (file.state.flowBindings.get('env')?.has(binding) || file.state.environmentPaths.get(binding)?.length) return true;
    if (binding.kind === 'import') {
      if ((binding.importSource === 'process' || binding.importSource === 'node:process') &&
        ['default', '*', 'env'].includes(binding.importName || '')) return true;
      if (binding.importSource) {
        const target = resolveSpecifier(root, file.abs, binding.importSource, aliases, file.state);
        const importedName = binding.importName || 'default';
        if (target && (file.state.environmentExports.has(target + '\0' + importedName) ||
          file.state.environmentFlowFiles.has(target) ||
          (importedName === '*' && [...file.state.environmentExports].some((name) => name.startsWith(target + '\0'))))) return true;
        const targetInfo = target ? graph.get(target) : undefined;
        if (targetInfo?.environmentHintOffsets.length) {
          const parent = parentOf(file, node);
          const exportName = importedName === '*' &&
            (parent?.type === 'MemberExpression' || parent?.type === 'OptionalMemberExpression') && parent.object === node
            ? memberName(parent) : importedName;
          const exported = exportName ? resolveExport(targetInfo, exportName, graph, root, aliases) : undefined;
          const exportedNode = exported?.binding?.init || exported?.binding?.node || exported?.node;
          if (exported?.file && exportedNode && hasHint(exported.file, exportedNode)) return true;
        }
      }
    }
    const annotation = bindingType(file, binding);
    if (annotation && (isEnvironmentType(file, annotation) || isProcessType(file, annotation) || isConfigType(file, annotation) ||
      typePathIsEnvironment(file, annotation, [], root, graph, aliases))) return true;
    if (binding.kind === 'variable' && binding.path.length && binding.init) {
      const initializer = unwrap(binding.init) || binding.init;
      const dynamic = initializer.type === 'AwaitExpression' ? unwrap(initializer.argument) || initializer.argument : initializer;
      const specifier = dynamic?.type === 'ImportExpression' ? dynamic.source?.value
        : dynamic?.type === 'CallExpression' && unwrap(dynamic.callee)?.type === 'Import' ? dynamic.arguments?.[0]?.value : undefined;
      const pathPart = binding.path[0];
      const exportName = pathPart?.kind === 'object' && pathPart.key
        ? evalExpr(file, pathPart.key, graph, root, aliases, makeContext()).values.map(valueString).find((value) => value !== undefined)
        : undefined;
      if (typeof specifier === 'string' && exportName) {
        const target = resolveSpecifier(root, file.abs, specifier, aliases, file.state);
        if (target && file.state.environmentExports.has(target + '\0' + exportName)) return true;
      }
      if (isRequireCallExpression(binding.init)) {
        const evaluated = evalExpr(file, node, graph, root, aliases, makeContext(), depth + 1);
        if (evaluated.values.some((value) => value.kind === 'env' || value.kind === 'process' || value.kind === 'config' ||
          (value.kind === 'function' && returnsSource({ file: value.file, node: value.node }, 'env', graph, root, aliases, new Set()))) ||
          environmentPaths(file, node, graph, root, aliases).length > 0) return true;
      }
    }
    if (binding.kind === 'variable' && binding.init) {
      const init = unwrap(binding.init) || binding.init;
      const requireMember = (init.type === 'MemberExpression' || init.type === 'OptionalMemberExpression') &&
        isRequireCallExpression(init.object);
      if (requireMember) {
        const evaluated = evalExpr(file, node, graph, root, aliases, makeContext(), depth + 1);
        if (evaluated.values.some((value) => value.kind === 'env' || value.kind === 'process' || value.kind === 'config') ||
          environmentPaths(file, node, graph, root, aliases).length > 0) return true;
      }
    }
    if (binding.kind === 'variable' && !binding.init) {
      let declaration = parentOf(file, binding.node);
      while (declaration && declaration.type !== 'VariableDeclaration') declaration = parentOf(file, declaration);
      const loop = declaration && parentOf(file, declaration);
      if (loop?.type === 'ForOfStatement' && loop.left === declaration) {
        const evaluated = evalExpr(file, node, graph, root, aliases, makeContext(), depth + 1);
        if (evaluated.values.some((value) => value.kind === 'env' || value.kind === 'process' || value.kind === 'config' ||
          ((value.kind === 'object' || value.kind === 'array') &&
            environmentPaths(value.file, value.node, graph, root, aliases).length > 0))) return true;
      }
    }
    seen.add(binding);
    try {
      if (binding.init && fastEnvironmentCandidate(file, binding.init, graph, root, aliases, seen, depth + 1)) return true;
      if (binding.defaults.some((value) => fastEnvironmentCandidate(file, value.node, graph, root, aliases, seen, depth + 1))) return true;
      return false;
    } finally {
      seen.delete(binding);
    }
  }
  if (node.type === 'ThisExpression') {
    const cls = enclosingClass(file, node);
    // Class field values and constructor arguments can establish the source
    // outside the member access itself. Flow indexing marks those files, while
    // the file-level hint also covers locally declared env-bearing classes.
    return !!cls && (file.state.environmentFlowFiles.has(file.abs) || file.environmentHintOffsets.length > 0);
  }
  if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
    const object = unwrap(node.object) || node.object;
    if (object?.type === 'Identifier') {
      const binding = resolveBinding(file, object);
      const annotation = binding && bindingType(file, binding);
      if (annotation && (hasHint(file, annotation) || typePathIsEnvironment(file, annotation,
        [memberName(node)], root, graph, aliases))) return true;
      if (binding?.kind === 'import') {
        const imported = getImportBinding(binding);
        const module = imported && moduleFor(root, file, imported.source, graph, aliases);
        const exported = module && imported && imported.name !== '*'
          ? resolveExport(module, imported.name, graph, root, aliases) : undefined;
        if (exported?.value?.kind === 'module') {
          const values = propertyCandidates(file, exported.value, memberName(node), graph, root, aliases, makeContext(), depth + 1);
          if (values.some((value) => value.kind === 'env' || value.kind === 'process' || value.kind === 'config' ||
            ((value.kind === 'object' || value.kind === 'array') &&
              environmentPaths(value.file, value.node, graph, root, aliases).length > 0))) return true;
        }
      }
    }
    if (fastEnvironmentCandidate(file, node.object, graph, root, aliases, seen, depth + 1)) return true;
    return false;
  }
  if (node.type === 'NewExpression') {
    if (fastEnvironmentCandidate(file, node.callee, graph, root, aliases, seen, depth + 1)) return true;
    return (node.arguments || []).some((argument: Node) => fastEnvironmentCandidate(
      file, argument.type === 'SpreadElement' ? argument.argument : argument, graph, root, aliases, seen, depth + 1,
    ));
  }
  if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
    const callee = unwrap(node.callee) || node.callee;
    const member = callee?.type === 'MemberExpression' || callee?.type === 'OptionalMemberExpression';
    if (member && memberName(callee) === 'valueOf') {
      return fastEnvironmentCandidate(file, callee.object, graph, root, aliases, seen, depth + 1);
    }
    if (callee?.type === 'Identifier' && callee.name === 'structuredClone') {
      return fastEnvironmentCandidate(file, node.arguments?.[0], graph, root, aliases, seen, depth + 1);
    }
    if (member && (isObjectMethod(callee, 'freeze') || isObjectMethod(callee, 'assign') ||
      (callee.object?.name === 'JSON' && memberName(callee) === 'parse'))) {
      return (node.arguments || []).some((argument: Node) => fastEnvironmentCandidate(
        file, argument.type === 'SpreadElement' ? argument.argument : argument, graph, root, aliases, seen, depth + 1,
      ));
    }
    const receiver = member ? unwrap(callee.object) || callee.object : undefined;
    const functionBinding = callee?.type === 'Identifier' ? resolveBinding(file, callee) : undefined;
    if (functionBinding && ['import', 'variable', 'function'].includes(functionBinding.kind)) {
      const targets = functionFromExpression(file, callee, graph, root, aliases);
      if (targets.some((target) => returnsSource(target, 'env', graph, root, aliases, new Set()) ||
        returnsSource(target, 'process', graph, root, aliases, new Set()))) return true;
      if (functionBinding.kind === 'import' && (potentialSource(file, node, 'env', graph, root, aliases) ||
        potentialSource(file, node, 'process', graph, root, aliases) ||
        potentialSource(file, node, 'config', graph, root, aliases) ||
        candidateEnvironmentPaths(file, node, graph, root, aliases).length > 0)) return true;
    }
    const localFunction = functionBinding?.kind === 'function' ? functionBinding.init
      : functionBinding?.kind === 'variable' && isFunction(functionBinding.init) ? functionBinding.init : undefined;
    const importedFunction = functionBinding?.kind === 'import' &&
      fastEnvironmentCandidate(file, callee, graph, root, aliases, seen, depth + 1);
    const receiverBinding = receiver?.type === 'Identifier' ? resolveBinding(file, receiver) : undefined;
    const thisMethod = member && receiver?.type === 'ThisExpression' &&
      (file.environmentHintOffsets.length > 0 || file.state.environmentFlowFiles.has(file.abs));
    const objectMethod = member && (receiver?.type === 'ObjectExpression' ||
      (receiverBinding?.kind === 'variable' && receiverBinding.init?.type === 'ObjectExpression'));
    const classMethod = member && receiver?.type === 'Identifier' && receiverBinding?.kind === 'class' &&
      !!receiverBinding.init && hasHint(file, receiverBinding.init);
    const importedMethod = member && receiver?.type === 'Identifier' && receiverBinding?.kind === 'import' &&
      fastEnvironmentCandidate(file, receiver, graph, root, aliases, seen, depth + 1);
    if (!localFunction && !importedFunction && !thisMethod && !objectMethod && !classMethod && !importedMethod && !isFunction(callee)) return false;
    const targets = localFunction ? [{ file, node: localFunction }]
      : isFunction(callee) ? [{ file, node: callee }]
        : functionFromExpression(file, callee, graph, root, aliases);
    for (const target of targets) {
      const identity = target.file.abs + ':' + target.node.start;
      const active = target.file.state.activeFunctions;
      if (active.has(identity)) return true;
      if (!target.node.returnType && !hasHint(target.file, target.node.body)) continue;
      active.add(identity);
      try {
        let returns = target.file.state.reference ? undefined : target.file.functionReturns.get(target.node);
        if (!returns) {
          if (target.node.body?.type === 'BlockStatement') {
            returns = [];
            const pending = [target.node.body];
            while (pending.length) {
              const current = pending.pop()!;
              if (current !== target.node.body && isFunction(current)) continue;
              if (current.type === 'ReturnStatement' && current.argument) returns.push(current.argument);
              pushChildren(current, target.file.visitorKeys, pending);
            }
          } else returns = target.node.body ? [target.node.body] : [];
          if (!target.file.state.reference) target.file.functionReturns.set(target.node, returns);
        }
        if (target.node.returnType && isEnvironmentType(target.file, target.node.returnType)) return true;
        if (returns.some((expression) => fastEnvironmentCandidate(target.file, expression, graph, root, aliases))) return true;
        for (const expression of returns) {
          const index = parameterIndexForExpression(target.file, expression, target.node);
          if (index === undefined) continue;
          const argument = node.arguments?.[index];
          if (argument && fastEnvironmentCandidate(file,
            argument.type === 'SpreadElement' ? argument.argument : argument, graph, root, aliases, seen, depth + 1)) return true;
        }
        if (hasHint(target.file, target.node.body) && returnsSource(target, 'env', graph, root, aliases, new Set())) return true;
      } finally {
        active.delete(identity);
      }
    }
    return false;
  }
  if (node.type === 'ObjectExpression' || node.type === 'ObjectPattern') {
    return (node.properties || []).some((property: Node) => {
      if (property.type === 'SpreadElement' || property.type === 'RestElement') {
        return fastEnvironmentCandidate(file, property.argument, graph, root, aliases, seen, depth + 1);
      }
      if (property.type === 'ObjectMethod') return hasHint(file, property);
      return fastEnvironmentCandidate(file, property.value, graph, root, aliases, seen, depth + 1);
    });
  }
  if (node.type === 'ArrayExpression' || node.type === 'ArrayPattern') {
    return (node.elements || []).some((element: Node | null) => element &&
      fastEnvironmentCandidate(file, element.type === 'SpreadElement' ? element.argument : element, graph, root, aliases, seen, depth + 1));
  }
  if (node.type === 'ConditionalExpression') return fastEnvironmentCandidate(file, node.consequent, graph, root, aliases, seen, depth + 1) ||
    fastEnvironmentCandidate(file, node.alternate, graph, root, aliases, seen, depth + 1);
  if (node.type === 'LogicalExpression') return fastEnvironmentCandidate(file, node.left, graph, root, aliases, seen, depth + 1) ||
    fastEnvironmentCandidate(file, node.right, graph, root, aliases, seen, depth + 1);
  if (node.type === 'SequenceExpression') {
    const expressions = node.expressions || [];
    return !!expressions.length && fastEnvironmentCandidate(file, expressions[expressions.length - 1], graph, root, aliases, seen, depth + 1);
  }
  if (node.type === 'AssignmentExpression') {
    if (node.operator === '=') return fastEnvironmentCandidate(file, node.right, graph, root, aliases, seen, depth + 1);
    if (['||=', '&&=', '??='].includes(node.operator)) return fastEnvironmentCandidate(file, node.left, graph, root, aliases, seen, depth + 1) ||
      fastEnvironmentCandidate(file, node.right, graph, root, aliases, seen, depth + 1);
    return false;
  }
  if (node.type === 'AwaitExpression' || node.type === 'TSAsExpression' || node.type === 'TSSatisfiesExpression' ||
    node.type === 'TSNonNullExpression' || node.type === 'ParenthesizedExpression') {
    return fastEnvironmentCandidate(file, node.argument || node.expression, graph, root, aliases, seen, depth + 1);
  }
  if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression' ||
    node.type === 'ObjectMethod' || node.type === 'ClassMethod' || node.type === 'ClassPrivateMethod') {
    if (node.body?.type !== 'BlockStatement') return fastEnvironmentCandidate(file, node.body, graph, root, aliases, seen, depth + 1);
    let returns = file.state.reference ? undefined : file.functionReturns.get(node);
    if (!returns) {
      returns = [];
      const pending = [node.body];
      while (pending.length) {
        const candidate = pending.pop()!;
        if (candidate !== node.body && isFunction(candidate)) continue;
        if (candidate.type === 'ReturnStatement' && candidate.argument) returns.push(candidate.argument);
        pushChildren(candidate, file.state.visitorKeys, pending);
      }
      if (!file.state.reference) file.functionReturns.set(node, returns);
    }
    return returns.some((expression) => fastEnvironmentCandidate(file, expression, graph, root, aliases, seen, depth + 1));
  }
  return false;
}

const ENV_PROTOTYPE_MEMBERS = new Set([
  'hasOwnProperty', 'propertyIsEnumerable', 'isPrototypeOf', 'toString', 'toLocaleString', 'valueOf',
  'constructor', '__proto__', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__',
]);

function isWriteTarget(file: Info, node: Node, deleteOnly: boolean): boolean {
  let outer = node;
  let parent = parentOf(file, outer);
  while (parent && ['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'ParenthesizedExpression'].includes(parent.type)) {
    outer = parent; parent = parentOf(file, outer);
  }
  if (parent?.type === 'UnaryExpression' && parent.operator === 'delete') return true;
  if (parent?.type === 'UpdateExpression') return true;
  if (parent?.type === 'AssignmentExpression' && parent.left === outer && parent.operator === '=') return true;
  if (deleteOnly) return false;
  return false;
}

function addKey(keys: Map<string, Map<string, EnvCodeSite>>, key: string, file: Info, node: Node, siteFile = file): void {
  if (!KEY_NAME.test(key)) return;
  let sites = keys.get(key);
  if (!sites) { sites = new Map(); keys.set(key, sites); }
  const line = lineOf(siteFile, node);
  sites.set(siteFile.display + ':' + line, { file: siteFile.display, line });
}

function addUnknown(unknown: EnvUnknownRead[], file: Info, node: Node, text: string): void {
  unknown.push({ file: file.display, line: lineOf(file, node), text });
}

function withAnalysisFile<T>(file: Info, operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    const original = error instanceof Error ? error.message : String(error);
    if (original.startsWith(file.display + ':') || /^(?:[^:\n]+[\\/])?[^\\/:\n]+\.(?:[cm]?[jt]sx?):\s/.test(original)) throw error;
    const contextual = new Error(file.display + ': ' + original);
    Object.defineProperty(contextual, 'cause', { value: error, configurable: true });
    throw contextual;
  }
}

function directProcessExpression(file: Info, original: Node | undefined, seen = new Set<Binding>()): boolean {
  const node = original && (unwrap(original) || original);
  if (!node) return false;
  if (node.type === 'Identifier') {
    const binding = resolveBinding(file, node);
    if (!binding) return node.name === 'process';
    if (binding.kind === 'import' &&
      (binding.importSource === 'process' || binding.importSource === 'node:process') &&
      (binding.importName === 'default' || binding.importName === '*')) return true;
    if (binding.kind === 'variable' && binding.init && !binding.changed && !seen.has(binding)) {
      seen.add(binding);
      try { return directProcessExpression(file, binding.init, seen); }
      finally { seen.delete(binding); }
    }
    return false;
  }
  if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
    const object = unwrap(node.object) || node.object;
    return memberName(node) === 'process' && object?.type === 'Identifier' &&
      (object.name === 'globalThis' || object.name === 'global') && !resolveBinding(file, object) ||
      node.computed && object?.type === 'Identifier' && object.name === 'globalThis' && !resolveBinding(file, object) &&
        unwrap(node.property)?.type === 'StringLiteral' && unwrap(node.property)?.value === 'process';
  }
  if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
    const callee = unwrap(node.callee) || node.callee;
    return callee?.type === 'Identifier' && callee.name === 'require' && !resolveBinding(file, callee) &&
      ['process', 'node:process'].includes(node.arguments?.[0]?.value);
  }
  return false;
}

function directEnvironmentExpression(file: Info, original: Node | undefined, seen = new Set<Binding>()): boolean {
  const node = original && (unwrap(original) || original);
  if (!node) return false;
  if (node.type === 'Identifier') {
    const binding = resolveBinding(file, node);
    if (binding?.kind === 'import' &&
      (binding.importSource === 'process' || binding.importSource === 'node:process') && binding.importName === 'env') return true;
    if (!binding || binding.kind !== 'variable' || !binding.init || binding.changed || seen.has(binding)) return false;
    let declaration: Node | undefined = parentOf(file, binding.node);
    while (declaration && declaration.type !== 'VariableDeclarator') declaration = parentOf(file, declaration);
    const statement = declaration ? parentOf(file, declaration) : undefined;
    if (statement?.kind !== 'const') return false;
    seen.add(binding);
    try {
      if (binding.path.length) {
        const first = binding.path[0];
        const key = first?.key?.value ?? first?.key?.name;
        return first.kind === 'object' && key === 'env' && directProcessExpression(file, binding.init);
      }
      return directEnvironmentExpression(file, binding.init, seen);
    } finally { seen.delete(binding); }
  }
  if (node.type !== 'MemberExpression' && node.type !== 'OptionalMemberExpression') return false;
  const object = unwrap(node.object) || node.object;
  if (object?.type === 'MetaProperty' && object.meta?.name === 'import' && object.property?.name === 'meta') {
    return memberName(node) === 'env';
  }
  return memberName(node) === 'env' && directProcessExpression(file, node.object);
}

function applyLiteralReadFallback(
  files: readonly Info[],
  keys: Map<string, Map<string, EnvCodeSite>>,
  unknown: readonly EnvUnknownRead[],
  onFallback?: (site: FallbackSite) => void,
): void {
  const record = (file: Info, node: Node, key: string): void => {
    if (!KEY_NAME.test(key)) return;
    const line = lineOf(file, node);
    const siteKey = file.display + ':' + line;
    if (keys.get(key)?.has(siteKey) || unknown.some((item) => item.file === file.display && item.line === line)) return;
    addKey(keys, key, file, node);
    onFallback?.({ file: file.display, line, key });
  };

  for (const file of files) {
    if (!file.state.reference && !sourceMayContainEnvironment(file.source) && !file.state.scanRelevantFiles.has(file.abs)) continue;
    const visitPattern = (pattern: Node, source: Node, sourceKind: 'process' | 'env'): void => {
      let target = unwrap(pattern) || pattern;
      if (target.type === 'AssignmentPattern') target = target.left;
      if (target.type !== 'ObjectPattern') return;
      for (const property of target.properties || []) {
        if (property.type === 'RestElement') continue;
        const names = property.computed
          ? (property.key?.type === 'StringLiteral' ? [property.key.value] : [])
          : [property.key?.name ?? property.key?.value];
        const child = unwrap(property.value) || property.value;
        if (sourceKind === 'process') {
          if (names.includes('env')) visitPattern(child, source, 'env');
        } else {
          for (const name of names) if (typeof name === 'string') record(file, property, name);
        }
      }
    };
    for (const node of nodesOf(file)) {
      if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
        if (!directEnvironmentExpression(file, node.object) || isWriteTarget(file, node, false)) continue;
        if (ENV_PROTOTYPE_MEMBERS.has(memberName(node))) continue;
        const key = node.computed
          ? node.property?.type === 'StringLiteral' ? node.property.value : undefined
          : node.property?.name;
        if (typeof key === 'string') record(file, node, key);
      } else if (node.type === 'VariableDeclarator' && node.id?.type === 'ObjectPattern' && node.init) {
        if (directEnvironmentExpression(file, node.init)) visitPattern(node.id, node.init, 'env');
        else if (directProcessExpression(file, node.init)) visitPattern(node.id, node.init, 'process');
      } else if (node.type === 'AssignmentExpression' && unwrap(node.left)?.type === 'ObjectPattern') {
        if (directEnvironmentExpression(file, node.right)) visitPattern(unwrap(node.left), node.right, 'env');
        else if (directProcessExpression(file, node.right)) visitPattern(unwrap(node.left), node.right, 'process');
      } else if (isFunction(node)) {
        for (const original of node.params || []) {
          const parameter = unwrap(original.type === 'TSParameterProperty' ? original.parameter : original) || original;
          const pattern = parameter.type === 'AssignmentPattern' ? parameter.left : parameter;
          if (pattern.type !== 'ObjectPattern' || parameter.type !== 'AssignmentPattern') continue;
          if (directEnvironmentExpression(file, parameter.right)) visitPattern(pattern, parameter.right, 'env');
          else if (directProcessExpression(file, parameter.right)) visitPattern(pattern, parameter.right, 'process');
        }
      } else if (node.type === 'BinaryExpression' && node.operator === 'in' &&
        node.left?.type === 'StringLiteral' && directEnvironmentExpression(file, node.right)) {
        record(file, node, node.left.value);
      }
    }
  }
}

function formatConfigUnknown(file: Info, callee: Node, first: Node | undefined): string {
  return sourceText(file, callee) + '(' + sourceText(file, first) + ')';
}

function evaluateKeyRead(
  read: ReadKind,
  file: Info,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  keys: Map<string, Map<string, EnvCodeSite>>,
  unknown: EnvUnknownRead[],
  context: Context,
  callSite?: { file: Info; node: Node },
): boolean {
  const evaluated = read.result || (read.keyNode ? evalExpr(file, read.keyNode, graph, root, aliases, context) : { values: [], incomplete: true });
  const isCall = read.kind === 'config';
  const valid = isCall ? CALL_KEY : KEY_NAME;
  const strings = evaluated.values.map(valueString).filter((value): value is string => value !== undefined);
  let found = false;
  for (const value of strings) {
    if (!valid.test(value)) continue;
    addKey(keys, value, callSite?.file || file, callSite?.node || read.site);
    found = true;
  }
  const hasUnknown = evaluated.incomplete || !strings.length;
  if (hasUnknown) {
    if (callSite) {
      const owner = enclosingFunction(file, read.site);
      const index = owner && parameterIndexForExpression(file, read.keyNode, owner);
      const argument = (callSite.node.arguments || [])[index ?? 0];
      addUnknown(unknown, callSite.file, callSite.node, sourceText(callSite.file, callSite.node.callee) + '(' + sourceText(callSite.file, argument) + ')');
    } else addUnknown(unknown, file, read.site, read.text);
  }
  return found || hasUnknown;
}

function scanInfo(
  file: Info,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  configuredCalls: string[][],
  keys: Map<string, Map<string, EnvCodeSite>>,
  unknown: EnvUnknownRead[],
  onUnaccounted?: (site: UnaccountedSite) => void,
  handledSchemas: Set<Node> = new Set(),
): void {
  file.scanNodes = [...nodesOf(file)];
  const callNodes: Node[] = [];
  const callAndNewNodes: Node[] = [];
  const memberNodes: Node[] = [];
  const valueNodes: Node[] = [];
  const flowNodes: Node[] = [];
  for (const node of file.scanNodes) {
    if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') callNodes.push(node);
    if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression' || node.type === 'NewExpression') callAndNewNodes.push(node);
    if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') memberNodes.push(node);
    if (isValueExpression(node)) valueNodes.push(node);
    if (node.type === 'ExportDefaultDeclaration' || node.type === 'ExportNamedDeclaration' ||
      node.type === 'AssignmentExpression' || node.type === 'ForOfStatement' || node.type === 'ReturnStatement' ||
      (isFunction(node) && node.body && node.body.type !== 'BlockStatement')) flowNodes.push(node);
  }
  const environmentContext = file.state.reference || fileMayReadEnvironment(file, graph, root, aliases);
  const reads = environmentContext ? readCandidates(file, graph, root, aliases, file.state.visitorKeys) : [];
  const wrapperReads = new Map<Node, ReadKind[]>();
  const accountedConfigReads = new Set<Node>();

  for (const read of reads) {
    const keyExpression = read.keyNode;
    const fn = enclosingFunction(file, read.site);
    if (fn && keyExpression && dependsOnParameter(file, keyExpression, fn)) {
      const evaluated = read.result;
      if (!evaluated?.values.length || evaluated.incomplete) {
        const list = wrapperReads.get(fn) || [];
        list.push(read); wrapperReads.set(fn, list);
      }
    }
  }

  const nonCallMembers = new Set<Node>();
  for (const node of callNodes) {
    const callee = unwrap(node.callee);
    if (!callee) continue;
    const calleeText = sourceText(file, callee, 200);
    const names = calleeText.replace(/\s+/g, '').split('.');
    const configured = configuredCalls.some((item) => item.length <= names.length &&
      item.every((part, index) => names[names.length - item.length + index] === part));
    const checkNestConfig = (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') &&
      (memberName(callee) === 'get' || memberName(callee) === 'getOrThrow');
    const receiver = (configured || checkNestConfig) &&
      (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') &&
      potentialSource(file, callee.object, 'config', graph, root, aliases)
      ? evalExpr(file, callee.object, graph, root, aliases, makeContext()) : { values: [], incomplete: true };
    const nestConfig = receiver.values.some((value) => value.kind === 'config') &&
      (memberName(callee) === 'get' || memberName(callee) === 'getOrThrow');
    if (!configured && !nestConfig) continue;
    accountedConfigReads.add(node);
    const first = node.arguments?.[0];
    const result = first ? evalExpr(file, first, graph, root, aliases, makeContext()) : { values: [], incomplete: true };
    const read: ReadKind = { kind: 'config', keyNode: first, site: node, text: formatConfigUnknown(file, callee, first), callee, result };
    const fn = enclosingFunction(file, node);
    if (fn && first && dependsOnParameter(file, first, fn) && (!result.values.length || result.incomplete)) {
      const list = wrapperReads.get(fn) || []; list.push(read); wrapperReads.set(fn, list);
    } else {
      evaluateKeyRead(read, file, graph, root, aliases, keys, unknown, makeContext());
    }
    if (callee.type === 'MemberExpression') nonCallMembers.add(callee);
  }

  const wrapperInvocation = (
    fn: { file: Info; node: Node },
    inherited: Context,
    callSite: CallSite,
    depth: number,
    visited: Set<string>,
  ): void => {
    if (depth > 5) return;
    const identity = fn.file.abs + ':' + fn.node.start;
    if (visited.has(identity)) return;
    const nextVisited = new Set(visited); nextVisited.add(identity);
    const mapped = valuesForCall(fn, callSite.file, callSite.call, graph, root, aliases, inherited, callSite.callbackValues);
    const pending = [fn.node];
    while (pending.length) {
      const item = pending.pop()!;
      if (item.type === 'CallExpression' || item.type === 'OptionalCallExpression') {
        const targets = functionFromExpression(fn.file, item.callee, graph, root, aliases);
        const target = targets[0];
        if (target && wrapperReads.get(target.node)?.length) {
          wrapperInvocation(target, mapped, { file: fn.file, call: item }, depth + 1, nextVisited);
        }
      }
      pushChildren(item, fn.file.visitorKeys, pending);
    }
    for (const read of wrapperReads.get(fn.node) || []) {
      const adapted: ReadKind = { ...read };
      adapted.result = read.keyNode ? evalExpr(fn.file, read.keyNode, graph, root, aliases, mapped, 0) : { values: [], incomplete: true };
      evaluateKeyRead(adapted, fn.file, graph, root, aliases, keys, unknown, mapped, { file: callSite.file, node: callSite.call });
    }
  };

  for (const [fn, functionReads] of wrapperReads) {
    let incomplete = !callSitesComplete({ file, node: fn }, graph, root, aliases);
    const calls = findCallsToFunction(fn, file, graph, root, aliases);
    if (!calls.length) {
      for (const read of functionReads) evaluateKeyRead(read, file, graph, root, aliases, keys, unknown, makeContext());
      continue;
    }
    for (const call of calls) {
      const caller = enclosingFunction(call.file, call.ownerCall || call.call);
      const hasUnknownParameter = caller && callHasUnknownParameter(call.file, call.call, graph, root, aliases, makeContext());
      if (caller && hasUnknownParameter) {
        const contextMark = markCacheState(file);
        const outerCalls = inheritedCallContexts({ file: call.file, node: caller }, graph, root, aliases, makeContext(), 0, new Set());
        if (outerCalls.length) {
          for (const outerCall of outerCalls) {
            if (!outerCall.complete) incomplete = true;
            wrapperInvocation({ file, node: fn }, outerCall.context, call, 0, new Set());
          }
          continue;
        }
        if (contextMark.truncationVersion !== file.state.truncationVersion) incomplete = true;
      }
      if (caller && wrapperReads.has(caller)) {
        // The enclosing wrapper will expand this call when invoked.
        if (!callSitesComplete({ file: call.file, node: caller }, graph, root, aliases)) incomplete = true;
        continue;
      }
      wrapperInvocation({ file, node: fn }, makeContext(), call, 0, new Set());
    }
    if (incomplete) {
      for (const read of functionReads) evaluateKeyRead(read, file, graph, root, aliases, keys, unknown, makeContext());
    }
  }

  for (const read of reads) {
    const fn = enclosingFunction(file, read.site);
    if (fn && wrapperReads.get(fn)?.includes(read)) continue;
    evaluateKeyRead(read, file, graph, root, aliases, keys, unknown, makeContext());
  }

  // Env values used outside a supported read are unknown. Aliases in declarations and known copy/forward calls are flow edges.
  if (environmentContext) for (const node of valueNodes) {
    if (node.type === 'Identifier' && file.declarations.has(node)) continue;
    if (node.type === 'Identifier' && isTypePosition(file, node)) continue;
    if (node.type === 'Identifier') {
      const parent = parentOf(file, node);
      if (parent?.type === 'ImportSpecifier' || parent?.type === 'ImportDefaultSpecifier' || parent?.type === 'ImportNamespaceSpecifier') continue;
      if ((parent?.type === 'MemberExpression' || parent?.type === 'OptionalMemberExpression') && parent.property === node && !parent.computed) continue;
      if (parent?.type === 'ObjectProperty' && parent.key === node && !parent.computed) continue;
    }
    if (!potentialSource(file, node, 'env', graph, root, aliases)) continue;
    const value = evalExpr(file, node, graph, root, aliases, makeContext());
    if (!value.values.some((item) => item.kind === 'env' || item.kind === 'object' || item.kind === 'array')) continue;
    const outer = outerNode(file, node);
    if (node !== outer) continue;
    const parent = parentOf(file, outer);
    if (parent?.type === 'NewExpression' &&
      parent.arguments?.includes(outer) && exportedContainerName(file, parent, parentOf(file, parent))) continue;
    if ((parent?.type === 'CallExpression' || parent?.type === 'OptionalCallExpression') && handledSchemas.has(parent)) continue;
    const exportedContainer = exportedContainerName(file, outer, parent);
    if (exportedContainer) {
      const consumers = file.state.moduleConsumers.get(file.abs) || [];
      const binding = parent?.type === 'VariableDeclarator' ? resolveBinding(file, parent.id) : undefined;
      const hasLocalUse = bindingHasLocalUse(file, binding);
      if (hasLocalUse || (file.state.environmentExports.has(file.abs + '\0' + exportedContainer) && consumers.length > 0)) continue;
      addUnknown(unknown, file, outer, sourceText(file, outer));
      continue;
    }
    if (isSupportedEnvUse(file, outer, parent, graph, root, aliases)) continue;
    if (parent?.type === 'ExportDefaultDeclaration' && file.state.environmentExports.has(file.abs + '\0default') &&
      (file.state.moduleConsumers.get(file.abs) || []).length > 0) continue;
    addUnknown(unknown, file, outer, sourceText(file, outer));
  }

  if (environmentContext) for (const node of callAndNewNodes) {
    if (handledSchemas.has(node)) continue;
    const callee = unwrap(node.callee) || node.callee;
    const args = node.arguments || [];
    if (isEnvironmentWriteCall(file, node, graph, root, aliases)) continue;
    const objectAssign = isObjectMethod(callee, 'assign');
    const argumentPaths = args.map((argument: Node, index: number) => {
      if (objectAssign && index === 0) return [];
      const value = argument.type === 'SpreadElement' ? argument.argument : argument;
      if (!passesEnvironmentFilter(file, value, graph, root, aliases, 'paths')) return [];
      return candidateEnvironmentPaths(file, value, graph, root, aliases);
    });
    if (!argumentPaths.some((paths: string[][]) => paths.length > 0)) continue;
    const knownCopy = isEnvironmentCopyCall(file, node, graph, root, aliases);
    if (objectAssign) {
      const target = unwrap(args[0]) || args[0];
      const existingTarget = target?.type === 'Identifier' || target?.type === 'MemberExpression' ||
        target?.type === 'OptionalMemberExpression';
      const sourceIndex = argumentPaths.findIndex((paths: string[][], index: number) => index > 0 && paths.length > 0);
      if (existingTarget && sourceIndex >= 0 && !trackedPropertyAssignments.get(file.state)?.has(node)) {
        const targetPaths = candidateEnvironmentPaths(file, args[0], graph, root, aliases);
        if (!targetPaths.some((item) => item.length === 0)) {
          addUnknown(unknown, file, node, sourceText(file, args[sourceIndex]));
        }
      }
    }
    let userTargets = node.type === 'NewExpression'
      ? evalExpr(file, node.callee, graph, root, aliases, makeContext()).values.flatMap((value) => value.kind === 'class'
        ? (value.node.body?.body || []).filter((member: Node) =>
          (member.kind === 'constructor' || member.key?.name === 'constructor') && member.body)
        : [])
      : functionFromExpression(file, node.callee, graph, root, aliases).filter((target) => !!target.node.body);
    if (node.type !== 'NewExpression' && (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') &&
      ['call', 'apply'].includes(memberName(callee))) {
      const targetExpression = callee.object;
      const targets = functionFromExpression(file, targetExpression, graph, root, aliases);
      const invocation = normalizeInvocation(file, node, targets[0]?.node, graph, root, aliases);
      userTargets = invocation.resolvable ? targets.filter((target) => !!target.node.body) : [];
    }
    if (node.type !== 'NewExpression' && (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') &&
      memberName(callee) === 'bind') {
      userTargets.push(...functionFromExpression(file, callee.object, graph, root, aliases).filter((target) => !!target.node.body));
    }
    const knownSuperTarget = callee.type === 'Super' && hasSuperConstructor(file, node, graph, root, aliases);
    for (let index = 0; index < args.length; index++) {
      const argument = args[index].type === 'SpreadElement' ? args[index].argument : args[index];
      const paths = argumentPaths[index];
      if (!paths.length) continue;
      if (knownCopy) continue;
      if (isEnvironmentReadCall(file, node)) continue;
      if (userTargets.length || knownSuperTarget) continue;
      const nestedJsonCopy = callee.type === 'MemberExpression' && callee.object?.name === 'JSON' &&
        memberName(callee) === 'stringify' && parentOf(file, node)?.type === 'CallExpression' &&
        unwrap(parentOf(file, node).callee)?.type === 'MemberExpression' &&
        memberName(unwrap(parentOf(file, node).callee)) === 'parse';
      if (nestedJsonCopy) continue;
      if (isObjectMethod(callee, 'assign') && index > 0 && args[0] &&
        potentialSource(file, args[0], 'env', graph, root, aliases)) continue;
      addUnknown(unknown, file, node, sourceText(file, argument));
    }
  }

  if (environmentContext) for (const node of flowNodes) {
    if (isFunction(node) && node.body && node.body.type !== 'BlockStatement' &&
      filteredEnvironmentPaths(file, node.body, graph, root, aliases).length) {
      const declaration = parentOf(file, node);
      const variable = declaration?.type === 'VariableDeclarator' && declaration.init === node ? declaration.id : undefined;
      const variableStatement = declaration?.type === 'VariableDeclarator' ? parentOf(file, declaration) : undefined;
      const exportParent = variableStatement ? parentOf(file, variableStatement) : undefined;
      const exportedName = variable?.type === 'Identifier' && exportParent?.type === 'ExportNamedDeclaration' ? variable.name : undefined;
      const referenced = variable?.type === 'Identifier' && bindingHasLocalUse(file, resolveBinding(file, variable));
      const importedUse = exportedName ? hasEnvironmentExportConsumer(file, exportedName) : false;
      const immediateCall = (declaration?.type === 'CallExpression' || declaration?.type === 'OptionalCallExpression') &&
        unwrap(declaration.callee) === node;
      if (!referenced && !importedUse && !immediateCall && !isKnownCallbackArgument(file, node) &&
        !findCallsToFunction({ file, node }, file, graph, root, aliases).length) {
        addUnknown(unknown, file, node.body, sourceText(file, node.body));
      }
    }
    if (node.type === 'ExportDefaultDeclaration') {
      const expression = node.declaration;
      if (isFunction(unwrap(expression))) continue;
      const paths = filteredEnvironmentPaths(file, expression, graph, root, aliases);
      if (paths.length && !hasEnvironmentExportConsumer(file, 'default') &&
        !classInstanceHasEnvironmentRead(file, expression, graph, root, aliases) &&
        !unknown.some((item) => item.file === file.display && item.line === lineOf(file, expression))) {
        addUnknown(unknown, file, expression, sourceText(file, expression));
      }
    }
    if (node.type === 'ExportNamedDeclaration' && node.declaration?.type === 'VariableDeclaration') {
      for (const declaration of node.declaration.declarations || []) {
        if (declaration.id?.type !== 'Identifier' || !declaration.init) continue;
        if (containsFunctionValue(file, declaration.init)) continue;
        const paths = filteredEnvironmentPaths(file, declaration.init, graph, root, aliases);
        const binding = resolveBinding(file, declaration.id);
        if (paths.length && !hasEnvironmentExportConsumer(file, declaration.id.name) &&
          !bindingHasLocalUse(file, binding) && !classInstanceHasEnvironmentRead(file, declaration.init, graph, root, aliases) &&
          !unknown.some((item) => item.file === file.display && item.line === lineOf(file, declaration.init))) {
          addUnknown(unknown, file, declaration.init, sourceText(file, declaration.init));
        }
      }
    }
    if (node.type === 'ExportNamedDeclaration') {
      for (const specifier of node.specifiers || []) {
        if (node.source?.value) continue;
        const name = specifier.exported?.name || specifier.exported?.value;
        const local = specifier.local?.name || specifier.local?.value;
        if (!name || !local || hasEnvironmentExportConsumer(file, name)) continue;
        const binding = resolveBinding(file, specifier.local, local);
        if (!binding || !filteredEnvironmentPaths(file, binding.node, graph, root, aliases).length) continue;
        addUnknown(unknown, file, specifier, sourceText(file, specifier));
      }
    }
    if (node.type === 'ForOfStatement' && node.left?.type !== 'VariableDeclaration') {
      const iterablePaths = forOfIterablePaths(file, node.right, graph, root, aliases);
      if (iterablePaths.length && patternAssignmentReceivesEnvironment(file, node.left, iterablePaths, graph, root, aliases)) {
        addUnknown(unknown, file, node, sourceText(file, node));
      }
    }
    if (node.type === 'AssignmentExpression') {
      if (!['=', '||=', '&&=', '??='].includes(node.operator)) continue;
      if (trackedPropertyAssignments.get(file.state)?.has(node)) continue;
      const left = unwrap(node.left) || node.left;
      const rightPaths = filteredEnvironmentPaths(file, node.right, graph, root, aliases);
      const patternTarget = left.type === 'ObjectPattern' || left.type === 'ArrayPattern';
      if (!rightPaths.length && !patternTarget) continue;
      if (node.operator === '=' && isGlobalAssignmentTarget(file, left)) {
        addUnknown(unknown, file, node, sourceText(file, node));
        continue;
      }
      const cjsName = commonJsExportName(left);
      if (node.operator === '=' && cjsName) {
        if (!hasEnvironmentExportConsumer(file, cjsName)) addUnknown(unknown, file, node, sourceText(file, node));
        continue;
      }
      if (['||=', '&&=', '??='].includes(node.operator) && left.type === 'Identifier') continue;
      if (node.operator === '=' && left.type === 'Identifier') continue;
      if (patternTarget) {
        if (patternAssignmentReceivesEnvironment(file, left, rightPaths, graph, root, aliases)) {
          addUnknown(unknown, file, node, sourceText(file, node));
        }
        continue;
      }
      const fn = enclosingFunction(file, node);
      const isConstructorThisAssignment = node.operator === '=' &&
        (left.type === 'MemberExpression' || left.type === 'OptionalMemberExpression') &&
        (unwrap(left.object) || left.object).type === 'ThisExpression' &&
        !!fn && ['ClassMethod', 'ClassPrivateMethod'].includes(fn.type) &&
        (fn.kind === 'constructor' || fn.key?.name === 'constructor' || fn.key?.value === 'constructor');
      if (isConstructorThisAssignment) continue;
      const writesToEnvironment = (left.type === 'MemberExpression' || left.type === 'OptionalMemberExpression') &&
        filteredEnvironmentPaths(file, left.object, graph, root, aliases).some((item) => item.length === 0);
      if (writesToEnvironment) continue;
      addUnknown(unknown, file, node, sourceText(file, node));
    }
    if (node.type === 'ReturnStatement' && node.argument && !isFunction(unwrap(node.argument)) &&
      filteredEnvironmentPaths(file, node.argument, graph, root, aliases).length) {
      const fn = enclosingFunction(file, node);
      if (!fn) { addUnknown(unknown, file, node.argument, sourceText(file, node.argument)); continue; }
      if (file.state.environmentReturnConsumers.has(fn)) continue;
      if (fn.kind === 'get') {
        const key = fn.key?.name || fn.key?.value;
        const used = [...nodesOf(file)].some((candidate) =>
          (candidate.type === 'MemberExpression' || candidate.type === 'OptionalMemberExpression') &&
          memberName(candidate) === key && potentialSource(file, candidate, 'env', graph, root, aliases));
        if (used) continue;
      } else {
        const complete = callSitesComplete({ file, node: fn }, graph, root, aliases);
        if (findCallsToFunction(fn, file, graph, root, aliases).length && complete) continue;
      }
      addUnknown(unknown, file, node.argument, sourceText(file, node.argument));
    }
  }

  // ConfigService method values that are extracted instead of invoked cannot be resolved safely.
  for (const node of nonCallMembers) {
    const parent = parentOf(file, node);
    if (parent?.type === 'MemberExpression' && parent.object === node && memberName(parent) === 'bind') {
      addUnknown(unknown, file, node, sourceText(file, node));
    }
  }
  for (const node of memberNodes) {
    if (!['get', 'getOrThrow'].includes(memberName(node))) continue;
    if (!isConfigMember(file, node, graph, root, aliases)) continue;
    const parent = parentOf(file, node);
    if ((parent?.type === 'CallExpression' || parent?.type === 'OptionalCallExpression') && parent.callee === node) continue;
    addUnknown(unknown, file, node, sourceText(file, node));
  }
  if (environmentContext) for (const node of memberNodes) {
    if (!ENV_PROTOTYPE_MEMBERS.has(memberName(node)) ||
      !potentialSource(file, node.object, 'env', graph, root, aliases)) continue;
    const parent = parentOf(file, node);
    const invoked = (parent?.type === 'CallExpression' || parent?.type === 'OptionalCallExpression') && parent.callee === node;
    if (invoked && ['hasOwnProperty', 'propertyIsEnumerable', 'isPrototypeOf', 'toString', 'toLocaleString', 'valueOf'].includes(memberName(node))) continue;
    if (unknown.some((item) => item.file === file.display && item.line === lineOf(file, node) &&
      item.text === sourceText(file, node))) continue;
    addUnknown(unknown, file, node, sourceText(file, node));
  }

  if (onUnaccounted) {
    const accountedReads = new Set(reads.map((read) => read.site));
    const hasAlarmAt = (node: Node): boolean => {
      const line = lineOf(file, node);
      return unknown.some((item) => item.file === file.display && item.line === line) ||
        [...keys.values()].some((sites) => sites.has(file.display + ':' + line));
    };
    if (environmentContext) for (const node of memberNodes) {
      if (memberName(node) === 'env' && potentialSource(file, node.object, 'process', graph, root, aliases)) continue;
      const receiverParent = parentOf(file, node);
      if (potentialSource(file, node, 'env', graph, root, aliases) &&
        (receiverParent?.type === 'MemberExpression' || receiverParent?.type === 'OptionalMemberExpression') && receiverParent.object === node) continue;
      if (isWriteTarget(file, node, false)) continue;
      if (!potentialSource(file, node.object, 'env', graph, root, aliases)) continue;
      const memberParent = parentOf(file, node);
      if (ENV_PROTOTYPE_MEMBERS.has(memberName(node)) &&
        (memberParent?.type === 'CallExpression' || memberParent?.type === 'OptionalCallExpression') && memberParent.callee === node) continue;
      const property = node.computed
        ? evalExpr(file, node.property, graph, root, aliases, makeContext()).values.map(valueString).find((value) => value !== undefined)
        : memberName(node);
      if (property && explicitObjectProperty(file, node.object, property, graph, root, aliases, makeContext(), 0)) continue;
      if (accountedReads.has(node) || hasAlarmAt(node)) continue;
      onUnaccounted({ file: file.display, line: lineOf(file, node), text: sourceText(file, node) });
    }
    for (const node of callNodes) {
      const callee = unwrap(node.callee);
      if (!callee || (callee.type !== 'MemberExpression' && callee.type !== 'OptionalMemberExpression')) continue;
      if (!['get', 'getOrThrow'].includes(memberName(callee)) ||
        !potentialSource(file, callee.object, 'config', graph, root, aliases)) continue;
      if (accountedConfigReads.has(node) || hasAlarmAt(node)) continue;
      onUnaccounted({ file: file.display, line: lineOf(file, node), text: sourceText(file, node) });
    }
  }
  file.scanNodes = undefined;
}

function exportedContainerName(file: Info, node: Node, parent: Node | undefined): string | undefined {
  if (parent?.type === 'ExportDefaultDeclaration') return 'default';
  if (parent?.type !== 'VariableDeclarator' || parent.init !== node || parent.id?.type !== 'Identifier') return undefined;
  const declaration = parentOf(file, parent);
  const exportNode = declaration && parentOf(file, declaration);
  return exportNode?.type === 'ExportNamedDeclaration' ? parent.id.name : undefined;
}

function sourceMayContainEnvironment(source: string): boolean {
  return /\b(?:process|Process|ProcessEnv|ImportMetaEnv|ConfigService|loadEnv|cleanEnv|createEnv)\b|import\s*\.\s*meta|@nestjs\/config|@t3-oss\/env-|class-transformer|envalid/.test(source);
}

function fileMayReadEnvironment(file: Info, graph: Map<string, Info>, root: string, aliases: AliasConfig): boolean {
  if (/\b(?:process|Process|ProcessEnv|ImportMetaEnv|loadEnv)\b|import\s*\.\s*meta/.test(file.source) ||
    file.state.environmentFlowFiles.has(file.abs)) return true;
  const hasEnvironmentExport = (target: string, names: string[], seen = new Set<string>()): boolean => {
    const identity = target + '\0' + names.join(',');
    if (seen.has(identity)) return false;
    seen.add(identity);
    if (names.some((name) => file.state.environmentExports.has(target + '\0' + name))) return true;
    if (names.includes('*')) {
      const prefix = target + '\0';
      for (const name of file.state.environmentExports) if (name.startsWith(prefix)) return true;
    }
    const targetFile = graph.get(target) || file.state.ensureFile?.(target);
    if (targetFile?.state.environmentFlowFiles.has(target)) return true;
    if (!targetFile) return false;
    if (/\b(?:process|Process|ProcessEnv|ImportMetaEnv)\b|import\s*\.\s*meta/.test(targetFile.source)) return true;
    const candidates = names.includes('*') ? exportedNames(targetFile) : names;
    for (const name of candidates) {
      const exported = resolveExport(targetFile, name, graph, root, aliases);
      if (exported?.value?.kind === 'module') {
        const nested = exported.value.file;
        if (nested.environmentHintOffsets.length || nested.state.environmentFlowFiles.has(nested.abs) ||
          /\b(?:process|Process|ProcessEnv|ImportMetaEnv)\b|import\s*\.\s*meta/.test(nested.source) ||
          hasEnvironmentExport(nested.abs, ['*'], seen)) return true;
      }
      const origin = exported?.binding?.node || exported?.node;
      if (origin && (exported!.file.environmentHintOffsets.some((offset) => offset >= origin.start && offset < origin.end) ||
        potentialSource(exported!.file, origin, 'env', graph, root, aliases))) return true;
    }
    return false;
  };
  for (const statement of file.ast.program.body as Node[]) {
    if ((statement.type !== 'ImportDeclaration' && statement.type !== 'ExportNamedDeclaration' &&
      statement.type !== 'ExportAllDeclaration') || !statement.source?.value) continue;
    const target = resolveSpecifier(root, file.abs, statement.source.value, aliases, file.state);
    if (!target) continue;
    const names = statement.type === 'ExportAllDeclaration' ? ['*'] : (statement.specifiers || []).map((item: Node) =>
      item.type === 'ImportNamespaceSpecifier' || item.type === 'ExportNamespaceSpecifier' ? '*'
        : item.type === 'ImportDefaultSpecifier' ? 'default'
          : item.imported?.name || item.local?.name || item.exported?.name || item.imported?.value || item.exported?.value || 'default');
    const hasEnv = hasEnvironmentExport(target, names);
    if (hasEnv) return true;
  }
  for (const node of file.scanNodes || []) {
    const specifier = node.type === 'ImportExpression' ? node.source?.value
      : (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') &&
        (unwrap(node.callee)?.type === 'Import' ||
          (unwrap(node.callee)?.type === 'Identifier' && unwrap(node.callee)?.name === 'require'))
        ? node.arguments?.[0]?.value : undefined;
    if (typeof specifier !== 'string') continue;
    const target = resolveSpecifier(root, file.abs, specifier, aliases, file.state);
    if (target && hasEnvironmentExport(target, ['*'])) return true;
  }
  return false;
}

function hasConfiguredCallText(source: string, configuredCalls: string[][]): boolean {
  return configuredCalls.some((parts) => {
    const name = parts[parts.length - 1];
    if (!name) return false;
    const escaped = name.replace(/[$]/g, '\\$&');
    return new RegExp(`(?:^|[^\\w$])${escaped}\\s*(?:<[^>\\n]*>)?\\s*\\(`).test(source);
  });
}

function isValueExpression(node: Node): boolean {
  return ['Identifier', 'MemberExpression', 'OptionalMemberExpression', 'CallExpression', 'OptionalCallExpression', 'NewExpression',
    'ObjectExpression', 'ArrayExpression', 'ConditionalExpression', 'LogicalExpression', 'SequenceExpression'].includes(node.type);
}

function containsFunctionValue(file: Info, original: Node): boolean {
  const target = unwrap(original) || original;
  const pending = [target];
  while (pending.length) {
    const node = pending.pop();
    if (!node) continue;
    if (isFunction(node)) return true;
    pushChildren(node, file.visitorKeys, pending);
  }
  return false;
}

function isTypePosition(file: Info, node: Node): boolean {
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

function outerNode(file: Info, node: Node): Node {
  let current = node;
  let parent = parentOf(file, current);
  while (parent && ['TSAsExpression', 'TSSatisfiesExpression', 'TSTypeAssertion', 'TSNonNullExpression',
    'ParenthesizedExpression', 'ConditionalExpression', 'LogicalExpression', 'SequenceExpression'].includes(parent.type)) {
    if (parent.type === 'ConditionalExpression' && parent.test !== current && parent.consequent !== current && parent.alternate !== current) break;
    if (parent.type === 'LogicalExpression' && parent.left !== current && parent.right !== current) break;
    if (parent.type === 'SequenceExpression' && !(parent.expressions || []).includes(current)) break;
    current = parent;
    parent = parentOf(file, current);
  }
  return current;
}

function isSupportedEnvUse(file: Info, node: Node, parent: Node | undefined, graph: Map<string, Info>, root: string, aliases: AliasConfig): boolean {
  if (!parent) return false;
  if (parent.type === 'ExportSpecifier') return true;
  if (parent.type === 'AssignmentPattern' && parent.right === node) return true;
  if (parent.type === 'VariableDeclarator' && parent.init === node) return true;
  if (parent.type === 'ReturnStatement' && parent.argument === node) return true;
  if (isFunction(parent) && parent.body === node) return true;
  if (parent.type === 'AssignmentExpression' && parent.right === node) return true;
  if (parent.type === 'ObjectProperty' && parent.value === node) return true;
  if ((parent.type === 'ClassProperty' || parent.type === 'ClassPrivateProperty' || parent.type === 'PropertyDefinition') && parent.value === node) return true;
  if (parent.type === 'SpreadElement' && parent.argument === node) {
    const object = parentOf(file, parent);
    if (object?.type === 'ObjectExpression') return true;
  }
  if ((parent.type === 'MemberExpression' || parent.type === 'OptionalMemberExpression') &&
    (parent.object === node || unwrap(parent.object) === (unwrap(node) || node))) return true;
  if (parent.type === 'UnaryExpression' && parent.operator === 'typeof') return true;
  if (parent.type === 'UnaryExpression' && parent.operator === '!') return true;
  if (parent.type === 'BinaryExpression' && ['===', '!==', '==', '!='].includes(parent.operator) &&
    (parent.left === node || parent.right === node)) return true;
  if ((parent.type === 'IfStatement' && parent.test === node) ||
    (parent.type === 'WhileStatement' && parent.test === node) ||
    (parent.type === 'DoWhileStatement' && parent.test === node) ||
    (parent.type === 'ForStatement' && parent.test === node) ||
    (parent.type === 'ConditionalExpression' && parent.test === node)) return true;
  if (parent.type === 'BinaryExpression' && parent.operator === 'in' && parent.right === node) return true;
  if ((parent.type === 'CallExpression' || parent.type === 'OptionalCallExpression' || parent.type === 'NewExpression') && parent.arguments?.includes(node)) {
    const callee = unwrap(parent.callee);
    if (isEnvironmentWriteCall(file, parent, graph, root, aliases)) return true;
    if (callee?.type === 'MemberExpression' &&
      ((callee.object?.name === 'Reflect' && ['get', 'has'].includes(memberName(callee))) ||
        (callee.object?.name === 'Object' && memberName(callee) === 'hasOwn'))) return true;
    if (callee?.type === 'Identifier' && callee.name === 'structuredClone') return true;
    if (callee?.type === 'MemberExpression' && isObjectMethod(callee, 'assign')) return true;
    if (callee?.type === 'MemberExpression' && isObjectMethod(callee, 'freeze')) return true;
    if (callee?.type === 'MemberExpression' && memberName(callee) === 'call' &&
      callee.object?.type === 'MemberExpression' && memberName(callee.object) === 'hasOwnProperty' &&
      callee.object.object?.type === 'MemberExpression' && callee.object.object.object?.name === 'Object') return true;
    if (callee?.type === 'MemberExpression' && callee.object?.name === 'JSON' && memberName(callee) === 'stringify') {
      const outer = parentOf(file, parent);
      return outer?.type === 'CallExpression' && outer.callee?.object?.name === 'JSON' && memberName(outer.callee) === 'parse';
    }
    const calledMember = callee?.type === 'MemberExpression' || callee?.type === 'OptionalMemberExpression'
      ? memberName(callee) : '';
    const forwardedCallee = ['call', 'apply', 'bind'].includes(calledMember) ? callee.object : callee;
    const target = functionFromExpression(file, forwardedCallee, graph, root, aliases)[0];
    if (target && calledMember === 'apply') {
      return normalizeInvocation(file, parent, target.node, graph, root, aliases).resolvable;
    }
    if (target) return true;
    if (parent.type === 'NewExpression') {
      const classes = evalExpr(file, parent.callee, graph, root, aliases, makeContext()).values
        .filter((value): value is Extract<Value, { kind: 'class' }> => value.kind === 'class');
      if (classes.some((value) => (value.node.body?.body || []).some((member: Node) =>
        (member.kind === 'constructor' || member.key?.name === 'constructor') && member.body))) return true;
    }
    if (callee?.type === 'Super' && hasSuperConstructor(file, parent, graph, root, aliases)) return true;
  }
  if (parent.type === 'CallExpression' && parent.callee === node) return true;
  if (parent.type === 'ObjectExpression' || parent.type === 'ArrayExpression') return true;
  if (parent.type === 'UnaryExpression' && parent.operator === 'delete') return true;
  if (parent.type === 'AssignmentExpression' && parent.left === node) return true;
  return false;
}

function hasSuperConstructor(file: Info, call: Node, graph: Map<string, Info>, root: string, aliases: AliasConfig): boolean {
  const cls = enclosingClass(file, call);
  if (!cls?.superClass) return false;
  const seenClasses = new Set<string>();
  return evalExpr(file, cls.superClass, graph, root, aliases, makeContext()).values.some((value) => {
    if (value.kind !== 'class') return false;
    const identity = value.file.abs + ':' + value.node.start;
    if (seenClasses.has(identity)) return false;
    seenClasses.add(identity);
    return (value.node.body?.body || []).some((member: Node) =>
      (member.kind === 'constructor' || member.key?.name === 'constructor') && member.body);
  });
}

function isEnvironmentWriteCall(file: Info, call: Node, graph: Map<string, Info>, root: string, aliases: AliasConfig): boolean {
  const callee = unwrap(call.callee) || call.callee;
  if (!callee || (callee.type !== 'MemberExpression' && callee.type !== 'OptionalMemberExpression')) return false;
  const name = memberName(callee);
  const objectName = callee.object?.name;
  const first = call.arguments?.[0];
  if (name === 'assign' && isObjectMethod(callee, 'assign')) {
    return !!first && potentialSource(file, first, 'env', graph, root, aliases);
  }
  if (objectName === 'Object' && ['defineProperty', 'defineProperties'].includes(name)) {
    return !!first && potentialSource(file, first, 'env', graph, root, aliases);
  }
  if (objectName === 'Reflect' && ['set', 'deleteProperty'].includes(name)) {
    return !!first && potentialSource(file, first, 'env', graph, root, aliases);
  }
  return false;
}

function isEnvironmentCopyCall(file: Info, call: Node, graph: Map<string, Info>, root: string, aliases: AliasConfig): boolean {
  const callee = unwrap(call.callee) || call.callee;
  if (callee?.type === 'Identifier' && callee.name === 'structuredClone') return true;
  if (isObjectMethod(callee || {}, 'freeze')) return true;
  if (isObjectMethod(callee || {}, 'assign')) return !isEnvironmentWriteCall(file, call, graph, root, aliases);
  if (callee?.type === 'MemberExpression' && callee.object?.name === 'JSON' && memberName(callee) === 'parse') {
    const inner = unwrap(call.arguments?.[0]);
    return inner?.type === 'CallExpression' && inner.callee?.object?.name === 'JSON' && memberName(inner.callee) === 'stringify';
  }
  return false;
}

function isEnvironmentReadCall(file: Info, call: Node): boolean {
  const callee = unwrap(call.callee) || call.callee;
  if (callee?.type !== 'MemberExpression' && callee?.type !== 'OptionalMemberExpression') return false;
  const name = memberName(callee);
  if (callee.object?.name === 'Reflect' && ['get', 'has'].includes(name)) return true;
  if (callee.object?.name === 'Object' && name === 'hasOwn') return true;
  if (name === 'hasOwnProperty') return true;
  return name === 'call' && callee.object?.type === 'MemberExpression' &&
    memberName(callee.object) === 'hasOwnProperty' && callee.object.object?.type === 'MemberExpression' &&
    callee.object.object.object?.name === 'Object';
}

function isGlobalAssignmentTarget(file: Info, left: Node): boolean {
  if (left?.type !== 'MemberExpression' && left?.type !== 'OptionalMemberExpression') return false;
  const object = unwrap(left.object) || left.object;
  return object?.type === 'Identifier' && ['globalThis', 'global', 'window', 'self'].includes(object.name) &&
    !resolveBinding(file, object);
}

function isKnownCallbackArgument(file: Info, fn: Node): boolean {
  const call = parentOf(file, fn);
  if (!call || (call.type !== 'CallExpression' && call.type !== 'OptionalCallExpression') ||
    !(call.arguments || []).includes(fn)) return false;
  const callee = unwrap(call.callee) || call.callee;
  if (callee.type !== 'MemberExpression' && callee.type !== 'OptionalMemberExpression') return false;
  return ['map', 'forEach', 'filter', 'find', 'findLast', 'findIndex', 'findLastIndex', 'some', 'every', 'flatMap', 'then']
    .includes(memberName(callee));
}

function commonJsExportName(left: Node): string | undefined {
  if (!left || (left.type !== 'MemberExpression' && left.type !== 'OptionalMemberExpression')) return undefined;
  if (isModuleExports(left)) return 'default';
  if (isExportsObject(left.object) || isModuleExports(left.object)) return memberName(left);
  return undefined;
}

function hasEnvironmentExportConsumer(file: Info, name: string, seen = new Set<string>()): boolean {
  const identity = file.abs + '\0' + name;
  if (seen.has(identity)) return false;
  seen.add(identity);
  file.state.ensureModuleConsumers?.(file.abs);
  const consumers = file.state.moduleConsumerExports.get(file.abs);
  if (consumers) for (const names of consumers.values()) if (names.has(name) || names.has('*')) return true;
  const graph = file.state.moduleGraph;
  const root = file.state.rootDir;
  const aliases = file.state.moduleAliases;
  if (!graph || !root || !aliases) return false;
  for (const consumerPath of file.state.moduleConsumers.get(file.abs) || []) {
    const consumer = graph.get(consumerPath);
    if (!consumer) continue;
    for (const statement of consumer.ast.program.body as Node[]) {
      if (statement.type !== 'ExportNamedDeclaration' || !statement.source?.value) continue;
      const target = resolveSpecifier(root, consumer.abs, statement.source.value, aliases, file.state);
      if (target !== file.abs) continue;
      for (const specifier of statement.specifiers || []) {
        if (specifier.type !== 'ExportNamespaceSpecifier') continue;
        const namespaceName = specifier.exported?.name || specifier.exported?.value;
        if (namespaceName && hasEnvironmentExportConsumer(consumer, namespaceName, seen)) return true;
      }
    }
  }
  return false;
}

function bindingHasLocalUse(file: Info, binding: Binding | undefined): boolean {
  if (!binding) return false;
  for (const candidate of nodesOf(file)) {
    if (candidate.type !== 'Identifier' || file.declarations.has(candidate) || resolveBinding(file, candidate) !== binding) continue;
    const parent = parentOf(file, candidate);
    if (parent?.type === 'ExportSpecifier') continue;
    if ((parent?.type === 'MemberExpression' || parent?.type === 'OptionalMemberExpression') &&
      parent.property === candidate && !parent.computed) continue;
    if (parent?.type === 'ObjectProperty' && parent.key === candidate && !parent.computed) continue;
    if (isTypePosition(file, candidate)) continue;
    return true;
  }
  return false;
}

function classInstanceHasEnvironmentRead(
  file: Info,
  expression: Node,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
): boolean {
  const node = unwrap(expression) || expression;
  if (node.type !== 'NewExpression') return false;
  const classes = evalExpr(file, node.callee, graph, root, aliases, makeContext()).values
    .filter((value): value is Extract<Value, { kind: 'class' }> => value.kind === 'class');
  for (const cls of classes) {
    for (const candidate of nodesOf(cls.file)) {
      if (candidate.type !== 'MemberExpression' && candidate.type !== 'OptionalMemberExpression') continue;
      if (unwrap(candidate.object)?.type !== 'ThisExpression' || enclosingClass(cls.file, candidate) !== cls.node) continue;
      if (potentialSource(cls.file, candidate, 'env', graph, root, aliases)) return true;
    }
  }
  return false;
}

function isConfigMember(file: Info, node: Node, graph: Map<string, Info>, root: string, aliases: AliasConfig): boolean {
  if (!potentialSource(file, node.object, 'config', graph, root, aliases)) return false;
  const value = evalExpr(file, node.object, graph, root, aliases, makeContext());
  return value.values.some((item) => item.kind === 'config') && ['get', 'getOrThrow'].includes(memberName(node));
}

function unresolvedCallArgument(file: Info, node: Node, root: string, aliases: AliasConfig): boolean {
  let value = unwrap(node) || node;
  let parent = parentOf(file, value);
  while (parent && ['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'ParenthesizedExpression'].includes(parent.type)) {
    value = parent;
    parent = parentOf(file, parent);
  }
  if (!parent || (parent.type !== 'CallExpression' && parent.type !== 'OptionalCallExpression') ||
    !(parent.arguments || []).some((argument: Node) => (unwrap(argument) || argument) === (unwrap(value) || value))) return false;
  const callee = unwrap(parent.callee) || parent.callee;
  if (callee.type === 'Identifier') {
    const binding = resolveBinding(file, callee);
    if (!binding) return true;
    if (binding.kind === 'import' && binding.importSource) {
      return !resolveSpecifier(root, file.abs, binding.importSource, aliases, file.state);
    }
    return false;
  }
  if ((callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') &&
    callee.object?.type === 'Identifier' && ['Object', 'Reflect', 'JSON'].includes(callee.object.name)) return true;
  return false;
}

function scanResult(
  project: Project,
  options: { rootDir?: string },
  parser: BabelParser,
  babelTypes: typeof t,
  internal: { onFallback?: (site: FallbackSite) => void; onUnaccounted?: (site: UnaccountedSite) => void; onParse?: (file: string) => void; onFilterMiss?: (site: { file: string; line: number; text: string }) => void; parseAll?: boolean; reference?: boolean },
): EnvScanResult {
  const root = path.resolve(options.rootDir ?? process.cwd());
  const config = project.config.scan;
  const includes = config?.include ?? ['src'];
  if (includes.length === 0) throw new Error(project.messages.scan.emptyInclude());
  const calls = (config?.calls ?? []).map((call) => {
    if (!CALL_NAME.test(call)) throw new Error(project.messages.scan.invalidCall(call));
    return call.split('.');
  });
  const sourceFiles = readFiles(root, includes, config?.exclude, project.messages.scan);
  const unread: Array<{ file: string; line: number; message: string }> = [];
  const state = createScanState(babelTypes.VISITOR_KEYS as Record<string, string[]>, internal.reference);
  state.onParse = internal.onParse;
  state.onFilterMiss = internal.onFilterMiss;
  const loaded = loadModuleGraph(root, sourceFiles.files, parser, state, unread,
    calls.map((parts) => parts[parts.length - 1]), internal.parseAll);
  state.rootDir = root;
  state.moduleGraph = loaded.files;
  state.moduleAliases = loaded.aliases;
  const keysByName = new Map<string, Map<string, EnvCodeSite>>();
  const unknown: EnvUnknownRead[] = [];
  const handledSchemas = new Map<string, Set<Node>>();
  for (let index = 0; index < loaded.scanQueue.length; index++) {
    const info = loaded.scanQueue[index];
    const result = withAnalysisFile(info, () => analyzeSchemas(info, loaded.files, root, loaded.aliases, state, resolveExport,
      (key, siteFile, siteNode) => addKey(keysByName, key, siteFile, siteNode),
      (siteFile, siteNode, message) => addUnknown(unknown, siteFile, siteNode, message)));
    if (result.handled.size) handledSchemas.set(info.abs, result.handled);
  }
  state.environmentPathsCacheEnabled = true;
  propagateSourceArguments(loaded.parsedQueue, loaded.files, root, loaded.aliases, state);
  let firstForwardExportPass = true;
  while (true) {
    const exportCount = state.environmentExports.size;
    const flowFileCount = state.environmentFlowFiles.size;
    const parsedFileCount = loaded.parsedQueue.length;
    for (let index = 0; index < loaded.parsedQueue.length; index++) {
      const file = loaded.parsedQueue[index];
      if (firstForwardExportPass && !state.environmentFlowFiles.has(file.abs)) continue;
      state.sourceExportsSearched.delete(file.abs);
      discoverSourceExportConsumers(file, loaded.files, root, loaded.aliases, state);
    }
    firstForwardExportPass = false;
    if (exportCount === state.environmentExports.size && flowFileCount === state.environmentFlowFiles.size &&
      parsedFileCount === loaded.parsedQueue.length) break;
  }
  for (let index = 0; index < loaded.scanQueue.length; index++) {
    const info = loaded.scanQueue[index];
    withAnalysisFile(info, () => scanInfo(info, loaded.files, root, loaded.aliases, calls, keysByName, unknown, internal.onUnaccounted,
      handledSchemas.get(info.abs)));
  }
  applyLiteralReadFallback(loaded.scanQueue, keysByName, unknown, internal.onFallback);
  const keys: EnvCodeKey[] = [...keysByName].sort(([left], [right]) => compareText(left, right)).map(([key, sites]) => ({
    key,
    sites: [...sites.values()].sort((left, right) => compareText(left.file, right.file) || left.line - right.line),
  }));
  const keyNames = new Set(keys.map(({ key }) => key));
  const undeclaredKeys: EnvCodeKey[] = [];
  const retiredKeys: EnvCodeKey[] = [];
  const ignored = config?.ignore;
  for (const item of keys) {
    const { key } = item;
    if (Object.prototype.hasOwnProperty.call(project.config.fields, key)) continue;
    if (project.renamedTo(key) !== undefined) continue;
    if (project.config.isRetired?.(key)) { retiredKeys.push(item); continue; }
    if (project.config.isLibraryKey?.(key)) continue;
    if (Array.isArray(ignored) ? ignored.includes(key) : typeof ignored === 'function' && ignored(key)) continue;
    undeclaredKeys.push(item);
  }
  const unknownReads = [...new Map(unknown.map((item) => [JSON.stringify([item.file, item.line, item.text]), item])).values()]
    .sort((left, right) => compareText(left.file, right.file) || left.line - right.line || compareText(left.text, right.text));
  unread.sort((left, right) => compareText(left.file, right.file) || left.line - right.line || compareText(left.message, right.message));
  const result: EnvScanResult = {
    include: sourceFiles.displayIncludes,
    fileCount: sourceFiles.files.length,
    keys,
    undeclaredKeys,
    retiredKeys,
    unknownReads,
    unreadFiles: unread,
    unreadFields: project.keys.filter((key) => !keyNames.has(key)),
  };
  Object.defineProperty(result, 'locale', { value: project.locale });
  return result;
}

function propagateSourceArguments(
  parsedFiles: Info[],
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  state: ScanState,
): void {
  const kinds = ['process', 'env', 'config'] as const;
  const pathPart = (file: Info, item: Binding['path'][number]): string | undefined => {
    if (item.kind === 'object' && item.rest) return undefined;
    if (item.kind === 'array') return `[${item.index ?? '*'}]`;
    if (!item.key) return '*';
    const value = evalExpr(file, item.key, graph, root, aliases, makeContext()).values.map(valueString).find((text) => text !== undefined);
    return value ?? '*';
  };
  const pathKey = (file: Info, binding: Binding): string[] => binding.path
    .map((item) => pathPart(file, item)).filter((part): part is string => part !== undefined);
  const pathRemainder = (file: Info, patternPath: Binding['path'], sourcePath: string[], assignmentSource = false): string[] | undefined => {
    const rebasedSourcePath = sourcePath.slice();
    let sourceIndex = 0;
    for (let patternIndex = 0; patternIndex < patternPath.length; patternIndex++) {
      const item = patternPath[patternIndex];
      if (item.kind === 'object' && item.rest) continue;
      const sourcePart = rebasedSourcePath[sourceIndex];
      if (item.kind === 'array' && item.rest) {
        const hasFollowingPattern = patternPath.slice(patternIndex + 1)
          .some((next) => !(next.kind === 'object' && next.rest));
        if (sourcePart === undefined) {
          if (assignmentSource) return ['*'];
          return undefined;
        }
        const bracketed = /^\[(\d+)\]$/.exec(sourcePart);
        const plain = /^(\d+)$/.exec(sourcePart);
        const sourceIndexValue = bracketed ? Number(bracketed[1]) : plain ? Number(plain[1]) : undefined;
        let rebasedPart: string;
        if (sourceIndexValue !== undefined) {
          if (sourceIndexValue < (item.index ?? 0)) return undefined;
          rebasedPart = String(sourceIndexValue - (item.index ?? 0));
        } else if (sourcePart === '*' || sourcePart === '[*]') rebasedPart = '*';
        else if (assignmentSource && !hasFollowingPattern) {
          return ['*', ...rebasedSourcePath.slice(sourceIndex + 1)];
        }
        else return undefined;
        if (!hasFollowingPattern) {
          return [rebasedPart, ...rebasedSourcePath.slice(sourceIndex + 1)];
        }
        rebasedSourcePath[sourceIndex] = rebasedPart;
        continue;
      }
      if (sourcePart === undefined) return undefined;
      const expected = pathPart(file, item);
      const numericArrayMatch = item.kind === 'array' && expected?.startsWith('[') &&
        sourcePart === expected.slice(1, -1);
      if (expected !== '*' && sourcePart !== '*' && sourcePart !== expected && !numericArrayMatch) return undefined;
      sourceIndex++;
    }
    return rebasedSourcePath.slice(sourceIndex);
  };
  const addPath = (file: Info, binding: Binding, pathValue: string[]): boolean => {
    let paths = state.environmentPaths.get(binding);
    if (!paths) { paths = []; state.environmentPaths.set(binding, paths); }
    const key = JSON.stringify(pathValue);
    if (paths.some((item) => JSON.stringify(item) === key)) return false;
    paths.push(pathValue);
    state.environmentFlowFiles.add(file.abs);
    return true;
  };
  const propertyNodesByFile = new WeakMap<Info, { assignments: Node[]; objectAssigns: Node[] }>();
  let trackedAssignments = trackedPropertyAssignments.get(state);
  if (!trackedAssignments) {
    trackedAssignments = new WeakSet();
    trackedPropertyAssignments.set(state, trackedAssignments);
  }
  const propagatePropertyAssignments = (file: Info): void => {
    let propertyPathsAdded = false;
    let nodes = propertyNodesByFile.get(file);
    if (!nodes) {
      const assignments: Node[] = [];
      const objectAssigns: Node[] = [];
      for (const node of nodesOf(file)) {
        if (node.type === 'AssignmentExpression' &&
          (node.left?.type === 'MemberExpression' || node.left?.type === 'OptionalMemberExpression')) assignments.push(node);
        else if ((node.type === 'CallExpression' || node.type === 'OptionalCallExpression') &&
          isObjectMethod(unwrap(node.callee) || node.callee, 'assign')) objectAssigns.push(node);
      }
      nodes = { assignments, objectAssigns };
      propertyNodesByFile.set(file, nodes);
    }
    const targetPaths = (original: Node | undefined, allowRoot: boolean): { binding: Binding; paths: string[][] } | undefined => {
      let target = unwrap(original);
      const properties: Node[] = [];
      while (target?.type === 'MemberExpression' || target?.type === 'OptionalMemberExpression') {
        properties.unshift(target);
        target = unwrap(target.object);
      }
      if (target?.type !== 'Identifier' || (!allowRoot && !properties.length)) return undefined;
      const binding = resolveBinding(file, target);
      if (!binding || !['variable', 'function', 'class'].includes(binding.kind)) return undefined;
      let paths: string[][] = [[]];
      for (const property of properties) {
        let names: string[];
        if (!property.computed) {
          const name = memberName(property);
          if (!name) return undefined;
          names = [name];
        } else {
          const evaluated = evalExpr(file, property.property, graph, root, aliases, makeContext());
          if (evaluated.incomplete || !evaluated.values.length) return undefined;
          names = [];
          for (const value of evaluated.values) {
            if (value.kind === 'string') names.push(value.value);
            else if (value.kind === 'number') names.push(Number.isInteger(value.value) && value.value >= 0
              ? `[${value.value}]` : String(value.value));
            else return undefined;
          }
          if (!names.length) return undefined;
        }
        paths = paths.flatMap((prefix) => names.map((name) => [...prefix, name]));
      }
      if (paths.some((item) => item.includes('prototype'))) return undefined;
      return { binding, paths };
    };
    for (const assignment of nodes.assignments) {
      if (!['=', '||=', '&&=', '??='].includes(assignment.operator)) continue;
      const target = targetPaths(assignment.left, false);
      if (!target) continue;
      const sourcePaths = candidateEnvironmentPaths(file, assignment.right, graph, root, aliases);
      if (!sourcePaths.length) continue;
      trackedAssignments.add(assignment);
      for (const prefix of target.paths) for (const sourcePath of sourcePaths) {
        if (addPath(file, target.binding, [...prefix, ...sourcePath])) {
          changed = true;
          propertyPathsAdded = true;
        }
      }
    }
    for (const call of nodes.objectAssigns) {
      const args = call.arguments || [];
      const target = targetPaths(args[0], true);
      if (!target) continue;
      const sourcePaths = args.slice(1).flatMap((argument: Node) => argument.type === 'SpreadElement'
        ? [] : candidateEnvironmentPaths(file, argument, graph, root, aliases));
      if (!sourcePaths.length) continue;
      trackedAssignments.add(call);
      for (const prefix of target.paths) for (const sourcePath of sourcePaths) {
        if (addPath(file, target.binding, [...prefix, ...sourcePath])) {
          changed = true;
          propertyPathsAdded = true;
        }
      }
    }
    if (propertyPathsAdded) state.flowVersion++;
  };
  const forOfLoops = new WeakMap<Info, Node[]>();
  const reassignedBindings = new WeakMap<Info, Binding[]>();
  const constructorTargets = (file: Info, expression: Node): Array<{ file: Info; node: Node }> => {
    const classes = evalExpr(file, expression, graph, root, aliases, makeContext(), 0).values
      .filter((value): value is Extract<Value, { kind: 'class' }> => value.kind === 'class');
    const seenClasses = new Set<string>();
    return classes.flatMap((value) => {
      const identity = value.file.abs + ':' + value.node.start;
      if (seenClasses.has(identity)) return [];
      seenClasses.add(identity);
      return (value.node.body?.body || [])
      .filter((member: Node) => member.kind === 'constructor' || member.key?.name === 'constructor')
      .map((member: Node) => ({ file: value.file, node: member }));
    });
  };
  const boundArguments = (file: Info, expression: Node, seen = new Set<Binding>()): Node[] => {
    const node = unwrap(expression) || expression;
    if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
      const callee = unwrap(node.callee) || node.callee;
      if ((callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') &&
        memberName(callee) === 'bind') return (node.arguments || []).slice(1);
    }
    if (node.type === 'Identifier') {
      const binding = resolveBinding(file, node);
      if (!binding || seen.has(binding) || !binding.init) return [];
      seen.add(binding);
      try { return boundArguments(file, binding.init, seen); }
      finally { seen.delete(binding); }
    }
    return [];
  };
  const collectForOfTargets = (file: Info, original: Node, pathValue: Binding['path'] = [],
    result: Array<{ node: Node; path: Binding['path']; member: boolean }> = []): Array<{ node: Node; path: Binding['path']; member: boolean }> => {
    const target = unwrap(original) || original;
    if (target.type === 'Identifier') result.push({ node: target, path: pathValue, member: false });
    else if (target.type === 'MemberExpression' || target.type === 'OptionalMemberExpression') {
      result.push({ node: target, path: pathValue, member: true });
    } else if (target.type === 'AssignmentPattern') collectForOfTargets(file, target.left, pathValue, result);
    else if (target.type === 'RestElement') collectForOfTargets(file, target.argument, pathValue, result);
    else if (target.type === 'ObjectPattern') {
      for (const property of target.properties || []) {
        if (property.type === 'RestElement') {
          collectForOfTargets(file, property.argument, [...pathValue, { kind: 'object', rest: true }], result);
        } else {
          const key = property.computed ? property.key : {
            type: 'StringLiteral', value: property.key?.name ?? property.key?.value,
            start: property.key?.start, end: property.key?.end,
          };
          collectForOfTargets(file, property.value, [...pathValue, { kind: 'object', key }], result);
        }
      }
    } else if (target.type === 'ArrayPattern') {
      (target.elements || []).forEach((element: Node | null, index: number) => {
        if (!element) return;
        const isRest = element.type === 'RestElement';
        const part = { kind: 'array' as const, index, ...(isRest ? { rest: true } : {}) };
        collectForOfTargets(file, isRest ? element.argument : element, [...pathValue, part], result);
      });
    }
    return result;
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (let fileIndex = 0; fileIndex < parsedFiles.length; fileIndex++) {
      const file = parsedFiles[fileIndex];
      withAnalysisFile(file, () => {
      propagatePropertyAssignments(file);
      let loops = forOfLoops.get(file);
      if (!loops) {
        loops = [...nodesOf(file)].filter((node) => node.type === 'ForOfStatement');
        forOfLoops.set(file, loops);
      }
      for (const callSite of state.callsByFile.get(file.abs) || []) {
        const node = callSite.call;
        const rawCallee = unwrap(node.callee) || node.callee;
        if ((rawCallee.type === 'MemberExpression' || rawCallee.type === 'OptionalMemberExpression') &&
          memberName(rawCallee) === 'bind') continue;
        const indirectInvocation = (rawCallee.type === 'MemberExpression' || rawCallee.type === 'OptionalMemberExpression') &&
          ['call', 'apply'].includes(memberName(rawCallee));
        const targetExpression = indirectInvocation ? rawCallee.object : node.callee;
        const rawArguments = node.arguments || [];
        const callArguments = indirectInvocation && memberName(rawCallee) === 'call' ? rawArguments.slice(1)
          : indirectInvocation && memberName(rawCallee) === 'apply' ? rawArguments.slice(1, 2) : rawArguments;
        const sourceArguments = [...callArguments, ...boundArguments(file, targetExpression)];
        const possibleSourceArgument = sourceArguments.some((argument) =>
          passesEnvironmentFilter(file, argument.type === 'SpreadElement' ? argument.argument : argument,
            graph, root, aliases, kinds));
        const possibleSourcePath = !possibleSourceArgument && sourceArguments.some((argument) =>
          argument.type === 'SpreadElement' &&
          candidateEnvironmentPaths(file, argument.argument, graph, root, aliases).length > 0);
        if (!possibleSourceArgument && !possibleSourcePath) continue;
        let targets = node.type === 'NewExpression' ? constructorTargets(file, node.callee)
          : functionFromExpression(file, targetExpression, graph, root, aliases);
        const invocationTarget = targets[0]?.node;
        const invocation = normalizeInvocation(file, node, invocationTarget, graph, root, aliases);
        if (!invocation.resolvable) continue;
        const expanded = expandInvocationArguments(invocation.arguments, invocation.callbackValues);
        const slotDetails = expanded.slots.map((slot) => ({
          kinds: argumentSlotKinds(file, slot, graph, root, aliases, kinds),
          paths: slot.values || (slot.node && passesEnvironmentFilter(file, slot.node, graph, root, aliases, kinds))
            ? argumentSlotPaths(file, slot, graph, root, aliases) : [],
        }));
        const uncertainDetails = expanded.uncertain.map(({ slot, spread }) => ({
          spread,
          kinds: argumentSlotKinds(file, slot, graph, root, aliases, kinds),
          paths: spread
            ? argumentSpreadPaths(file, slot, graph, root, aliases)
            : slot.values || (slot.node && passesEnvironmentFilter(file, slot.node, graph, root, aliases, kinds))
              ? argumentSlotPaths(file, slot, graph, root, aliases) : [],
        }));
        if (!slotDetails.some((item) => item.kinds.length || item.paths.length) &&
          !uncertainDetails.some((item) => item.kinds.length || item.paths.length)) continue;
        const callee = unwrap(node.callee) || node.callee;
        if (node.type !== 'NewExpression' && callee.type === 'Super') {
          const cls = enclosingClass(file, node);
          targets = cls?.superClass ? constructorTargets(file, cls.superClass) : [];
        }
        for (const target of targets) {
          const params = target.node.params || [];
          const parameterPattern = (index: number): Node => {
            const raw = params[index].type === 'TSParameterProperty' ? params[index].parameter : params[index];
            let value = unwrap(raw) || raw;
            if (value.type === 'AssignmentPattern') value = unwrap(value.left) || value.left;
            return value.type === 'RestElement' ? unwrap(value.argument) || value.argument : value;
          };
          const restIndex = params.findIndex((item: Node) => {
            const raw = item.type === 'TSParameterProperty' ? item.parameter : item;
            let value = unwrap(raw) || raw;
            if (value.type === 'AssignmentPattern') value = unwrap(value.left) || value.left;
            return value.type === 'RestElement';
          });
          const spreadItemPath = (incomingPath: string[]): string[] => {
            return incomingPath.length ? incomingPath.slice(1) : [];
          };
          for (let index = 0; index < params.length; index++) {
            const restParameter = index === restIndex;
            const contributions: Array<{ kinds: string[]; paths: string[][] }> = [];
            if (restParameter) {
              for (let slotIndex = index; slotIndex < slotDetails.length; slotIndex++) {
                const detail = slotDetails[slotIndex];
                contributions.push({
                  kinds: detail.kinds,
                  paths: detail.paths.map((item) => [String(slotIndex - index), ...item]),
                });
              }
              for (const detail of uncertainDetails) contributions.push({
                kinds: detail.kinds,
                paths: detail.paths.map((item) => ['*', ...(detail.spread ? spreadItemPath(item) : item)]),
              });
            } else if (expanded.unknownFrom === undefined || index < expanded.unknownFrom) {
              const detail = slotDetails[index];
              if (detail) contributions.push(detail);
            } else {
              for (const detail of uncertainDetails) contributions.push({
                kinds: detail.kinds,
                paths: detail.paths.map((item) => detail.spread ? spreadItemPath(item) : item),
              });
            }
            const kindsForArgument = [...new Set(contributions.flatMap((item) => item.kinds))];
            const pathsForArgument = contributions.flatMap((item) => item.paths);
            if (!kindsForArgument.length && !pathsForArgument.length) continue;
            if (pathsForArgument.length || kindsForArgument.includes('process') || kindsForArgument.includes('env')) {
              state.environmentFlowFiles.add(target.file.abs);
            }
            const pattern = parameterPattern(index);
            const identifiers: Node[] = [];
            collectPatternIdentifiers(pattern, identifiers);
            const directKinds = new Set(kindsForArgument);
            for (const identifier of identifiers) {
              const binding = resolveBinding(target.file, identifier);
              if (!binding) continue;
              const paramPath = pathKey(target.file, binding);
              for (const incomingPath of pathsForArgument) {
                if (incomingPath.length === 0) {
                  if (pattern.type === 'ObjectPattern') {
                    if (!target.file.state.parameterPatternFlows.has(pattern)) {
                      target.file.state.parameterPatternFlows.set(pattern, 'env');
                      state.environmentFlowFiles.add(target.file.abs);
                      changed = true;
                    }
                  } else if (paramPath.length === 0 && !target.file.state.flowBindings.get('env')!.has(binding)) {
                    target.file.state.flowBindings.get('env')!.add(binding);
                    state.environmentFlowFiles.add(target.file.abs);
                    changed = true;
                  }
                  continue;
                }
                const remainder = pathRemainder(target.file, binding.path, incomingPath);
                if (!remainder) continue;
                if (!remainder.length) {
                  const values = target.file.state.flowBindings.get('env')!;
                  if (!values.has(binding)) { values.add(binding); state.environmentFlowFiles.add(target.file.abs); changed = true; }
                } else if (addPath(target.file, binding, remainder)) changed = true;
              }
              if (directKinds.has('process') && pattern.type === 'ObjectPattern') {
                const parameterPath = binding.path;
                const first = parameterPath[0];
                const firstKey = first?.key && evalExpr(target.file, first.key, graph, root, aliases, makeContext()).values.map(valueString);
                if (first?.kind === 'object' && firstKey?.includes('env') && parameterPath.length === 1) {
                  const values = target.file.state.flowBindings.get('env')!;
                  if (!values.has(binding)) { values.add(binding); state.environmentFlowFiles.add(target.file.abs); changed = true; }
                }
              }
              if (directKinds.has('process') && pattern.type !== 'ObjectPattern' && paramPath.length === 0) {
                const values = target.file.state.flowBindings.get('process')!;
                if (!values.has(binding)) { values.add(binding); state.environmentFlowFiles.add(target.file.abs); changed = true; }
              }
              if (directKinds.has('config') && paramPath.length === 0) {
                const values = target.file.state.flowBindings.get('config')!;
                if (!values.has(binding)) { values.add(binding); changed = true; }
              }
              target.file.state.scanRelevantFiles.add(target.file.abs);
            }
          }
        }
      }
      for (const loop of loops) {
        const isDeclaration = loop.left?.type === 'VariableDeclaration';
        const left = isDeclaration ? loop.left.declarations?.[0]?.id : loop.left;
        if (!left) continue;
        const iterablePaths = forOfIterablePaths(file, loop.right, graph, root, aliases);
        if (!iterablePaths.length) continue;
        const targets = isDeclaration ? (() => {
          const identifiers: Node[] = [];
          collectPatternIdentifiers(left, identifiers);
          return identifiers.map((identifier) => ({ node: identifier, path: undefined as Binding['path'] | undefined }));
        })() : collectForOfTargets(file, left).filter((target) => !target.member)
          .map((target) => ({ node: target.node, path: target.path }));
        for (const target of targets) {
          const binding = resolveBinding(file, target.node);
          if (!binding) continue;
          for (const sourcePath of iterablePaths) {
            const remainder = target.path
              ? pathRemainder(file, target.path, sourcePath)
              : pathRemainder(file, binding.path, sourcePath);
            if (!remainder) continue;
            if (!remainder.length) {
              const values = state.flowBindings.get('env')!;
              if (!values.has(binding)) { values.add(binding); state.environmentFlowFiles.add(file.abs); changed = true; }
            } else if (addPath(file, binding, remainder)) changed = true;
            file.state.scanRelevantFiles.add(file.abs);
          }
        }
      }
      let reassigned = reassignedBindings.get(file);
      if (!reassigned) {
        const found = new Set<Binding>();
        const collectTargets = (original: Node): void => {
          const pending: Node[] = [original];
          while (pending.length) {
            const candidate = pending.pop()!;
            const target = unwrap(candidate) || candidate;
            if (target.type === 'Identifier') {
              const binding = resolveBinding(file, target);
              if (binding?.changed) found.add(binding);
            } else if (target.type === 'AssignmentPattern') pending.push(target.left);
            else if (target.type === 'RestElement') pending.push(target.argument);
            else if (target.type === 'ObjectPattern') {
              for (const property of target.properties || []) {
                pending.push(property.type === 'RestElement' ? property.argument : property.value);
              }
            } else if (target.type === 'ArrayPattern') {
              for (const element of target.elements || []) if (element) pending.push(element);
            }
          }
        };
        for (const node of nodesOf(file)) {
          if (node.type === 'AssignmentExpression') collectTargets(node.left);
          else if (node.type === 'UpdateExpression') collectTargets(node.argument);
        }
        reassigned = [...found];
        reassignedBindings.set(file, reassigned);
      }
      for (const binding of reassigned) {
        const sources: Array<{
          source: Node;
          patternPath?: Binding['path'];
          assignmentSource?: boolean;
        }> = [];
        if (binding.init) sources.push({ source: binding.init, patternPath: binding.path });
        for (const assignment of binding.assignments || []) {
          sources.push({ source: assignment.source, patternPath: assignment.path, assignmentSource: true });
        }
        for (const { source, patternPath, assignmentSource } of sources) {
          if (!passesEnvironmentFilter(file, source, graph, root, aliases, 'paths')) continue;
          const sourcePaths = candidateEnvironmentPaths(file, source, graph, root, aliases);
          for (const sourcePath of sourcePaths) {
            const remainder = patternPath
              ? pathRemainder(file, patternPath, sourcePath, assignmentSource)
              : undefined;
            if (!remainder) continue;
            if (!remainder.length) {
              const values = state.flowBindings.get('env')!;
              if (!values.has(binding)) {
                values.add(binding);
                state.environmentFlowFiles.add(file.abs);
                changed = true;
              }
            } else if (addPath(file, binding, remainder)) changed = true;
          }
        }
      }
      });
    }
    if (changed) {
      state.flowVersion++;
    }
  }
}

export function runScan(
  project: Project,
  options: { rootDir?: string } = {},
  internal: { onFallback?: (site: FallbackSite) => void; onUnaccounted?: (site: UnaccountedSite) => void; onParse?: (file: string) => void; onFilterMiss?: (site: { file: string; line: number; text: string }) => void; parseAll?: boolean; reference?: boolean } = {},
): EnvScanResult {
  const parser = require('@babel/parser') as BabelParser;
  const babelTypes = require('@babel/types') as typeof t;
  return scanResult(project, options, parser, babelTypes, internal);
}

