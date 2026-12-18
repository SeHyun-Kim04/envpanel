import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Project } from '../src/project';
import { runScan } from '../src/scan';
import type { EnvConfig, EnvScanResult } from '../src/types';

function scanFiles(files: Record<string, string>, scan: EnvConfig['scan'] = {}, projectRoot = ''): EnvScanResult {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-resolve-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(root, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content, 'utf8');
    }
    const run = (parseAll: boolean, reference = false) => {
      const fallbackSites: Array<{ file: string; line: number; key: string }> = [];
      const unaccountedSites: Array<{ file: string; line: number; text: string }> = [];
      const filterMisses: Array<{ file: string; line: number; text: string }> = [];
      const result = runScan(new Project({ fields: {}, scan }), { rootDir: projectRoot ? path.join(root, projectRoot) : root }, {
        parseAll,
        reference,
        onFallback: (site) => fallbackSites.push(site),
        onUnaccounted: (site) => unaccountedSites.push(site),
        onFilterMiss: (site) => filterMisses.push(site),
      });
      expect(fallbackSites).toEqual([]);
      expect(unaccountedSites).toEqual([]);
      expect(filterMisses).toEqual([]);
      return result;
    };
    const result = run(false);
    const complete = run(true);
    const reference = run(false, true);
    const comparable = ({ keys, unknownReads, unreadFiles }: EnvScanResult) => ({ keys, unknownReads, unreadFiles });
    expect(comparable(result)).toEqual(comparable(complete));
    expect(comparable(result)).toEqual(comparable(reference));
    return result;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe('environment scan value resolution', () => {
  it('does not filter env sources recovered through namespace imports and nested destructuring', () => {
    const result = scanFiles({
      'src/c6.ts': 'export const env6 = process.env;',
      'src/v06.ts': [
        "import * as c6 from './c6';",
        'const { env6 } = c6;',
        'export const v = env6.V06_KEY;',
      ].join('\n'),
      'src/cfg12.ts': 'export const env12 = process.env;',
      'src/u12.ts': [
        "export async function u12() { const { env12 } = await import('./cfg12'); return env12.U12_KEY; }",
      ].join('\n'),
      'src/w04.ts': [
        'const o = { env: process.env };',
        'const { env: { W04_A }, env: e2 } = o;',
        'export const v = [W04_A, e2.W04_B];',
      ].join('\n'),
      'src/w06.ts': [
        'const o = { env: process.env };',
        'const { env: { W06_A, ...rest } } = o;',
        'export const v = [W06_A, rest.W06_B];',
      ].join('\n'),
    });

    expect(result.keys).toContainEqual({ key: 'V06_KEY', sites: [{ file: 'src/v06.ts', line: 3 }] });
    expect(result.keys).toContainEqual({ key: 'U12_KEY', sites: [{ file: 'src/u12.ts', line: 1 }] });
    expect(result.keys).toContainEqual({ key: 'W04_B', sites: [{ file: 'src/w04.ts', line: 3 }] });
    expect(result.keys).toContainEqual({ key: 'W06_B', sites: [{ file: 'src/w06.ts', line: 3 }] });
    expect(result.unknownReads).toEqual([]);
  });

  it('follows imported interface inheritance and typeof value aliases without looping on type cycles', () => {
    const result = scanFiles({
      'src/types/base.ts': [
        'export interface BaseEnv extends NodeJS.ProcessEnv { BASE?: string }',
        'export type BaseQuery = typeof process.env;',
      ].join('\n'),
      'src/types/mid.ts': [
        "import type { BaseEnv, BaseQuery } from './base';",
        'export interface MidEnv extends BaseEnv {}',
        'export type MidQuery = BaseQuery;',
      ].join('\n'),
      'src/types/value.ts': 'export const env = process.env;',
      'src/types/value-type.ts': [
        "import { env } from './value';",
        'export type ValueEnv = typeof env;',
      ].join('\n'),
      'src/types/cycle-a.ts': [
        "import type { CycleB } from './cycle-b';",
        'export interface CycleA extends CycleB, NodeJS.ProcessEnv {}',
      ].join('\n'),
      'src/types/cycle-b.ts': [
        "import type { CycleA } from './cycle-a';",
        'export interface CycleB extends CycleA {}',
      ].join('\n'),
      'src/use.ts': [
        "import type { MidEnv, MidQuery } from './types/mid';",
        "import type { ValueEnv } from './types/value-type';",
        "import type { CycleA } from './types/cycle-a';",
        'export function a(e: MidEnv) { return e.IMPORTED_EXTENDS_KEY; }',
        'export function b(e: MidQuery) { return e.IMPORTED_QUERY_KEY; }',
        'export function c(e: ValueEnv) { return e.TYPEOF_IMPORTED_VALUE_KEY; }',
        'export function d(e: typeof process) { return e.env.TYPEOF_PROCESS_KEY; }',
        'export function e(e: typeof process.env) { return e.TYPEOF_PROCESS_ENV_KEY; }',
        'export function f(e: CycleA) { return e.CYCLIC_INTERFACE_KEY; }',
      ].join('\n'),
    });

    expect(result.keys).toEqual([
      { key: 'CYCLIC_INTERFACE_KEY', sites: [{ file: 'src/use.ts', line: 9 }] },
      { key: 'IMPORTED_EXTENDS_KEY', sites: [{ file: 'src/use.ts', line: 4 }] },
      { key: 'IMPORTED_QUERY_KEY', sites: [{ file: 'src/use.ts', line: 5 }] },
      { key: 'TYPEOF_IMPORTED_VALUE_KEY', sites: [{ file: 'src/use.ts', line: 6 }] },
      { key: 'TYPEOF_PROCESS_ENV_KEY', sites: [{ file: 'src/use.ts', line: 8 }] },
      { key: 'TYPEOF_PROCESS_KEY', sites: [{ file: 'src/use.ts', line: 7 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it.each([
    ['c1 mutual missing property', 'export const other = process.env.OTHER_KEY;\nclass A extends B { read() { return this.missing.CYC_KEY; } }\nclass B extends A {}\nexport const a = new A();', ['OTHER_KEY']],
    ['c2 self inheritance', 'export const other = process.env.OTHER_KEY;\nclass C extends C { r() { return this.e.CYC_SELF; } }\nexport const c = new C();', ['OTHER_KEY']],
    ['c3 constructor assignment through cycle', 'class D extends E { constructor() { super(); this.env = process.env; } read() { return this.env.CYC_D; } }\nclass E extends D {}\nexport const d = new D();', ['CYC_D']],
    ['c4 three class cycle', 'class F extends H { constructor() { super(); this.env = process.env; } read() { return this.env.CYC_F; } }\nclass G extends F {}\nclass H extends G {}\nexport const f = new F();', ['CYC_F']],
  ])('does not recurse forever for %s', (_name, source, expectedKeys) => {
    const result = scanFiles({ 'src/a.ts': source as string });
    expect(result.keys.map(({ key }) => key)).toEqual(expectedKeys);
    expect(result.keys.every(({ sites }) => sites[0]?.file === 'src/a.ts' && sites[0]?.line === 1)).toBe(true);
    expect(result.unknownReads).toEqual([]);
  });

  it('resolves paths in an extending config relative to the declaring config', () => {
    const files = {
      'tsconfig.base.json': '{ "compilerOptions": { "strict": true } }',
      'packages/app/tsconfig.json': '{ "extends": "../../tsconfig.base.json", "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',
      'packages/app/src/lib/env.ts': 'export const env = process.env;',
      'packages/app/src/use/u.ts': "import { env } from '@/lib/env';\nexport const x = env.MONO_KEY;",
    };
    const rootResult = scanFiles(files, { include: ['packages/app/src'] });
    expect(rootResult.keys).toEqual([{ key: 'MONO_KEY', sites: [{ file: 'packages/app/src/use/u.ts', line: 2 }] }]);
    expect(rootResult.unknownReads).toEqual([]);
    const appResult = scanFiles(files, { include: ['src'] }, 'packages/app');
    expect(appResult.keys).toEqual([{ key: 'MONO_KEY', sites: [{ file: 'src/use/u.ts', line: 2 }] }]);
    expect(appResult.unknownReads).toEqual([]);
  });

  it.each([
    ['m2 normalizes ./ in reference include', {
      'tsconfig.json': '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }',
      'tsconfig.app.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"] } }, "include": ["./src/**/*.ts"] }',
      'src/lib/env.ts': 'export const env = process.env;',
      'src/use/u.ts': "import { env } from '@/lib/env';\nexport const x = env.DOT_INCLUDE_KEY;",
    }, 'DOT_INCLUDE_KEY'],
    ['m5 inherits baseUrl for child paths', {
      'tsconfig.json': '{ "compilerOptions": { "baseUrl": "." } }',
      'packages/app/tsconfig.json': '{ "extends": "../../tsconfig.json", "compilerOptions": { "paths": { "@app/*": ["packages/app/src/*"] } } }',
      'packages/app/src/lib/env.ts': 'export const env = process.env;',
      'packages/app/src/use/u.ts': "import { env } from '@app/lib/env';\nexport const x = env.M5_KEY;",
    }, 'M5_KEY'],
    ['m7 ignores files-only references for unrelated files', {
      'tsconfig.json': '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }, { "path": "./tsconfig.node.json" }] }',
      'tsconfig.app.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"] } }, "include": ["src"] }',
      'tsconfig.node.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./nowhere/*"] } }, "files": ["vite.config.ts"] }',
      'src/lib/env.ts': 'export const env = process.env;',
      'src/use/u.ts': "import { env } from '@/lib/env';\nexport const x = env.M7_KEY;",
      'vite.config.ts': 'export default {}',
    }, 'M7_KEY'],
  ])('%s', (_name, files, key) => {
    const isM5 = (_name as string).startsWith('m5');
    const include = isM5 ? ['packages/app/src'] : ['src'];
    const result = scanFiles(files as Record<string, string>, { include });
    const expectedFile = isM5 ? 'packages/app/src/use/u.ts' : 'src/use/u.ts';
    expect(result.keys).toEqual([{ key: key as string, sites: [{ file: expectedFile, line: 2 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('unions conditional and lookup object values', () => {
    const result = scanFiles({ 'src/model.ts': [
      "import { ConfigService } from '@nestjs/config'",
      'class Models { constructor(private readonly configService: ConfigService) {}',
      "read(std: boolean, stage: 'plan' | 'gen') { const orderKey = std ? 'A_ORDER' : { plan: 'B_ORDER', gen: 'C_ORDER' }[stage]; this.configService.get(orderKey) }",
      '}',
    ].join('\n') });
    expect(result.keys).toEqual([
      { key: 'A_ORDER', sites: [{ file: 'src/model.ts', line: 3 }] },
      { key: 'B_ORDER', sites: [{ file: 'src/model.ts', line: 3 }] },
      { key: 'C_ORDER', sites: [{ file: 'src/model.ts', line: 3 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('follows object values through destructuring', () => {
    const result = scanFiles({ 'src/models.ts': [
      "import { ConfigService } from '@nestjs/config'",
      "function select(config: ConfigService, p: 'a' | 'b') {",
      "const models = { a: { envKey: 'A_MODEL', fallback: 'x' }, b: { envKey: 'B_MODEL', fallback: 'y' } };",
      'const { envKey, fallback } = models[p];',
      'config.get(envKey, fallback);',
      '}',
    ].join('\n') });
    expect(result.keys).toEqual([
      { key: 'A_MODEL', sites: [{ file: 'src/models.ts', line: 5 }] },
      { key: 'B_MODEL', sites: [{ file: 'src/models.ts', line: 5 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('expands a string union into a template key', () => {
    const result = scanFiles({ 'src/caption.ts': [
      "import { ConfigService } from '@nestjs/config'",
      "type CaptionProvider = 'anthropic' | 'openai'",
      'class Caption { constructor(private readonly config: ConfigService) {}',
      'getModel(provider: CaptionProvider) { const perProviderKey = \x60AI_CAPTION_${provider.toUpperCase()}_MODEL\x60; return this.config.get<string>(perProviderKey) }',
      '}',
    ].join('\n') });
    expect(result.keys).toEqual([
      { key: 'AI_CAPTION_ANTHROPIC_MODEL', sites: [{ file: 'src/caption.ts', line: 4 }] },
      { key: 'AI_CAPTION_OPENAI_MODEL', sites: [{ file: 'src/caption.ts', line: 4 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('resolves imported type aliases', () => {
    const result = scanFiles({
      'src/a.ts': "export type AiProvider = 'openai' | 'gemini'",
      'src/b.ts': [
        "import type { AiProvider } from './a'",
        'export function cred(provider: AiProvider) {',
        'const prefix = provider.toUpperCase();',
        'return process.env[\x60ADMIN_${prefix}_KEY\x60] || process.env[\x60${prefix}_KEY\x60];',
        '}',
      ].join('\n'),
    });
    expect(result.keys).toEqual([
      { key: 'ADMIN_GEMINI_KEY', sites: [{ file: 'src/b.ts', line: 4 }] },
      { key: 'ADMIN_OPENAI_KEY', sites: [{ file: 'src/b.ts', line: 4 }] },
      { key: 'GEMINI_KEY', sites: [{ file: 'src/b.ts', line: 4 }] },
      { key: 'OPENAI_KEY', sites: [{ file: 'src/b.ts', line: 4 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('resolves enum unions and catalog values across files', () => {
    const result = scanFiles({
      'src/model-types.ts': "export enum E { QNA = 'QNA', CHAT = 'CHAT' }",
      'src/models.ts': [
        "import { E } from './model-types'",
        "type T = E | 'X_OCR'",
        "const CATALOG: Record<T, { tier: 'DIALOG' | 'OCR'; legacyEnv?: string[] }> = {",
        "[E.QNA]: { tier: 'DIALOG' },",
        "[E.CHAT]: { tier: 'DIALOG', legacyEnv: ['OLD_CHAT_MODEL'] },",
        "X_OCR: { tier: 'OCR' },",
        '}',
        'export function resolveModel(type: T) {',
        'const entry = CATALOG[type];',
        'const legacy = entry.legacyEnv?.map((key) => process.env[key]).find(Boolean);',
        'const byType = process.env[\x60AI_MODEL_${type}\x60];',
        'const byTier = process.env[\x60AI_MODEL_TIER_${entry.tier}\x60];',
        'return legacy || byType || byTier;',
        '}',
      ].join('\n'),
    });
    expect(result.keys).toEqual([
      { key: 'AI_MODEL_CHAT', sites: [{ file: 'src/models.ts', line: 11 }] },
      { key: 'AI_MODEL_QNA', sites: [{ file: 'src/models.ts', line: 11 }] },
      { key: 'AI_MODEL_TIER_DIALOG', sites: [{ file: 'src/models.ts', line: 12 }] },
      { key: 'AI_MODEL_TIER_OCR', sites: [{ file: 'src/models.ts', line: 12 }] },
      { key: 'AI_MODEL_X_OCR', sites: [{ file: 'src/models.ts', line: 11 }] },
      { key: 'OLD_CHAT_MODEL', sites: [{ file: 'src/models.ts', line: 10 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('expands a two argument wrapper at direct and repeated call sites', () => {
    const result = scanFiles({
      'src/wrap.ts': [
        "import { ConfigService } from '@nestjs/config'",
        'export function readSecret(config: ConfigService, name: string) { return config.get<string>(name) }',
      ].join('\n'),
      'src/use.ts': [
        "import { ConfigService } from '@nestjs/config'",
        "import { readSecret } from './wrap'",
        'class Use { constructor(private readonly config: ConfigService) {}',
        "run() { const NAMES = ['SLACK_REDIRECT_URI', 'GOOGLE_REDIRECT_URI']; readSecret(this.config, 'ENCRYPTION_KEY');",
        'for (const name of NAMES) readSecret(this.config, name);',
        "['GH_SECRET', 'GH_ID'].every((n) => readSecret(this.config, n) !== undefined);",
        '}',
        '}',
      ].join('\n'),
    });
    expect(result.keys).toEqual([
      { key: 'ENCRYPTION_KEY', sites: [{ file: 'src/use.ts', line: 4 }] },
      { key: 'GH_ID', sites: [{ file: 'src/use.ts', line: 6 }] },
      { key: 'GH_SECRET', sites: [{ file: 'src/use.ts', line: 6 }] },
      { key: 'GOOGLE_REDIRECT_URI', sites: [{ file: 'src/use.ts', line: 5 }] },
      { key: 'SLACK_REDIRECT_URI', sites: [{ file: 'src/use.ts', line: 5 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('resolves imported object arrays through find', () => {
    const result = scanFiles({
      'src/providers.ts': "export const PROVIDERS = [{ key: 'openai', envKey: 'OPENAI_API_KEY' }, { key: 'local' }, { key: 'gemini', envKey: 'GEMINI_API_KEY' }] as const",
      'src/service.ts': [
        "import { PROVIDERS } from './providers'",
        "declare const provider: 'openai' | 'local' | 'gemini'",
        'const envKey = PROVIDERS.find((p) => p.key === provider)?.envKey;',
        'if (envKey) process.env[envKey];',
      ].join('\n'),
    });
    expect(result.keys).toEqual([
      { key: 'GEMINI_API_KEY', sites: [{ file: 'src/service.ts', line: 4 }] },
      { key: 'OPENAI_API_KEY', sites: [{ file: 'src/service.ts', line: 4 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('resolves keys in Object.keys loops', () => {
    const result = scanFiles({ 'src/features.ts': [
      "const FEATURE_ENV_KEYS = { eval: 'AI_FEATURE_EVAL', sum: 'AI_FEATURE_SUM' } as const;",
      'for (const f of Object.keys(FEATURE_ENV_KEYS) as (keyof typeof FEATURE_ENV_KEYS)[]) {',
      'const envKey = FEATURE_ENV_KEYS[f];',
      'process.env[envKey];',
      '}',
    ].join('\n') });
    expect(result.keys).toEqual([
      { key: 'AI_FEATURE_EVAL', sites: [{ file: 'src/features.ts', line: 4 }] },
      { key: 'AI_FEATURE_SUM', sites: [{ file: 'src/features.ts', line: 4 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('resolves tsconfig aliases with comments and trailing commas', () => {
    const result = scanFiles({
      'tsconfig.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"], }, }, // alias\n }',
      'src/keys.ts': "export const KEY = 'ALIAS_KEY'",
      'src/use.ts': "import { KEY } from '@/keys'; process.env[KEY]",
    });
    expect(result.keys).toEqual([{ key: 'ALIAS_KEY', sites: [{ file: 'src/use.ts', line: 1 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('resolves class injected wrapper calls', () => {
    const result = scanFiles({
      'src/secrets.service.ts': 'export class SecretsService { require(name: string) { return process.env[name] } }',
      'src/user.ts': [
        "import { SecretsService } from './secrets.service'",
        'export class U { constructor(private readonly secrets: SecretsService) {}',
        "a() { return this.secrets.require('INJECTED_KEY') }",
        '}',
      ].join('\n'),
    });
    expect(result.keys).toEqual([{ key: 'INJECTED_KEY', sites: [{ file: 'src/user.ts', line: 3 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('stops a wrapper chain at the unresolved inner call when unused', () => {
    const result = scanFiles({ 'src/wrapper.ts': [
      'function read(n: string) { return process.env[n] }',
      'export function f(x: string) { return read(x) }',
    ].join('\n') });
    expect(result.keys).toEqual([]);
    expect(result.unknownReads).toEqual([{ file: 'src/wrapper.ts', line: 2, text: 'read(x)' }]);
  });

  it('reports a parse failure and continues scanning', () => {
    const result = scanFiles({
      'src/bad.ts': 'process.env.X; const a = {{id}};',
      'src/unused-bad.ts': 'const a = {{id}};',
      'src/ok.ts': 'process.env.OK_KEY',
    });
    expect(result.keys).toEqual([{ key: 'OK_KEY', sites: [{ file: 'src/ok.ts', line: 1 }] }]);
    expect(result.unreadFiles).toEqual([{ file: 'src/bad.ts', line: 1, message: expect.any(String) }]);
    expect(result.unknownReads).toEqual([]);
    expect(result).toMatchObject({ fileCount: 3 });
  });

  it('keeps partial keys and reports their unresolved branch', () => {
    const result = scanFiles({ 'src/partial.ts': "declare function f(): string; declare const c: boolean; process.env[c ? 'PART_KEY' : f()]" });
    expect(result.keys).toEqual([{ key: 'PART_KEY', sites: [{ file: 'src/partial.ts', line: 1 }] }]);
    expect(result.unknownReads).toEqual([{ file: 'src/partial.ts', line: 1, text: "process.env[c ? 'PART_KEY' : f()]" }]);
  });

  it('rejects reassigned and mutated key sources', () => {
    const result = scanFiles({ 'src/changed.ts': [
      "let k = 'A_KEY'; k = other(); process.env[k];",
      "const m: Record<string, string> = {}; m.a = 'B_KEY'; process.env[m[x]];",
    ].join('\n') });
    expect(result.keys).toEqual([]);
    expect(result.unknownReads).toEqual([
      { file: 'src/changed.ts', line: 1, text: 'process.env[k]' },
      { file: 'src/changed.ts', line: 2, text: 'process.env[m[x]]' },
    ]);
  });

  it('resolves imported constants for ConfigService calls', () => {
    const result = scanFiles({
      'src/keys.ts': "export const R2_ENV = 'R2_LEGACY_PUBLIC_URLS'",
      'src/use.ts': [
        "import { ConfigService } from '@nestjs/config'",
        "import { R2_ENV } from './keys'",
        'export function config(config: ConfigService) { return config.get<string>(R2_ENV) }',
      ].join('\n'),
    });
    expect(result.keys).toEqual([{ key: 'R2_LEGACY_PUBLIC_URLS', sites: [{ file: 'src/use.ts', line: 3 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('keeps configured calls optional for untyped receivers', () => {
    const plain = scanFiles({ 'src/use.ts': "this.configService.get('A')" });
    expect(plain.keys).toEqual([]);
    expect(plain.unknownReads).toEqual([]);
    const configured = scanFiles({ 'src/use.ts': "this.configService.get('A')" }, { calls: ['configService.get'] });
    expect(configured.keys).toEqual([{ key: 'A', sites: [{ file: 'src/use.ts', line: 1 }] }]);
    expect(configured.unknownReads).toEqual([]);
  });

  it('recognizes ConfigService values returned by application container lookups', () => {
    const result = scanFiles({ 'src/config.ts': [
      "import { ConfigService } from '@nestjs/config'",
      'declare const app: { get<T>(token: unknown): T }',
      'const configService = app.get(ConfigService);',
      "configService.get<number>('PORT', 3000);",
    ].join('\n') });
    expect(result.keys).toEqual([{ key: 'PORT', sites: [{ file: 'src/config.ts', line: 4 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('handles optional ConfigService calls and ignores path keys', () => {
    const result = scanFiles({ 'src/config.ts': [
      "import { ConfigService } from '@nestjs/config'",
      'declare const config: ConfigService;',
      "config?.get<number>('webhook.interval', 180);",
      "config?.get<boolean>('a.b', false);",
      "config?.get('OPT_KEY');",
    ].join('\n') });
    expect(result.keys).toEqual([{ key: 'OPT_KEY', sites: [{ file: 'src/config.ts', line: 5 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('uses a process.env default for a typed parameter', () => {
    const result = scanFiles({ 'src/config.ts': [
      'export function build(env: NodeJS.ProcessEnv = process.env) {',
      '  return env.DB_HOST',
      '}',
    ].join('\n') });
    expect(result.keys).toEqual([{ key: 'DB_HOST', sites: [{ file: 'src/config.ts', line: 2 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('does not treat Object.assign writes into process.env as reads', () => {
    const result = scanFiles({ 'src/config.ts': 'Object.assign(process.env, parsed)' });
    expect(result.keys).toEqual([]);
    expect(result.unknownReads).toEqual([]);
  });

  it('reports a dynamic read from a reassigned environment alias', () => {
    const result = scanFiles({ 'src/config.ts': [
      'let env = process.env;',
      'if (condition) env = {}',
      'env[name]',
    ].join('\n') });
    expect(result.keys).toEqual([]);
    expect(result.unknownReads).toEqual([{ file: 'src/config.ts', line: 3, text: 'env[name]' }]);
  });

  it('resolves an abstract config key through concrete subclasses', () => {
    const result = scanFiles({ 'src/config.ts': [
      "import { ConfigService } from '@nestjs/config'",
      'abstract class Base {',
      '  protected abstract readonly configKey: string;',
      '  constructor(protected readonly config: ConfigService) {}',
      '  limit() { return this.config.get<number>(this.configKey) }',
      '}',
      "class A extends Base { protected readonly configKey = 'A_LIMIT' }",
      "class B extends Base { protected readonly configKey = 'B_LIMIT' }",
    ].join('\n') });
    expect(result.keys).toEqual([
      { key: 'A_LIMIT', sites: [{ file: 'src/config.ts', line: 5 }] },
      { key: 'B_LIMIT', sites: [{ file: 'src/config.ts', line: 5 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('uses ConfigService factory injection positions', () => {
    const result = scanFiles({ 'src/provider.ts': [
      "import { ConfigService } from '@nestjs/config'",
      "const provider = { inject: [ConfigService], useFactory: (config) => config.get('DB_URL') };",
    ].join('\n') });
    expect(result.keys).toEqual([{ key: 'DB_URL', sites: [{ file: 'src/provider.ts', line: 2 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('follows an environment object through two user function parameters', () => {
    const result = scanFiles({ 'src/use.ts': [
      'function a(e: any) { return b(e) }',
      'function b(x: any) { return x.TWO_KEY }',
      'a(process.env);',
    ].join('\n') });
    expect(result.keys).toEqual([{ key: 'TWO_KEY', sites: [{ file: 'src/use.ts', line: 2 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('follows an exported environment alias into another module', () => {
    const result = scanFiles({
      'src/source.ts': 'const envAlias = process.env; export { envAlias as runtimeEnv }',
      'src/use.ts': "import { runtimeEnv } from './source'; runtimeEnv.EXPORTED_KEY",
    });
    expect(result.keys).toEqual([{ key: 'EXPORTED_KEY', sites: [{ file: 'src/use.ts', line: 1 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('treats a Nest configuration validator return as consumed by the framework', () => {
    const result = scanFiles({
      'src/app.module.ts': [
        "import { ConfigModule } from '@nestjs/config';",
        "import { validateEnv } from './validate';",
        'ConfigModule.forRoot({ validate: validateEnv });',
      ].join('\n'),
      'src/validate.ts': [
        'export function validateEnv(config: Record<string, string | undefined>) {',
        '  return config;',
        '}',
      ].join('\n'),
    });
    expect(result.keys).toEqual([]);
    expect(result.unknownReads).toEqual([]);
  });

  it('follows an imported function returning the environment object', () => {
    const result = scanFiles({
      'src/env.ts': 'export function getEnv() { return process.env }',
      'src/use.ts': "import { getEnv } from './env'; getEnv().RET_KEY",
    });
    expect(result.keys).toEqual([{ key: 'RET_KEY', sites: [{ file: 'src/use.ts', line: 1 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('reports an environment object passed to an unresolved function once', () => {
    const result = scanFiles({ 'src/use.ts': 'opaqueExternal(process.env)' });
    expect(result.unknownReads).toEqual([{ file: 'src/use.ts', line: 1, text: 'process.env' }]);
  });

  it('finds calls to imported wrappers without source tokens in caller files', () => {
    const result = scanFiles({
      'src/wrap.ts': 'export function numberEnv(k: string) { return Number(process.env[k]) }',
      'src/use.ts': [
        "import { numberEnv } from './wrap'; numberEnv('USE_KEY')",
        "import { numberEnv as n } from './wrap'; n('ALIAS_KEY')",
        "import * as w from './wrap'; w.numberEnv('NS_KEY')",
      ].join('\n'),
    });
    expect(result.keys).toEqual([
      { key: 'ALIAS_KEY', sites: [{ file: 'src/use.ts', line: 2 }] },
      { key: 'NS_KEY', sites: [{ file: 'src/use.ts', line: 3 }] },
      { key: 'USE_KEY', sites: [{ file: 'src/use.ts', line: 1 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('finds calls to an injected class method wrapper across files', () => {
    const result = scanFiles({
      'src/secrets.service.ts': 'export class SecretsService { require(name: string) { return process.env[name] } }',
      'src/user.ts': [
        "import { SecretsService } from './secrets.service'",
        'export class User { constructor(private readonly secrets: SecretsService) {}',
        "read() { return this.secrets.require('INJ_KEY') }",
        '}',
      ].join('\n'),
    });
    expect(result.keys).toEqual([{ key: 'INJ_KEY', sites: [{ file: 'src/user.ts', line: 3 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('finds importers of an exported environment alias by its export name', () => {
    const result = scanFiles({
      'src/a.ts': 'export const env = process.env',
      'src/b.ts': "import { env } from './a'; env.ALIAS_ENV_KEY",
    });
    expect(result.keys).toEqual([{ key: 'ALIAS_ENV_KEY', sites: [{ file: 'src/b.ts', line: 1 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('finds importers of a function that returns the environment object', () => {
    const result = scanFiles({
      'src/a.ts': 'export function getEnv() { return process.env }',
      'src/b.ts': "import { getEnv } from './a'; getEnv().RET2_KEY",
    });
    expect(result.keys).toEqual([{ key: 'RET2_KEY', sites: [{ file: 'src/b.ts', line: 1 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('finds an untyped imported function receiving process.env', () => {
    const result = scanFiles({
      'src/lib.ts': 'export function readA(e: any) { return e.PASSED_KEY }',
      'src/main.ts': "import { readA } from './lib'; readA(process.env)",
    });
    expect(result.keys).toEqual([{ key: 'PASSED_KEY', sites: [{ file: 'src/lib.ts', line: 1 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('reports an environment alias passed to an unknown function from an untyped parameter', () => {
    const result = scanFiles({
      'src/lib.ts': 'export function pass(e: any) { opaqueExternal(e) }',
      'src/main.ts': "import { pass } from './lib'; pass(process.env)",
    });
    expect(result.unknownReads).toEqual([{ file: 'src/lib.ts', line: 1, text: 'e' }]);
  });

  it('resolves imported key constants and re-exports from tokenless files', () => {
    const result = scanFiles({
      'src/keys.ts': "export const K = 'CONST_FILE_KEY'",
      'src/alias.ts': "export { K as RK } from './keys'",
      'src/use.ts': "import { RK } from './alias'; process.env[RK]",
    });
    expect(result.keys).toEqual([{ key: 'CONST_FILE_KEY', sites: [{ file: 'src/use.ts', line: 1 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('finds subclasses in files without ConfigService tokens', () => {
    const result = scanFiles({
      'src/base.ts': [
        "import { ConfigService } from '@nestjs/config'",
        'export abstract class Base { protected abstract readonly configKey: string;',
        'constructor(protected readonly config: ConfigService) {}',
        'limit() { return this.config.get<number>(this.configKey) }',
        '}',
      ].join('\n'),
      'src/children.ts': [
        "import { Base } from './base'",
        "export class A extends Base { protected readonly configKey = 'A_LIMIT' }",
        "export class B extends Base { protected readonly configKey = 'B_LIMIT' }",
      ].join('\n'),
    });
    expect(result.keys).toEqual([
      { key: 'A_LIMIT', sites: [{ file: 'src/base.ts', line: 4 }] },
      { key: 'B_LIMIT', sites: [{ file: 'src/base.ts', line: 4 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('parses callers selected by configured call names', () => {
    const result = scanFiles({
      'src/use.ts': "registry.lookup('CALL_NAME_KEY')",
      'src/unused.ts': 'const value = 1',
    }, { calls: ['registry.lookup'] });
    expect(result.keys).toEqual([{ key: 'CALL_NAME_KEY', sites: [{ file: 'src/use.ts', line: 1 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('keeps environment parameter defaults even when callers pass other values', () => {
    const result = scanFiles({
      'src/flags.ts': [
        'export function flags(_id: string, env: Readonly<Record<string, string | undefined>> = process.env) {',
        "  return env.DEFAULT_PARAM_KEY === 'true';",
        '}',
        'export function loadEnv(source: Record<string, string | undefined> = process.env) {',
        '  return schema.safeParse(source);',
        '}',
        'export function noCallers(env = process.env) {',
        '  return env.NO_CALLER_KEY;',
        '}',
        'declare const schema: { safeParse(v: unknown): unknown };',
      ].join('\n'),
      'src/use.ts': [
        "import { flags, loadEnv } from './flags';",
        "export const f = flags('x');",
        "export const g = flags('y', {});",
        'export const e = loadEnv();',
      ].join('\n'),
    });
    expect(result.keys).toEqual([
      { key: 'DEFAULT_PARAM_KEY', sites: [{ file: 'src/flags.ts', line: 2 }] },
      { key: 'NO_CALLER_KEY', sites: [{ file: 'src/flags.ts', line: 8 }] },
    ]);
    expect(result.unknownReads).toEqual([{ file: 'src/flags.ts', line: 5, text: 'source' }]);
  });

  it('follows function values through imports, exports, aliases, callbacks, and object properties', () => {
    const result = scanFiles({
      'src/lib/env.ts': 'export default function readVar(k: string) { return process.env[k]; }',
      'src/use/a.ts': [
        "import rv from '../lib/env';",
        "export const x = rv('DEF_KEY');",
      ].join('\n'),
      'src/lib/env2.ts': [
        'export function readVar2(k: string) { return process.env[k]; }',
        'export function readVar3(k: string) { return process.env[k]; }',
      ].join('\n'),
      'src/use/b.ts': [
        "import * as e from '../lib/env2';",
        "export const xs = ['NS_A', 'NS_B'].map(e.readVar2);",
        "export const one = e.readVar2('NS_CALL');",
      ].join('\n'),
      'src/lib/index.ts': "export { readVar3 as getVar } from './env2';",
      'src/use/c.ts': ["import { getVar } from '../lib';", "export const y = getVar('RE_KEY');"].join('\n'),
      'src/lib/vars.ts': 'export default process.env;',
      'src/use/d.ts': ["import vars from '../lib/vars';", 'export const z = vars.DEFAULT_ALIAS_KEY;'].join('\n'),
      'src/lib/secrets.ts': 'export class SecretsService { require(name: string) { const v = process.env[name]; if (!v) throw new Error(name); return v; } }',
      'src/use/e.ts': [
        "import { SecretsService } from '../lib/secrets';",
        'export class Mailer {',
        '  constructor(private readonly s: SecretsService) {}',
        "  key() { return this.s.require('INJ2_KEY'); }",
        '}',
      ].join('\n'),
      'src/lib/alias.ts': "import { readVar2 } from './env2'; export const reader = readVar2;",
      'src/use/f.ts': ["import { reader } from '../lib/alias';", "export const w = reader('ALIASED_FN_KEY');"].join('\n'),
      'src/lib/cfg.ts': 'export const env = { get(k: string) { return process.env[k]; } };',
      'src/use/g.ts': ["import { env } from '../lib/cfg';", "export const v = env.get('OBJ_KEY');"].join('\n'),
      'src/use/h.ts': [
        "const helpers = require('../lib/env2');",
        "const { readVar3: r3 } = require('../lib/env2');",
        "export const u = helpers.readVar3('CJS_KEY') + r3('CJS_DESTRUCT_KEY');",
      ].join('\n'),
    });
    expect(result.keys).toEqual([
      { key: 'ALIASED_FN_KEY', sites: [{ file: 'src/use/f.ts', line: 2 }] },
      { key: 'CJS_DESTRUCT_KEY', sites: [{ file: 'src/use/h.ts', line: 3 }] },
      { key: 'CJS_KEY', sites: [{ file: 'src/use/h.ts', line: 3 }] },
      { key: 'DEFAULT_ALIAS_KEY', sites: [{ file: 'src/use/d.ts', line: 2 }] },
      { key: 'DEF_KEY', sites: [{ file: 'src/use/a.ts', line: 2 }] },
      { key: 'INJ2_KEY', sites: [{ file: 'src/use/e.ts', line: 4 }] },
      { key: 'NS_A', sites: [{ file: 'src/use/b.ts', line: 2 }] },
      { key: 'NS_B', sites: [{ file: 'src/use/b.ts', line: 2 }] },
      { key: 'NS_CALL', sites: [{ file: 'src/use/b.ts', line: 3 }] },
      { key: 'OBJ_KEY', sites: [{ file: 'src/use/g.ts', line: 2 }] },
      { key: 'RE_KEY', sites: [{ file: 'src/use/c.ts', line: 2 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('does not count type names or non-reading environment object checks as reads', () => {
    const result = scanFiles({
      'src/use.ts': [
        'export const three = () => {',
        '  const env = process.env;',
        '  type T = { env: string };',
        '  return env.OC_J;',
        '};',
        'export const mock = () => {',
        '  const env = (import.meta as { env?: Record<string, string | undefined> }).env;',
        "  return env?.OC_E === 'true';",
        '};',
        'const current = process.env;',
        'if (current === process.env) {}',
        'if (!current) {}',
        'if (typeof current) {}',
        'Object.assign(process.env, Object.assign({}, current));',
        'Object.keys(current);',
        'for (const key in current) void key;',
      ].join('\n'),
    });
    expect(result.keys).toEqual([
      { key: 'OC_E', sites: [{ file: 'src/use.ts', line: 8 }] },
      { key: 'OC_J', sites: [{ file: 'src/use.ts', line: 4 }] },
    ]);
    expect(result.unknownReads).toEqual([
      { file: 'src/use.ts', line: 15, text: 'current' },
      { file: 'src/use.ts', line: 16, text: 'current' },
    ]);
  });

  it('accounts for destructured sources, class and object holders, and copied env objects', () => {
    const result = scanFiles({
      'src/sources.ts': [
        "const { env: e3 } = require('process');",
        'export const d3 = e3.X_D3;',
        'export async function d7() {',
        "  const { env } = await import('node:process');",
        '  return env.X_D7;',
        '}',
      ].join('\n'),
      'src/sources.cjs': [
        "const { env } = require('node:process');",
        'module.exports = { d10: env.X_D10 };',
      ].join('\n'),
      'src/destructure.ts': [
        'export function g1({ X_B1 }: NodeJS.ProcessEnv) { return X_B1; }',
        'const h2 = ({ X_B2 }: { X_B2?: string }) => X_B2;',
        'export const r2 = h2(process.env);',
        'const { X_B3, ...rest } = process.env;',
        'export const b4 = rest.X_B4;',
        'const { env: { X_B7: renamed } } = process;',
        "export function g9({ X_B9, X_B10 = 'd' }: Record<string, string | undefined> = process.env) { return X_B9 + X_B10; }",
        'export const g11 = ({ env: { X_B11 } }: NodeJS.Process) => X_B11;',
        'export function g12(this: void, { X_B12 }: NodeJS.ProcessEnv = process.env) { return X_B12; }',
        'export const b13 = (({ X_B13 }) => X_B13)(process.env);',
        'export function f7({ X_A7 } = process.env) { return X_A7; }',
        'export const used = [X_B3, renamed];',
      ].join('\n'),
      'src/holders.ts': [
        "import { ConfigService } from '@nestjs/config';",
        'export class A { constructor(private env = process.env) {} get() { return this.env.X_C1; } }',
        'export class B { env = process.env; read() { return this.env.X_C2; } }',
        'export class C { static env = process.env; static read() { return C.env.X_C3; } }',
        'const obj = { env: process.env };',
        'export const c4 = obj.env.X_C4;',
        'export const config = Object.freeze({ ...process.env });',
        'export const c8 = config.X_C8;',
        'export class F { private env = process.env; b() { const { X_C17 } = this.env; return X_C17; } }',
        'export const c19 = Object.freeze(process.env).X_C19;',
        "export const c14 = Object.prototype.hasOwnProperty.call(process.env, 'X_A14');",
        "export class G { constructor(private readonly config: ConfigService) {} a() { return this.config.get('X_C16'); } }",
      ].join('\n'),
    });
    expect(result.keys).toEqual([
      { key: 'X_A14', sites: [{ file: 'src/holders.ts', line: 11 }] },
      { key: 'X_A7', sites: [{ file: 'src/destructure.ts', line: 11 }] },
      { key: 'X_B1', sites: [{ file: 'src/destructure.ts', line: 1 }] },
      { key: 'X_B10', sites: [{ file: 'src/destructure.ts', line: 7 }] },
      { key: 'X_B11', sites: [{ file: 'src/destructure.ts', line: 8 }] },
      { key: 'X_B12', sites: [{ file: 'src/destructure.ts', line: 9 }] },
      { key: 'X_B13', sites: [{ file: 'src/destructure.ts', line: 10 }] },
      { key: 'X_B2', sites: [{ file: 'src/destructure.ts', line: 2 }] },
      { key: 'X_B3', sites: [{ file: 'src/destructure.ts', line: 4 }] },
      { key: 'X_B4', sites: [{ file: 'src/destructure.ts', line: 5 }] },
      { key: 'X_B7', sites: [{ file: 'src/destructure.ts', line: 6 }] },
      { key: 'X_B9', sites: [{ file: 'src/destructure.ts', line: 7 }] },
      { key: 'X_C1', sites: [{ file: 'src/holders.ts', line: 2 }] },
      { key: 'X_C16', sites: [{ file: 'src/holders.ts', line: 12 }] },
      { key: 'X_C17', sites: [{ file: 'src/holders.ts', line: 9 }] },
      { key: 'X_C19', sites: [{ file: 'src/holders.ts', line: 10 }] },
      { key: 'X_C2', sites: [{ file: 'src/holders.ts', line: 3 }] },
      { key: 'X_C3', sites: [{ file: 'src/holders.ts', line: 4 }] },
      { key: 'X_C4', sites: [{ file: 'src/holders.ts', line: 6 }] },
      { key: 'X_C8', sites: [{ file: 'src/holders.ts', line: 8 }] },
      { key: 'X_D10', sites: [{ file: 'src/sources.cjs', line: 2 }] },
      { key: 'X_D3', sites: [{ file: 'src/sources.ts', line: 2 }] },
      { key: 'X_D7', sites: [{ file: 'src/sources.ts', line: 5 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('reports environments that escape inside containers', () => {
    const result = scanFiles({
      'src/c1.ts': 'declare function unknownFn(v: unknown): void; unknownFn({ e: process.env });',
      'src/c2.ts': 'declare function unknownFn(v: unknown): void; const o = { e: process.env }; unknownFn(o);',
      'src/c3.ts': 'export const exported = { e: process.env };',
      'src/c4.ts': 'export default { runtimeEnv: process.env };',
      'src/c5.ts': 'declare function unknownFn(v: unknown): void; unknownFn([process.env]);',
      'src/c6.ts': 'declare function unknownFn(v: unknown): void; const arr = [process.env]; unknownFn(arr);',
      'src/c7.ts': "declare function unknownFn(v: unknown): void; const m = new Map([['e', process.env]]); unknownFn(m);",
    });
    const missing = ['c1.ts', 'c2.ts', 'c3.ts', 'c4.ts', 'c5.ts', 'c6.ts', 'c7.ts']
      .filter((name) => !result.unknownReads.some((site) => site.file === `src/${name}`));
    expect(missing).toEqual([]);
  });

  it('follows environment aliases stored in exported containers', () => {
    const result = scanFiles({
      'src/source.ts': 'export const exported = { e: process.env };',
      'src/use.ts': "import { exported } from './source'; exported.e.FROM_CONTAINER_KEY",
    });
    expect(result.keys).toEqual([{ key: 'FROM_CONTAINER_KEY', sites: [{ file: 'src/use.ts', line: 1 }] }]);
    expect(result.unknownReads).toEqual([]);
  });

  it('treats class fields as environment containers', () => {
    const result = scanFiles({ 'src/class-env.ts': [
      'declare function unknownFn(v: unknown): void;',
      'class EnvHolder { env = process.env; }',
      'unknownFn(new EnvHolder());',
      'const holder = new EnvHolder(); holder.env.CLASS_FIELD_KEY;',
      'class ParamHolder { constructor(private env = process.env) {} }',
      'unknownFn(new ParamHolder());',
      'const paramHolder = new ParamHolder(); paramHolder.env.PARAM_CLASS_KEY;',
    ].join('\n') });
    expect(result.keys).toEqual([
      { key: 'CLASS_FIELD_KEY', sites: [{ file: 'src/class-env.ts', line: 4 }] },
      { key: 'PARAM_CLASS_KEY', sites: [{ file: 'src/class-env.ts', line: 7 }] },
    ]);
    expect(result.unknownReads).toEqual([
      { file: 'src/class-env.ts', line: 3, text: 'new EnvHolder()' },
      { file: 'src/class-env.ts', line: 6, text: 'new ParamHolder()' },
    ]);
  });

  it('keeps environment paths inside option containers', () => {
    const result = scanFiles({
      'src/o1.mjs': [
        "import { spawn } from 'node:child_process';",
        "function run(cmd, args, { cwd, env, label } = {}) { return spawn(cmd, args, { cwd, env, stdio: 'inherit' }) && label; }",
        "run('a', [], { cwd: '/tmp', env: { ...process.env, EXTRA: '1' }, label: 'x' });",
      ].join('\n'),
      'src/o2.ts': [
        "import { spawn } from 'node:child_process';",
        'interface Opts { cwd: string; env: NodeJS.ProcessEnv; onSpawn?: (child: unknown) => void; maxBuffer: number }',
        'export function runBounded(command: string, options: Opts) {',
        "const child = spawn(command, [], { cwd: options.cwd, env: options.env });",
        'options.onSpawn?.(child);',
        'return options.maxBuffer;',
        '}',
        "runBounded('x', { cwd: '/', env: { ...process.env, A: '1' }, maxBuffer: 1 });",
      ].join('\n'),
      'src/o3.ts': [
        "function useOpts(o: { env: NodeJS.ProcessEnv; name: string }) { return o.env.O3_KEY + o.name; }",
        "export const v = useOpts({ env: process.env, name: 'n' });",
      ].join('\n'),
      'src/o4.ts': [
        "const settings = { env: process.env, mode: 'x' };",
        'export const m = settings.mode + settings.env.O4_KEY;',
        'const { mode, env } = settings;',
        'export const n = mode + env.O4_B;',
      ].join('\n'),
    });
    expect(result.keys).toEqual([
      { key: 'O3_KEY', sites: [{ file: 'src/o3.ts', line: 1 }] },
      { key: 'O4_B', sites: [{ file: 'src/o4.ts', line: 4 }] },
      { key: 'O4_KEY', sites: [{ file: 'src/o4.ts', line: 2 }] },
    ]);
    expect(result.unknownReads).toEqual([
      { file: 'src/o1.mjs', line: 2, text: expect.any(String) },
      { file: 'src/o2.ts', line: 4, text: expect.any(String) },
    ]);
    expect(result.keys.some(({ key }) => ['cwd', 'env', 'label', 'onSpawn', 'maxBuffer', 'name', 'mode'].includes(key))).toBe(false);
  });

  it('reports environment values that escape without a consumer and follows constructors and getters', () => {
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

  it('keeps fallback keys when the left side reads the environment', () => {
    const result = scanFiles({
      'src/k1.ts': "export const v = process.env[process.env.K1_NAME ?? 'K1_FALLBACK'];",
      'src/k2.ts': "export const v = process.env[process.env.K2_NAME || 'K2_FALLBACK'];",
      'src/k3.ts': "const prefix = process.env.K3_PREFIX ?? 'APP';\nexport const v = process.env[\`${prefix}_PORT\`];",
      'src/conditional.ts': "export const v = process.env[process.env.NODE_ENV === 'production' ? 'A' : 'B'];",
    });
    expect(result.keys).toEqual([
      { key: 'A', sites: [{ file: 'src/conditional.ts', line: 1 }] },
      { key: 'APP_PORT', sites: [{ file: 'src/k3.ts', line: 2 }] },
      { key: 'B', sites: [{ file: 'src/conditional.ts', line: 1 }] },
      { key: 'K1_FALLBACK', sites: [{ file: 'src/k1.ts', line: 1 }] },
      { key: 'K1_NAME', sites: [{ file: 'src/k1.ts', line: 1 }] },
      { key: 'K2_FALLBACK', sites: [{ file: 'src/k2.ts', line: 1 }] },
      { key: 'K2_NAME', sites: [{ file: 'src/k2.ts', line: 1 }] },
      { key: 'K3_PREFIX', sites: [{ file: 'src/k3.ts', line: 1 }] },
      { key: 'NODE_ENV', sites: [{ file: 'src/conditional.ts', line: 1 }] },
    ]);
    expect(result.unknownReads).toEqual([
      { file: 'src/k1.ts', line: 1, text: expect.any(String) },
      { file: 'src/k2.ts', line: 1, text: expect.any(String) },
      { file: 'src/k3.ts', line: 2, text: expect.any(String) },
    ]);
  });

  it('does not report property definition or Reflect writes as reads', () => {
    const result = scanFiles({ 'src/w1.ts': [
      "Object.defineProperty(process.env, 'W1_SET', { value: '1' });",
      "Object.defineProperties(process.env, { W1_B: { value: '2' } });",
      "Reflect.set(process.env, 'W1_C', '3');",
      "Reflect.deleteProperty(process.env, 'W1_D');",
    ].join('\n') });
    expect(result.keys).toEqual([]);
    expect(result.unknownReads).toEqual([]);
  });

  it('resolves aliases from project references, jsconfig, package imports, and nested configs', () => {
    const cases: Array<{ root: string; files: Record<string, string>; expected: Array<{ key: string; sites: Array<{ file: string; line: number }> }> }> = [
      {
        root: 'r1',
        files: {
          'r1/tsconfig.json': '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }, { "path": "./tsconfig.node.json" }] }',
          'r1/tsconfig.app.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] } }, "include": ["src"] }',
          'r1/tsconfig.node.json': '{ "compilerOptions": {}, "include": ["vite.config.ts"] }',
          'r1/src/lib/env.ts': "export const env = import.meta.env;\nexport function read(k: string) { return import.meta.env[k]; }",
          'r1/src/use/u.ts': "import { env, read } from '@/lib/env';\nexport const x = env.VITE_R1_ALIAS + read('VITE_R1_WRAP');",
        },
        expected: [
          { key: 'VITE_R1_ALIAS', sites: [{ file: 'src/use/u.ts', line: 2 }] },
          { key: 'VITE_R1_WRAP', sites: [{ file: 'src/use/u.ts', line: 2 }] },
        ],
      },
      {
        root: 'r2',
        files: {
          'r2/jsconfig.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "~/*": ["src/*"] } } }',
          'r2/src/lib/env.js': 'export const env = process.env;\nexport function read(k) { return process.env[k]; }',
          'r2/src/use/u.js': "import { env, read } from '~/lib/env';\nexport const x = env.JS_ALIAS_KEY + read('JS_WRAP_KEY');",
        },
        expected: [
          { key: 'JS_ALIAS_KEY', sites: [{ file: 'src/use/u.js', line: 2 }] },
          { key: 'JS_WRAP_KEY', sites: [{ file: 'src/use/u.js', line: 2 }] },
        ],
      },
      {
        root: 'r3',
        files: {
          'r3/package.json': '{ "name": "r3", "imports": { "#lib/*": "./src/lib/*.js", "#cfg": { "import": "./src/cfg.ts", "default": "./src/cfg.ts" } } }',
          'r3/src/lib/env.ts': 'export const env = process.env;',
          'r3/src/cfg.ts': 'export function read(k: string) { return process.env[k]; }',
          'r3/src/use/u.ts': "import { env } from '#lib/env';\nimport { read } from '#cfg';\nexport const x = env.PKG_ALIAS_KEY + read('PKG_WRAP_KEY');",
        },
        expected: [
          { key: 'PKG_ALIAS_KEY', sites: [{ file: 'src/use/u.ts', line: 3 }] },
          { key: 'PKG_WRAP_KEY', sites: [{ file: 'src/use/u.ts', line: 3 }] },
        ],
      },
      {
        root: 'r4',
        files: {
          'r4/apps/web/tsconfig.json': '{ "extends": ["./tsconfig.base.json"], "compilerOptions": { "strict": true } }',
          'r4/apps/web/tsconfig.base.json': '{ "compilerOptions": { "paths": { "@web/*": ["./src/*"] } } }',
          'r4/apps/web/src/lib/env.ts': 'export const env = process.env;',
          'r4/apps/web/src/use/u.ts': "import { env } from '@web/lib/env';\nexport const x = env.NESTED_KEY;",
        },
        expected: [{ key: 'NESTED_KEY', sites: [{ file: 'apps/web/src/use/u.ts', line: 2 }] }],
      },
    ];
    for (const item of cases) {
      const result = scanFiles(item.files, item.root === 'r4' ? { include: ['apps/web/src'] } : {}, item.root);
      expect(result.keys).toEqual(item.expected);
      expect(result.unknownReads).toEqual([]);
    }
  });

  it('treats only vite imported loadEnv calls as environment sources', () => {
    const result = scanFiles({
      'src/own.ts': [
        'export function loadEnv(source: Record<string, string | undefined> = process.env) { return { port: source.OWN_PORT }; }',
        'export const cfg = loadEnv();',
        'export const p = cfg.port;',
      ].join('\n'),
      'vite.config.ts': [
        "import { defineConfig, loadEnv } from 'vite';",
        'export default defineConfig(({ mode }) => {',
        "const env = loadEnv(mode, process.cwd(), '');",
        "return { define: { X: env.VITE_LOADENV_KEY }, server: { port: Number(env['VITE_LOADENV_PORT']) } };",
        '});',
      ].join('\n'),
    }, { include: ['src', 'vite.config.ts'] });
    expect(result.keys).toEqual([
      { key: 'OWN_PORT', sites: [{ file: 'src/own.ts', line: 1 }] },
      { key: 'VITE_LOADENV_KEY', sites: [{ file: 'vite.config.ts', line: 4 }] },
      { key: 'VITE_LOADENV_PORT', sites: [{ file: 'vite.config.ts', line: 4 }] },
    ]);
    expect(result.unknownReads).toEqual([]);
  });

  it('keeps the t21 environment probes and their escape diagnostics', () => {
    const result = scanFiles({
      'src/p01.tsx': 'declare function h(e: unknown): void;\nexport const App = () => <h1 data-env={process.env}>x</h1>;',
      'src/p02.ts': 'export const p = new Proxy(process.env, {});',
      'src/p03.ts': '(globalThis as any).ENV = process.env;',
      'src/p04.ts': "export const has = 'P04_KEY' in process.env;",
      'src/p05.ts': "Object.defineProperty(process.env, 'P05_W', { value: '1' });",
      'src/p06.ts': 'export class K { private e: NodeJS.ProcessEnv; constructor() { this.e = process.env; } get() { return this.e.P06_KEY; } }',
      'src/p07.js': 'module.exports.env = process.env;\nexports.env2 = process.env;',
      'src/p08.ts': 'export class G { get env() { return process.env; } read() { return this.env.P08_KEY; } }',
      'src/p09.ts': 'class Foo { constructor(private e: Record<string, string | undefined>) {} a() { return this.e.P09_KEY; } }\nexport const foo = new Foo(process.env);',
      'src/p10.ts': 'declare const cond: boolean;\nconst e = cond ? process.env : {} as Record<string, string>;\nexport const v = e.P10_KEY;',
      'src/p11.ts': 'let e: NodeJS.ProcessEnv;\ne = process.env;\nexport const v = e.P11_KEY;',
      'src/p12.ts': 'export function f(env = process.env) { return g(env); }\nfunction g(x: NodeJS.ProcessEnv) { return x.P12_KEY; }',
      'src/p13.ts': 'export const p = Promise.resolve(process.env).then((e) => e.P13_KEY);',
      'src/p14.ts': 'const wm = new WeakMap<object, NodeJS.ProcessEnv>();\nwm.set(globalThis, process.env);\nexport const v = wm.get(globalThis)?.P14_KEY;',
      'src/p15.ts': "export const entries = Object.entries(process.env).filter(([k]) => k.startsWith('P15_'));",
      'src/p16.ts': 'export const s = JSON.stringify(process.env);',
      'src/p17.ts': "import { spawn } from 'node:child_process';\nspawn('x', [], { env: { ...process.env, EXTRA: '1' } });",
      'src/p18.ts': 'export function f17(env: NodeJS.ProcessEnv) { return env; }\nexport const v = f17(process.env).P18_KEY;',
      'src/p19.ts': "const key = process.env.P19_NAME ?? 'x';\nexport const v = process.env[key];",
      'src/p20.ts': "import.meta.env.P20_W = 'x';\nexport const v = (import.meta.env as any)['P20_KEY'];",
    });
    expect(result.keys).toEqual([
      { key: 'P04_KEY', sites: [{ file: 'src/p04.ts', line: 1 }] },
      { key: 'P06_KEY', sites: [{ file: 'src/p06.ts', line: 1 }] },
      { key: 'P08_KEY', sites: [{ file: 'src/p08.ts', line: 1 }] },
      { key: 'P09_KEY', sites: [{ file: 'src/p09.ts', line: 1 }] },
      { key: 'P10_KEY', sites: [{ file: 'src/p10.ts', line: 3 }] },
      { key: 'P11_KEY', sites: [{ file: 'src/p11.ts', line: 3 }] },
      { key: 'P12_KEY', sites: [{ file: 'src/p12.ts', line: 2 }] },
      { key: 'P18_KEY', sites: [{ file: 'src/p18.ts', line: 2 }] },
      { key: 'P19_NAME', sites: [{ file: 'src/p19.ts', line: 1 }] },
      { key: 'P20_KEY', sites: [{ file: 'src/p20.ts', line: 2 }] },
      { key: 'x', sites: [{ file: 'src/p19.ts', line: 2 }] },
    ]);
    expect(result.unknownReads).toEqual([
      { file: 'src/p01.tsx', line: 2, text: expect.any(String) },
      { file: 'src/p02.ts', line: 1, text: expect.any(String) },
      { file: 'src/p03.ts', line: 1, text: expect.any(String) },
      { file: 'src/p07.js', line: 1, text: expect.any(String) },
      { file: 'src/p07.js', line: 2, text: expect.any(String) },
      { file: 'src/p13.ts', line: 1, text: expect.any(String) },
      { file: 'src/p14.ts', line: 2, text: expect.any(String) },
      { file: 'src/p15.ts', line: 1, text: expect.any(String) },
      { file: 'src/p16.ts', line: 1, text: expect.any(String) },
      { file: 'src/p17.ts', line: 2, text: expect.any(String) },
      { file: 'src/p19.ts', line: 2, text: 'process.env[key]' },
    ]);
  });

  it('retains t22 fallback candidates and unresolved-key diagnostics', () => {
    const result = scanFiles({
      'src/k3.ts': 'const name = process.env.K3_NAME;\nexport const v = process.env[name!];',
      'src/k4.ts': "declare const input: string;\nexport const v = process.env[input ?? 'K4_FALLBACK'];",
      'src/k5.ts': "declare const input: string;\nexport const v = process.env[input || 'K5_FALLBACK'];",
      'src/k6.ts': "declare const input: string;\nconst k = input === 'a' ? 'K6_A' : input;\nexport const v = process.env[k];",
      'src/k7.ts': "declare function pick(): string;\nexport const v = process.env[pick() ?? 'K7_FALLBACK'];",
      'src/k8.ts': 'export const v = process.env[String(process.env.K8_NAME)];',
      'src/k9.ts': "declare const input: string | undefined;\nexport const v = process.env[input?.trim() ?? 'K9_FALLBACK'];",
      'src/k10.ts': "declare const input: string;\nconst map: Record<string, string> = { a: 'K10_A' };\nexport const v = process.env[map[input] ?? input];",
    });
    expect(result.keys).toEqual([
      { key: 'K10_A', sites: [{ file: 'src/k10.ts', line: 3 }] },
      { key: 'K3_NAME', sites: [{ file: 'src/k3.ts', line: 1 }] },
      { key: 'K4_FALLBACK', sites: [{ file: 'src/k4.ts', line: 2 }] },
      { key: 'K5_FALLBACK', sites: [{ file: 'src/k5.ts', line: 2 }] },
      { key: 'K6_A', sites: [{ file: 'src/k6.ts', line: 3 }] },
      { key: 'K7_FALLBACK', sites: [{ file: 'src/k7.ts', line: 2 }] },
      { key: 'K8_NAME', sites: [{ file: 'src/k8.ts', line: 1 }] },
      { key: 'K9_FALLBACK', sites: [{ file: 'src/k9.ts', line: 2 }] },
    ]);
    expect(result.unknownReads.map(({ file, line }) => [file, line])).toEqual([
      ['src/k10.ts', 3], ['src/k3.ts', 2], ['src/k4.ts', 2], ['src/k5.ts', 2],
      ['src/k6.ts', 3], ['src/k7.ts', 2], ['src/k8.ts', 1], ['src/k9.ts', 2],
    ]);
  });

  it('skips fixture directories by default but scans explicitly included fixture paths', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-fixtures-'));
    try {
      fs.mkdirSync(path.join(root, 'src', '__fixtures__'), { recursive: true });
      fs.writeFileSync(path.join(root, 'src', '__fixtures__', 'sample.ts'), 'process.env.FIXTURE_KEY');
      fs.writeFileSync(path.join(root, 'src', 'app.ts'), 'process.env.APP_KEY');
      const fallbackSites: Array<{ file: string; line: number; key: string }> = [];
      const unaccountedSites: Array<{ file: string; line: number; text: string }> = [];
      const filterMisses: Array<{ file: string; line: number; text: string }> = [];
      const internal = {
        onFallback: (site: { file: string; line: number; key: string }) => fallbackSites.push(site),
        onUnaccounted: (site: { file: string; line: number; text: string }) => unaccountedSites.push(site),
        onFilterMiss: (site: { file: string; line: number; text: string }) => filterMisses.push(site),
      };
      const defaultResult = runScan(new Project({ fields: {} }), { rootDir: root }, internal);
      const explicitResult = runScan(new Project({ fields: {}, scan: { include: ['src/__fixtures__'] } }), { rootDir: root }, internal);
      expect(defaultResult.keys).toEqual([{ key: 'APP_KEY', sites: [{ file: 'src/app.ts', line: 1 }] }]);
      expect(explicitResult.keys).toEqual([{ key: 'FIXTURE_KEY', sites: [{ file: 'src/__fixtures__/sample.ts', line: 1 }] }]);
      expect(fallbackSites).toEqual([]);
      expect(unaccountedSites).toEqual([]);
      expect(filterMisses).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
