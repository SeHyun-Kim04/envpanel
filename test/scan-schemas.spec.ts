import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Project } from '../src/project';
import { runScan } from '../src/scan';
import type { EnvScanResult } from '../src/types';

function scanFiles(files: Record<string, string>): EnvScanResult {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-schemas-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(root, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content, 'utf8');
    }
    const run = (parseAll: boolean, reference = false) => {
      const fallbackSites: unknown[] = [];
      const unaccountedSites: unknown[] = [];
      const filterMisses: unknown[] = [];
      const result = runScan(new Project({ fields: {}, scan: {} }), { rootDir: root }, {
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

describe('schema based environment reads', () => {
  it('records schema fields at their declarations and suppresses handled validation calls', () => {
    const result = scanFiles({
      'src/zod-config.ts': [
        "import { z } from 'zod';",
        'const optionalPath = z.string().optional();',
        'const envSchema = z.object({',
        '  Z_PORT: z.coerce.number().int().default(3000),',
        '  Z_BACKUP: optionalPath,',
        "}).superRefine((e, ctx) => { if (e.Z_PORT === 1) ctx.addIssue({ code: 'custom', path: ['Z_PORT'], message: 'x' }); });",
        'export function loadConfig(env: NodeJS.ProcessEnv = process.env) {',
        '  const parsed = envSchema.safeParse(env);',
        "  if (!parsed.success) throw new Error('bad');",
        '  return parsed.data;',
        '}',
      ].join('\n'),
      'src/zod-schema.ts': [
        "import { z } from 'zod';",
        "const base = z.object({ ZB_A: z.string(), ZB_D: z.string() });",
        "const shared = { ZB_S: z.string() };",
        'export const schema = base',
        '  .extend({ ZB_B: z.string(), ...shared })',
        '  .merge(z.object({ ZB_C: z.string() }))',
        '  .omit({ ZB_A: true });',
        "export const shaped = z.object({ ...base.shape, ZB_E: z.string() });",
        "const K = 'ZB_COMPUTED';",
        'export const computed = z.object({ [K]: z.string() });',
      ].join('\n'),
      'src/zod-main.ts': [
        "import { schema, shaped, computed } from './zod-schema';",
        'export const env = schema.parse(process.env);',
        'export const env2 = shaped.parse({ ...process.env });',
        'export const env3 = computed.parse(process.env);',
      ].join('\n'),
      'src/nest/env.validation.ts': [
        "import * as Joi from 'joi';",
        'export const envValidationSchema = Joi.object({',
        '  J_A: Joi.string().required(),',
        '  J_B: Joi.number().default(1),',
        '}).keys({ J_C: Joi.string() });',
      ].join('\n'),
      'src/nest/app.module.ts': [
        "import { Module } from '@nestjs/common';",
        "import { ConfigModule } from '@nestjs/config';",
        "import { envValidationSchema } from './env.validation';",
        "import { validate } from './env.validate';",
        '@Module({ imports: [ConfigModule.forRoot({ isGlobal: true, validationSchema: envValidationSchema, validate })] })',
        'export class AppModule {}',
      ].join('\n'),
      'src/nest/env.validate.ts': [
        "import { plainToInstance } from 'class-transformer';",
        "import { IsString, validateSync } from 'class-validator';",
        'class EnvironmentVariables {',
        '  @IsString()',
        '  C_A!: string;',
        '  @IsString()',
        '  C_B!: string;',
        '  static helper = 1;',
        '}',
        'export function validate(config: Record<string, unknown>) {',
        '  const validated = plainToInstance(EnvironmentVariables, config, { enableImplicitConversion: true });',
        '  validateSync(validated);',
        '  return validated;',
        '}',
      ].join('\n'),
      'src/misc/joi-direct.ts': [
        "import Joi from 'joi';",
        'const schemaJ = Joi.object({ JD_A: Joi.string() });',
        'const schema2 = Joi.object().keys({ JD_B: Joi.string() }).concat(Joi.object({ JD_C: Joi.string() }));',
        'export const { error, value } = schemaJ.validate(process.env, { allowUnknown: true });',
        'export const attempted = Joi.attempt(process.env, schema2);',
      ].join('\n'),
      'src/misc/yup.ts': [
        "import * as yup from 'yup';",
        'const ys = yup.object({ Y_A: yup.string() }).shape({ Y_B: yup.string() });',
        'export const yv = ys.validateSync(process.env);',
      ].join('\n'),
      'src/misc/envalid.ts': [
        "import { cleanEnv, str, port } from 'envalid';",
        'export const env = cleanEnv(process.env, { E_A: str(), E_PORT: port({ default: 3000 }) });',
      ].join('\n'),
      'src/misc/t3.ts': [
        "import { createEnv } from '@t3-oss/env-core';",
        "import { z } from 'zod';",
        'export const env = createEnv({',
        '  server: { T_DB: z.string().url() },',
        "  client: { VITE_T_PUBLIC: z.string() },",
        "  clientPrefix: 'VITE_',",
        '  runtimeEnv: process.env,',
        '});',
      ].join('\n'),
      'src/misc/not-env.ts': [
        "import { z } from 'zod';",
        "import { pkgSchema } from 'some-package';",
        "const other = z.object({ NOT_ENV: z.string() });",
        'export function handle(body: string) { return other.parse(JSON.parse(body)); }',
        'export const fromPackage = pkgSchema.parse(process.env);',
      ].join('\n'),
    });
    const expected: Array<[string, string, number]> = [
      ['Z_PORT', 'src/zod-config.ts', 4], ['Z_BACKUP', 'src/zod-config.ts', 5],
      ['ZB_A', 'src/zod-schema.ts', 2], ['ZB_D', 'src/zod-schema.ts', 2],
      ['ZB_S', 'src/zod-schema.ts', 3], ['ZB_B', 'src/zod-schema.ts', 5],
      ['ZB_C', 'src/zod-schema.ts', 6], ['ZB_E', 'src/zod-schema.ts', 8],
      ['ZB_COMPUTED', 'src/zod-schema.ts', 10],
      ['J_A', 'src/nest/env.validation.ts', 3], ['J_B', 'src/nest/env.validation.ts', 4],
      ['J_C', 'src/nest/env.validation.ts', 5],
      ['C_A', 'src/nest/env.validate.ts', 5], ['C_B', 'src/nest/env.validate.ts', 7],
      ['JD_A', 'src/misc/joi-direct.ts', 2], ['JD_B', 'src/misc/joi-direct.ts', 3],
      ['JD_C', 'src/misc/joi-direct.ts', 3], ['Y_A', 'src/misc/yup.ts', 2],
      ['Y_B', 'src/misc/yup.ts', 2], ['E_A', 'src/misc/envalid.ts', 2],
      ['E_PORT', 'src/misc/envalid.ts', 2], ['T_DB', 'src/misc/t3.ts', 4],
      ['VITE_T_PUBLIC', 'src/misc/t3.ts', 5],
    ];
    expect(result.keys).toEqual(expected.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, file, line]) => ({ key, sites: [{ file, line }] })));
    expect(result.unknownReads).toEqual([{ file: 'src/misc/not-env.ts', line: 5, text: 'process.env' }]);
  });

  it('keeps known fields and reports an incomplete schema', () => {
    const result = scanFiles({ 'src/partial.ts': [
      "import { z } from 'zod';",
      'declare function keyName(): string;',
      'const schema = z.object({ PARTIAL_SCHEMA_KEY: z.string(), [keyName()]: z.string() });',
      'schema.safeParse(process.env);',
    ].join('\n') });
    expect(result.keys).toEqual([{ key: 'PARTIAL_SCHEMA_KEY', sites: [{ file: 'src/partial.ts', line: 3 }] }]);
    expect(result.unknownReads).toEqual([{ file: 'src/partial.ts', line: 4, text: 'process.env' }]);
  });
});
