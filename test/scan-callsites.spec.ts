import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { scanAt } from './scan-helpers';

const roots: string[] = [];

function makeRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-call-sites-'));
  roots.push(root);
  return root;
}

function write(root: string, relative: string, content: string): void {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  jest.restoreAllMocks();
});

describe('function call-site completeness', () => {
  it('keeps direct keys and reports reads with unprocessed function references', () => {
    const root = makeRoot();
    write(root, 'src/arrayidx.ts', [
      'function read(k: string) { return process.env[k]; }',
      "export const a = read('MIX_ARR_A');",
      'const aFns = [read];',
      "export const b = aFns[0]('MIX_ARR_B');",
    ].join('\n'));
    write(root, 'src/bindcall.ts', [
      'function read(k: string) { return process.env[k]; }',
      "export const a = read('MIX_BIND_A');",
      "export const b = read.bind(null)('MIX_BIND_B');",
    ].join('\n'));
    write(root, 'src/bindpartial.ts', [
      'function read(k: string) { return process.env[k]; }',
      "export const a = read('MIX_PART_A');",
      "const p = read.bind(null, 'MIX_PART_B');",
      'export const b = p();',
    ].join('\n'));
    write(root, 'src/constalias.ts', [
      'function read(k: string) { return process.env[k]; }',
      "export const a = read('MIX_CONST_A');",
      'const g = read;',
      "export const b = g('MIX_CONST_B');",
    ].join('\n'));
    write(root, 'src/external.ts', [
      'declare const lib: any;',
      'function read(k: string) { return process.env[k]; }',
      "export const a = read('MIX_EXT_A');",
      'lib.register(read);',
    ].join('\n'));
    write(root, 'src/importalias.ts', [
      "import { read } from './lib';",
      "export const a = read('MIX_IMP_A');",
      'const g = read;',
      "export const b = g('MIX_IMP_B');",
    ].join('\n'));
    write(root, 'src/lib.ts', 'export function read(k: string) { return process.env[k]; }');
    write(root, 'src/objrename.ts', [
      'function read(k: string) { return process.env[k]; }',
      "export const a = read('MIX_OBJ_A');",
      'const o = { g: read };',
      "export const b = o.g('MIX_OBJ_B');",
    ].join('\n'));
    write(root, 'src/returnfn.ts', [
      'function read(k: string) { return process.env[k]; }',
      "export const a = read('MIX_RET_A');",
      'function get() { return read; }',
      "export const b = get()('MIX_RET_B');",
    ].join('\n'));

    const result = scanAt(root);
    const keys = new Set(result.keys.map((item) => item.key));
    for (const key of [
      'MIX_ARR_A', 'MIX_BIND_A', 'MIX_PART_A', 'MIX_CONST_A',
      'MIX_ARR_B', 'MIX_BIND_B', 'MIX_PART_B', 'MIX_CONST_B', 'MIX_EXT_A', 'MIX_IMP_A', 'MIX_IMP_B',
      'MIX_OBJ_A', 'MIX_OBJ_B', 'MIX_RET_A', 'MIX_RET_B',
    ]) expect(keys.has(key)).toBe(true);

    const expectedUnknowns = [
      ['src/external.ts', 2],
    ];
    for (const [file, line] of expectedUnknowns) {
      expect(result.unknownReads).toEqual(expect.arrayContaining([
        expect.objectContaining({ file, line }),
      ]));
    }
    for (const file of ['src/arrayidx.ts', 'src/bindcall.ts', 'src/bindpartial.ts', 'src/objrename.ts', 'src/returnfn.ts']) {
      expect(result.unknownReads).not.toEqual(expect.arrayContaining([expect.objectContaining({ file })]));
    }
    for (const file of ['src/constalias.ts', 'src/lib.ts']) {
      expect(result.unknownReads).not.toEqual(expect.arrayContaining([expect.objectContaining({ file })]));
    }
  });

  it('resolves bound, const container and returned function calls without hiding escaping containers', () => {
    const root = makeRoot();
    write(root, 'src/bind-direct.ts', [
      'function read(k: string) { return process.env[k]; }',
      "export const value = read.bind(null)('BIND_DIRECT_B');",
    ].join('\n'));
    write(root, 'src/bind-inline-partial.ts', [
      'function read(k: string) { return process.env[k]; }',
      "export const value = read.bind(null, 'BIND_INLINE_PARTIAL_B')();",
    ].join('\n'));
    write(root, 'src/bind-named-partial.ts', [
      'function read(k: string) { return process.env[k]; }',
      "const p = read.bind(null, 'BIND_NAMED_PARTIAL_B');",
      'export const value = p();',
    ].join('\n'));
    write(root, 'src/object-dot.ts', [
      'function read(k: string) { return process.env[k]; }',
      'const o = { g: read };',
      "export const value = o.g('OBJECT_DOT_B');",
    ].join('\n'));
    write(root, 'src/object-computed.ts', [
      'function read(k: string) { return process.env[k]; }',
      'const o = { g: read };',
      "export const value = o['g']('OBJECT_COMPUTED_B');",
    ].join('\n'));
    write(root, 'src/array-index.ts', [
      'function read(k: string) { return process.env[k]; }',
      'const a = [read];',
      "export const value = a[0]('ARRAY_INDEX_B');",
    ].join('\n'));
    write(root, 'src/return-declaration.ts', [
      'function read(k: string) { return process.env[k]; }',
      'function get() { return read; }',
      "export const value = get()('RETURN_DECLARATION_B');",
    ].join('\n'));
    write(root, 'src/return-arrow.ts', [
      'function read(k: string) { return process.env[k]; }',
      'const get = () => read;',
      "export const value = get()('RETURN_ARROW_B');",
    ].join('\n'));
    write(root, 'src/container-leak.ts', [
      'declare function use(value: unknown): void;',
      'function read(k: string) { return process.env[k]; }',
      'const o = { g: read };',
      "o.g('CONTAINER_LEAK_A');",
      'use(o);',
    ].join('\n'));

    const result = scanAt(root);
    const keys = new Set(result.keys.map((item) => item.key));
    for (const key of [
      'BIND_DIRECT_B', 'BIND_INLINE_PARTIAL_B', 'BIND_NAMED_PARTIAL_B', 'OBJECT_DOT_B', 'OBJECT_COMPUTED_B',
      'ARRAY_INDEX_B', 'RETURN_DECLARATION_B', 'RETURN_ARROW_B',
    ]) expect(keys.has(key)).toBe(true);
    for (const file of [
      'src/bind-direct.ts', 'src/bind-inline-partial.ts', 'src/bind-named-partial.ts', 'src/object-dot.ts',
      'src/object-computed.ts', 'src/array-index.ts', 'src/return-declaration.ts', 'src/return-arrow.ts',
    ]) expect(result.unknownReads).not.toEqual(expect.arrayContaining([expect.objectContaining({ file })]));
    expect(result.unknownReads).toEqual(expect.arrayContaining([
      expect.objectContaining({ file: 'src/container-leak.ts', line: 2 }),
    ]));
  });

  it('finds const aliases, local export aliases and immediate function calls', () => {
    const root = makeRoot();
    write(root, 'src/chain.ts', [
      'function read(k: string) { return process.env[k]; }',
      'const g = read;',
      'const h = g;',
      "export const value = h('CHAIN_B');",
    ].join('\n'));
    write(root, 'src/ns-lib.ts', 'export function read(k: string) { return process.env[k]; }');
    write(root, 'src/nsalias.ts', [
      "import * as ns from './ns-lib';",
      'const g = ns.read;',
      "export const value = g('NSALIAS_B');",
    ].join('\n'));
    write(root, 'src/expalias-lib.ts', 'export function read(k: string) { return process.env[k]; }');
    write(root, 'src/expalias.ts', [
      "import { read } from './expalias-lib';",
      'export const g = read;',
    ].join('\n'));
    write(root, 'src/expalias-main.ts', [
      "import { g } from './expalias';",
      "export const value = g('EXPALIAS_B');",
    ].join('\n'));
    write(root, 'src/default-lib.ts', 'export default function read(k: string) { return process.env[k]; }');
    write(root, 'src/defalias.ts', [
      "import read from './default-lib';",
      'const g = read;',
      "export const value = g('DEFALIAS_B');",
    ].join('\n'));
    write(root, 'src/callalias.ts', [
      'function read(k: string) { return process.env[k]; }',
      'const g = read;',
      "export const value = g.call(null, 'CALLALIAS_B');",
    ].join('\n'));
    write(root, 'src/applyalias.ts', [
      'function read(k: string) { return process.env[k]; }',
      'const g = read;',
      "export const value = g.apply(null, ['APPLYALIAS_B']);",
    ].join('\n'));
    write(root, 'src/iife.ts', "export const value = ((k: string) => process.env[k])('IIFE_B');");
    write(root, 'src/iifets.ts', "export const value = (((k: string) => process.env[k]) as (k: string) => string | undefined)('IIFE_TS_B');");
    write(root, 'src/iifefn.ts', [
      'export const value = (function (k: string) { return process.env[k]; })(',
      "  'IIFEFN_B',",
      ');',
    ].join('\n'));
    write(root, 'src/letalias.ts', [
      'function read(k: string) { return process.env[k]; }',
      'let g = read;',
      "export const value = g('LETALIAS_B');",
    ].join('\n'));
    write(root, 'src/ternary.ts', [
      'function read(k: string) { return process.env[k]; }',
      "export const value = (flag ? read : read)('TERNARY_B');",
    ].join('\n'));
    write(root, 'src/p11-spec-lib.ts', [
      'function read(k: string) { return process.env[k]; }',
      'export { read as g };',
    ].join('\n'));
    write(root, 'src/p11-spec-main.ts', [
      "import { g } from './p11-spec-lib';",
      "export const value = g('P11_SPEC_B');",
    ].join('\n'));
    write(root, 'src/p11-defname-lib.ts', [
      'function read(k: string) { return process.env[k]; }',
      'export default read;',
    ].join('\n'));
    write(root, 'src/p11-defname-main.ts', [
      "import read from './p11-defname-lib';",
      "export const value = read('P11_DEFNAME_B');",
    ].join('\n'));
    write(root, 'src/p11-expconst-lib.ts', [
      'function read(k: string) { return process.env[k]; }',
      'export const g = read;',
    ].join('\n'));
    write(root, 'src/p11-expconst-main.ts', [
      "import { g } from './p11-expconst-lib';",
      "export const value = g('P11_EXPCONST_B');",
    ].join('\n'));

    const result = scanAt(root);
    const keys = new Set(result.keys.map((item) => item.key));
    for (const key of [
      'CHAIN_B', 'NSALIAS_B', 'EXPALIAS_B', 'DEFALIAS_B', 'CALLALIAS_B', 'APPLYALIAS_B', 'IIFE_B', 'IIFE_TS_B', 'IIFEFN_B',
      'P11_SPEC_B', 'P11_DEFNAME_B', 'P11_EXPCONST_B',
    ]) {
      if (!keys.has(key)) throw new Error(`Missing key: ${key}`);
      expect(keys.has(key)).toBe(true);
    }
    for (const file of [
      'src/chain.ts', 'src/ns-lib.ts', 'src/expalias-lib.ts', 'src/expalias.ts', 'src/default-lib.ts',
      'src/defalias.ts', 'src/callalias.ts', 'src/applyalias.ts', 'src/iife.ts', 'src/iifets.ts', 'src/iifefn.ts', 'src/p11-spec-lib.ts',
      'src/p11-defname-lib.ts', 'src/p11-expconst-lib.ts',
    ]) {
      expect(result.unknownReads).not.toEqual(expect.arrayContaining([expect.objectContaining({ file })]));
    }
    for (const file of ['src/letalias.ts', 'src/ternary.ts']) {
      expect(result.unknownReads).toEqual(expect.arrayContaining([expect.objectContaining({ file, line: 1 })]));
    }
  });

  it('accepts direct calls, exports, namespace and re-export calls, and harmless references', () => {
    const root = makeRoot();
    write(root, 'src/lib.ts', [
      'export function read(k: string) { return process.env[k]; }',
    ].join('\n'));
    write(root, 'src/reexport.ts', [
      "export { read as fetchEnv } from './lib';",
    ].join('\n'));
    write(root, 'src/main.ts', [
      "import * as ns from './lib';",
      "import { fetchEnv } from './reexport';",
      "import { read } from './lib';",
      "export const a = read('A');",
      "export const b = read('B');",
      "export const c = ns.read('D');",
      "export const d = fetchEnv('C');",
      "if (typeof read === 'function') read('T');",
      'class Reader { read(k: string) { return process.env[k]; } run() { return this.read(\'E\'); } }',
      'new Reader().run();',
      "function runIt(f: (key: string) => string | undefined) { return f('F'); }",
      'runIt(read);',
      'function outer(k: string) { return read(k); }',
      "outer('G');",
    ].join('\n'));

    const result = scanAt(root);
    expect(new Set(result.keys.map((item) => item.key))).toEqual(new Set(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'T']));
    expect(result.unknownReads).toEqual([]);
  });

  it('keeps namespace callback environment flow independent of file parse order', () => {
    for (const extraRead of ['', "export const other = process.env.K_NAMESPACE_OTHER;"]) {
      const root = makeRoot();
      write(root, 'src/lib.ts', [
        'export function runIt(f: (e: any) => unknown) { return f(process.env); }',
      ].join('\n'));
      write(root, 'src/call.ts', [
        "import * as m from './lib';",
        'function use(e: any) { return e.K_NAMESPACE_CALLBACK; }',
        "export const callbackValue = m.runIt(use);",
        extraRead,
      ].filter(Boolean).join('\n'));

      const result = scanAt(root);
      const keys = new Set(result.keys.map((item) => item.key));
      expect(keys.has('K_NAMESPACE_CALLBACK')).toBe(true);
      if (extraRead) expect(keys.has('K_NAMESPACE_OTHER')).toBe(true);
      expect(result.unknownReads).toEqual([]);
    }
  });

  it('reports an environment return when one of its call sites is unprocessed', () => {
    const root = makeRoot();
    write(root, 'src/main.ts', [
      'declare const lib: any;',
      'function getEnv() { return process.env; }',
      'export const a = getEnv().A;',
      'lib.register(getEnv);',
    ].join('\n'));

    const result = scanAt(root);
    expect(result.keys.map((item) => item.key)).toContain('A');
    expect(result.unknownReads).toEqual(expect.arrayContaining([
      expect.objectContaining({ file: 'src/main.ts', line: 2 }),
    ]));
  });

  it('reports a read when an outer wrapper has an unprocessed alias call', () => {
    const root = makeRoot();
    write(root, 'src/main.ts', [
      'function read(k: string) { return process.env[k]; }',
      'function outer(k: string) { return read(k); }',
      "outer('H');",
      'const o2 = outer;',
      "o2('I');",
    ].join('\n'));

    const result = scanAt(root);
    expect(new Set(result.keys.map((item) => item.key))).toEqual(new Set(['H']));
    expect(result.unknownReads).toEqual(expect.arrayContaining([
      expect.objectContaining({ file: 'src/main.ts', line: 1 }),
    ]));
  });

  it('finds calls through star and namespace re-exports at each hop', () => {
    const root = makeRoot();
    write(root, 'src/config/env.ts', 'export function numberEnv(k: string) { return process.env[k]; }');
    write(root, 'src/config/index.ts', "export * from './env';");
    write(root, 'src/config/barrel.ts', "export * from './index';");
    write(root, 'src/ns/lib.ts', 'export function readNs(k: string) { return process.env[k]; }');
    write(root, 'src/ns/index.ts', [
      "import * as lib from './lib';",
      'export { lib, lib as other };',
    ].join('\n'));
    write(root, 'src/star-ns.ts', "export * as helpers from './config/env';");
    write(root, 'src/main.ts', [
      "import { numberEnv } from './config/barrel';",
      "import { lib, other } from './ns';",
      "import { helpers } from './star-ns';",
      "numberEnv('V21D_BARREL');",
      "lib.readNs('V21D_NS_REEXPORT');",
      "other.readNs('V21D_NS_ALIAS');",
      "helpers.numberEnv('V21D_STAR_NAMESPACE');",
    ].join('\n'));

    const result = scanAt(root);
    const keys = new Set(result.keys.map((item) => item.key));
    for (const key of ['V21D_BARREL', 'V21D_NS_REEXPORT', 'V21D_NS_ALIAS', 'V21D_STAR_NAMESPACE']) {
      expect(keys.has(key)).toBe(true);
    }
    for (const file of ['src/config/env.ts', 'src/ns/lib.ts']) {
      expect(result.unknownReads).not.toEqual(expect.arrayContaining([expect.objectContaining({ file })]));
    }
  });

  it('finds CommonJS calls and reports namespace values that escape', () => {
    const root = makeRoot();
    write(root, 'src/cjs-default-function.js', 'module.exports = function read(k) { return process.env[k]; };');
    write(root, 'src/cjs-default-local.js', [
      'function read(k) { return process.env[k]; }',
      'module.exports = read;',
    ].join('\n'));
    write(root, 'src/cjs-object.js', [
      'function read(k) { return process.env[k]; }',
      'module.exports = { read };',
    ].join('\n'));
    write(root, 'src/cjs-exports.js', [
      'function read2(k) { return process.env[k]; }',
      'exports.read2 = read2;',
    ].join('\n'));
    write(root, 'src/cjs-module-member.js', [
      'function read(k) { return process.env[k]; }',
      'module.exports.read = read;',
    ].join('\n'));
    write(root, 'src/cjs-main.js', [
      "const directDefault = require('./cjs-default-function');",
      "const namedDefault = require('./cjs-default-local');",
      "const { read: destructured } = require('./cjs-object');",
      "const object = require('./cjs-object');",
      "const { read2 } = require('./cjs-exports');",
      "const memberObject = require('./cjs-module-member');",
      "directDefault('V21D_CJS_DEFAULT_FUNCTION');",
      "namedDefault('V21D_CJS_DEFAULT_LOCAL');",
      "destructured('V21D_CJS_DESTRUCTURED');",
      "object.read('V21D_CJS_OBJECT');",
      "require('./cjs-object').read('V21D_CJS_INLINE_MEMBER');",
      "read2('V21D_CJS_EXPORTS');",
      "memberObject.read('V21D_CJS_MODULE_MEMBER');",
    ].join('\n'));
    write(root, 'src/esm-leak-lib.ts', 'export function read(k: string) { return process.env[k]; }');
    write(root, 'src/esm-leak.ts', [
      "import * as lib from './esm-leak-lib';",
      'declare function use(value: unknown): void;',
      'use(lib);',
    ].join('\n'));
    write(root, 'src/cjs-leak-lib.js', [
      'function read(k) { return process.env[k]; }',
      'module.exports = { read };',
    ].join('\n'));
    write(root, 'src/cjs-leak.js', [
      "const lib = require('./cjs-leak-lib');",
      'function use(value) { return value; }',
      'use(lib);',
    ].join('\n'));

    const result = scanAt(root);
    const keys = new Set(result.keys.map((item) => item.key));
    for (const key of [
      'V21D_CJS_DEFAULT_FUNCTION', 'V21D_CJS_DEFAULT_LOCAL', 'V21D_CJS_DESTRUCTURED', 'V21D_CJS_OBJECT',
      'V21D_CJS_INLINE_MEMBER', 'V21D_CJS_EXPORTS', 'V21D_CJS_MODULE_MEMBER',
    ]) expect(keys.has(key)).toBe(true);
    for (const file of [
      'src/cjs-default-function.js', 'src/cjs-default-local.js', 'src/cjs-object.js',
      'src/cjs-exports.js', 'src/cjs-module-member.js',
    ]) expect(result.unknownReads).not.toEqual(expect.arrayContaining([expect.objectContaining({ file })]));
    expect(result.unknownReads).toEqual(expect.arrayContaining([
      expect.objectContaining({ file: 'src/esm-leak-lib.ts', line: 1 }),
      expect.objectContaining({ file: 'src/cjs-leak-lib.js', line: 1 }),
    ]));
  });

  it('ignores a same-named local parameter while checking a direct environment read', () => {
    const root = makeRoot();
    write(root, 'src/configuration.ts', [
      'function required(key: string) {',
      '  const value = process.env[key];',
      '  if (value === undefined) throw new Error(key);',
      '  return value;',
      '}',
      'function runWith<T>(callback: (key: string) => T, key: string): T {',
      '  return callback(key);',
      '}',
      'export default function buildConfig() {',
      '  return {',
      "    dashboardUrl: required('CALLSITE_NAME_COLLISION'),",
      "    callbackUrl: runWith(required, 'CALLSITE_CALLBACK_KEY'),",
      '  };',
      '}',
    ].join('\n'));
    write(root, 'src/device/device-caps.ts', [
      "const DEVICE_CAPS = ['read', 'write'] as const;",
      'type DeviceCap = (typeof DEVICE_CAPS)[number];',
      'const implications: Readonly<Partial<Record<DeviceCap, readonly DeviceCap[]>>> = { read: [\'write\'] };',
      'function isDeviceCap(value: unknown): value is DeviceCap {',
      '  return typeof value === \'string\' && DEVICE_CAPS.includes(value as DeviceCap);',
      '}',
      'export function parseDevicePermissions(raw: unknown[]): DeviceCap[] {',
      '  return raw.filter(isDeviceCap);',
      '}',
      'export function capImplies(granted: DeviceCap, required: DeviceCap): boolean {',
      '  const implied = implications[granted];',
      '  if (granted === required) return true;',
      '  return implied !== undefined && implied.includes(required);',
      '}',
      'export function hasDeviceCap(caps: DeviceCap[], required: DeviceCap): boolean {',
      '  if (caps.some((cap) => capImplies(cap, required))) return true;',
      '  return caps.some((cap) => capImplies(cap, required));',
      '}',
    ].join('\n'));
    write(root, 'src/device/entities/device.entity.ts', [
      "import { parseDevicePermissions } from '../device-caps';",
      'export const initialPermissions = parseDevicePermissions([]);',
      'process.env.CALLSITE_DEVICE_KEY;',
    ].join('\n'));

    const result = scanAt(root);
    expect(new Set(result.keys.map(({ key }) => key))).toEqual(new Set([
      'CALLSITE_NAME_COLLISION', 'CALLSITE_CALLBACK_KEY', 'CALLSITE_DEVICE_KEY',
    ]));
    expect(result.unknownReads).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ file: 'src/configuration.ts', line: 2 }),
    ]));
  });
});
