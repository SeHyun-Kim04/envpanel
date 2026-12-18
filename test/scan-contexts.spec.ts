import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Project } from '../src/project';
import { runScan } from '../src/scan';
import type { EnvScanResult } from '../src/types';

type ExpectedSite = { key: string; marker: string };
type Fixture = { file: string; source: string; expected: ExpectedSite[] };

function fixture(id: string, source: string, extension = 'ts', marker = `CTX_${id}`): Fixture {
  return {
    file: `src/context-${id}.${extension}`,
    source,
    expected: [{ key: `CTX_${id}`, marker }],
  };
}

const fixtures: Fixture[] = [
  fixture('01', 'const value = process.env.CTX_01'),
  fixture('02', 'function read() { return process.env.CTX_02 }'),
  fixture('03', 'const read = () => process.env.CTX_03'),
  fixture('04', 'class C { read() { return process.env.CTX_04 } }'),
  fixture('05', 'class C { static read() { return process.env.CTX_05 } }'),
  fixture('06', 'class C { value = process.env.CTX_06 }'),
  fixture('07', 'class C { static value = process.env.CTX_07 }'),
  fixture('08', 'class C { static { const value = process.env.CTX_08 } }'),
  fixture('09', 'class C { get value() { return process.env.CTX_09 } }'),
  fixture('10', 'class C { set value(input: unknown) { void process.env.CTX_10 } }'),
  fixture('11', 'class C { constructor() { void process.env.CTX_11 } }'),
  fixture('12', 'function read(value = process.env.CTX_12) {}'),
  fixture('13', '@Dec(process.env.CTX_13) class C {}'),
  fixture('14', 'class C { @Dec(process.env.CTX_14) value!: string }'),
  fixture('15', 'const value = `prefix ${process.env.CTX_15}`'),
  fixture('16', 'tag`prefix ${process.env.CTX_16}`'),
  {
    file: 'src/context-jsx.tsx',
    source: 'const view = <Comp value={process.env.CTX_17}>{process.env.CTX_18}</Comp>',
    expected: [
      { key: 'CTX_17', marker: 'CTX_17' },
      { key: 'CTX_18', marker: 'CTX_18' },
    ],
  },
  fixture('19', 'const value = { item: process.env.CTX_19 }'),
  fixture('20', 'const value = { [process.env.CTX_20]: true }'),
  fixture('21', 'const values = [process.env.CTX_21]'),
  fixture('22', 'consume(...[process.env.CTX_22])'),
  fixture('23', 'if (process.env.CTX_23) {}'),
  {
    file: 'src/context-switch.ts',
    source: 'switch (process.env.CTX_24) { case process.env.CTX_25: break }',
    expected: [
      { key: 'CTX_24', marker: 'CTX_24' },
      { key: 'CTX_25', marker: 'CTX_25' },
    ],
  },
  fixture('26', 'while (process.env.CTX_26) { break }'),
  {
    file: 'src/context-for.ts',
    source: 'for (let i = process.env.CTX_27; process.env.CTX_28; process.env.CTX_29) {}',
    expected: [
      { key: 'CTX_27', marker: 'CTX_27' },
      { key: 'CTX_28', marker: 'CTX_28' },
      { key: 'CTX_29', marker: 'CTX_29' },
    ],
  },
  {
    file: 'src/context-try.ts',
    source: 'try { process.env.CTX_30 } catch { process.env.CTX_31 } finally { process.env.CTX_32 }',
    expected: [
      { key: 'CTX_30', marker: 'CTX_30' },
      { key: 'CTX_31', marker: 'CTX_31' },
      { key: 'CTX_32', marker: 'CTX_32' },
    ],
  },
  fixture('33', 'async function read() { await Promise.resolve(process.env.CTX_33) }'),
  fixture('34', 'function* read() { yield process.env.CTX_34 }'),
  {
    file: 'src/context-callbacks.ts',
    source: 'const mapped = [].map(() => process.env.CTX_35); promise.then(() => process.env.CTX_36)',
    expected: [
      { key: 'CTX_35', marker: 'CTX_35' },
      { key: 'CTX_36', marker: 'CTX_36' },
    ],
  },
  fixture('37', 'const value = (() => process.env.CTX_37)()'),
  {
    file: 'src/context-object-methods.ts',
    source: 'const value = { read() { return process.env.CTX_38 }, get other() { return process.env.CTX_39 } }',
    expected: [
      { key: 'CTX_38', marker: 'CTX_38' },
      { key: 'CTX_39', marker: 'CTX_39' },
    ],
  },
  fixture('40', 'export default process.env.CTX_40'),
  fixture('41', 'label: { process.env.CTX_41; break label }'),
  fixture('42', 'process.env?.CTX_42'),
  {
    file: 'src/context-unary.ts',
    source: 'typeof process.env.CTX_43; void process.env.CTX_44; !process.env.CTX_45; +process.env.CTX_46',
    expected: [
      { key: 'CTX_43', marker: 'CTX_43' },
      { key: 'CTX_44', marker: 'CTX_44' },
      { key: 'CTX_45', marker: 'CTX_45' },
      { key: 'CTX_46', marker: 'CTX_46' },
    ],
  },
  fixture('47', 'const value = (0, process.env.CTX_47)'),
  fixture('48', 'const value = new URL(process.env.CTX_48)'),
  fixture('49', 'let value: unknown; value = process.env.CTX_49'),
  {
    file: 'src/context-typescript.ts',
    source: 'process.env.CTX_50 as string; process.env.CTX_51 satisfies string; process.env.CTX_52!',
    expected: [
      { key: 'CTX_50', marker: 'CTX_50' },
      { key: 'CTX_51', marker: 'CTX_51' },
      { key: 'CTX_52', marker: 'CTX_52' },
    ],
  },
  fixture('53', 'namespace N { export const value = process.env.CTX_53 }'),
  fixture('54', 'module.exports = { value: process.env.CTX_54 }', 'cjs'),
  {
    file: 'src/context-process-namespace.ts',
    source: "import * as process from 'node:process'; process.env.CTX_55 = 'x'; const host = process.env.CTX_56",
    expected: [{ key: 'CTX_56', marker: 'CTX_56' }],
  },
  {
    file: 'src/context-env-alias.ts',
    source: "const e = process.env; e.CTX_57 = 'x'; const host = e.CTX_58",
    expected: [{ key: 'CTX_58', marker: 'CTX_58' }],
  },
  fixture('69', 'let e = process.env; if (condition) e = {}; const host = e.CTX_69'),
  {
    file: 'src/context-function-wrapper.ts',
    source: "export function wrap(name: string) { const a = process.env[name]; const b = process.env.CTX_59; return a + b } export const used = wrap('CTX_60')",
    expected: [
      { key: 'CTX_59', marker: 'CTX_59' },
      { key: 'CTX_60', marker: "wrap('CTX_60')" },
    ],
  },
  {
    file: 'src/context-class-wrapper.ts',
    source: "export class S { private wrap(p: { k: string }) { const a = process.env[p.k]; const b = process.env.CTX_61; return a + b } use() { return this.wrap({ k: 'CTX_62' }) } }",
    expected: [
      { key: 'CTX_61', marker: 'CTX_61' },
      { key: 'CTX_62', marker: "k: 'CTX_62'" },
    ],
  },
  {
    file: 'src/context-chain-wrapper.ts',
    source: "function inner(name: string) { return process.env[name] ?? process.env.CTX_63 } function outer(key: string) { return inner(key) } export const used = outer('CTX_64')",
    expected: [
      { key: 'CTX_63', marker: 'CTX_63' },
      { key: 'CTX_64', marker: "outer('CTX_64')" },
    ],
  },
  fixture('65', 'function read(p: NodeJS.ProcessEnv) { return process.env.CTX_65 }'),
  {
    file: 'src/context-config-wrapper.ts',
    source: [
      "import { ConfigService } from '@nestjs/config'",
      'class C { constructor(private readonly config: ConfigService) {}',
      "read(name: string) { const dynamic = this.config.get(name); const fixed = this.config.get('CTX_66'); return dynamic || fixed }",
      "call() { return this.read('CTX_67') }",
      "outside() { return this.config.get('CTX_68') }",
      '}',
    ].join('\n'),
    expected: [
      { key: 'CTX_66', marker: 'CTX_66' },
      { key: 'CTX_67', marker: "this.read('CTX_67')" },
      { key: 'CTX_68', marker: 'CTX_68' },
    ],
  },
];

const sites = fixtures.flatMap((item) => item.expected.map((expected) => ({ ...item, expected })));

describe('environment scan source contexts', () => {
  let root: string;
  let result: EnvScanResult;
  let fallbackSites: Array<{ file: string; line: number; key: string }>;
  let unaccountedSites: Array<{ file: string; line: number; text: string }>;
  let filterMisses: Array<{ file: string; line: number; text: string }>;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-contexts-'));
    for (const item of fixtures) {
      const file = path.join(root, item.file);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, item.source, 'utf8');
    }
    fallbackSites = [];
    unaccountedSites = [];
    filterMisses = [];
    const run = (options: { parseAll?: boolean; reference?: boolean } = {}) => runScan(
      new Project({ fields: {} }), { rootDir: root }, {
        ...options,
        onFallback: (site) => fallbackSites.push(site),
        onUnaccounted: (site) => unaccountedSites.push(site),
        onFilterMiss: (site) => filterMisses.push(site),
      },
    );
    result = run();
    const complete = run({ parseAll: true });
    const reference = run({ reference: true });
    expect({ keys: result.keys, unknownReads: result.unknownReads, unreadFiles: result.unreadFiles }).toEqual({
      keys: complete.keys, unknownReads: complete.unknownReads, unreadFiles: complete.unreadFiles,
    });
    expect({ keys: result.keys, unknownReads: result.unknownReads, unreadFiles: result.unreadFiles }).toEqual({
      keys: reference.keys, unknownReads: reference.unknownReads, unreadFiles: reference.unreadFiles,
    });
    expect(filterMisses).toEqual([]);
  });

  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it.each(sites)('$expected.key in $file', ({ file, source, expected }) => {
    const markerIndex = source.indexOf(expected.marker);
    const line = source.slice(0, markerIndex).split('\n').length;
    expect(result.keys).toContainEqual({ key: expected.key, sites: [{ file, line }] });
    expect(result.unknownReads).toEqual([]);
    expect(unaccountedSites).toEqual([]);
  });

  it('reproduces namespace and aliased environment writes', () => {
    const expected = ['CTX_56', 'CTX_58'];
    expect(result.keys.map(({ key }) => key)).toEqual(expect.arrayContaining(expected));
    expect(result.unknownReads).toEqual([]);
  });

  it('keeps literal reads beside dynamic reads in function wrappers', () => {
    const expected = ['CTX_59', 'CTX_60', 'CTX_61', 'CTX_62', 'CTX_63', 'CTX_64', 'CTX_66', 'CTX_67', 'CTX_68'];
    expect(result.keys.map(({ key }) => key)).toEqual(expect.arrayContaining(expected));
    expect(result.unknownReads).toEqual([]);
  });

  it('does not need the literal fallback', () => {
    expect(fallbackSites).toEqual([]);
  });
});
