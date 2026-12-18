import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createEnvTool, formatScanReport, scanPassed } from '../src';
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

describe('reassigned environment values', () => {
  it('follows logical assignments and destructuring leaves', () => {
    const root = makeRoot();
    write(root, 'src/assignments.ts', [
      'let orValue: any;',
      'orValue ||= process.env;',
      'orValue.LOGICAL_OR;',
      'let andValue: any = {};',
      'andValue &&= process.env;',
      'andValue.LOGICAL_AND;',
      'let nullishValue: any;',
      'nullishValue ??= process.env;',
      'nullishValue.LOGICAL_NULLISH;',
      'let objectValue: any;',
      'objectValue ||= { env: process.env };',
      'objectValue.env.OBJECT_LOGICAL;',
      'let arrayValue: any;',
      '[arrayValue] = [process.env];',
      'arrayValue.ARRAY_ITEM;',
      'let objectTarget: any;',
      '({ objectTarget } = { objectTarget: process.env });',
      'objectTarget.OBJECT_ITEM;',
      'let renamedTarget: any;',
      '({ inner: renamedTarget } = { inner: process.env });',
      'renamedTarget.RENAMED;',
      'let nestedTarget: any;',
      '({ outer: { inner: nestedTarget } } = { outer: { inner: process.env } });',
      'nestedTarget.NESTED;',
      'let defaultTarget: any;',
      '({ defaultTarget = process.env } = {});',
      'defaultTarget.DEFAULT;',
      'let nestedDefaultTarget: any;',
      '({ outer: { inner: nestedDefaultTarget = { env: process.env } } } = {});',
      'nestedDefaultTarget.env.NESTED_DEFAULT;',
      'let objectRestTarget: any;',
      '({ ...objectRestTarget } = { env: process.env });',
      'objectRestTarget.env.OBJECT_REST;',
      'let directRestTarget: any;',
      '({ ...directRestTarget } = process.env);',
      'directRestTarget.DIRECT_REST;',
      'let arrayRestTarget: any;',
      '([...arrayRestTarget] = [process.env]);',
      'arrayRestTarget[0].ARRAY_REST;',
    ].join('\n'));
    write(root, 'src/config.ts', [
      'export let cfg: any;',
      'cfg ??= process.env;',
    ].join('\n'));
    write(root, 'src/consumer.ts', [
      "import { cfg } from './config';",
      'cfg.CROSS_FILE;',
    ].join('\n'));

    const result = scanAt(root);
    expect(result.keys.map(({ key }) => key).sort()).toEqual([
      'ARRAY_ITEM', 'ARRAY_REST', 'CROSS_FILE', 'DEFAULT', 'DIRECT_REST', 'LOGICAL_AND',
      'LOGICAL_NULLISH', 'LOGICAL_OR', 'NESTED', 'NESTED_DEFAULT', 'OBJECT_ITEM',
      'OBJECT_LOGICAL', 'OBJECT_REST', 'RENAMED',
    ].sort());
    expect(result.unknownReads).toEqual([]);
  });

  it('keeps warnings for property targets and dynamic key names', () => {
    const root = makeRoot();
    const lines = [
      'const o: any = {};',
      '[o.e] = [process.env];',
      "let name = 'KEY_A';",
      "[name] = ['KEY_B'];",
      'process.env[name];',
      "let fallbackName = 'KEY_C';",
      "fallbackName ??= 'KEY_D';",
      'process.env[fallbackName];',
    ];
    write(root, 'src/unknown.ts', lines.join('\n'));

    const result = scanAt(root);
    expect(result.unknownReads.map(({ file, line }) => ({ file, line }))).toEqual([
      { file: 'src/unknown.ts', line: 2 },
      { file: 'src/unknown.ts', line: 5 },
      { file: 'src/unknown.ts', line: 8 },
    ]);
  });
});
