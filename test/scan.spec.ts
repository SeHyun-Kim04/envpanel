import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createEnvTool, formatScanReport, scanPassed } from '../src';
import { Project } from '../src/project';
import { runScan } from '../src/scan';
import type { EnvConfig } from '../src/types';
import { scanAt } from './scan-helpers';

const roots: string[] = [];

function makeRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-scan-'));
  roots.push(root);
  return root;
}

function write(root: string, relative: string, content: string): string {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
  return file;
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  jest.restoreAllMocks();
});

describe('environment code scan', () => {
  it('matches the documented example result and both reports', () => {
    const root = makeRoot();
    write(root, 'src/env.ts', [
      'export function numberEnv(key: string, fallback: number) {',
      '  return Number(process.env[key] ?? fallback)',
      '}',
    ].join('\n'));
    write(root, 'src/mail.ts', [
      'export function mailEnabled() {',
      "  return process.env.MAIL_ENABLED === 'true'",
      '}',
      '',
      'export function smtpHost() {',
      '  return process.env.SMTP_HOST',
      '}',
      '',
      'export function setting(name: string) {',
      '  return process.env[name]',
      '}',
    ].join('\n'));
    write(root, 'src/server.ts', [
      "import { numberEnv } from './env'",
      '',
      'const port = Number(process.env.PORT ?? 8080)',
      "const timeout = numberEnv('SMTP_TIMEOUT', 30)",
      "if (process.env.NODE_ENV !== 'production') console.log(port, timeout)",
    ].join('\n'));

    const config: EnvConfig = {
      fields: {
        PORT: { default: '8080' },
        MAIL_ENABLED: { toggle: '메일 발송' },
        SMTP_PASSWORD: { required: { when: 'MAIL_ENABLED' }, secret: true },
      },
      scan: { ignore: ['NODE_ENV'] },
    };
    const result = scanAt(root, config.fields, config);

    expect(result).toEqual({
      include: ['src'],
      fileCount: 3,
      keys: [
        { key: 'MAIL_ENABLED', sites: [{ file: 'src/mail.ts', line: 2 }] },
        { key: 'NODE_ENV', sites: [{ file: 'src/server.ts', line: 5 }] },
        { key: 'PORT', sites: [{ file: 'src/server.ts', line: 3 }] },
        { key: 'SMTP_HOST', sites: [{ file: 'src/mail.ts', line: 6 }] },
        { key: 'SMTP_TIMEOUT', sites: [{ file: 'src/server.ts', line: 4 }] },
      ],
      undeclaredKeys: [
        { key: 'SMTP_HOST', sites: [{ file: 'src/mail.ts', line: 6 }] },
        { key: 'SMTP_TIMEOUT', sites: [{ file: 'src/server.ts', line: 4 }] },
      ],
      retiredKeys: [],
      unknownReads: [{ file: 'src/mail.ts', line: 10, text: 'process.env[name]' }],
      unreadFiles: [],
      unreadFields: ['SMTP_PASSWORD'],
    });
    expect(scanPassed(result)).toBe(false);
    expect(formatScanReport(result, true)).toEqual([
      '코드 점검 src (파일 3개)',
      '선언에 없는 키 2개',
      '  SMTP_HOST — src/mail.ts:6',
      '  SMTP_TIMEOUT — src/server.ts:4',
      '키를 알 수 없는 읽기 1곳',
      '  src/mail.ts:10 process.env[name]',
      '코드에서 찾지 못한 선언 1개 — SMTP_PASSWORD',
    ]);
    expect(formatScanReport(result)).toEqual([
      '코드 점검 src (파일 3개)',
      '선언에 없는 키 2개',
      '  SMTP_HOST — src/mail.ts:6',
      '  SMTP_TIMEOUT — src/server.ts:4',
      '키를 알 수 없는 읽기 1곳',
      '  src/mail.ts:10 process.env[name]',
    ]);
  });

  it('loads the Babel parser only when scan runs', () => {
    const root = makeRoot();
    write(root, 'src/app.ts', 'process.env.VALUE');
    jest.isolateModules(() => {
      let parserLoaded = false;
      jest.doMock('@babel/parser', () => {
        parserLoaded = true;
        return jest.requireActual('@babel/parser');
      });
      try {
        const { createEnvTool: createIsolatedEnvTool } = require('../src') as typeof import('../src');
        const tool = createIsolatedEnvTool({ fields: {}, scan: { include: ['src'] } });
        tool.guide();
        expect(parserLoaded).toBe(false);
        tool.check({ rootDir: root });
        expect(parserLoaded).toBe(false);
        tool.scan({ rootDir: root });
        expect(parserLoaded).toBe(true);
        const fallbackSites: Array<{ file: string; line: number; key: string }> = [];
        const unaccountedSites: Array<{ file: string; line: number; text: string }> = [];
        const filterMisses: Array<{ file: string; line: number; text: string }> = [];
        const result = runScan(new Project({ fields: {} }), { rootDir: root }, {
          onFallback: (site) => fallbackSites.push(site),
          onUnaccounted: (site) => unaccountedSites.push(site),
          onFilterMiss: (site) => filterMisses.push(site),
        });
        const complete = runScan(new Project({ fields: {} }), { rootDir: root }, {
          parseAll: true,
          onFallback: (site) => fallbackSites.push(site),
          onUnaccounted: (site) => unaccountedSites.push(site),
          onFilterMiss: (site) => filterMisses.push(site),
        });
        expect({ keys: result.keys, unknownReads: result.unknownReads, unreadFiles: result.unreadFiles }).toEqual({
          keys: complete.keys, unknownReads: complete.unknownReads, unreadFiles: complete.unreadFiles,
        });
        expect(fallbackSites).toEqual([]);
        expect(unaccountedSites).toEqual([]);
        expect(filterMisses).toEqual([]);
      } finally {
        jest.dontMock('@babel/parser');
      }
    });
  });

  it('finds the supported environment access forms at their source lines', () => {
    const root = makeRoot();
    write(root, 'src/forms.ts', [
      'const a = process.env.A',
      "const b = process.env['B']",
      'const c = process.env[`C`]',
      "const { D, E: e, ['F']: f } = process.env",
      "const g = 'G' in process.env",
      'const h = import.meta.env.H',
      'const i = process.env?.I',
      'const j = (process.env as any).J',
      'const k = process.env!.K',
      'const l = `prefix ${process.env.L}`',
      "process.env.M ??= 'x'",
      "process.env.W = 'x'",
      'delete process.env.X',
      'process.env = {}',
      '// process.env.COMMENT',
      '/* process.env.BLOCK */',
      "const string = 'process.env.STRING'",
      'const template = `process.env.TEMPLATE`',
      'type T = typeof process.env',
      "const invalid = process.env['a-b']",
      'delete process.env',
      "const { ['env']: localEnv } = process",
    ].join('\n'));

    const result = scanAt(root);
    expect(result.keys).toEqual([
      ['A', 1], ['B', 2], ['C', 3], ['D', 4], ['E', 4], ['F', 4], ['G', 5],
      ['H', 6], ['I', 7], ['J', 8], ['K', 9], ['L', 10], ['M', 11],
    ].map(([key, line]) => ({ key, sites: [{ file: 'src/forms.ts', line: Number(line) }] })));
    expect(result.unknownReads).toEqual([]);
  });

  it('reports unknown reads with only the specified source fragments', () => {
    const root = makeRoot();
    const longName = 'identifier123456789012345678901234567890123456789012345678901234567890';
    write(root, 'src/unknown.ts', [
      'const a = process.env[name]',
      'const b = process.env[`AI_${x}`]',
      'const { ...rest } = process.env',
      'const { [k]: value } = process.env',
      'consume(process.env)',
      'const env = process.env',
      "const fallback = process.env[name] ?? 'literal-secret'",
      `const long = process.env[${longName}]`,
      'const { env } = process',
      'configService.get(variableName)',
      'configService.get()',
    ].join('\n'));
    const config: EnvConfig = { fields: {}, scan: { calls: ['configService.get'] } };
    const result = scanAt(root, config.fields, config);
    const output = formatScanReport(result, true).join('\n');

    expect(result.unknownReads).toEqual([
      { file: 'src/unknown.ts', line: 1, text: 'process.env[name]' },
      { file: 'src/unknown.ts', line: 2, text: 'process.env[`AI_${x}`]' },
      { file: 'src/unknown.ts', line: 4, text: '{ [k] } = process.env' },
      { file: 'src/unknown.ts', line: 5, text: 'process.env' },
      { file: 'src/unknown.ts', line: 7, text: 'process.env[name]' },
      {
        file: 'src/unknown.ts', line: 8,
        text: `process.env[${longName.slice(0, 60)}…]`,
      },
      { file: 'src/unknown.ts', line: 10, text: 'configService.get(variableName)' },
      { file: 'src/unknown.ts', line: 11, text: 'configService.get()' },
    ]);
    expect(output).not.toContain('literal-secret');
    expect(result).not.toHaveProperty('literal-secret');
  });

  it('matches configured calls, ignores configuration paths, and validates call names', () => {
    const root = makeRoot();
    write(root, 'src/calls.ts', [
      "this.configService.get<string>('A')",
      "configService.getOrThrow('B')",
      "this.numberEnv('C', 1)",
      "other.get('D')",
      "configService.get('database.host')",
      "configService.get('port')",
      "getConfig().get('E')",
    ].join('\n'));
    const config: EnvConfig = {
      fields: {},
      scan: { calls: ['configService.get', 'configService.getOrThrow', 'numberEnv'] },
    };
    const result = scanAt(root, config.fields, config);
    expect(result.keys).toEqual(['A', 'B', 'C'].map((key, index) => ({
      key,
      sites: [{ file: 'src/calls.ts', line: index + 1 }],
    })));
    expect(result.unknownReads).toEqual([]);

    const invalidConfig: EnvConfig = { fields: {}, scan: { calls: ['bad-name'] } };
    expect(() => scanAt(root, invalidConfig.fields, invalidConfig)).toThrow(
      'scan.calls 항목을 확인하세요: bad-name',
    );
  });

  it('expands called wrappers and reports an unused dynamic wrapper', () => {
    const root = makeRoot();
    write(root, 'src/wrappers.ts', [
      'function numberEnv(key: string) { return process.env[key] }',
      'const arrowEnv = (key: string) => process.env[key]',
      'class Loader { methodEnv(key: string) { return process.env[key] } }',
      'function unconfigured(key: string) { return process.env[key] }',
      "numberEnv('NUMBER_KEY')",
      "arrowEnv('ARROW_KEY')",
      "new Loader().methodEnv('METHOD_KEY')",
    ].join('\n'));
    const config: EnvConfig = {
      fields: {},
      scan: {},
    };
    const result = scanAt(root, config.fields, config);
    expect(result.keys.map(({ key }) => key)).toEqual(['ARROW_KEY', 'METHOD_KEY', 'NUMBER_KEY']);
    expect(result.unknownReads).toEqual([
      { file: 'src/wrappers.ts', line: 4, text: 'process.env[key]' },
    ]);
  });

  it('classifies renamed, retired, library, ignored, and undeclared keys in order', () => {
    const root = makeRoot();
    write(root, 'src/classify.ts', [
      'process.env.OLD_NAME',
      'process.env.RETIRED',
      'process.env.LIBRARY_KEY',
      'process.env.IGNORED_ARRAY',
      'process.env.IGNORED_FUNCTION',
      'process.env.DECLARED',
      'process.env.UNDECLARED',
    ].join('\n'));
    const config: EnvConfig = {
      fields: {
        LEGACY: { renamedFrom: 'OLD_NAME' },
        RETIRED_FIELD: {},
        DECLARED: {},
        UNREAD_FIRST: {},
        UNREAD_SECOND: {},
      },
      scan: { ignore: ['IGNORED_ARRAY'] },
      isRetired: (key) => key === 'OLD_NAME' || key === 'RETIRED',
      isLibraryKey: (key) => key === 'LIBRARY_KEY',
    };
    const result = scanAt(root, config.fields, config);
    expect(result.undeclaredKeys.map(({ key }) => key)).toEqual(['IGNORED_FUNCTION', 'UNDECLARED']);
    expect(result.retiredKeys.map(({ key }) => key)).toEqual(['RETIRED']);
    expect(result.unreadFields).toEqual(['LEGACY', 'RETIRED_FIELD', 'UNREAD_FIRST', 'UNREAD_SECOND']);
    expect(scanPassed(result)).toBe(false);
    expect(formatScanReport(result)).toContain('코드가 읽는 폐기 키 1개');

    const functionIgnore: EnvConfig = {
      fields: {}, scan: { ignore: (key) => key === 'IGNORED_FUNCTION' },
    };
    const ignoredResult = scanAt(root, functionIgnore.fields, functionIgnore);
    expect(ignoredResult.undeclaredKeys.map(({ key }) => key)).not.toContain('IGNORED_FUNCTION');
  });

  it('scans supported files and applies folder-only exclusions and symlink rules', () => {
    const root = makeRoot();
    const extensionFiles = [
      'src/main.ts', 'src/deep/next.tsx', 'src/a.mts', 'src/b.cts',
      'src/c.js', 'src/d.jsx', 'src/e.mjs', 'src/f.cjs',
    ];
    extensionFiles.forEach((file, index) => write(root, file, `process.env.KEY_${index}`));
    write(root, 'src/.hidden/hidden.ts', 'process.env.HIDDEN');
    write(root, 'src/node_modules/pkg/dependency.ts', 'process.env.DEPENDENCY');
    write(root, 'src/__tests__/fixture.ts', 'process.env.TESTS_DIR');
    write(root, 'src/__mocks__/fixture.ts', 'process.env.MOCKS_DIR');
    write(root, 'src/file.spec.ts', 'process.env.SPEC_FILE');
    write(root, 'src/file.e2e-test.ts', 'process.env.E2E_FILE');
    write(root, 'src/types.d.ts', 'process.env.DECLARATION');
    write(root, 'src/excluded.ts', 'process.env.EXCLUDED');
    const targetFile = path.join(root, 'src/main.ts');
    fs.symlinkSync(targetFile, path.join(root, 'src/file-link.ts'));
    fs.symlinkSync(path.join(root, 'src/deep'), path.join(root, 'src/deep-link'));
    const excludedPaths: string[] = [];
    const result = scanAt(root, {}, {
      fields: {},
      scan: { exclude: (file) => { excludedPaths.push(file); return file === 'src/excluded.ts'; } },
    });

    expect(result.fileCount).toBe(8);
    expect(result.keys.map(({ key }) => key)).toEqual(extensionFiles.map((_, index) => `KEY_${index}`));
    expect(excludedPaths).toContain('src/excluded.ts');
    expect(result.keys.map(({ key }) => key).join(' ')).not.toMatch(/HIDDEN|DEPENDENCY|TESTS_DIR|MOCKS_DIR|SPEC_FILE|E2E_FILE|DECLARATION|EXCLUDED/);

    const symlinkFile = scanAt(root, {}, { fields: {}, scan: { include: ['src/file-link.ts'] } });
    expect(symlinkFile.keys[0]).toEqual({
      key: 'KEY_0', sites: [{ file: 'src/file-link.ts', line: 1 }],
    });
    const symlinkDirectory = scanAt(root, {}, { fields: {}, scan: { include: ['src/deep-link'] } });
    expect(symlinkDirectory.keys[0]).toEqual({
      key: 'KEY_1', sites: [{ file: 'src/deep-link/next.tsx', line: 1 }],
    });
    const rootInclude = scanAt(root, {}, { fields: {}, scan: { include: ['.'] } });
    expect(rootInclude.include).toEqual(['.']);
  });

  it('handles explicit files, duplicate includes, outside paths, and scan path errors', () => {
    const root = makeRoot();
    const testFile = write(root, 'src/explicit.spec.ts', 'process.env.EXPLICIT');
    write(root, 'src/main.ts', 'process.env.MAIN');
    const explicit = scanAt(root, {}, { fields: {}, scan: { include: ['src/explicit.spec.ts'] } });
    expect(explicit.include).toEqual(['src/explicit.spec.ts']);
    expect(explicit.fileCount).toBe(1);
    expect(explicit.keys[0].key).toBe('EXPLICIT');

    const duplicate = scanAt(root, {}, { fields: {}, scan: { include: ['src/main.ts', 'src'] } });
    expect(duplicate.include).toEqual(['src/main.ts', 'src']);
    expect(duplicate.fileCount).toBe(1);
    expect(duplicate.keys.filter(({ key }) => key === 'MAIN')).toHaveLength(1);

    const outsideRoot = makeRoot();
    const outsideFile = write(outsideRoot, 'outside.ts', 'process.env.OUTSIDE');
    const outside = scanAt(root, {}, { fields: {}, scan: { include: [outsideFile] } });
    expect(outside.include).toEqual([outsideFile.split(path.sep).join('/')]);
    expect(outside.keys[0].sites[0].file).toBe(outsideFile.split(path.sep).join('/'));

    expect(() => scanAt(root, {}, { fields: {}, scan: { include: [] } })).toThrow('scan.include는 빈 목록일 수 없습니다.');
    expect(() => scanAt(root, {}, { fields: {}, scan: { include: ['missing'] } })).toThrow('코드 점검 경로가 없습니다: missing');
    expect(() => scanAt(root, {}, { fields: {}, scan: { include: ['src/explicit.txt'] } })).toThrow(
      '코드 점검 경로가 없습니다: src/explicit.txt',
    );
    write(root, 'notes.txt', 'not source');
    expect(() => scanAt(root, {}, { fields: {}, scan: { include: ['notes.txt'] } })).toThrow(
      '코드 점검 대상이 아닌 파일입니다: notes.txt',
    );
    const emptyRoot = makeRoot();
    write(emptyRoot, 'src/only.test.ts', 'process.env.SKIPPED');
    expect(() => scanAt(emptyRoot)).toThrow('코드 점검 경로에 읽을 파일이 없습니다: src');
    expect(fs.existsSync(testFile)).toBe(true);
  });

  it('formats passing reports and shortens locations after three sites', () => {
    const root = makeRoot();
    write(root, 'src/a.ts', 'process.env.SHARED');
    write(root, 'src/b.ts', 'process.env.SHARED');
    write(root, 'src/c.ts', 'process.env.SHARED');
    write(root, 'src/d.ts', 'process.env.SHARED');
    const result = scanAt(root, { SHARED: {} });
    expect(scanPassed(result)).toBe(true);
    expect(formatScanReport(result)).toEqual([
      '코드 점검 src (파일 4개)',
      '선언 누락 없음 (코드가 읽는 키 1개)',
    ]);
    expect(formatScanReport({ ...result, undeclaredKeys: result.keys }, true)).toContain(
      '  SHARED — src/a.ts:1, src/b.ts:1, src/c.ts:1 외 1곳',
    );
  });

  it('keeps check and guide results unchanged by scan configuration', () => {
    const root = makeRoot();
    write(root, 'src/main.ts', 'process.env.KNOWN');
    const fields: EnvConfig['fields'] = { KNOWN: { default: 'value' } };
    const plain = createEnvTool({ fields });
    const configured = createEnvTool({ fields, scan: { include: ['src'], calls: ['numberEnv'] } });
    expect(configured.check({ rootDir: root })).toEqual(plain.check({ rootDir: root }));
    expect(configured.guide()).toEqual(plain.guide());
  });

  it('propagates reassigned environment bindings through chains, cycles, patterns, and exports', () => {
    const root = makeRoot();
    for (let depth = 1; depth <= 12; depth++) {
      const lines = ['let v0: any = {};', 'v0 = process.env;'];
      for (let index = 1; index < depth; index++) {
        lines.push(`let v${index}: any = {};`, `v${index} = v${index - 1};`);
      }
      lines.push(`export function read${depth}() { return v${depth - 1}.HOP_KEY_${depth}; }`);
      write(root, `src/hops-${depth}.ts`, lines.join('\n'));
    }
    write(root, 'src/reassign-a-lib.ts', 'export let cfg: any = {};\ncfg = process.env;\n');
    write(root, 'src/reassign-a.ts', "import { cfg } from './reassign-a-lib';\nexport const readA = () => cfg.XRE_A;\n");
    write(root, 'src/reassign-b-lib.ts', 'export let cfg: any = {};\ncfg = { env: process.env };\n');
    write(root, 'src/reassign-b.ts', "import { cfg } from './reassign-b-lib';\nexport const readB = () => cfg.env.XRE_B;\n");
    write(root, 'src/reassign-c.ts', [
      'let a: any = {};', 'let b: any = {};', 'a = b;', 'b = a;', 'a = process.env;',
      'export const readC = () => b.XRE_C;',
    ].join('\n'));
    write(root, 'src/reassign-d.ts', [
      'let { env }: any = { env: {} };', 'env = process.env;',
      'let { inner }: any = { inner: process.env };',
      'export const readD = () => env.XRE_D1 + inner.XRE_D2;',
    ].join('\n'));

    const result = scanAt(root);
    const keys = new Set(result.keys.map(({ key }) => key));
    for (let depth = 1; depth <= 12; depth++) expect(keys).toContain(`HOP_KEY_${depth}`);
    for (const key of ['XRE_A', 'XRE_B', 'XRE_C', 'XRE_D1', 'XRE_D2']) expect(keys).toContain(key);
    expect([...keys].sort()).toEqual([
      ...Array.from({ length: 12 }, (_, index) => `HOP_KEY_${index + 1}`),
      'XRE_A', 'XRE_B', 'XRE_C', 'XRE_D1', 'XRE_D2',
    ].sort());
  });

  it('reports environment values assigned into untracked bindings and properties', () => {
    const root = makeRoot();
    const lines = [
      'let logicalOr: any;',
      'logicalOr ||= process.env;',
      'let logicalAnd: any;',
      'logicalAnd &&= process.env;',
      'let logicalNullish: any;',
      'logicalNullish ??= process.env;',
      'let arrayTarget: any;',
      '[arrayTarget] = [process.env];',
      'let objectTarget: any;',
      '({ objectTarget } = { objectTarget: process.env });',
      'let renamedTarget: any;',
      '({ source: renamedTarget } = { source: process.env });',
      'let nestedTarget: any;',
      '({ outer: { inner: nestedTarget } } = { outer: { inner: process.env } });',
      'let defaultTarget: any;',
      '({ defaultTarget = process.env } = {});',
      'let nestedDefaultTarget: any;',
      '({ outer: { inner: nestedDefaultTarget = { env: process.env } } } = {});',
      'let objectRestTarget: any;',
      '({ ...objectRestTarget } = { env: process.env });',
      'let arrayRestTarget: any;',
      '([...arrayRestTarget] = [process.env]);',
      'let directRestTarget: any;',
      '({ ...directRestTarget } = process.env);',
      'const o: any = {};',
      'o.e = process.env;',
      'o.a.b = process.env;',
      "const propertyName = 'e';",
      'o[propertyName] = process.env;',
      'let unknownPropertyName: string;',
      'o[unknownPropertyName] = process.env;',
      'const a: any[] = [];',
      'a[0] = process.env;',
      'class OutsideAssignments {',
      '  method() { this.e = process.env; }',
      '  arrow = () => { this.e = process.env; };',
      '}',
      'class StaticAssignments {}',
      'StaticAssignments.e = process.env;',
      'const instance: any = {};',
      'instance.e = process.env;',
      'function assignProperty(p: any) { p.e = process.env; }',
      'class PrototypeAssignments {}',
      'PrototypeAssignments.prototype.e = process.env;',
      'Object.assign(o, { e: process.env });',
      'function assignInto(p: any) { Object.assign(p, { e: process.env }); }',
    ];
    write(root, 'src/assignments.ts', lines.join('\n'));

    const result = scanAt(root);
    const expectedAssignments = [
      'o[unknownPropertyName] = process.env;',
      '  method() { this.e = process.env; }',
      '  arrow = () => { this.e = process.env; };',
      'function assignProperty(p: any) { p.e = process.env; }',
      'PrototypeAssignments.prototype.e = process.env;',
      'function assignInto(p: any) { Object.assign(p, { e: process.env }); }',
    ];
    const expectedLines = expectedAssignments.map((assignment) => lines.indexOf(assignment) + 1).sort((a, b) => a - b);
    expect(result.unknownReads.map((item) => item.line).sort((a, b) => a - b)).toEqual(expectedLines);
    expect(result.unknownReads.every((item) => item.text.length > 0)).toBe(true);
    const objectAssignLine = lines.indexOf('function assignInto(p: any) { Object.assign(p, { e: process.env }); }') + 1;
    expect(result.unknownReads.find((item) => item.line === objectAssignLine)?.text).toContain('process.env');
  });

  it('keeps assignment expression values, pattern keys, and supported transfers', () => {
    const root = makeRoot();
    write(root, 'src/assigned-keys.ts', [
      'let chainA: any = {};',
      'let chainB: any = {};',
      'chainA = chainB = process.env;',
      'chainA.CHAIN_A;',
      'let assigned: any;',
      '(assigned = process.env).ASSIGN_EXPR;',
      "let name = 'KEY_A';",
      "[name] = ['KEY_B'];",
      'process.env[name];',
    ].join('\n'));
    write(root, 'src/supported-assignments.ts', [
      'let A: any;',
      'let B: any;',
      '({ A, B } = process.env);',
      'class ConstructorTransfer {',
      '  constructor() { this.e = process.env; }',
      '  read() { return this.e.CONSTRUCTOR_KEY; }',
      '}',
      'const o: any = { e: process.env };',
      'o.e.OBJECT_KEY;',
      'const portConfig: any = {};',
      'portConfig.port = process.env.PORT;',
      "process.env.X = 'v';",
      "Object.assign(process.env, { X: '1' });",
      'const copy: any = Object.assign({}, process.env);',
      'copy.COPY_KEY;',
    ].join('\n'));

    const result = scanAt(root);
    const keys = new Set(result.keys.map(({ key }) => key));
    for (const key of ['CHAIN_A', 'ASSIGN_EXPR', 'A', 'B', 'CONSTRUCTOR_KEY', 'OBJECT_KEY', 'PORT', 'COPY_KEY']) {
      expect(keys).toContain(key);
    }
    expect(result.unknownReads).toEqual([
      expect.objectContaining({ file: 'src/assigned-keys.ts', line: 9, text: 'process.env[name]' }),
    ]);
    expect(result.unknownReads.some((item) => item.file === 'src/supported-assignments.ts')).toBe(false);
  });

  it('runs scan CLI output, warning mode, verbose mode, and error status', async () => {
    const root = makeRoot();
    write(root, 'src/main.ts', 'process.env.UNKNOWN');
    const tool = createEnvTool({ fields: { UNREAD: {} } });
    const oldExitCode = process.exitCode;
    const cwd = jest.spyOn(process, 'cwd').mockReturnValue(root);
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      process.exitCode = undefined;
      await tool.cli('scan', []);
      expect(process.exitCode).toBe(1);
      expect(log.mock.calls.map(([line]) => line)).toEqual([
        '코드 점검 src (파일 1개)',
        '선언에 없는 키 1개',
        '  UNKNOWN — src/main.ts:1',
      ]);

      log.mockClear();
      process.exitCode = undefined;
      await tool.cli('scan', ['--warn', '--verbose']);
      expect(process.exitCode).toBe(0);
      expect(warn.mock.calls.map(([line]) => line)).toEqual([
        '코드 점검 src (파일 1개)',
        '선언에 없는 키 1개',
        '  UNKNOWN — src/main.ts:1',
        '코드에서 찾지 못한 선언 1개 — UNREAD',
      ]);

      warn.mockClear();
      process.exitCode = undefined;
      await tool.cli('scan', ['--file']);
      expect(process.exitCode).toBe(1);
      expect(error).toHaveBeenLastCalledWith('환경 변수 코드 점검 실패: 알 수 없는 옵션입니다: --file');

      error.mockClear();
      process.exitCode = undefined;
      await tool.cli('scan', ['missing']);
      expect(process.exitCode).toBe(1);
      expect(error).toHaveBeenLastCalledWith('환경 변수 코드 점검 실패: 알 수 없는 옵션입니다: missing');

      warn.mockClear();
      error.mockClear();
      process.exitCode = undefined;
      await tool.cli('scan', ['--warn', '--file']);
      expect(process.exitCode).toBe(1);
      expect(error).toHaveBeenLastCalledWith('환경 변수 코드 점검 실패: 알 수 없는 옵션입니다: --file');
      expect(warn).not.toHaveBeenCalled();

      write(root, 'src/main.ts', 'process.env.KNOWN');
      const passing = createEnvTool({ fields: { KNOWN: {} } });
      process.exitCode = undefined;
      await passing.cli('scan', []);
      expect(process.exitCode).toBe(0);
      expect(log).toHaveBeenLastCalledWith('선언 누락 없음 (코드가 읽는 키 1개)');
    } finally {
      process.exitCode = oldExitCode;
      cwd.mockRestore();
      log.mockRestore();
      warn.mockRestore();
      error.mockRestore();
    }
  });

  it('uses the scan-specific CLI error for missing paths', async () => {
    const root = makeRoot();
    const tool = createEnvTool({ fields: {}, scan: { include: ['missing'] } });
    const oldExitCode = process.exitCode;
    const cwd = jest.spyOn(process, 'cwd').mockReturnValue(root);
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      process.exitCode = undefined;
      await tool.cli('scan', []);
      expect(process.exitCode).toBe(1);
      expect(error).toHaveBeenCalledWith('환경 변수 코드 점검 실패: 코드 점검 경로가 없습니다: missing');

      process.exitCode = undefined;
      await tool.cli('scan', ['--warn']);
      expect(process.exitCode).toBe(0);
      expect(warn).toHaveBeenCalledWith('환경 변수 코드 점검 경고: 코드 점검 경로가 없습니다: missing');
    } finally {
      process.exitCode = oldExitCode;
      cwd.mockRestore();
      error.mockRestore();
      warn.mockRestore();
    }
  });

  it('propagates function values through callback chains up to six calls', () => {
    const root = makeRoot();
    const source: string[] = [];
    for (let depth = 1; depth <= 6; depth++) {
      source.push(`function use${depth}(env) { return env.CB_KEY_${depth}; }`);
      for (let index = depth; index >= 1; index--) {
        const next = index === depth ? `f(process.env)` : `w${depth}_${index + 1}(f)`;
        source.push(`function w${depth}_${index}(f) { return ${next}; }`);
      }
      source.push(`w${depth}_1(use${depth});`);
    }
    write(root, 'src/chains.ts', source.join('\n'));

    const result = scanAt(root);
    expect(result.keys.map(({ key }) => key)).toEqual(
      Array.from({ length: 6 }, (_, index) => `CB_KEY_${index + 1}`),
    );
  });

  it('collects both functions passed to one callback parameter and resolves cycles', () => {
    const root = makeRoot();
    write(root, 'src/callbacks.ts', [
      'function run(f) { f(process.env); }',
      'function useA(env) { return env.CB_KEY_A; }',
      'function useB(env) { return env.CB_KEY_B; }',
      'run(useA);',
      'run(useB);',
      'function left(f) { right(f); }',
      'function right(f) { left(f); f(process.env); }',
      'function useCycle(env) { return env.CB_KEY_CYCLE; }',
      'left(useCycle);',
    ].join('\n'));

    const result = scanAt(root);
    expect(result.keys.map(({ key }) => key)).toEqual(['CB_KEY_A', 'CB_KEY_B', 'CB_KEY_CYCLE']);
  });

  it('propagates callbacks through imports, call, and bound functions', () => {
    const root = makeRoot();
    write(root, 'src/run.ts', 'export function run(f) { f(process.env); }');
    write(root, 'src/main.ts', [
      "import { run } from './run';",
      'function use(env) { return env.CB_IMPORTED; }',
      'run(use);',
      'run.call(null, use);',
      'run.apply(null, [use]);',
      'const bound = run.bind(null);',
      'bound(use);',
      'const boundWithCallback = run.bind(null, use);',
      'boundWithCallback();',
    ].join('\n'));

    const result = scanAt(root);
    expect(result.keys.map(({ key }) => key)).toEqual(['CB_IMPORTED']);
  });

  it('propagates function values into array callbacks', () => {
    const root = makeRoot();
    write(root, 'src/array-callback.ts', [
      'function use(env) { return env.CB_ARRAY; }',
      'function run(f) { return f(process.env); }',
      '[use].forEach(run);',
    ].join('\n'));

    const result = scanAt(root);
    expect(result.keys.map(({ key }) => key)).toEqual(['CB_ARRAY']);
  });

  it('finds function values across a 30-step branching callback ladder', () => {
    const root = makeRoot();
    const source = ['function use(env) { return env.CB_KEY_LADDER; }'];
    const depth = 30;
    for (let index = 0; index < depth; index++) {
      for (const branch of ['a', 'b']) {
        const name = `w${index}${branch}`;
        const body = index === depth - 1
          ? 'f(process.env);'
          : `w${index + 1}a(f); w${index + 1}b(f);`;
        source.push(`function ${name}(f) { ${body} }`);
      }
    }
    source.push('w0a(use);');
    write(root, 'src/ladder.ts', source.join('\n'));

    const result = scanAt(root);
    expect(result.keys.map(({ key }) => key)).toEqual(['CB_KEY_LADDER']);
  });
});
