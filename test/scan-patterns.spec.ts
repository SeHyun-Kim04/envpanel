import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { scanAt } from './scan-helpers';

const roots: string[] = [];

function makeRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-patterns-'));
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

describe('destructuring patterns', () => {
  it('unwraps reassignment leaves and preserves rest array sources', () => {
    const root = makeRoot();
    write(root, 'src/main.ts', [
      'let tsas: any;',
      '[(tsas as any)] = [process.env];',
      'tsas.WRAP_TSAS;',
      'let nonnull: any;',
      '({ a: nonnull! } = { a: process.env });',
      'nonnull.WRAP_NONNULL;',
      'let satisfiesLeaf: any;',
      '[satisfiesLeaf satisfies any] = [process.env];',
      'satisfiesLeaf.WRAP_SATISFIES;',
      'let restEnv: any[];',
      '[...restEnv] = process.env as any;',
      'restEnv[0].REST_ENV_KEY;',
    ].join('\n'));

    const result = scanAt(root);
    const keys = new Set(result.keys.map((item) => item.key));
    for (const key of ['WRAP_TSAS', 'WRAP_NONNULL', 'WRAP_SATISFIES']) expect(keys.has(key)).toBe(true);
    expect(keys.has('REST_ENV_KEY') || result.unknownReads.some((item) => item.line === 12)).toBe(true);
    for (const line of [3, 6, 9]) {
      expect(result.unknownReads).not.toEqual(expect.arrayContaining([expect.objectContaining({ file: 'src/main.ts', line })]));
    }
  });

  it('propagates for-of values through assignment patterns and reports member targets', () => {
    const root = makeRoot();
    write(root, 'src/main.ts', [
      'let patternItem: any;',
      'for ([patternItem] of [[process.env]]) {}',
      'patternItem.FOROF_PATTERN;',
      'let objectItem: any;',
      'for ({ e: objectItem } of [{ e: process.env }]) {}',
      'objectItem.FOROF_OBJECT;',
      'let simpleItem: any;',
      'for (simpleItem of [process.env]) {}',
      'simpleItem.FOROF_SIMPLE;',
      'const target: any = {};',
      'for (target.e of [process.env]) {}',
    ].join('\n'));

    const result = scanAt(root);
    const keys = new Set(result.keys.map((item) => item.key));
    for (const key of ['FOROF_PATTERN', 'FOROF_OBJECT', 'FOROF_SIMPLE']) expect(keys.has(key)).toBe(true);
    expect(result.unknownReads).toEqual(expect.arrayContaining([
      expect.objectContaining({ file: 'src/main.ts', line: 11 }),
    ]));
  });

  it('extracts declaration and parameter rest paths and nested defaults', () => {
    const root = makeRoot();
    write(root, 'src/main.ts', [
      'const [...rest] = [process.env];',
      'rest[0].DECL_REST;',
      'const [first, ...restMid] = [1, process.env];',
      'restMid[0].DECL_REST_MID;',
      'const { a, ...restObject } = { a: 1, e: process.env };',
      'restObject.e.DECL_OBJECT_REST;',
      'const { a: { e } = { e: process.env } } = {} as any;',
      'e.DECL_NESTED_DEFAULT;',
      'const { A, ...envRest } = process.env;',
      'envRest.B;',
      'function pick({ P9_P1, ...restParam }: any) { return restParam.P9_PARAMREST; }',
      'pick(process.env);',
    ].join('\n'));

    const result = scanAt(root);
    const keys = new Set(result.keys.map((item) => item.key));
    for (const key of [
      'DECL_REST', 'DECL_REST_MID', 'DECL_OBJECT_REST', 'DECL_NESTED_DEFAULT',
      'A', 'B', 'P9_PARAMREST',
    ]) expect(keys.has(key)).toBe(true);
  });

  it('keeps sparse array and reassigned key-name behavior', () => {
    const root = makeRoot();
    write(root, 'src/main.ts', [
      'const [, sparseItem] = [1, process.env];',
      'sparseItem.SPARSE_ARRAY;',
      "let name = 'KEY_A';",
      "[name] = ['KEY_B'];",
      'process.env[name];',
    ].join('\n'));

    const result = scanAt(root);
    const keys = new Set(result.keys.map((item) => item.key));
    expect(keys.has('SPARSE_ARRAY')).toBe(true);
    expect(keys.has('KEY_A')).toBe(false);
    expect(keys.has('KEY_B')).toBe(false);
    expect(result.unknownReads).toEqual(expect.arrayContaining([
      expect.objectContaining({ file: 'src/main.ts', line: 5 }),
    ]));
  });

  it('propagates assignments and parameters nested inside array rests', () => {
    const root = makeRoot();
    write(root, 'src/main.ts', [
      'let assignY: any;',
      '[, ...[assignY]] = [1, process.env];',
      'assignY.P14_ASSIGNNESTREST;',
      'let assignW: any;',
      '[, ...[, assignW]] = [1, 2, process.env];',
      'assignW.P15_ASSIGNNESTREST2;',
      'let forOfZ: any;',
      'for ([, ...[forOfZ]] of [[1, process.env]]) forOfZ.P15_FOROFASSIGNNESTREST;',
      'function arrayPatternParam([, ...[y]]) { return y.P15_PARAMNESTREST; }',
      'arrayPatternParam([1, process.env]);',
      'function objectPatternParam({ a: [, ...[t]] }) { return t.P15_PARAMOBJNESTREST; }',
      'objectPatternParam({ a: [1, process.env] });',
      'let nestedA: any, nestedB: any;',
      '[...[nestedA, nestedB]] = [process.env, process.env];',
      'nestedA.ASSIGN_NESTED_REST_A;',
      'nestedB.ASSIGN_NESTED_REST_B;',
      'let assignmentRest: any[];',
      '[, ...assignmentRest] = [1, process.env];',
      'assignmentRest[0].KEEP_ASSIGNMENT_REST_LAST;',
      'const [, ...declarationRest] = [1, process.env];',
      'declarationRest[0].KEEP_DECLARATION_REST_LAST;',
      'let objectRest: any;',
      '({ ...objectRest } = process.env);',
      'objectRest.KEEP_OBJECT_REST_ASSIGNMENT;',
      'function f(a, ...[b]) { return b.KEEP_PARAMETER_REST; }',
      'f(0, [process.env]);',
    ].join('\n'));

    const result = scanAt(root);
    const keys = new Set(result.keys.map((item) => item.key));
    const expectedKeys = [
      'P14_ASSIGNNESTREST', 'P15_ASSIGNNESTREST2', 'P15_FOROFASSIGNNESTREST',
      'P15_PARAMNESTREST', 'P15_PARAMOBJNESTREST', 'ASSIGN_NESTED_REST_A', 'ASSIGN_NESTED_REST_B',
      'KEEP_ASSIGNMENT_REST_LAST', 'KEEP_DECLARATION_REST_LAST', 'KEEP_OBJECT_REST_ASSIGNMENT',
    ];
    expect(expectedKeys.filter((key) => !keys.has(key))).toEqual([]);
    expect(keys.has('KEEP_PARAMETER_REST')).toBe(false);
    expect(result.unknownReads.filter((item) => item.file === 'src/main.ts')).toEqual([]);
  });

  it('collects names behind pattern defaults and array rests across flow paths', () => {
    const root = makeRoot();
    write(root, 'src/paramarrdefault.ts', [
      'function f([e = {}]: any[]) { return (e as any).P16_PARAMARRDEFAULT; }',
      'export const v = f([process.env]);',
    ].join('\n'));
    write(root, 'src/paramobjdefault.ts', [
      'function g({ e = {} }: any) { return e.P16_PARAMOBJDEFAULT; }',
      'export const v = g({ e: process.env });',
    ].join('\n'));
    write(root, 'src/paramrestid.ts', [
      'function h([, ...r]: any[]) { return r[0].P16_PARAMRESTID; }',
      'export const v = h([1, process.env]);',
    ].join('\n'));
    write(root, 'src/forofrestid.ts', [
      'for (const [, ...r] of [[1, process.env]]) console.log(r[0].P16_FOROFRESTID);',
    ].join('\n'));
    write(root, 'src/restdefault.ts', [
      'function k([, ...[t = {}]]: any[]) { return (t as any).P16_RESTDEFAULT; }',
      'export const v = k([1, process.env]);',
    ].join('\n'));
    write(root, 'src/main1.ts', [
      "import { e } from './lib1';",
      'export const v = (e as any).P17_EXPORTDEFAULT;',
    ].join('\n'));
    write(root, 'src/lib1.ts', [
      'export const { e = {} } = { e: process.env } as any;',
    ].join('\n'));
    write(root, 'src/main2.ts', [
      "import { rest } from './lib2';",
      'export const v = (rest[0] as any).P17_EXPORTREST;',
    ].join('\n'));
    write(root, 'src/lib2.ts', [
      'export const [, ...rest] = [1, process.env];',
    ].join('\n'));
    write(root, 'src/callbackdefault.ts', [
      'function run(cb: (o: any) => unknown) { return cb({ e: process.env }); }',
      'export const v = run(({ e = {} }) => (e as any).P17_CALLBACKDEFAULT);',
    ].join('\n'));
    write(root, 'src/callbackrest.ts', [
      'function wrap(fn: (...a: any[]) => unknown) { return fn([1, process.env]); }',
      'export const v = wrap(([, ...r]: any[]) => r[0].P17_CALLBACKREST);',
    ].join('\n'));

    write(root, 'src/assigndefault.ts', [
      'let y: any;',
      '[y = {}] = [process.env];',
      'export const v = y.P16_ASSIGNDEFAULT;',
    ].join('\n'));
    write(root, 'src/assignobjdefault.ts', [
      'let q: any;',
      '({ e: q = {} } = { e: process.env });',
      'export const v = q.P16_ASSIGNOBJDEFAULT;',
    ].join('\n'));
    write(root, 'src/declarrdefault.ts', [
      'const [d = {}] = [process.env];',
      'export const v = (d as any).P16_DECLARRDEFAULT;',
    ].join('\n'));
    write(root, 'src/forofdefault.ts', [
      'for (const [e = {}] of [[process.env]]) console.log((e as any).P16_FOROFDEFAULT);',
    ].join('\n'));
    write(root, 'src/main3.ts', [
      "import { others } from './lib3';",
      'export const v = (others as any).inner.P17_EXPORTOBJREST;',
    ].join('\n'));
    write(root, 'src/lib3.ts', [
      'export const { a17, ...others } = { a17: 1, inner: process.env };',
    ].join('\n'));
    write(root, 'src/declrestlen.ts', [
      'const [, ...r2] = [1, process.env];',
      'export const v = [r2[0].P17_DECLREST, r2.length];',
    ].join('\n'));

    const result = scanAt(root);
    expect(result.keys.map((item) => item.key).sort()).toEqual([
      'P16_ASSIGNDEFAULT', 'P16_ASSIGNOBJDEFAULT', 'P16_DECLARRDEFAULT', 'P16_FOROFDEFAULT',
      'P16_FOROFRESTID', 'P16_PARAMARRDEFAULT', 'P16_PARAMOBJDEFAULT', 'P16_PARAMRESTID',
      'P16_RESTDEFAULT', 'P17_CALLBACKDEFAULT', 'P17_CALLBACKREST', 'P17_DECLREST',
      'P17_EXPORTDEFAULT', 'P17_EXPORTOBJREST', 'P17_EXPORTREST',
    ].sort());
    expect(result.unknownReads).toEqual([
      expect.objectContaining({ file: 'src/declrestlen.ts', line: 2 }),
    ]);
  });
});
