import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { scanAt } from './scan-helpers';

const roots: string[] = [];

function makeRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-parameters-'));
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

describe('parameter source propagation', () => {
  it('maps rest parameters, literal spreads, and arguments to environment reads', () => {
    const root = makeRoot();
    write(root, 'src/restparam.ts', [
      'function f(...args: any[]) { return args[0].P8_RESTPARAM; }',
      'f(process.env);',
    ].join('\n'));
    write(root, 'src/restparammid.ts', [
      'function f(a: number, ...args: any[]) { return args[0].P8_RESTPARAMMID; }',
      'f(1, process.env);',
    ].join('\n'));
    write(root, 'src/spreadarg.ts', [
      'function f(e: any) { return e.P8_SPREADARG; }',
      'f(...[process.env]);',
    ].join('\n'));
    write(root, 'src/spreadsecond.ts', [
      'function f(a: number, e: any) { return e.P8_SPREADSECOND; }',
      'f(...[1, process.env]);',
    ].join('\n'));
    write(root, 'src/unknownspread.ts', [
      'const values: any[] = [process.env];',
      'function f(e: any) { return e.P8_UNKNOWNSPREAD; }',
      'f(...values);',
    ].join('\n'));
    write(root, 'src/unknownspreadmid.ts', [
      'const values: any[] = [process.env];',
      'function f(a: number, e: any) { return e.P8_UNKNOWNSPREADMID; }',
      'f(1, ...values);',
    ].join('\n'));
    write(root, 'src/unknownspreadrest.ts', [
      'const values: any[] = [process.env];',
      'function f(...args: any[]) { return args[0].P8_UNKNOWNSPREADREST; }',
      'f(...values);',
    ].join('\n'));
    write(root, 'src/ordinary.ts', [
      'function h(e: any) { return e.P8_ORDINARY; }',
      'h(process.env);',
    ].join('\n'));
    write(root, 'src/destructure.ts', [
      'function h({ e }: any) { return e.P8_DESTRUCTURE; }',
      'h({ e: process.env });',
    ].join('\n'));
    write(root, 'src/arguments.ts', [
      'function f(this: any) { return arguments[0].P8_ARGUMENTS; }',
      '(f as any)(process.env);',
    ].join('\n'));
    write(root, 'src/arguments-spread.ts', [
      'function f() { return arguments[0].P8_ARGUMENTS_SPREAD; }',
      'f(...[process.env]);',
    ].join('\n'));
    write(root, 'src/arguments-apply.ts', [
      'function f(this: any) { return arguments[0].P8_ARGUMENTS_APPLY; }',
      '(f as any).apply(null, [process.env]);',
    ].join('\n'));

    const result = scanAt(root);
    const keys = new Set(result.keys.map((item) => item.key));
    for (const key of [
      'P8_RESTPARAM', 'P8_RESTPARAMMID', 'P8_SPREADARG', 'P8_SPREADSECOND',
      'P8_UNKNOWNSPREAD', 'P8_UNKNOWNSPREADMID', 'P8_UNKNOWNSPREADREST',
      'P8_ORDINARY', 'P8_DESTRUCTURE', 'P8_ARGUMENTS', 'P8_ARGUMENTS_SPREAD', 'P8_ARGUMENTS_APPLY',
    ]) {
      if (!keys.has(key)) throw new Error(`Missing key: ${key}`);
      expect(keys.has(key)).toBe(true);
    }
    for (const file of [
      'src/restparam.ts', 'src/restparammid.ts', 'src/spreadarg.ts', 'src/spreadsecond.ts',
      'src/unknownspread.ts', 'src/unknownspreadmid.ts', 'src/unknownspreadrest.ts',
      'src/ordinary.ts', 'src/destructure.ts', 'src/arguments.ts',
      'src/arguments-spread.ts', 'src/arguments-apply.ts',
    ]) {
      expect(result.unknownReads).not.toEqual(expect.arrayContaining([expect.objectContaining({ file })]));
    }
  });

  it('keeps computed key-name reads as read-position alarms', () => {
    const root = makeRoot();
    write(root, 'src/argskey.ts', [
      'function read() { return process.env[arguments[0]]; }',
      "export const v = (read as any)('P13_ARGSKEY');",
    ].join('\n'));
    write(root, 'src/restkey.ts', [
      'function read(...ks: string[]) { return process.env[ks[0]]; }',
      "export const v = read('P13_RESTKEY');",
    ].join('\n'));
    write(root, 'src/restkey2.ts', [
      'function read(k: string, ...more: string[]) { return process.env[more[0]]; }',
      "export const v = read('x', 'P13_RESTKEY2');",
    ].join('\n'));
    write(root, 'src/spreadkey.ts', [
      'function read(k: string) { return process.env[k]; }',
      "export const v = read(...(['P13_SPREADKEY'] as const));",
    ].join('\n'));

    const result = scanAt(root);
    expect(result.keys.map((item) => item.key)).not.toEqual(expect.arrayContaining([
      'P13_ARGSKEY', 'P13_RESTKEY', 'P13_RESTKEY2', 'P13_SPREADKEY',
    ]));
    for (const [file, line] of [
      ['src/argskey.ts', 1], ['src/restkey.ts', 2], ['src/restkey2.ts', 2], ['src/spreadkey.ts', 2],
    ] as const) {
      expect(result.unknownReads).toEqual(expect.arrayContaining([
        expect.objectContaining({ file, line }),
      ]));
    }
  });
});
