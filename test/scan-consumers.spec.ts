import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Project } from '../src/project';
import { runScan } from '../src/scan';
import type { EnvScanResult } from '../src/types';

function scanFiles(files: Record<string, string>, include: string[] = ['src'], rootDirRelative = ''): EnvScanResult {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-consumers-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(root, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content, 'utf8');
    }
    const run = (parseAll: boolean, reference = false) => {
      const fallback: unknown[] = [];
      const unaccounted: unknown[] = [];
      const filterMisses: unknown[] = [];
      const scanRoot = path.join(root, rootDirRelative);
      const result = runScan(new Project({ fields: {}, scan: { include } }), { rootDir: scanRoot }, {
        parseAll, reference,
        onFallback: (site) => fallback.push(site),
        onUnaccounted: (site) => unaccounted.push(site),
        onFilterMiss: (site) => filterMisses.push(site),
      });
      expect(fallback).toEqual([]);
      expect(unaccounted).toEqual([]);
      expect(filterMisses).toEqual([]);
      return result;
    };
    const result = run(false);
    const same = (value: EnvScanResult) => ({ keys: value.keys, unknownReads: value.unknownReads, unreadFiles: value.unreadFiles });
    expect(same(result)).toEqual(same(run(true)));
    expect(same(result)).toEqual(same(run(false, true)));
    return result;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe('scan receiver and consumer flows', () => {
  it('does not treat Object prototype method names as environment keys', () => {
    const result = scanFiles({ 'src/r1.ts': [
      "export const a = process.env.hasOwnProperty('R1_KEY');",
      "export const b = process.env.propertyIsEnumerable('R1_B');",
      'export const c = process.env.toString();',
      "export const d = Object.prototype.hasOwnProperty.call(process.env, 'R1_C');",
    ].join('\n'), 'src/r1b.ts': [
      'export function has(name: string) { return process.env.hasOwnProperty(name); }',
      'export const own = process.env.valueOf().R1B_KEY;',
      'export const fn = process.env.hasOwnProperty;',
    ].join('\n') });
    expect(result.keys).toEqual([
      { key: 'R1B_KEY', sites: [{ file: 'src/r1b.ts', line: 2 }] },
      { key: 'R1_B', sites: [{ file: 'src/r1.ts', line: 2 }] },
      { key: 'R1_C', sites: [{ file: 'src/r1.ts', line: 4 }] },
      { key: 'R1_KEY', sites: [{ file: 'src/r1.ts', line: 1 }] },
    ]);
    expect(result.unknownReads).toEqual([
      { file: 'src/r1b.ts', line: 1, text: 'process.env.hasOwnProperty(name)' },
      { file: 'src/r1b.ts', line: 3, text: 'process.env.hasOwnProperty' },
    ]);
  });

  it('tracks returned env values from expression-bodied functions', () => {
    const result = scanFiles({ 'src/returns.ts': [
      'export const getEnv = () => process.env;',
      'export const config = () => ({ port: process.env.R4_PORT, all: process.env });',
      'export const holder = { make: () => process.env };',
      'export default () => process.env;',
      'export const handlers = [() => process.env];',
      'export const s12 = () => { const e = process.env; return () => e; };',
      'const f = () => process.env;',
      'export const v = f().S1_KEY;',
      'const getEnv2 = () => process.env;',
      'export const v2 = getEnv2?.().U14_KEY;',
    ].join('\n') });
    expect(result.keys).toEqual([
      { key: 'R4_PORT', sites: [{ file: 'src/returns.ts', line: 2 }] },
      { key: 'S1_KEY', sites: [{ file: 'src/returns.ts', line: 8 }] },
      { key: 'U14_KEY', sites: [{ file: 'src/returns.ts', line: 10 }] },
    ]);
    expect(result.unknownReads.map(({ line }) => line)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('follows exported expression-bodied functions across files', () => {
    const result = scanFiles({
      'src/b1.ts': 'export const getEnv = () => process.env;',
      'src/b2.ts': "import { getEnv } from './b1';\nexport const v = getEnv().B2_KEY;",
    });
    expect(result.keys).toEqual([{ key: 'B2_KEY', sites: [{ file: 'src/b2.ts', line: 2 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('does not treat an unrelated import as a consumer of an exported env function', () => {
    const result = scanFiles({
      'src/source.ts': 'export const getEnv = () => process.env;\nexport const marker = 1;',
      'src/use.ts': "import { marker } from './source';\nexport const value = marker;",
    });
    expect(result.keys).toEqual([]);
    expect(result.unknownReads).toEqual([{ file: 'src/source.ts', line: 1, text: 'process.env' }]);
  });

  it('flows dynamic import namespaces through then callbacks', () => {
    const result = scanFiles({
      'src/r2.ts': "export const p = import('node:process').then((m) => m.env.R2_KEY);",
      'src/s7.ts': "export const p = import('process').then(({ env }) => env.S7_KEY);",
      'src/c2.ts': 'export const env2 = process.env;',
      'src/v02.ts': "export const p = import('./c2').then((m) => m.env2.V02_KEY);",
    });
    expect(result.keys).toEqual([
      { key: 'R2_KEY', sites: [{ file: 'src/r2.ts', line: 1 }] },
      { key: 'S7_KEY', sites: [{ file: 'src/s7.ts', line: 1 }] },
      { key: 'V02_KEY', sites: [{ file: 'src/v02.ts', line: 1 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('tracks private members and getter returns', () => {
    const result = scanFiles({
      'src/u08.ts': 'class P { #env = process.env; get port() { return this.#env.U08_KEY; } }\nexport const p = new P();',
      'src/v05.ts': 'class R { #read() { return process.env; } port() { return this.#read().V05_KEY; } }\nexport const r = new R();',
      'src/v04.ts': 'class Q { static get env() { return process.env; } }\nexport const v = Q.env.V04_KEY;',
      'src/s5.ts': 'const o = { get env() { return process.env; } };\nexport const v = o.env.S5_KEY;',
    });
    expect(result.keys).toEqual([
      { key: 'S5_KEY', sites: [{ file: 'src/s5.ts', line: 2 }] },
      { key: 'U08_KEY', sites: [{ file: 'src/u08.ts', line: 1 }] },
      { key: 'V04_KEY', sites: [{ file: 'src/v04.ts', line: 2 }] },
      { key: 'V05_KEY', sites: [{ file: 'src/v05.ts', line: 1 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('resolves namespace and require module exports as containers', () => {
    const result = scanFiles({
      'src/cfg9.ts': 'export const env = process.env;',
      'src/u09.ts': "import * as cfg from './cfg9';\nexport const v = cfg.env.U09_KEY;",
      'src/c7.ts': 'export const env7 = process.env;',
      'src/v07.ts': [
        "import * as c7 from './c7';",
        'export function use(m: typeof c7) { return m.env7.V07_KEY; }',
        'export const v = use(c7);',
      ].join('\n'),
      'src/cfg13.ts': 'export const env13 = process.env;',
      'src/u13.ts': "export const v = require('./cfg13').env13.U13_KEY;",
      'src/cfg14.ts': 'export const env14 = process.env;',
      'src/u14r.ts': "const m = require('./cfg14');\nexport const v = m.env14.U14R_KEY;",
    });
    expect(result.keys).toEqual([
      { key: 'U09_KEY', sites: [{ file: 'src/u09.ts', line: 2 }] },
      { key: 'U13_KEY', sites: [{ file: 'src/u13.ts', line: 1 }] },
      { key: 'U14R_KEY', sites: [{ file: 'src/u14r.ts', line: 2 }] },
      { key: 'V07_KEY', sites: [{ file: 'src/v07.ts', line: 2 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('passes env container array elements only to supported array callbacks', () => {
    const result = scanFiles({
      'src/u15.ts': 'export const v = [process.env].map((e) => e.U15_KEY);',
      'src/u15b.ts': 'const list = [process.env];\nlist.forEach((e) => console.log(e.U15B_KEY));',
    });
    expect(result.keys).toEqual([
      { key: 'U15B_KEY', sites: [{ file: 'src/u15b.ts', line: 2 }] },
      { key: 'U15_KEY', sites: [{ file: 'src/u15.ts', line: 1 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('follows nested destructuring paths in containers and parameter defaults', () => {
    const result = scanFiles({
      'src/v08.ts': 'const o = { env: process.env };\nconst { env: { V08_KEY } } = o;\nexport const v = V08_KEY;',
      'src/w04.ts': 'const o = { env: process.env };\nconst { env: { W04_A }, env: e2 } = o;\nexport const v = [W04_A, e2.W04_B];',
      'src/w05.ts': 'export function w05({ env: { W05_KEY } } = { env: process.env }) { return W05_KEY; }',
      'src/w06.ts': 'const o = { env: process.env };\nconst { env: { W06_A, ...rest } } = o;\nexport const v = [W06_A, rest.W06_B];',
    });
    expect(result.keys).toEqual([
      { key: 'V08_KEY', sites: [{ file: 'src/v08.ts', line: 2 }] },
      { key: 'W04_A', sites: [{ file: 'src/w04.ts', line: 2 }] },
      { key: 'W04_B', sites: [{ file: 'src/w04.ts', line: 3 }] },
      { key: 'W05_KEY', sites: [{ file: 'src/w05.ts', line: 1 }] },
      { key: 'W06_A', sites: [{ file: 'src/w06.ts', line: 2 }] },
      { key: 'W06_B', sites: [{ file: 'src/w06.ts', line: 3 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('follows process and environment type paths through aliases', () => {
    const result = scanFiles({
      'src/y08.ts': 'export function y08(p: NodeJS.Process) { return p.env.Y08_KEY; }',
      'src/y07.ts': 'export function y07(env: typeof process.env) { return env.Y07_KEY; }',
      'src/y09.ts': 'export function y09(env: Partial<NodeJS.ProcessEnv>) { return env.Y09_KEY; }',
      'src/y01.ts': 'export function y01(o: { env: NodeJS.ProcessEnv }) { return o.env.Y01_KEY; }',
      'src/y02.ts': 'export interface Deps { env: NodeJS.ProcessEnv; name: string }\nexport function y02(deps: Deps) { return deps.env.Y02_KEY; }',
      'src/y11.ts': 'export function y11(o: { vars: NodeJS.ProcessEnv }) { return o.vars.Y11_KEY; }',
      'src/y03.ts': 'type Ctx = { env: NodeJS.ProcessEnv };\nexport const y03 = ({ env }: Ctx) => env.Y03_KEY;',
      'src/y10.ts': "import type { Deps } from './y02';\nexport function y10(d: Deps) { return d.env.Y10_KEY; }",
      'src/q37.ts': 'export function f(this: { env: NodeJS.ProcessEnv }) { return this.env.Q37_KEY; }',
    });
    expect(result.keys).toEqual([
      { key: 'Q37_KEY', sites: [{ file: 'src/q37.ts', line: 1 }] },
      { key: 'Y01_KEY', sites: [{ file: 'src/y01.ts', line: 1 }] },
      { key: 'Y02_KEY', sites: [{ file: 'src/y02.ts', line: 2 }] },
      { key: 'Y03_KEY', sites: [{ file: 'src/y03.ts', line: 2 }] },
      { key: 'Y07_KEY', sites: [{ file: 'src/y07.ts', line: 1 }] },
      { key: 'Y08_KEY', sites: [{ file: 'src/y08.ts', line: 1 }] },
      { key: 'Y09_KEY', sites: [{ file: 'src/y09.ts', line: 1 }] },
      { key: 'Y10_KEY', sites: [{ file: 'src/y10.ts', line: 2 }] },
      { key: 'Y11_KEY', sites: [{ file: 'src/y11.ts', line: 1 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('recognizes angle bracket TypeScript assertions', () => {
    const result = scanFiles({ 'src/u03b.ts': 'export const b = (<any>process.env).U03B_KEY;' });
    expect(result.keys).toEqual([{ key: 'U03B_KEY', sites: [{ file: 'src/u03b.ts', line: 1 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('accounts for environment values at every receiver', () => {
    const result = scanFiles({
      'src/e01.ts': '(globalThis as any).ENV = process.env;',
      'src/e02.js': 'module.exports.env = process.env;\nexports.env2 = process.env;',
      'src/e03.ts': 'export class G { get env() { return process.env; } read() { return this.env.E03_KEY; } }',
      'src/e04.ts': [
        'export function same(env: NodeJS.ProcessEnv) { return env; }',
        'export const v = same(process.env).E04_KEY;',
        'function id<T>(x: T) { return x; }',
        'export const w = id(process.env).E04_B;',
      ].join('\n'),
      'src/e05/lib.ts': 'export const env = process.env;',
      'src/e06/lib.ts': 'export const env = process.env;',
      'src/e06/use.ts': "import { env } from '@nowhere/e06/lib';\nexport const y = env.E06_KEY;",
      'src/e07.ts': 'export function getEnv() { return process.env; }',
      'src/e08.ts': 'export default process.env;',
      'src/e09.ts': 'const unused = process.env;',
      'src/n1.ts': [
        'class Foo { constructor(private e: Record<string, string | undefined>) {} a() { return this.e.N1_KEY; } }',
        'export const foo = new Foo(process.env);',
        'class Base { constructor(protected env: NodeJS.ProcessEnv) {} }',
        'class Child extends Base { constructor() { super(process.env); } b() { return this.env.N1_B; } }',
        'export const c = new Child();',
      ].join('\n'),
    });
    expect(result.keys).toEqual([
      { key: 'E03_KEY', sites: [{ file: 'src/e03.ts', line: 1 }] },
      { key: 'E04_B', sites: [{ file: 'src/e04.ts', line: 4 }] },
      { key: 'E04_KEY', sites: [{ file: 'src/e04.ts', line: 2 }] },
      { key: 'N1_B', sites: [{ file: 'src/n1.ts', line: 4 }] },
      { key: 'N1_KEY', sites: [{ file: 'src/n1.ts', line: 1 }] },
    ]);
    expect(result.unknownReads).toEqual([
      { file: 'src/e01.ts', line: 1, text: '(globalThis as any).ENV = process.env' },
      { file: 'src/e02.js', line: 1, text: 'module.exports.env = process.env' },
      { file: 'src/e02.js', line: 2, text: 'exports.env2 = process.env' },
      { file: 'src/e05/lib.ts', line: 1, text: 'process.env' },
      { file: 'src/e06/lib.ts', line: 1, text: 'process.env' },
      { file: 'src/e07.ts', line: 1, text: 'process.env' },
      { file: 'src/e08.ts', line: 1, text: 'process.env' },
    ]);
  });

  it('tracks assigned, returned, destructured, and imported environment receivers', () => {
    const result = scanFiles({
      'src/a1.ts': 'let e: any;\ne = process.env;\nexport function f() { return e.A1_KEY; }',
      'src/a2.ts': 'export function f() { for (const e of [process.env]) { return e.A2_KEY; } }',
      'src/a3.ts': 'const o = { env() { return process.env; } };\nexport function f() { const e = o.env(); return e.A3_KEY; }',
      'src/a4.ts': 'class C { static env() { return process.env; } }\nexport function f() { return C.env().A4_KEY; }',
      'src/b1.ts': 'export const raw = () => process.env;',
      'src/b2.ts': "import { raw } from './b1';\nexport const wrap = () => raw();",
      'src/b3.ts': "import { wrap } from './b2';\nexport const v = wrap().B3_KEY;",
      'src/b1f.ts': 'export function rawf() { return process.env; }',
      'src/b2f.ts': "import { rawf } from './b1f';\nexport const wrapf = () => rawf();",
      'src/b3f.ts': "import { wrapf } from './b2f';\nexport const v = wrapf().B3F_KEY;",
      'src/b1n.ts': 'export const rawn = () => process.env;',
      'src/b2n.ts': "import * as m from './b1n';\nexport const wrapn = () => m.rawn();",
      'src/b3n.ts': "import { wrapn } from './b2n';\nexport const v = wrapn().B3N_KEY;",
      'src/a5.ts': 'function h({ e }: any) { return e.A5_KEY; }\nexport const v = h({ e: process.env });',
      'src/a5-arrow.ts': 'const h = ({ e }: any) => e.A5_ARROW_KEY;\nexport const v = h({ e: process.env });',
      'src/a6.ts': 'function h(opts: any) { const { e } = opts; return e.A6_KEY; }\nexport const v = h({ e: process.env });',
      'src/a7.ts': 'class S { constructor(private readonly cfg: any) {} m() { return this.cfg.env.A7_KEY; } }\nexport const v = new S({ env: process.env }).m();',
      'src/a8.ts': 'class Config { readonly env = process.env; }\nclass Service { constructor(private readonly config: Config) {} m() { return this.config.env.A8_KEY; } }\nexport const v = new Service(new Config()).m();',
      'src/a8b.ts': 'export class Config2 { readonly env = process.env; }\nexport class Service2 { constructor(private readonly config: Config2) {} m() { return this.config.env.A8B_KEY; } }',
      'src/a9.ts': 'function g() { return process.env; }\nexport function f() { const e = g(); const copied = { ...e }; return copied.A9_KEY; }',
    });
    expect(result.keys).toEqual([
      { key: 'A1_KEY', sites: [{ file: 'src/a1.ts', line: 3 }] },
      { key: 'A2_KEY', sites: [{ file: 'src/a2.ts', line: 1 }] },
      { key: 'A3_KEY', sites: [{ file: 'src/a3.ts', line: 2 }] },
      { key: 'A4_KEY', sites: [{ file: 'src/a4.ts', line: 2 }] },
      { key: 'A5_ARROW_KEY', sites: [{ file: 'src/a5-arrow.ts', line: 1 }] },
      { key: 'A5_KEY', sites: [{ file: 'src/a5.ts', line: 1 }] },
      { key: 'A6_KEY', sites: [{ file: 'src/a6.ts', line: 1 }] },
      { key: 'A7_KEY', sites: [{ file: 'src/a7.ts', line: 1 }] },
      { key: 'A8B_KEY', sites: [{ file: 'src/a8b.ts', line: 2 }] },
      { key: 'A8_KEY', sites: [{ file: 'src/a8.ts', line: 2 }] },
      { key: 'A9_KEY', sites: [{ file: 'src/a9.ts', line: 2 }] },
      { key: 'B3F_KEY', sites: [{ file: 'src/b3f.ts', line: 2 }] },
      { key: 'B3N_KEY', sites: [{ file: 'src/b3n.ts', line: 2 }] },
      { key: 'B3_KEY', sites: [{ file: 'src/b3.ts', line: 2 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('does not forward scalar environment values as environment objects', () => {
    const result = scanFiles({
      'src/app.ts': [
        "import { ConfigModule } from '@nestjs/config';",
        "import { validate } from './validate';",
        'ConfigModule.forRoot({ validate });',
      ].join('\n'),
      'src/validate.ts': [
        'function isMissing(value: unknown) { return String(value).trim() === ""; }',
        'export function validate(config: Record<string, unknown>) { return isMissing(config["PORT"]); }',
      ].join('\n'),
    });
    expect(result.keys).toEqual([{ key: 'PORT', sites: [{ file: 'src/validate.ts', line: 2 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('keeps scalar env property values from becoming env objects in helper parameters', () => {
    const result = scanFiles({
      'src/app.ts': [
        "import { ConfigModule } from '@nestjs/config';",
        "import { validate } from './validate';",
        'ConfigModule.forRoot({ validate });',
      ].join('\n'),
      'src/validate.ts': [
        'const HINTS = { PORT: { required: true, format: true } };',
        'function isMissing(value: unknown) { return value === undefined || String(value).trim() === ""; }',
        'function violatesFormat(value: string) { return !/^\\d+$/.test(value); }',
        'export function validate(config: Record<string, unknown>) {',
        '  const invalid: string[] = [];',
        '  for (const [key, hint] of Object.entries(HINTS)) {',
        '    const value = config[key];',
        '    if (!hint.format || isMissing(value)) continue;',
        '    if (violatesFormat(String(value))) invalid.push(key);',
        '  }',
        '  return invalid;',
        '}',
      ].join('\n'),
    });
    expect(result.unknownReads).toEqual([]);
    expect(result.keys).toEqual([{ key: 'PORT', sites: [{ file: 'src/validate.ts', line: 7 }] }]);
  });

  it('resolves env keys selected from mutable typed provider catalogs', () => {
    const result = scanFiles({
      'src/providers.ts': [
        'export interface ProviderDef { key: string; envKey?: string; label: string }',
        "export type ProviderKey = 'email' | 'openai' | 'apify';",
        'export const PROVIDERS: ProviderDef[] = [',
        "  { key: 'email', label: 'Email' },",
        "  { key: 'apify', label: 'Apify', envKey: 'APIFY_TOKEN' },",
        "  { key: 'openai', label: 'OpenAI', envKey: 'OPENAI_API_KEY' },",
        '];',
      ].join('\n'),
      'src/service.ts': [
        "import { PROVIDERS } from './providers';",
        "import type { ProviderKey } from './providers';",
        'export class Service {',
        'private workspaceId = "workspace";',
        'private integrations = { findOne: async (_options: unknown) => null, find: async (_options: unknown) => [] };',
        'async getCredential(key: ProviderKey, workspaceId?: string) {',
        '  const provider = PROVIDERS.find((p) => p.key === key);',
        '  const platformSecret = provider?.envKey ? process.env[provider.envKey]?.trim() : undefined;',
        '  if (provider?.platformOnly) return platformSecret ? { secret: platformSecret, source: "platform" } : null;',
        '  const wsId = workspaceId ?? this.workspaceId;',
        '  await this.integrations.findOne({ where: { workspaceId: wsId, key, status: "connected" } });',
        '  return platformSecret;',
        '}',
        'async listCredentials(key: ProviderKey) {',
        '  const provider = PROVIDERS.find((candidate) => candidate.key === key);',
        '  if (!provider) return [];',
        '  const credentials: Array<{ secret: string; source: "workspace" | "platform" }> = [];',
        '  const seenSecrets = new Set<string>();',
        '  const platformSecret = provider.envKey ? process.env[provider.envKey]?.trim() : undefined;',
        '  if (platformSecret) { credentials.push({ secret: platformSecret, source: "platform" }); seenSecrets.add(platformSecret); }',
        '  if (provider.platformOnly) return credentials;',
        '  await this.integrations.find({ where: { key, status: "connected" } });',
        '  return credentials;',
        '}',
        '}',
      ].join('\n'),
    });
    expect(result.keys).toEqual([
      { key: 'APIFY_TOKEN', sites: [{ file: 'src/service.ts', line: 8 }, { file: 'src/service.ts', line: 19 }] },
      { key: 'OPENAI_API_KEY', sites: [{ file: 'src/service.ts', line: 8 }, { file: 'src/service.ts', line: 19 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('reports environment values hidden in escaping containers', () => {
    const files: Record<string, string> = {};
    for (let i = 1; i <= 7; i++) {
      const statements = [
        'declare function unknownFn(v: unknown): void;',
        'unknownFn({ e: process.env });',
      ];
      if (i === 2) statements[1] = 'const o = { e: process.env }; unknownFn(o);';
      if (i === 3) statements[0] = 'export const exported = { e: process.env };';
      if (i === 4) statements[0] = 'export default { runtimeEnv: process.env };';
      if (i === 5) statements[1] = 'unknownFn([process.env]);';
      if (i === 6) statements[1] = 'const arr = [process.env]; unknownFn(arr);';
      if (i === 7) statements[1] = "const m = new Map([['e', process.env]]); unknownFn(m);";
      files[`src/c${i}.ts`] = statements.join('\n');
    }
    const result = scanFiles(files);
    for (let i = 1; i <= 7; i++) {
      expect(result.unknownReads.some((site) => site.file === `src/c${i}.ts`)).toBe(true);
    }
  });

  it('matches TypeScript configuration and package import resolution rules', () => {
    const m1Files = {
      'tsconfig.base.json': '{ "compilerOptions": { "strict": true } }',
      'packages/app/tsconfig.json': '{ "extends": "../../tsconfig.base.json", "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',
      'packages/app/src/lib/env.ts': 'export const env = process.env;',
      'packages/app/src/use/u.ts': "import { env } from '@/lib/env';\nexport const x = env.MONO_KEY;",
    };
    expect(scanFiles(m1Files, ['packages/app/src']).keys).toEqual([
      { key: 'MONO_KEY', sites: [{ file: 'packages/app/src/use/u.ts', line: 2 }] },
    ]);
    expect(scanFiles(m1Files, ['src'], 'packages/app').keys).toEqual([
      { key: 'MONO_KEY', sites: [{ file: 'src/use/u.ts', line: 2 }] },
    ]);

    const m2 = scanFiles({
      'tsconfig.json': '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }',
      'tsconfig.app.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"] } }, "include": ["./src/**/*.ts"] }',
      'src/lib/env.ts': 'export const env = process.env;',
      'src/use/u.ts': "import { env } from '@/lib/env';\nexport const x = env.DOT_INCLUDE_KEY;",
    });
    expect(m2.keys).toEqual([{ key: 'DOT_INCLUDE_KEY', sites: [{ file: 'src/use/u.ts', line: 2 }] }]);

    const m5Files = {
      'tsconfig.json': '{ "compilerOptions": { "baseUrl": "." } }',
      'packages/app/tsconfig.json': '{ "extends": "../../tsconfig.json", "compilerOptions": { "paths": { "@app/*": ["packages/app/src/*"] } } }',
      'packages/app/src/lib/env.ts': 'export const env = process.env;',
      'packages/app/src/use/u.ts': "import { env } from '@app/lib/env';\nexport const x = env.M5_KEY;",
    };
    expect(scanFiles(m5Files, ['packages/app/src']).keys).toEqual([
      { key: 'M5_KEY', sites: [{ file: 'packages/app/src/use/u.ts', line: 2 }] },
    ]);

    const m7 = scanFiles({
      'tsconfig.json': '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }, { "path": "./tsconfig.node.json" }] }',
      'tsconfig.app.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"] } }, "include": ["src"] }',
      'tsconfig.node.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./nowhere/*"] } }, "files": ["vite.config.ts"] }',
      'src/lib/env.ts': 'export const env = process.env;',
      'src/use/u.ts': "import { env } from '@/lib/env';\nexport const x = env.M7_KEY;",
    });
    expect(m7.keys).toEqual([{ key: 'M7_KEY', sites: [{ file: 'src/use/u.ts', line: 2 }] }]);

    const includeAndFiles = scanFiles({
      'tsconfig.json': '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }, { "path": "./tsconfig.node.json" }] }',
      'tsconfig.app.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"] } }, "include": ["./elsewhere/**/*.ts"], "files": ["src/use/u.ts"] }',
      'tsconfig.node.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./nowhere/*"] } }, "files": ["vite.config.ts"] }',
      'src/lib/env.ts': 'export const env = process.env;',
      'src/use/u.ts': "import { env } from '@/lib/env';\nexport const x = env.INCLUDE_AND_FILES_KEY;",
    });
    expect(includeAndFiles.keys).toEqual([
      { key: 'INCLUDE_AND_FILES_KEY', sites: [{ file: 'src/use/u.ts', line: 2 }] },
    ]);

    const inheritedPaths = scanFiles({
      'tsconfig.json': '{ "compilerOptions": { "baseUrl": "packages/app", "paths": { "@app/*": ["fallback/*"], "@root/*": ["src/*"] } } }',
      'packages/app/tsconfig.json': '{ "extends": "../../tsconfig.json", "compilerOptions": { "paths": { "@app/*": ["src/*"] } } }',
      'packages/app/src/env.ts': 'export const env = process.env;',
      'packages/app/src/use/u.ts': [
        "import { env } from '@app/env';",
        "import { env as inherited } from '@root/env';",
        'export const x = env.CHILD_PATHS_KEY + inherited.INHERITED_PATH_LEAK;',
      ].join('\n'),
    }, ['src'], 'packages/app');
    expect(inheritedPaths.keys).toEqual([{ key: 'CHILD_PATHS_KEY', sites: [{ file: 'src/use/u.ts', line: 3 }] }]);

    const packageImports = scanFiles({
      'package.json': JSON.stringify({ imports: {
        '#lib/*': './wrong/*.js',
        '#lib/env': './src/exact.ts',
        '#pkg/*/env': './src/long-*/env.js',
        '#pkg/*': './src/short-*.js',
      } }),
      'src/exact.ts': 'export const env = process.env;',
      'src/wrong/env.ts': 'export const env = process.env;',
      'src/long-a/env.ts': 'export const env = process.env;',
      'src/short-a/env.ts': 'export const env = process.env;',
      'src/use/u.ts': "import { env } from '#lib/env';\nimport { env as longer } from '#pkg/a/env';\nexport const x = env.PKG_EXACT_KEY + longer.PKG_LONG_KEY;",
    });
    expect(packageImports.keys).toEqual([
      { key: 'PKG_EXACT_KEY', sites: [{ file: 'src/use/u.ts', line: 3 }] },
      { key: 'PKG_LONG_KEY', sites: [{ file: 'src/use/u.ts', line: 3 }] },
    ]);
  });
});
