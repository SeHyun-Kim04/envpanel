import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { performance } from 'node:perf_hooks';
import * as babelParser from '@babel/parser';
import * as babelTypes from '@babel/types';
import { Project } from '../src/project';
import { runScan } from '../src/scan';
import { readAliasConfig } from '../src/scan/modules';
import { infoFor, nodesOf, parseSource, resolveBinding } from '../src/scan/parse';
import { createScanState, MAX_DEPTH, type BabelParser } from '../src/scan/types';
import { evalBinding, evalExpr, makeContext } from '../src/scan/values';
import { environmentPaths, mayBeEnvironmentSource, potentialSource } from '../src/scan/sources';

jest.setTimeout(120_000);

// Wall-clock limits depend on the machine and its load, so only `pnpm test:perf` enforces them.
const ENFORCE_TIME_LIMITS = process.env.ENVPANEL_PERF_STRICT === '1';

function expectWithin(elapsed: number, limit: number): void {
  if (ENFORCE_TIME_LIMITS) expect(elapsed).toBeLessThan(limit);
}

function methods(): string {
  return Array.from({ length: 20 }, (_, index) =>
    `m${index}(x: any): any { const pending = this.a.m${index}(x).then((r: any) => this.b.m${index}(r?.value ?? x)); const o = { a: this.a, b: [this.b.m1(x)] }; return o.a.m2(o.b[0]) ?? pending }`,
  ).join('\n');
}

function createProject(root: string, serviceCount: number): Set<string> {
  const sourceRoot = path.join(root, 'src');
  const serviceRoot = path.join(sourceRoot, 'svc');
  fs.mkdirSync(serviceRoot, { recursive: true });
  fs.mkdirSync(path.join(sourceRoot, 'util'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'tsconfig.json'),
    '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] } } }',
  );

  const baseMethods = Array.from({ length: 20 }, (_, index) => `m${index}(x: any): any { return x }`).join('\n');
  fs.writeFileSync(path.join(serviceRoot, 's0.service.ts'), `export class S0 { ${baseMethods} }`);
  fs.writeFileSync(
    path.join(sourceRoot, 'util', 'secret.ts'),
    [
      "import { ConfigService } from '@nestjs/config'",
      'export function readSecret(config: ConfigService, name: string) { return config.get<string>(name) }',
    ].join('\n'),
  );

  const expected = new Set<string>();
  for (let index = 0; index < serviceCount; index++) {
    const candidates = index === 0
      ? []
      : [...new Set([Math.max(index - 1, 0), Math.max(index - 2, 0), Math.max(index - 5, 0)])];
    const imports = candidates.map((dependency) => `import { S${dependency} } from '@/svc/s${dependency}.service'`);
    const needsConfig = index % 10 === 0;
    const needsSecret = index % 50 === 0;
    if (needsConfig) imports.push("import { ConfigService } from '@nestjs/config'");
    if (needsSecret) imports.push("import { readSecret } from '@/util/secret'");
    const fields = candidates.length ? [
      `private readonly a: S${candidates[0]}`,
      `private readonly b: S${candidates[1] ?? candidates[0]}`,
    ] : [];
    if (candidates[2] !== undefined) fields.push(`private readonly c: S${candidates[2]}`);
    if (needsConfig) fields.push('private readonly config: ConfigService');
    const reads: string[] = [];
    if (index % 10 === 0) {
      reads.push(`this.config.get<string>('KEY_${index}')`);
      expected.add(`KEY_${index}`);
    }
    if (needsSecret) {
      reads.push(`readSecret(this.config, 'SECRET_${index}')`);
      expected.add(`SECRET_${index}`);
    }
    if (index % 25 === 0) {
      reads.push("const k = index % 2 ? 'A' : 'B'; process.env['MODE_' + k]");
      expected.add('MODE_A');
      expected.add('MODE_B');
    }
    const bodyReads = reads.length ? reads.join('; ') + ';' : '';
    const readMethod = reads.length ? `readKeys() { ${bodyReads} }` : '';
    const source = [
      ...imports,
      `export class S${index} { constructor(${fields.join(', ')}) {} ${methods()} ${readMethod} }`,
    ].join('\n');
    fs.writeFileSync(path.join(serviceRoot, `s${index}.service.ts`), source);
  }
  const unrelatedRoot = path.join(sourceRoot, 'unrelated');
  fs.mkdirSync(unrelatedRoot, { recursive: true });
  for (let index = 0; index < 1_500; index++) {
    fs.writeFileSync(path.join(unrelatedRoot, `u${index}.ts`), `export const unrelatedValue${index} = ${index}`);
  }
  return expected;
}

describe('environment scan performance', () => {
  it('does not cache a value truncated at the caller depth', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-depth-cache-'));
    try {
      const abs = path.join(root, 'src', 'provider.ts');
      const source = [
        'const PROVIDERS = [',
        "  { key: 'openai', envKey: 'OPENAI_KEY' },",
        "  { key: 'gemini', envKey: 'GEMINI_KEY' },",
        '];',
        "const provider = PROVIDERS.find((item) => item.key === 'openai');",
        'const envBox = { nested: process.env };',
        'export const selected = process.env[provider?.envKey];',
      ].join('\n');
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, source, 'utf8');
      const parser = babelParser as unknown as BabelParser;
      const visitorKeys = babelTypes.VISITOR_KEYS as Record<string, string[]>;
      const evaluate = (reference: boolean) => {
        const state = createScanState(visitorKeys, reference);
        const ast = parseSource(parser, abs, source, visitorKeys);
        const info = infoFor(root, abs, source, ast, true, state);
        let binding;
        let envNode;
        let envBoxNode;
        for (const node of nodesOf(info)) {
          if (node.type === 'VariableDeclarator' && node.id?.name === 'provider') {
            binding = resolveBinding(info, node.id);
          }
          if (node.type === 'MemberExpression' && node.object?.type === 'Identifier' &&
            node.object.name === 'process' && node.property?.name === 'env') envNode = node;
          if (node.type === 'VariableDeclarator' && node.id?.name === 'envBox') envBoxNode = node.id;
        }
        if (!binding) throw new Error('provider binding not found');
        if (!envNode) throw new Error('process.env node not found');
        if (!envBoxNode) throw new Error('envBox binding not found');
        state.environmentPathsCacheEnabled = true;
        const graph = new Map([[abs, info]]);
        const aliases = readAliasConfig(root);
        const deep = evalBinding(info, binding, graph, root, aliases, makeContext(), MAX_DEPTH - 3);
        const shallow = evalBinding(info, binding, graph, root, aliases, makeContext(), 0);
        const deepExpression = evalExpr(info, binding.init, graph, root, aliases, makeContext(), MAX_DEPTH - 1);
        const shallowExpression = evalExpr(info, binding.init, graph, root, aliases, makeContext(), 0);
        const deepPaths = environmentPaths(info, envBoxNode, graph, root, aliases, new Set(), MAX_DEPTH - 2);
        const shallowPaths = environmentPaths(info, envBoxNode, graph, root, aliases, new Set(), 0);
        const describe = (result: ReturnType<typeof evalBinding>) => result.values.map((value) => value.kind === 'object'
          ? { kind: value.kind, file: value.file.display, start: value.node.start }
          : { kind: value.kind });
        const describeValues = (result: ReturnType<typeof evalExpr>) => result.values.map((value) => value.kind === 'object'
          ? { kind: value.kind, file: value.file.display, start: value.node.start }
          : { kind: value.kind });
        return {
          deep,
          shallow: describe(shallow),
          deepExpression,
          shallowExpression: describeValues(shallowExpression),
          deepPaths,
          shallowPaths,
        };
      };
      const ordinary = evaluate(false);
      const reference = evaluate(true);
      expect(ordinary.deep.incomplete).toBe(true);
      expect(ordinary.shallow.length).toBeGreaterThan(0);
      expect(ordinary.shallow).toEqual(reference.shallow);
      expect(ordinary.deepExpression.incomplete).toBe(true);
      expect(ordinary.shallowExpression).toEqual(reference.shallowExpression);
      expect(ordinary.shallowPaths).toEqual(reference.shallowPaths);
      expect(ordinary.shallowPaths).toEqual([['nested']]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('resolves literal values without recording a depth truncation', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-literal-depth-'));
    try {
      const abs = path.join(root, 'src', 'literal.ts');
      const source = "const KEY = 'LITERAL_KEY';";
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, source, 'utf8');
      const state = createScanState(babelTypes.VISITOR_KEYS as Record<string, string[]>);
      const info = infoFor(root, abs, source, parseSource(babelParser as unknown as BabelParser, abs, source,
        babelTypes.VISITOR_KEYS as Record<string, string[]>), true, state);
      let binding;
      let literal;
      for (const node of nodesOf(info)) {
        if (node.type === 'VariableDeclarator' && node.id?.name === 'KEY') binding = resolveBinding(info, node.id);
        if (node.type === 'StringLiteral' && node.value === 'LITERAL_KEY') literal = node;
      }
      if (!binding || !literal) throw new Error('literal binding not found');
      const graph = new Map([[abs, info]]);
      const aliases = readAliasConfig(root);
      const before = state.depthTruncationVersion;
      expect(evalExpr(info, literal, graph, root, aliases, makeContext(), MAX_DEPTH + 1)).toEqual({
        values: [{ kind: 'string', value: 'LITERAL_KEY' }], incomplete: false,
      });
      expect(evalBinding(info, binding, graph, root, aliases, makeContext(), MAX_DEPTH + 1)).toEqual({
        values: [{ kind: 'string', value: 'LITERAL_KEY' }], incomplete: false,
      });
      expect(environmentPaths(info, literal, graph, root, aliases, new Set(), MAX_DEPTH + 1)).toEqual([]);
      expect(mayBeEnvironmentSource(info, literal, graph, root, aliases, new Set(), MAX_DEPTH + 1)).toBe(false);
      expect(potentialSource(info, literal, 'env', graph, root, aliases)).toBe(false);
      expect(state.depthTruncationVersion).toBe(before);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('reuses depth-limited values from a large nested catalog at repeated env reads', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-nested-catalog-'));
    try {
      fs.mkdirSync(path.join(root, 'src'), { recursive: true });
      let nested = "{ value: 'NESTED_KEY' }";
      for (let index = 0; index < 22; index++) nested = `{ child: ${nested} }`;
      const catalog = Array.from({ length: 1_200 }, (_, index) => `{ id: ${index}, deep: ${nested} }`).join(',');
      const keyExpression = `catalog[0].deep${'.child'.repeat(22)}.value`;
      const reads = Array.from({ length: 48 }, (_, index) => `export const value${index} = process.env[${keyExpression}];`);
      fs.writeFileSync(path.join(root, 'src', 'catalog.ts'), [
        `const catalog = [${catalog}];`,
        ...reads,
      ].join('\n'));
      const started = performance.now();
      const result = runScan(new Project({ fields: {} }), { rootDir: root });
      const elapsed = performance.now() - started;
      expect(result.unreadFiles).toEqual([]);
      expect(result.keys).toEqual([]);
      expect(result.unknownReads).toHaveLength(48);
      expectWithin(elapsed, 10_000);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('bounds spread expansion while resolving a method and configured calls across imports', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-spread-overflow-'));
    try {
      fs.mkdirSync(path.join(root, 'src'), { recursive: true });
      const base = `[${Array.from({ length: 1_000 }, (_, index) => String(index)).join(',')}]`;
      const repeated = Array.from({ length: 130 }, () => '...base').join(',');
      fs.writeFileSync(path.join(root, 'src', 'reader.ts'), 'export function read() { return process.env.IMPORT_KEY; }');
      fs.writeFileSync(path.join(root, 'src', 'drive.ts'), [
        "import { read } from './reader';",
        "import { ConfigService } from '@nestjs/config';",
        `const base = ${base};`,
        `const huge = [${repeated}];`,
        'export class Driver { constructor(private readonly configService: ConfigService) {} private xyCut(items: any[], depth = 0): any[] { if (depth > 0) return items; return [...this.xyCut(items, depth + 1), ...items]; } run() { this.configService.get("CALL_KEY"); return process.env[[...huge][0]] + process.env[this.xyCut(huge, 0)[0]] + read(); } }',
      ].join('\n'));
      const project = new Project({ fields: {}, scan: { include: ['src'], calls: ['configService.get'] } });
      const started = performance.now();
      const run = (reference: boolean) => runScan(project, { rootDir: root }, {
        reference,
        onFallback: () => { throw new Error('literal fallback used'); },
        onUnaccounted: () => { throw new Error('unaccounted source used'); },
      });
      const result = run(false);
      const elapsed = performance.now() - started;
      const reference = run(true);
      const comparable = ({ keys, unknownReads, unreadFiles }: ReturnType<typeof run>) => ({ keys, unknownReads, unreadFiles });
      expect(comparable(result)).toEqual(comparable(reference));
      expect(result.keys.map(({ key }) => key)).toEqual(['CALL_KEY', 'IMPORT_KEY']);
      expect(result.unknownReads).toEqual([
        { file: 'src/drive.ts', line: 5, text: 'process.env[[...huge][0]]' },
        { file: 'src/drive.ts', line: 5, text: 'process.env[this.xyCut(huge, 0)[0]]' },
      ]);
      expectWithin(elapsed, 5_000);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('reuses return-source decisions for a long function called at many env sites', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-long-return-scan-'));
    try {
      fs.mkdirSync(path.join(root, 'src'), { recursive: true });
      const body = Array.from({ length: 4_000 }, (_, index) => `const local${index} = ${index};`);
      const calls = Array.from({ length: 1_500 }, (_, index) => `export const value${index} = identity(process.env).LONG_RETURN_KEY;`);
      fs.writeFileSync(path.join(root, 'src', 'long.ts'), [
        'function identity(value: any): any {',
        ...body,
        'return value;',
        '}',
        ...calls,
      ].join('\n'));
      const started = performance.now();
      const result = runScan(new Project({ fields: {} }), { rootDir: root });
      const elapsed = performance.now() - started;
      expect(result.keys).toEqual([{
        key: 'LONG_RETURN_KEY',
        sites: Array.from({ length: 1_500 }, (_, index) => ({ file: 'src/long.ts', line: 4_004 + index })),
      }]);
      expect(result.unknownReads).toEqual([]);
      expectWithin(elapsed, 10_000);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('memoizes recursive environment source decisions, including wider recursive calls', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-recursive-scan-'));
    try {
      fs.mkdirSync(path.join(root, 'src'), { recursive: true });
      fs.writeFileSync(path.join(root, 'src', 'recursive.ts'), [
        'declare function merge(x: unknown, y: unknown): any;',
        'declare function lookup(name: unknown, file: unknown): any;',
        'process.exitCode = 0;',
        'function resolve(value: any, file: any, fn: any, index: any, depth: number, seen: Set<unknown>): any {',
        '  const next = new Set(seen).add(value);',
        '  if (depth > 9) return merge(resolve(value.a, file, fn, index, depth + 1, next), resolve(value.b, file, fn, index, depth + 1, next));',
        '  if (value.kind === 1) return merge(resolve(value.left, file, fn, index, depth + 1, next), resolve(value.right, file, fn, index, depth + 1, next));',
        '  if (value.kind === 2) { let result = merge(undefined, undefined); for (const item of value.items) result = merge(result, resolve(item, file, fn, index, depth + 1, next)); return result; }',
        '  if (value.kind === 3) { const declaration = lookup(value.name, file); if (declaration) return resolve(declaration.init, lookup(file, fn), fn, index, depth + 1, next); }',
        '  if (value.kind === 4) return resolve(value.inner, file, lookup(fn, index), index, depth + 1, next);',
        '  if (value.kind === 5) return merge(resolve(value.x, file, fn, index, depth + 1, next), merge(resolve(value.y, file, fn, index, depth + 1, next), resolve(value.z, file, fn, index, depth + 1, next)));',
        '  return merge(resolve(value.p, file, fn, index, depth + 1, next), resolve(value.q, file, fn, index, depth + 1, next));',
        '}',
        'export const r = resolve({}, {}, {}, {}, 0, new Set()).FOO;',
        'function resolveWide(value: any, a: any, b: any, c: any, d: any, e: any, f: any, g: any, depth: number, seen: Set<unknown>): any {',
        '  const next = new Set(seen).add(value);',
        '  if (depth > 8) return merge(resolveWide(value.a, a, b, c, d, e, f, g, depth + 1, next), merge(resolveWide(value.b, a, b, c, d, e, f, g, depth + 1, next), merge(resolveWide(value.c, a, b, c, d, e, f, g, depth + 1, next), resolveWide(value.d, a, b, c, d, e, f, g, depth + 1, next))));',
        '  if (value.kind === 1) return merge(resolveWide(value.left, a, b, c, d, e, f, g, depth + 1, next), resolveWide(value.right, a, b, c, d, e, f, g, depth + 1, next));',
        '  if (value.kind === 2) return resolveWide(value.inner, b, c, d, e, f, g, a, depth + 1, next);',
        '  return merge(resolveWide(value.x, a, b, c, d, e, f, g, depth + 1, next), resolveWide(value.y, a, b, c, d, e, f, g, depth + 1, next));',
        '}',
        'export const wide = resolveWide({}, {}, {}, {}, {}, {}, {}, {}, 0, new Set()).BAR;',
      ].join('\n'));
      const started = performance.now();
      const unaccountedSites: Array<{ file: string; line: number; text: string }> = [];
      const result = runScan(new Project({ fields: {} }), { rootDir: root }, {
        onFallback: () => { throw new Error('literal fallback used'); },
        onUnaccounted: (site) => unaccountedSites.push(site),
      });
      const elapsed = performance.now() - started;
      expect(result.keys).toEqual([]);
      expect(result.unknownReads).toEqual([]);
      expect(unaccountedSites).toEqual([]);
      expectWithin(elapsed, 2_000);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('scans a 600 service project within the regression limit', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-performance-'));
    try {
      const serviceCount = Number(process.env.ENVPANEL_SCAN_PERF_COUNT || 600);
      const expected = createProject(root, serviceCount);
      const started = performance.now();
      const fallbackSites: Array<{ file: string; line: number; key: string }> = [];
      const unaccountedSites: Array<{ file: string; line: number; text: string }> = [];
      const parsedFiles: string[] = [];
      const result = runScan(new Project({ fields: {} }), { rootDir: root }, {
        onFallback: (site) => fallbackSites.push(site),
        onUnaccounted: (site) => unaccountedSites.push(site),
        onParse: (file) => parsedFiles.push(file),
      });
      const elapsed = performance.now() - started;
      const heapMB = Math.round(process.memoryUsage().heapUsed / 1_000_000);
      console.info(`[scan-performance] ${Math.round(elapsed)}ms, ${heapMB}MB, ${result.keys.length} keys, ${parsedFiles.length}/${result.fileCount} parsed`);
      expect(result.keys.map(({ key }) => key)).toEqual([...expected].sort());
      expect(result.unknownReads).toEqual([]);
      expect(fallbackSites).toEqual([]);
      expect(unaccountedSites).toEqual([]);
      expect(result.fileCount).toBe(serviceCount + 1 + 1_500);
      expect(parsedFiles.some((file) => file.startsWith('src/unrelated/'))).toBe(false);
      expectWithin(elapsed, 8_000);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
