import type { AliasConfig } from './modules';
import type { Binding, ExportTarget, Info, Node, ScanState } from './types';
import { moduleFor } from './modules';
import { evalExpr, makeContext, valueString } from './values';
import { functionFromExpression } from './calls';
import { memberName, nodesOf, resolveBinding, sourceText, unwrap } from './parse';
import { potentialSource } from './sources';

type SchemaField = { key: string; file: Info; node: Node };
type SchemaValue = { fields: SchemaField[]; complete: boolean; builder: boolean; recognized: boolean };
export type SchemaAnalysis = { handled: Set<Node> };
type ResolveExport = (file: Info, name: string, graph: Map<string, Info>, root: string, aliases: AliasConfig) => ExportTarget | undefined;

const EMPTY_SCHEMA: SchemaValue = { fields: [], complete: true, builder: false, recognized: false };
const BUILDERS = new Set(['object', 'strictObject', 'looseObject', 'keys', 'append', 'extend', 'safeExtend', 'shape']);
const UNION_BUILDERS = new Set(['merge', 'concat', 'and']);
const VALIDATORS = new Set(['parse', 'safeParse', 'parseAsync', 'safeParseAsync', 'spa', 'validate', 'validateAsync',
  'validateSync', 'cast', 'isValid', 'isValidSync']);

export function analyzeSchemas(
  file: Info,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  state: ScanState,
  resolveExport: ResolveExport,
  addKey: (key: string, file: Info, node: Node) => void,
  addUnknown: (file: Info, node: Node, text: string) => void,
): SchemaAnalysis {
  const handled = new Set<Node>();
  const special = /(?:\bConfigModule\b|cleanEnv|createEnv|plainToInstance|plainToClass|envalid|@t3-oss\/env-|class-transformer)/.test(file.source);
  const schemaPackage = /(?:from\s*['"](?:zod|joi|yup)(?:\/[^'"]*)?['"]|require\s*\(\s*['"](?:zod|joi|yup)(?:\/[^'"]*)?['"])/.test(file.source);
  const envSchemaCall = /(?:process\s*(?:\?\.)?\s*\.\s*env|ProcessEnv|ImportMetaEnv|import\.meta)[\s\S]*(?:parse|safeParse|parseAsync|safeParseAsync|spa|validate|validateAsync|validateSync|cast|isValid|isValidSync)\s*(?:<[^>]*>)?\s*\(/.test(file.source);
  if (!special && !schemaPackage && !envSchemaCall) {
    return { handled };
  }
  for (const node of nodesOf(file)) {
    if (node.type !== 'CallExpression' && node.type !== 'OptionalCallExpression') continue;
    const callee = unwrap(node.callee) || node.callee;
    const name = callee?.type === 'MemberExpression' || callee?.type === 'OptionalMemberExpression'
      ? memberName(callee) : callee?.type === 'Identifier' ? callee.name : '';

    if (name === 'createEnv' && importedFrom(file, callee, (source) => source.startsWith('@t3-oss/env-'), 'createEnv')) {
      const options = node.arguments?.[0];
      let complete = !!options;
      for (const section of ['server', 'client', 'shared']) {
        const shape = options && findProperty(file, options, section, graph, root, aliases);
        if (!shape) continue;
        const result = objectFields(file, shape, graph, root, aliases, resolveExport);
        complete &&= result.complete;
        for (const field of result.fields) addKey(field.key, field.file, field.node);
      }
      if (complete) handled.add(node);
      else addUnknown(file, node, sourceText(file, node));
      continue;
    }

    if (name === 'cleanEnv' && importedFrom(file, callee, (source) => source === 'envalid', 'cleanEnv')) {
      const input = node.arguments?.[0];
      const shape = node.arguments?.[1];
      if (!input || !potentialSource(file, input, 'env', graph, root, aliases)) continue;
      const result = shape ? objectFields(file, shape, graph, root, aliases, resolveExport) : { fields: [], complete: false };
      for (const field of result.fields) addKey(field.key, field.file, field.node);
      if (result.complete) handled.add(node);
      continue;
    }

    if (name === 'forRoot' && importedFrom(file, callee?.object, (source) => source === '@nestjs/config', 'ConfigModule')) {
      const options = node.arguments?.[0];
      const validationSchema = options && findProperty(file, options, 'validationSchema', graph, root, aliases);
      if (validationSchema) {
        const result = schemaValue(file, validationSchema, graph, root, aliases, resolveExport);
        for (const field of result.fields) addKey(field.key, field.file, field.node);
        if (result.complete) handled.add(node);
        else addUnknown(file, node, sourceText(file, node));
      }
      const validate = options && findProperty(file, options, 'validate', graph, root, aliases);
      if (validate) {
        markValidationParameter(file, validate, graph, root, aliases, state);
        handled.add(node);
      }
      continue;
    }

    if ((name === 'plainToInstance' || name === 'plainToClass') &&
      importedFrom(file, callee, (source) => source === 'class-transformer', name)) {
      const input = node.arguments?.[1];
      if (!input || !potentialSource(file, input, 'env', graph, root, aliases)) continue;
      const classes = evalExpr(file, node.arguments?.[0], graph, root, aliases, makeContext()).values
        .filter((value) => value.kind === 'class');
      const fields: SchemaField[] = [];
      let complete = classes.length > 0;
      for (const value of classes) {
        const result = classFields(value.file, value.node, graph, root, aliases, resolveExport, new Set());
        fields.push(...result.fields);
        complete &&= result.complete;
      }
      for (const field of fields) addKey(field.key, field.file, field.node);
      if (complete) handled.add(node);
      continue;
    }

    if ((name === 'attempt' || name === 'assert') &&
      (callee?.type === 'MemberExpression' || callee?.type === 'OptionalMemberExpression')) {
      const input = node.arguments?.[0];
      const schema = node.arguments?.[1];
      if (!input || !schema || !potentialSource(file, input, 'env', graph, root, aliases)) continue;
      const result = schemaValue(file, schema, graph, root, aliases, resolveExport);
      for (const field of result.fields) addKey(field.key, field.file, field.node);
      if (result.complete) handled.add(node);
      continue;
    }

    if (!VALIDATORS.has(name) || (callee?.type !== 'MemberExpression' && callee?.type !== 'OptionalMemberExpression')) continue;
    const input = node.arguments?.[0];
    if (!input || !potentialSource(file, input, 'env', graph, root, aliases)) continue;
    const result = schemaValue(file, callee.object, graph, root, aliases, resolveExport);
    for (const field of result.fields) addKey(field.key, field.file, field.node);
    if (result.complete) handled.add(node);
  }
  return { handled };
}

function markValidationParameter(
  file: Info,
  expression: Node,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  state: ScanState,
): void {
  const targets = functionFromExpression(file, expression, graph, root, aliases);
  for (const target of targets) {
    state.environmentReturnConsumers.add(target.node);
    state.scanRelevantFiles.add(target.file.abs);
    const parameter = target.node.params?.[0];
    if (!parameter) continue;
    const ids: Node[] = [];
    collectPatternIds(parameter.type === 'TSParameterProperty' ? parameter.parameter : parameter, ids);
    for (const id of ids) {
      const binding = resolveBinding(target.file, id);
      if (binding) {
        const values = state.flowBindings.get('env');
        if (values && !values.has(binding)) {
          values.add(binding);
          state.flowVersion++;
        }
        state.environmentFlowFiles.add(target.file.abs);
      }
    }
  }
}

function collectPatternIds(pattern: Node, result: Node[]): void {
  const node = unwrap(pattern) || pattern;
  if (node.type === 'Identifier') { result.push(node); return; }
  if (node.type === 'AssignmentPattern') return collectPatternIds(node.left, result);
  if (node.type === 'RestElement') return collectPatternIds(node.argument, result);
  if (node.type === 'ObjectPattern') for (const property of node.properties || []) {
    collectPatternIds(property.type === 'RestElement' ? property.argument : property.value, result);
  }
  if (node.type === 'ArrayPattern') for (const element of node.elements || []) if (element) collectPatternIds(element, result);
}

function importedFrom(
  file: Info,
  original: Node | undefined,
  sourceMatches: (source: string) => boolean,
  importedName: string,
): boolean {
  const node = original && (unwrap(original) || original);
  if (!node) return false;
  const root = node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression' ? unwrap(node.object) : node;
  if (root?.type !== 'Identifier') return false;
  const binding = resolveBinding(file, root);
  if (!binding || binding.kind !== 'import' || !binding.importSource || !sourceMatches(binding.importSource)) return false;
  return binding.importName === importedName || binding.importName === '*';
}

function schemaValue(
  file: Info,
  original: Node | undefined,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  resolveExport: ResolveExport,
  seen = new Set<string>(),
  depth = 0,
): SchemaValue {
  if (!original || depth > 16) return { fields: [], complete: false, builder: false, recognized: false };
  const node = unwrap(original) || original;
  if (node.type === 'ObjectExpression') return objectFields(file, node, graph, root, aliases, resolveExport, seen, depth + 1);
  if (node.type === 'Identifier') {
    const binding = resolveBinding(file, node);
    if (!binding) return { fields: [], complete: false, builder: false, recognized: false };
    if (binding.kind === 'import') {
      if (isBuilderImport(binding)) return { ...EMPTY_SCHEMA, builder: true, recognized: true };
      if (!binding.importSource) return { fields: [], complete: false, builder: false, recognized: false };
      const target = moduleFor(root, file, binding.importSource, graph, aliases);
      const exported = target && resolveExport(target, binding.importName || 'default', graph, root, aliases);
      if (!exported) return { fields: [], complete: false, builder: false, recognized: false };
      const key = `export:${exported.file.abs}:${binding.importName || 'default'}`;
      if (seen.has(key)) return { fields: [], complete: false, builder: false, recognized: false };
      const nextSeen = new Set(seen); nextSeen.add(key);
      return exported.binding
        ? schemaValue(exported.file, exported.binding.node, graph, root, aliases, resolveExport, nextSeen, depth + 1)
        : schemaValue(exported.file, exported.node, graph, root, aliases, resolveExport, nextSeen, depth + 1);
    }
    if (binding.kind === 'variable' && binding.init) {
      const key = `${file.abs}:${binding.node.start}`;
      if (seen.has(key)) return { fields: [], complete: false, builder: false, recognized: false };
      const nextSeen = new Set(seen); nextSeen.add(key);
      return schemaValue(file, binding.init, graph, root, aliases, resolveExport, nextSeen, depth + 1);
    }
    return { fields: [], complete: false, builder: false, recognized: false };
  }
  if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
    if (memberName(node) === 'shape') return schemaValue(file, node.object, graph, root, aliases, resolveExport, seen, depth + 1);
    return { fields: [], complete: false, builder: false, recognized: false };
  }
  if (node.type !== 'CallExpression' && node.type !== 'OptionalCallExpression') {
    return { fields: [], complete: false, builder: false, recognized: false };
  }
  const callee = unwrap(node.callee) || node.callee;
  const method = callee?.type === 'MemberExpression' || callee?.type === 'OptionalMemberExpression'
    ? memberName(callee) : callee?.type === 'Identifier' ? callee.name : '';
  const receiver = (callee?.type === 'MemberExpression' || callee?.type === 'OptionalMemberExpression')
    ? schemaValue(file, callee.object, graph, root, aliases, resolveExport, seen, depth + 1)
    : EMPTY_SCHEMA;
  const yupNamedObject = method === 'object' && callee?.type === 'Identifier' && importedFrom(file, callee, (source) => source === 'yup', 'object');
  if (yupNamedObject || (BUILDERS.has(method) && (callee?.type === 'MemberExpression' || callee?.type === 'OptionalMemberExpression'))) {
    const shape = node.arguments?.[0];
    const additions = shape ? objectFields(file, shape, graph, root, aliases, resolveExport, seen, depth + 1)
      : { fields: [], complete: true, builder: false, recognized: true };
    const base = receiver.builder ? EMPTY_SCHEMA : receiver;
    return combine(base, additions);
  }
  if (method === 'intersection' && (callee?.type === 'MemberExpression' || callee?.type === 'OptionalMemberExpression')) {
    return combineMany((node.arguments || []).map((argument: Node) => schemaValue(file, argument, graph, root, aliases, resolveExport, seen, depth + 1)));
  }
  if (method === 'preprocess') {
    const schema = node.arguments?.[1];
    return schemaValue(file, schema, graph, root, aliases, resolveExport, seen, depth + 1);
  }
  if (UNION_BUILDERS.has(method)) {
    return combine(receiver, schemaValue(file, node.arguments?.[0], graph, root, aliases, resolveExport, seen, depth + 1));
  }
  if (method === 'pipe') return receiver;
  if (method === 'pick' || method === 'omit') {
    const requested = selectionKeys(file, node.arguments?.[0], graph, root, aliases);
    if (!requested) return { ...receiver, complete: false };
    const fields = receiver.fields.filter((field) => requested.has(field.key) === (method === 'pick'));
    return { ...receiver, fields };
  }
  if (receiver.recognized || receiver.builder) return { ...receiver, builder: false };
  return { fields: [], complete: false, builder: false, recognized: false };
}

function combine(left: SchemaValue, right: SchemaValue): SchemaValue {
  return { fields: [...left.fields, ...right.fields], complete: left.complete && right.complete,
    builder: false, recognized: left.recognized || right.recognized };
}

function combineMany(values: SchemaValue[]): SchemaValue {
  return values.reduce((result, value) => combine(result, value), { ...EMPTY_SCHEMA });
}

function objectFields(
  file: Info,
  original: Node,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  resolveExport: ResolveExport,
  seen = new Set<string>(),
  depth = 0,
): SchemaValue {
  if (depth > 16) return { fields: [], complete: false, builder: false, recognized: false };
  const node = unwrap(original) || original;
  if (node.type === 'Identifier' || node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
    return schemaValue(file, node, graph, root, aliases, resolveExport, seen, depth + 1);
  }
  if (node.type !== 'ObjectExpression') return { fields: [], complete: false, builder: false, recognized: false };
  const fields: SchemaField[] = [];
  let complete = true;
  for (const property of node.properties || []) {
    if (property.type === 'SpreadElement') {
      const spread = schemaValue(file, property.argument, graph, root, aliases, resolveExport, seen, depth + 1);
      fields.push(...spread.fields);
      complete &&= spread.complete && spread.recognized;
      continue;
    }
    const names = property.computed
      ? evalExpr(file, property.key, graph, root, aliases, makeContext()).values.map(valueString).filter((value): value is string => value !== undefined)
      : [property.key?.name ?? property.key?.value].filter((value: unknown): value is string => typeof value === 'string');
    if (!names.length) { complete = false; continue; }
    for (const name of names) fields.push({ key: name, file, node: property });
  }
  return { fields, complete, builder: false, recognized: true };
}

function isBuilderImport(binding: Binding): boolean {
  return !!binding.importSource && ['zod', 'joi', 'yup'].some((source) =>
    binding.importSource === source || binding.importSource?.startsWith(source + '/'));
}

function selectionKeys(file: Info, original: Node | undefined, graph: Map<string, Info>, root: string, aliases: AliasConfig): Set<string> | undefined {
  if (!original) return undefined;
  const node = unwrap(original) || original;
  if (node.type === 'ArrayExpression') {
    const values = (node.elements || []).flatMap((element: Node) => element
      ? evalExpr(file, element, graph, root, aliases, makeContext()).values.map(valueString).filter((value): value is string => value !== undefined)
      : []);
    return values.length === node.elements.length ? new Set(values) : undefined;
  }
  if (node.type === 'ObjectExpression') return new Set((node.properties || []).map((property: Node) =>
    property.key?.name ?? property.key?.value).filter((value: unknown): value is string => typeof value === 'string'));
  return undefined;
}

function findProperty(
  file: Info,
  original: Node,
  name: string,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  seen = new Set<Binding>(),
): Node | undefined {
  const node = unwrap(original) || original;
  if (node.type === 'Identifier') {
    const binding = resolveBinding(file, node);
    if (!binding || seen.has(binding) || binding.kind !== 'variable' || !binding.init) return undefined;
    const next = new Set(seen); next.add(binding);
    return findProperty(file, binding.init, name, graph, root, aliases, next);
  }
  if (node.type !== 'ObjectExpression') return undefined;
  for (const property of [...(node.properties || [])].reverse()) {
    if (property.type === 'SpreadElement') {
      const found = findProperty(file, property.argument, name, graph, root, aliases, seen);
      if (found) return found;
      continue;
    }
    const key = property.computed
      ? evalExpr(file, property.key, graph, root, aliases, makeContext()).values.map(valueString)
      : [property.key?.name ?? property.key?.value];
    if (key.includes(name)) return property.value;
  }
  return undefined;
}

function classFields(
  file: Info,
  cls: Node,
  graph: Map<string, Info>,
  root: string,
  aliases: AliasConfig,
  resolveExport: ResolveExport,
  seen: Set<string>,
): SchemaValue {
  const key = `${file.abs}:${cls.start ?? 0}`;
  if (seen.has(key)) return { fields: [], complete: false, builder: false, recognized: false };
  const next = new Set(seen); next.add(key);
  const fields: SchemaField[] = [];
  let complete = true;
  const superClass = cls.superClass;
  if (superClass) {
    const value = evalExpr(file, superClass, graph, root, aliases, makeContext()).values.find((item) => item.kind === 'class');
    if (value?.kind === 'class') {
      const inherited = classFields(value.file, value.node, graph, root, aliases, resolveExport, next);
      fields.push(...inherited.fields); complete &&= inherited.complete;
    } else complete = false;
  }
  for (const member of cls.body?.body || []) {
    if (!['ClassProperty', 'ClassPrivateProperty', 'PropertyDefinition', 'PropertyDefinition'].includes(member.type) || member.static) continue;
    const name = member.key?.name ?? member.key?.value;
    if (typeof name === 'string') fields.push({ key: name, file, node: member.key });
    else complete = false;
  }
  return { fields, complete, builder: false, recognized: true };
}
