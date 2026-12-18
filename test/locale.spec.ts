import * as childProcess from 'node:child_process';
import * as dotenv from 'dotenv';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';
import { stripVTControlCharacters } from 'node:util';
import * as ts from 'typescript';
import {
  checkValue,
  createEnvTool,
  formatCheckReport,
  formatMissingReport,
  formatScanReport,
  formatTidyReport,
  ruleText,
  unitLabel,
  valueNote,
} from '../src';
import { parseEnvFile, formatValue } from '../src/env-file';
import { gitIgnoreWarnings } from '../src/git';
import { Project } from '../src/project';
import { writeEnvFile } from '../src/storage';
import { EditorModel } from '../src/editor/model';
import { renderEditor } from '../src/editor/view';
import { visibleWidth } from '../src/editor/text';
import { tokenBytes, type TerminalInput, type TerminalOutput } from '../src/editor/terminal';
import { messagesFor } from '../src/messages';
import type { EnvConfig, SetupPrompts, Values } from '../src/types';

jest.mock('@inquirer/prompts', () => ({
  checkbox: jest.fn(),
  confirm: jest.fn(),
  input: jest.fn(),
  password: jest.fn(),
  select: jest.fn(),
}));

const roots: string[] = [];
const HANGUL = /[ㄱ-ㆎ가-힣]/;
let originalExitCode: NodeJS.Process['exitCode'];

function makeRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-locale-'));
  roots.push(root);
  return root;
}

function write(root: string, relative: string, contents: string): string {
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, contents, 'utf8');
  return target;
}

function expectNoHangul(value: unknown): void {
  expect(JSON.stringify(value)).not.toMatch(HANGUL);
}

function englishConfig(): EnvConfig {
  return {
    locale: 'en',
    fields: {
      APP_ENV: { group: 'Runtime', description: 'Deployment environment' },
      PORT: {
        group: 'Runtime',
        default: '8080',
        value: { type: 'number', integer: true, min: 1, max: 9999 },
        unit: 's',
        description: 'Web server port',
        source: 'hosting dashboard',
        alternatives: ['PORT_FALLBACK'],
        renamedFrom: 'OLD_PORT',
      },
      PORT_FALLBACK: { group: 'Runtime', description: 'Fallback port' },
      MODE: { group: 'Runtime', value: { type: 'choice', options: ['local', 'cloud'] } },
      RETRY_LIMIT: { group: 'Runtime', value: { type: 'number', integer: true, min: 1, max: 5 }, unit: 'min' },
      MAIL_ENABLED: { group: 'Mail', toggle: 'Mail delivery', default: 'false' },
      SMTP_HOST: { group: 'Mail', required: { when: 'MAIL_ENABLED' }, description: 'SMTP host' },
      SMTP_PASSWORD: {
        group: 'Mail',
        required: { when: 'MAIL_ENABLED' },
        secret: true,
        generate: () => 'generated-secret',
        description: 'SMTP password',
        source: 'SMTP admin console',
      },
      PRODUCTION_KEY: { group: 'Security', required: { env: 'production' }, protect: true, secret: true },
      ROTATION_SECRET: { group: 'Security', required: true, generate: () => 'generated-secret', protect: true, secret: true },
      PAYMENT_HOST: { group: 'Payments' },
      PAYMENT_KEY: { group: 'Payments', secret: true },
      BACKUP_KEY: { group: 'Storage' },
      CACHE_TTL: { group: 'Storage', value: { type: 'duration' } },
      OTHER_SETTING: { default: 'ready' },
      CUSTOM_INVALID: { group: 'Validation' },
    },
    environment: { key: 'APP_ENV', values: ['development', 'production'] },
    features: [
      { name: 'Mail delivery', keys: ['SMTP_HOST', 'SMTP_PASSWORD'] },
      { name: 'Payment gateway', keys: ['PAYMENT_HOST', 'PAYMENT_KEY'] },
    ],
    recommendations: [{ keys: ['BACKUP_KEY'], purpose: 'database backups', env: 'production' }],
    warnings: () => ['Custom application warning'],
    validate: (values) => values.CUSTOM_INVALID
      ? [{ key: 'CUSTOM_INVALID', type: 'custom', message: 'Custom validation message' }]
      : [],
    isRetired: (key) => key.startsWith('LEGACY_'),
    isLibraryKey: (key) => key.startsWith('LIBRARY_'),
    scan: { include: ['src'] },
  };
}

beforeEach(() => {
  originalExitCode = process.exitCode;
});

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  process.exitCode = originalExitCode;
  jest.restoreAllMocks();
});

describe('English locale', () => {
  it('localizes the full guide and a single guide entry without translating user text', () => {
    const tool = createEnvTool(englishConfig());
    const guide = tool.guide({ env: 'development' });
    expectNoHangul(guide);
    expect(guide.join('\n')).toContain('[Optional] PORT (default 8080)');
    expect(guide.join('\n')).toContain('Required when MAIL_ENABLED=true');
    expect(guide.join('\n')).toContain('Optional (required in production)');
    expect(guide.join('\n')).toContain('suggested in production');
    expect(guide.join('\n')).toContain('Alternative keys: PORT_FALLBACK.');
    expect(guide.join('\n')).toContain('Old names: OLD_PORT.');
    expect(guide.join('\n')).toContain('Generated automatically when empty. Existing values are kept.');
    expect(guide.join('\n')).toContain('The existing key is protected and never replaced. When empty, entering the existing key is the default.');
    expect(guide.join('\n')).toContain('integer between 1 and 9999 (in seconds)');
    expect(guide.join('\n')).toContain('one of local, cloud');
    expect(guide.join('\n')).toContain('Enter a number and unit');
    expect(guide.join('\n')).toContain('[Other]');
    expect(tool.guide({ env: 'development', key: 'PORT' })).toEqual([
      'Environment variable guide (development). Does not read or change .env.',
      '',
      '[Runtime]',
      '  [Optional] PORT (default 8080)',
      '    integer between 1 and 9999 (in seconds)',
      '    Web server port',
      '    How to get it: hosting dashboard',
      '    Alternative keys: PORT_FALLBACK. Leave this empty if any one of them has a value.',
      '    Old names: OLD_PORT. Values under old names count as set, but the new name is recommended.',
    ]);
  });

  it('localizes check, verbose, missing, missing-file, and files-option reports', () => {
    const root = makeRoot();
    write(root, 'check.env', [
      'APP_ENV=production',
      'MAIL_ENABLED=true',
      'SMTP_HOST=mail.example.test',
      'OLD_PORT=8080',
      'RETRY_LIMIT=bad',
      'CUSTOM_INVALID=bad',
      'LEGACY_MODE=on',
      'LIBRARY_VERSION=1',
      'UNUSED_KEY=1',
    ].join('\n'));
    fs.mkdirSync(path.join(root, 'folder'));
    const tool = createEnvTool(englishConfig());
    const result = tool.check({ rootDir: root, file: 'check.env', env: 'production' });
    const basic = formatCheckReport(result);
    const verbose = formatCheckReport(result, true);
    const missing = formatMissingReport(result);
    expectNoHangul([basic, verbose, missing]);
    expect(basic.join('\n')).toContain('File check.env, environment production, Mail delivery on (MAIL_ENABLED)');
    expect(basic.join('\n')).toContain('Invalid — RETRY_LIMIT (Enter a number)');
    expect(basic.join('\n')).toContain('Warning — Custom application warning');
    expect(basic.join('\n')).toContain('Partially configured — Mail delivery: SMTP_PASSWORD');
    expect(basic.join('\n')).toContain('Disabled features — Payment gateway');
    expect(basic.join('\n')).toContain('Old name — OLD_PORT; use PORT instead');
    expect(basic.join('\n')).toContain('Retired keys — LEGACY_MODE');
    expect(basic.join('\n')).toContain('Keys read by libraries — LIBRARY_VERSION');
    expect(basic.join('\n')).toContain('Keys not read by the app — UNUSED_KEY');
    expect(verbose.join('\n')).toContain('unconfigured keys');
    expect(missing.join('\n')).toContain('required keys missing');
    expect(result.locale).toBe('en');

    const missingFile = tool.check({ rootDir: root, file: 'missing.env' });
    expectNoHangul(formatCheckReport(missingFile));
    expect(formatCheckReport(missingFile)).toContain('File not found. Create it with setup.');

    const filesResult = tool.check({ rootDir: root, files: ['missing.env', 'folder'] });
    expectNoHangul([formatCheckReport(filesResult), formatMissingReport(filesResult)]);
    expect(formatMissingReport(filesResult)).toEqual([
      'File problem — missing.env (not found)',
      'File problem — folder (is a directory)',
      'File not found. Create it with setup.',
      expect.stringMatching(/required key missing/),
    ]);
  });

  it('localizes tidy preview and saved reports and both generated section titles', () => {
    const root = makeRoot();
    const target = path.join(root, '.env');
    write(root, '.env', 'APP_ENV=development\nOLD_PORT=8080\nOTHER_SETTING=ready\nAPP_EXTRA=1\n');
    const tool = createEnvTool(englishConfig());
    const preview = tool.tidy({ rootDir: root, dryRun: true });
    const previewReport = formatTidyReport(preview);
    expectNoHangul(previewReport);
    expect(preview.locale).toBe('en');
    expect(previewReport[0]).toBe('Tidy preview: .env (not saved)');

    const saved = tool.tidy({ rootDir: root });
    const savedReport = formatTidyReport(saved);
    const contents = fs.readFileSync(target, 'utf8');
    expectNoHangul([savedReport, contents]);
    expect(savedReport[0]).toBe('Tidied: .env');
    expect(contents).toContain('# Other');
    expect(contents).toContain('# Unregistered keys');
    expect(contents).toContain('PORT=8080');
    expect(contents).toContain('APP_EXTRA=1');
  });

  it('localizes example print, check, and write output and file contents', async () => {
    const root = makeRoot();
    jest.spyOn(process, 'cwd').mockReturnValue(root);
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const tool = createEnvTool(englishConfig());

    await tool.cli('example', []);
    const printed = log.mock.calls.map(([line]) => line).join('\n');
    expectNoHangul(printed);
    expect(printed).toContain('# Runtime');

    log.mockClear();
    await tool.cli('example', ['--check']);
    expectNoHangul(log.mock.calls);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Example file not found'));
    expect(process.exitCode).toBe(1);

    log.mockClear();
    await tool.cli('example', ['--write']);
    const writtenOutput = log.mock.calls.map(([line]) => line);
    const contents = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
    expectNoHangul([writtenOutput, contents]);
    expect(writtenOutput).toEqual(['Saved: .env.example']);
    expect(error).not.toHaveBeenCalled();

    log.mockClear();
    await tool.cli('example', ['--check']);
    expectNoHangul(log.mock.calls);
    expect(log).toHaveBeenCalledWith('Example file matches the declarations — .env.example');
    expect(process.exitCode).toBe(0);
  });

  it('localizes passing, failing, and verbose code scan reports', () => {
    const passingRoot = makeRoot();
    write(passingRoot, 'src/env.ts', 'const port = process.env.PORT;\n');
    const passingTool = createEnvTool({ locale: 'en', fields: { PORT: {} }, scan: { include: ['src'] } });
    const passing = passingTool.scan({ rootDir: passingRoot });
    expectNoHangul(formatScanReport(passing));
    expect(passing.locale).toBe('en');
    expect(formatScanReport(passing)).toEqual([
      'Code scan src (1 file)',
      'No undeclared keys (the code reads 1 key)',
    ]);

    const failingRoot = makeRoot();
    write(failingRoot, 'src/env.ts', 'const value = process.env.UNKNOWN_KEY;\n');
    const failingTool = createEnvTool({ locale: 'en', fields: { DECLARED_BUT_UNUSED: {} }, scan: { include: ['src'] } });
    const failed = failingTool.scan({ rootDir: failingRoot });
    const report = formatScanReport(failed, true);
    expectNoHangul(report);
    expect(report).toContain('1 undeclared key');
    expect(report).toContain('1 declaration not found in code — DECLARED_BUT_UNUSED');
  });

  it('matches the English scan report documented in the guide', () => {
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
    const tool = createEnvTool({
      locale: 'en',
      fields: {
        PORT: { default: '8080' },
        MAIL_ENABLED: { toggle: 'Email delivery' },
        SMTP_PASSWORD: { required: { when: 'MAIL_ENABLED' }, secret: true },
      },
      scan: { ignore: ['NODE_ENV'] },
    });
    expect(formatScanReport(tool.scan({ rootDir: root }), true)).toEqual([
      'Code scan src (3 files)',
      '2 undeclared keys',
      '  SMTP_HOST — src/mail.ts:6',
      '  SMTP_TIMEOUT — src/server.ts:4',
      '1 read with an unknown key',
      '  src/mail.ts:10 process.env[name]',
      '1 declaration not found in code — SMTP_PASSWORD',
    ]);
  });

  it('localizes CLI errors and restores the caller exit code after each case', async () => {
    const root = makeRoot();
    jest.spyOn(process, 'cwd').mockReturnValue(root);
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const tool = createEnvTool(englishConfig());
    const previousExitCode = process.exitCode;

    process.exitCode = undefined;
    await tool.cli('unknown-command');
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Unknown command: unknown-command.'));
    expectNoHangul(error.mock.calls);
    expect(process.exitCode).toBe(1);

    error.mockClear();
    process.exitCode = undefined;
    await tool.cli('check', ['--unknown']);
    expect(error).toHaveBeenCalledWith('Environment check failed: Unknown option: --unknown');
    expect(process.exitCode).toBe(1);

    error.mockClear();
    process.exitCode = undefined;
    await tool.cli('check', ['--missing', '--verbose']);
    expect(error).toHaveBeenCalledWith('Environment check failed: --missing and --verbose cannot be used together.');
    expect(process.exitCode).toBe(1);

    error.mockClear();
    process.exitCode = undefined;
    await tool.cli('check', ['--env', 'staging']);
    expect(error).toHaveBeenCalledWith('Environment check failed: Unsupported --env value: staging');
    expect(process.exitCode).toBe(1);
    expectNoHangul([log.mock.calls, warn.mock.calls, error.mock.calls]);
    process.exitCode = previousExitCode;
  });

  it('localizes each Project configuration error', () => {
    const cases: Array<[string, () => unknown, string]> = [
      ['environment declaration', () => new Project({ fields: {}, locale: 'en', environment: { key: 'MISSING', values: [] } }), 'Specify the environment key and supported environments.'],
      ['unsupported environment', () => new Project({ fields: { APP_ENV: {} }, locale: 'en', environment: { key: 'APP_ENV', values: ['dev'] } }, 'prod'), 'Unsupported --env value: prod'],
      ['invalid field key', () => new Project({ fields: { 'BAD-KEY': {} }, locale: 'en' }), 'Invalid env key name: BAD-KEY'],
      ['invalid alternative name', () => new Project({ fields: { KEY: { alternatives: ['BAD-KEY'] } }, locale: 'en' }), 'Invalid alternative env key name: BAD-KEY'],
      ['self alternative', () => new Project({ fields: { KEY: { alternatives: ['KEY'] } }, locale: 'en' }), "KEY's alternative key cannot be itself."],
      ['alternative not declared', () => new Project({ fields: { KEY: { alternatives: ['OTHER'] } }, locale: 'en' }), 'Alternative key for KEY is missing from fields: OTHER'],
      ['invalid old name', () => new Project({ fields: { KEY: { renamedFrom: 'BAD-KEY' } }, locale: 'en' }), 'Invalid old env key name: BAD-KEY'],
      ['self old name', () => new Project({ fields: { KEY: { renamedFrom: 'KEY' } }, locale: 'en' }), "KEY's old name cannot be itself."],
      ['old name is current field', () => new Project({ fields: { KEY: { renamedFrom: 'OTHER' }, OTHER: {} }, locale: 'en' }), 'Old names cannot use keys in fields: OTHER'],
      ['duplicate old name', () => new Project({ fields: { FIRST: { renamedFrom: 'OLD' }, SECOND: { renamedFrom: 'OLD' } }, locale: 'en' }), 'Old name is assigned more than once: OLD'],
      ['missing required switch', () => new Project({ fields: { KEY: { required: { when: 'MISSING' } } }, locale: 'en' }), 'Required condition for KEY refers to a missing switch: MISSING'],
      ['missing required environment', () => new Project({ fields: { KEY: { required: { env: 'prod' } } }, locale: 'en' }), 'Required condition for KEY refers to a missing environment.'],
      ['missing recommendation keys', () => new Project({ fields: { KEY: {} }, locale: 'en', recommendations: [{ keys: ['MISSING'], env: 'production', purpose: 'backups' }] }), 'An additional setting refers to a missing switch or key.'],
      ['missing recommendation switch', () => new Project({ fields: { KEY: {} }, locale: 'en', recommendations: [{ keys: [], when: 'MISSING', purpose: 'backups' }] }), 'An additional setting refers to a missing switch or key.'],
      ['missing environment recommendation', () => new Project({ fields: { KEY: {} }, locale: 'en', environment: { key: 'KEY', values: ['dev'] }, recommendations: [{ keys: ['KEY'], env: 'prod', purpose: 'backups' }] }), 'An environment recommendation refers to a missing environment or key.'],
      ['duplicate feature name', () => new Project({ fields: { FIRST: {}, SECOND: {} }, locale: 'en', features: [{ name: 'same', keys: ['FIRST'] }, { name: 'same', keys: ['SECOND'] }] }), 'Feature group name is duplicated: same'],
      ['invalid feature keys', () => new Project({ fields: { KEY: {} }, locale: 'en', features: [{ name: 'feature', keys: ['MISSING'] }] }), 'A feature group name or its keys are missing.'],
    ];

    for (const [name, create, expected] of cases) {
      try {
        create();
        throw new Error(`Expected ${name} to fail`);
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe(expected);
        expectNoHangul((error as Error).message);
      }
    }
  });

  it('localizes EnvFile, storage, and git messages when reachable', () => {
    const unreadable = parseEnvFile('not an assignment\n', 'en');
    expect(() => unreadable.groupedText([], new Set())).toThrow('Could not parse line 1; cleanup stopped.');
    const duplicate = parseEnvFile('KEY=one\nKEY=two\n', 'en');
    expect(() => duplicate.groupedText([], new Set())).toThrow('Key KEY appears more than once; cleanup stopped.');
    jest.spyOn(dotenv, 'parse')
      .mockReturnValueOnce({ KEY: 'one' })
      .mockReturnValueOnce({ KEY: 'changed' });
    const changedValues = parseEnvFile('KEY=one\n', 'en');
    expect(() => changedValues.groupedText([{ name: 'Application', keys: ['KEY'] }], new Set())).toThrow(
      'Settings changed after cleanup; saving stopped.',
    );
    const invalidName = parseEnvFile('KEY=one\n', 'en');
    expect(() => invalidName.rename('KEY', 'BAD-KEY')).toThrow('Invalid env key name.');
    const comments = parseEnvFile('UNUSED_KEY=value\n', 'en');
    comments.commentOut(['UNUSED_KEY'], '2026-12-17');
    expect(comments.toString()).toContain('setup-env: not read by the app');
    expect(() => formatValue("'\"`\n", 'en')).toThrow('Unsupported value format');

    const root = makeRoot();
    const target = write(root, '.env', 'CURRENT=value\n');
    expect(() => writeEnvFile(target, 'NEXT=value\n', 'stale value\n', 'en')).toThrow(
      'The target file changed while you were entering values. It was not overwritten.',
    );

    const file = write(root, 'secret.env', 'TOKEN=value\n');
    const execFile = jest.spyOn(childProcess, 'execFileSync');
    execFile.mockImplementation(((command: string, args?: readonly string[]) => {
      if (args?.includes('rev-parse')) return `${root}\n` as never;
      throw Object.assign(new Error('not ignored'), { status: 1 });
    }) as unknown as typeof childProcess.execFileSync);
    expect(gitIgnoreWarnings(root, [file], 'en')).toEqual([
      'File is not ignored by git. Make sure not to commit it: secret.env',
    ]);
  });

  it('supports English value helpers and preserves Korean defaults', () => {
    expect(checkValue({ type: 'boolean' }, 'yes', 'en')?.message).toBe('Enter true or false.');
    expect(ruleText({ type: 'choice', options: ['red', 'blue'] }, undefined, 'en')).toBe('one of red, blue');
    expect(unitLabel('s', 'en')).toBe('seconds');
    expect(valueNote({ type: 'duration' }, undefined, '30s', 'en')).toBe('30 seconds');
    expect(valueNote({ type: 'duration' }, undefined, '1s', 'en')).toBe('1 second');
    expect(checkValue({ type: 'boolean' }, 'yes')?.message).toBe('true 또는 false를 입력하세요.');
    expect(ruleText({ type: 'choice', options: ['red', 'blue'] })).toBe('red, blue 중 하나');
    expect(unitLabel('s')).toBe('초');
    expect(valueNote({ type: 'duration' }, undefined, '30s')).toBe('30초');
  });

  it('uses the corrected English cleanup, scan, protection, and storage messages', () => {
    const messages = messagesFor('en');
    expect(messages.tidy.commentsRemoved(1)).toBe('  Removed comments — 1 line');
    expect(messages.tidy.commentsRemoved(3)).toBe('  Removed comments — 3 lines');
    expect(messages.scan.locations('src/app.ts:4', 1)).toBe('src/app.ts:4 and 1 more');
    expect(messages.config.generateProtected()).toBe(
      'Enter the existing key by default. When empty, a new key is generated only after you confirm this is a new environment.',
    );
    expect(messages.config.protectValue()).toBe(
      'The existing key is protected and never replaced. When empty, entering the existing key is the default.',
    );
    expect(messages.storage.changedDuringInput()).toBe(
      'The target file changed while you were entering values. It was not overwritten.',
    );
    expect(messages.setup.confirmProtectedGeneration('SESSION_SECRET')).toBe(
      'A new secret key will be generated for SESSION_SECRET. Is this a new environment that does not reuse the existing key?',
    );
    expect(messages.setup.statusMissing()).toBe('Not set');
    expect(messages.setup.cleanSummary()).toBe('  Back up existing comments and sort settings by group');
    expect(messages.editor.helpEntry('Up/Down', 'Move', 3)).toBe('Up/Down   Move');
    expect(messages.editor.numberOnly()).toBe('Enter numbers only');
    expect(messages.editor.newEnvironmentBody()).toBe('Is this a new environment that does not reuse the existing key?');
    expect(messages.editor.retiredBackup(1)).toBe('1 retired key kept only in backup');
    expect(messages.editor.retiredComment(1)).toBe('1 retired key commented out');
    expect(messages.editor.emptyComment(1)).toBe('1 empty value commented out');
    expect(messages.editor.changedExit(1)).toBe('1 unsaved change');
    expect(messages.editor.moreErrors(1)).toBe('and 1 more error');
    expect(messages.editor.moreErrors(2)).toBe('and 2 more errors');
  });

  it('defaults to Korean, rejects unsupported locales at creation, and preserves complete sample reports', () => {
    const korean = createEnvTool({ fields: { FLAG: { required: true } } });
    expect(korean.guide()[0]).toBe('환경 변수 안내. .env를 읽거나 변경하지 않습니다.');
    expect(() => createEnvTool({ fields: {}, locale: 'fr' } as unknown as EnvConfig)).toThrow(
      "Unsupported locale: fr. Use 'ko' or 'en'.",
    );

    const root = makeRoot();
    write(root, 'check.env', '');
    const tool = createEnvTool({ locale: 'en', fields: { API_TOKEN: { required: true, secret: true } } });
    const result = tool.check({ rootDir: root, file: 'check.env' });
    expect(formatCheckReport(result)).toEqual([
      'File check.env',
      '1 required key missing',
      '  [Required] API_TOKEN',
    ]);
    expect(formatMissingReport(result)).toEqual(['1 required key missing — API_TOKEN']);
  });

  it('reports file/files validation errors in the selected locale', () => {
    const tool = createEnvTool({ locale: 'en', fields: {} });
    expect(() => tool.check({ file: '.env', files: ['other.env'] })).toThrow('file and files cannot be used together.');
    expect(() => tool.check({ files: [] })).toThrow('files cannot be an empty array.');
    const emptyDefaults = createEnvTool({ locale: 'en', fields: {}, defaultFiles: [] });
    expect(() => emptyDefaults.check()).toThrow('defaultFiles cannot be an empty list.');
  });
});

function englishEditorConfig(): EnvConfig {
  return {
    locale: 'en',
    title: 'English settings',
    fields: {
      APP_ENV: { group: 'Runtime' },
      NAME: { required: true, group: 'Runtime', description: 'Application name' },
      MODE: { group: 'Runtime', value: { type: 'choice', options: ['development', 'production'] } },
      DEFAULT_KEY: { group: 'Runtime', default: 'ready' },
      PROTECTED_KEY: { group: 'Security', protect: true, generate: () => 'generated-key', secret: true },
      ROTATING_KEY: { group: 'Security', generate: () => 'rotated-key', secret: true },
      REQUIRED_GENERATED: { group: 'Security', generate: () => 'generated-value' },
      MAIL_ENABLED: { group: 'Mail', toggle: 'Mail delivery', default: 'false' },
      MAIL_HOST: { group: 'Mail', required: { when: 'MAIL_ENABLED' } },
      FEATURE_A: { group: 'Options' },
      FEATURE_B: { group: 'Options' },
      BACKUP_KEY: { group: 'Options' },
      NEW_NAME: { group: 'Security', renamedFrom: 'OLD_NAME' },
    },
    environment: { key: 'APP_ENV', values: ['development', 'production'] },
    features: [{ name: 'Optional transport', keys: ['FEATURE_A', 'FEATURE_B'] }],
    recommendations: [{ purpose: 'database backups', env: 'production', keys: ['BACKUP_KEY'] }],
  };
}

function makeEnglishEditorModel(
  cols: number,
  rows: number,
  values: Values = {},
  renameCandidates?: { key: string; preferred: string }[],
  readOnlyValues: Values = {},
): EditorModel {
  const project = new Project(englishEditorConfig(), 'development');
  const originalText = Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n');
  const model = new EditorModel({
    project,
    rootDir: '/service',
    target: '/service/.env',
    clean: false,
    originalText,
    fileExists: !!originalText,
    setEnvironmentKey: false,
    ...(renameCandidates ? { renameCandidates } : {}),
    readOnlyValues,
    buildFile: (_values, _project, original, _exists) => ({
      contents: original,
      actions: new Map(),
      retiredKeys: [],
      blankKeys: [],
    }),
  });
  model.resize(cols, rows);
  return model;
}

function plainEditorScreen(model: EditorModel): string {
  return stripVTControlCharacters(renderEditor(model).screen);
}

function makeSetupPrompts(overrides: Partial<SetupPrompts> = {}): SetupPrompts {
  return {
    input: jest.fn(async () => ''),
    password: jest.fn(async () => ''),
    select: jest.fn(async () => ''),
    checkbox: jest.fn(async () => []),
    confirm: jest.fn(async () => true),
    ...overrides,
  };
}

class LocaleFakeInput extends EventEmitter implements TerminalInput {
  isTTY = true;
  isRaw = false;
  setRawMode(mode: boolean): this { this.isRaw = mode; return this; }
  pause(): this { return this; }
  resume(): this { return this; }
  send(...tokens: string[]): void { this.emit('data', Buffer.concat(tokens.map((token) => tokenBytes(token)))); }
}

class LocaleFakeOutput extends EventEmitter implements TerminalOutput {
  isTTY = true;
  columns = 100;
  rows = 30;
  writes: string[] = [];
  write(chunk: string): boolean { this.writes.push(chunk); return true; }
}

describe('English setup and full screen editor', () => {
  it('renders the editor in English at both supported sizes and localizes its compact-window notice', () => {
    for (const [cols, rows] of [[80, 24], [100, 24]]) {
      const model = makeEnglishEditorModel(cols, rows, { NAME: 'service', APP_ENV: 'development' });
      const screen = renderEditor(model).screen;
      expectNoHangul(screen);
      expect(stripVTControlCharacters(screen)).toContain('English settings');
      expect(stripVTControlCharacters(screen)).toContain('Groups');
      expect(plainEditorScreen(model).split('\r\n')).toHaveLength(rows);
    }

    const defaultTitle = makeEnglishEditorModel(80, 24, { NAME: 'service' });
    defaultTitle.project.config.title = undefined;
    expect(plainEditorScreen(defaultTitle)).toContain('Environment settings');

    const small = makeEnglishEditorModel(70, 20);
    const notice = plainEditorScreen(small);
    expectNoHangul(notice);
    expect(notice).toContain('Resize the window to at least 80×24 (now 70×20). Press Ctrl+C to stop.');
  });

  it('localizes save, exit, key, rename, environment, choice, help, and message screens', () => {
    const noProblems = makeEnglishEditorModel(80, 24, { NAME: 'service' });
    noProblems.dispatch({ type: 'key', key: 'ctrl-s' });
    let screen = plainEditorScreen(noProblems);
    expectNoHangul(screen);
    expect(screen).toContain('Confirm save');
    expect(screen).toContain('No changes to save');
    expect(screen).toContain('[ Close ]');

    const problems = makeEnglishEditorModel(80, 24);
    problems.dispatch({ type: 'key', key: 'ctrl-s' });
    screen = plainEditorScreen(problems);
    expectNoHangul(screen);
    expect(screen).toContain('0 of 1 required keys set');
    expect(screen).toContain('Empty keys: NAME');
    expect(screen).toContain('[ Go to empty ]');

    const validChanges = makeEnglishEditorModel(80, 24, { NAME: 'service' });
    validChanges.values.NAME = 'changed';
    validChanges.options.buildFile = () => ({ contents: 'NAME=changed\n', actions: new Map(), retiredKeys: [], blankKeys: [] });
    validChanges.dispatch({ type: 'key', key: 'ctrl-s' });
    screen = plainEditorScreen(validChanges);
    expectNoHangul(screen);
    expect(screen).toContain('[ Save ]');
    expect(screen).toContain('[ Cancel ]');

    const unchangedExit = makeEnglishEditorModel(80, 24, { NAME: 'service' });
    unchangedExit.dispatch({ type: 'key', key: 'esc' });
    screen = plainEditorScreen(unchangedExit);
    expectNoHangul(screen);
    expect(screen).toContain('Confirm quit');
    expect(screen).toContain('Finish editing settings?');

    const changedExit = makeEnglishEditorModel(80, 24, { NAME: 'service' });
    changedExit.values.NAME = 'changed';
    changedExit.dispatch({ type: 'key', key: 'ctrl-q' });
    screen = plainEditorScreen(changedExit);
    expectNoHangul(screen);
    expect(screen).toContain('1 unsaved change');
    expect(screen).toContain('[ Save and quit ]');
    expect(screen).toContain('[ Discard and quit ]');

    const protectedKey = makeEnglishEditorModel(80, 24);
    protectedKey.focusKey('PROTECTED_KEY');
    protectedKey.dispatch({ type: 'key', key: 'ctrl-g' });
    screen = plainEditorScreen(protectedKey);
    expectNoHangul(screen);
    expect(screen).toContain('Confirm new environment');
    expect(screen).toContain('[ Create new key ]');

    const rotatingKey = makeEnglishEditorModel(80, 24);
    rotatingKey.values.ROTATING_KEY = 'existing-value';
    rotatingKey.focusKey('ROTATING_KEY');
    rotatingKey.dispatch({ type: 'key', key: 'ctrl-g' });
    screen = plainEditorScreen(rotatingKey);
    expectNoHangul(screen);
    expect(screen).toContain('Replacing this key may invalidate tokens or data that use it.');

    const rename = makeEnglishEditorModel(100, 24, { OLD_NAME: 'old-value' }, [{ key: 'OLD_NAME', preferred: 'NEW_NAME' }]);
    screen = plainEditorScreen(rename);
    expectNoHangul(screen);
    expect(screen).toContain('Old key names');
    expect(screen).toContain('[ Rename ]');
    expect(screen).toContain('[ Keep ]');

    const environment = makeEnglishEditorModel(80, 24, { APP_ENV: 'development', NAME: 'service' });
    environment.focusKey('APP_ENV');
    environment.dispatch({ type: 'key', key: 'enter' });
    screen = plainEditorScreen(environment);
    expectNoHangul(screen);
    expect(screen).toContain('Choose environment');
    expect(screen).toContain('[ Select ]');

    const choice = makeEnglishEditorModel(80, 24, { MODE: 'development', NAME: 'service' });
    choice.focusKey('MODE');
    choice.dispatch({ type: 'key', key: 'enter' });
    screen = plainEditorScreen(choice);
    expectNoHangul(screen);
    expect(screen).toContain('Choose MODE');
    expect(screen).toContain('[ Apply ]');

    const help = makeEnglishEditorModel(100, 24, { NAME: 'service' });
    help.dispatch({ type: 'key', key: 'f1' });
    screen = plainEditorScreen(help);
    expectNoHangul(screen);
    for (const phrase of ['Keyboard shortcuts', 'Up/Down', 'Left/Right, Tab', 'PageUp/PageDown', 'Review and save', 'Esc, F10']) {
      expect(screen).toContain(phrase);
    }

    help.modal = null;
    help.message = 'Saved. Previous version backup: .env.bak';
    expectNoHangul(plainEditorScreen(help));
    expect(plainEditorScreen(help)).toContain('Saved. Previous version backup: .env.bak');
  });

  it('keeps all editor status labels within twelve cells in both locales', () => {
    const statusCodes = [
      'set', 'empty', 'invalid', 'changed', 'generated', 'suggested', 'protected', 'editing',
      'other-file', 'old-name', 'alternate', 'needed', 'optional', 'default',
    ] as const;
    const groupCodes = [
      { kind: 'error', count: 1 }, { kind: 'error', count: 10 }, { kind: 'left', count: 5 },
      { kind: 'partial' }, { kind: 'on' }, { kind: 'off' }, { kind: 'done' }, { kind: 'none' },
    ] as const;
    for (const locale of ['en', 'ko'] as const) {
      const messages = messagesFor(locale).editor;
      for (const code of statusCodes) expect(visibleWidth(messages.status(code))).toBeLessThanOrEqual(12);
      for (const code of groupCodes) expect(visibleWidth(messages.groupStatus(code))).toBeLessThanOrEqual(12);
    }
    for (const code of statusCodes) expectNoHangul(messagesFor('en').editor.status(code));

    const model = makeEnglishEditorModel(80, 24, { APP_ENV: 'development' }, undefined, { NAME: 'from-other-file' });
    model.focusKey('NAME');
    expect(plainEditorScreen(model)).toContain('Other file');
  });

  it('does not repeat the optional status beside optional requirement descriptions', () => {
    for (const locale of ['ko', 'en'] as const) {
      const project = new Project({
        locale,
        environment: { key: 'APP_ENV', values: ['development', 'production'] },
        fields: {
          APP_ENV: { group: 'Runtime' },
          MAIL_ENABLED: { group: 'Mail', toggle: 'Email delivery', default: 'false' },
          FEATURE_KEY: { group: 'Storage' },
          PURPOSE_KEY: { group: 'Mail' },
          ENV_REQUIRED_KEY: { group: 'Runtime', required: { env: 'production' } },
          ENV_RECOMMENDED_KEY: { group: 'Runtime' },
        },
        features: [{ name: 'File storage', keys: ['FEATURE_KEY'] }],
        recommendations: [
          { when: 'MAIL_ENABLED', keys: ['PURPOSE_KEY'], purpose: 'sender name' },
          { env: 'production', keys: ['ENV_RECOMMENDED_KEY'], purpose: 'remote backups' },
        ],
      }, 'development');
      const model = new EditorModel({
        project,
        rootDir: '/service',
        target: '/service/.env',
        clean: false,
        originalText: '',
        fileExists: false,
        setEnvironmentKey: false,
        readOnlyValues: {},
        buildFile: (_values, _project, original) => ({ contents: original, actions: new Map(), retiredKeys: [], blankKeys: [] }),
      });
      const expectedCodes = new Map([
        ['FEATURE_KEY', 'optional-feature'],
        ['PURPOSE_KEY', 'optional-purpose'],
        ['ENV_REQUIRED_KEY', 'optional-required-environments'],
        ['ENV_RECOMMENDED_KEY', 'optional-recommended-environments'],
      ]);
      for (const [key, code] of expectedCodes) {
        model.focusKey(key);
        expect(model.requirementCode(key)).toBe(code);
        const screen = plainEditorScreen(model);
        const helpLine = screen.split('\r\n').filter((line) => line.includes(`${key}  `)).at(-1);
        expect(helpLine).toBeDefined();
        expect(helpLine).not.toContain(locale === 'en' ? ', Optional' : ', 생략 가능');
      }
    }
  });

  it('localizes sequential prompts, choices, errors, saved content, and cleanup sections', async () => {
    const root = makeRoot();
    const target = write(root, '.env', [
      'APP_ENV=production', 'MAIL_ENABLED=false', 'MAIL_HOST=mail.example.test', 'OLD_TOKEN=old-value',
      'PORT=', 'FEATURE_A=enabled', 'LEGACY_OLD=retired', 'EXTRA_SETTING=keep', '',
    ].join('\n'));
    const prompts = makeSetupPrompts({
      input: jest.fn()
        .mockResolvedValueOnce('not-a-number')
        .mockResolvedValueOnce('8080')
        .mockResolvedValueOnce('backup-location')
        .mockResolvedValueOnce('feature-value'),
      select: jest.fn()
        .mockResolvedValueOnce('standard')
        .mockResolvedValueOnce('generate'),
      checkbox: jest.fn()
        .mockResolvedValueOnce(['Options'])
        .mockResolvedValueOnce(['OPTIONAL_GENERATED']),
      password: jest.fn(async () => ''),
      confirm: jest.fn(async () => true),
    });
    const output = jest.fn();
    const tool = createEnvTool({
      locale: 'en',
      fields: {
        APP_ENV: { group: 'Runtime' },
        MAIL_ENABLED: { group: 'Mail', toggle: 'Mail delivery', default: 'false' },
        MAIL_HOST: { group: 'Mail', required: { when: 'MAIL_ENABLED' } },
        MAIL_SECRET: { group: 'Mail', required: { when: 'MAIL_ENABLED' }, protect: true, generate: () => 'new-secret', secret: true },
        PORT: { group: 'Runtime', required: true, value: { type: 'number', integer: true, min: 1, max: 9999 } },
        MODE: { group: 'Runtime', required: true, value: { type: 'choice', options: ['standard', 'fast'] } },
        TOKEN: { group: 'Security', required: true, renamedFrom: 'OLD_TOKEN' },
        FEATURE_A: { group: 'Options' },
        FEATURE_B: { group: 'Options' },
        BACKUP_KEY: { group: 'Options' },
        OPTIONAL_GENERATED: { group: 'Options', generate: () => 'optional-generated' },
      },
      environment: { key: 'APP_ENV', values: ['development', 'production'] },
      features: [{ name: 'Optional transport', keys: ['FEATURE_A', 'FEATURE_B'] }],
      recommendations: [{ purpose: 'database backups', env: 'production', keys: ['BACKUP_KEY'] }],
      isRetired: (key) => key.startsWith('LEGACY_'),
    });
    const result = await tool.setup({ rootDir: root, file: '.env', prompts, output });
    const promptCalls = [prompts.input, prompts.password, prompts.select, prompts.checkbox, prompts.confirm]
      .flatMap((prompt) => (prompt as jest.Mock).mock.calls.map(([question]) => question));
    const emitted = [output.mock.calls, promptCalls, result].map((value) => JSON.stringify(value)).join('\n');
    expectNoHangul(emitted);
    expect(target).toContain('.env');
    expect(promptCalls).toEqual(expect.arrayContaining([
      expect.objectContaining({ message: 'Rename OLD_TOKEN to TOKEN? The value will stay the same.' }),
      expect.objectContaining({ message: 'Use Mail delivery? (MAIL_ENABLED)' }),
      expect.objectContaining({ message: 'A new secret key will be generated for MAIL_SECRET. Is this a new environment that does not reuse the existing key?' }),
      expect.objectContaining({ message: 'Enter the values needed for database backups?' }),
      expect.objectContaining({ message: 'Enter the values needed for Optional transport?' }),
    ]));
    expect(prompts.select).toHaveBeenCalledWith(expect.objectContaining({
      message: '[Required] MODE',
      choices: [{ name: 'standard', value: 'standard' }, { name: 'fast', value: 'fast' }],
    }));
    expect(prompts.select).toHaveBeenCalledWith(expect.objectContaining({
      message: '[Optional] OPTIONAL_GENERATED: choose how to enter the value',
      choices: expect.arrayContaining([
        { name: 'Generate a new key', value: 'generate' },
        { name: 'Enter manually', value: 'manual' },
      ]),
    }));
    expect(output.mock.calls.flat().join('\n')).toContain('Summary of changes');
    expect(output.mock.calls.flat().join('\n')).toContain('Saved: .env');
    expect(fs.readFileSync(target, 'utf8')).toContain('TOKEN=old-value');

    const cleanRoot = makeRoot();
    const cleanTarget = write(cleanRoot, '.env', 'TOKEN=ready\nEMPTY=\nOLD_RETIRED=retired\nEXTRA_SETTING=1\n');
    const cleanOutput = jest.fn();
    await createEnvTool({
      locale: 'en',
      fields: { TOKEN: { required: true }, EMPTY: {} },
      isRetired: (key) => key.startsWith('OLD_'),
    }).setup({ rootDir: cleanRoot, clean: true, prompts: makeSetupPrompts(), output: cleanOutput });
    const cleaned = fs.readFileSync(cleanTarget, 'utf8');
    expectNoHangul([cleanOutput.mock.calls, cleaned]);
    expect(cleaned).toContain('# Other');
    expect(cleaned).toContain('# Unregistered keys');
    expect(cleaned).not.toContain('OLD_RETIRED=');

    const commentRoot = makeRoot();
    const commentTarget = write(commentRoot, '.env', 'EMPTY=\n');
    const commentPrompts = makeSetupPrompts({
      checkbox: jest.fn().mockResolvedValueOnce(['Other']).mockResolvedValueOnce(['EMPTY']),
      input: jest.fn(async () => ''),
    });
    await createEnvTool({ locale: 'en', fields: { EMPTY: {} } }).setup({
      rootDir: commentRoot,
      prompts: commentPrompts,
      output: jest.fn(),
    });
    expect(fs.readFileSync(commentTarget, 'utf8')).toContain('setup-env: using default');
  });

  it('saves through the editor in English and keeps setup file comments localized', async () => {
    const root = makeRoot();
    const target = write(root, '.env', 'NAME=before\nEMPTY=\nEXTRA_SETTING=1\n');
    const stdin = new LocaleFakeInput();
    const stdout = new LocaleFakeOutput();
    const tool = createEnvTool({
      locale: 'en',
      fields: { NAME: { required: true }, EMPTY: {} },
    });
    const running = tool.setup({ rootDir: root, file: '.env', mode: 'editor', clean: true, terminal: { stdin, stdout }, output: jest.fn() });
    setImmediate(() => {
      stdin.send('enter');
      stdin.send('ctrl-a');
      stdin.send('ctrl-u');
      stdin.send('text:after');
      stdin.send('enter');
      stdin.send('ctrl-s');
      stdin.send('enter');
      stdin.send('ctrl-q');
    });
    const result = await running;
    const contents = fs.readFileSync(target, 'utf8');
    expect(result.changed).toBe(true);
    expectNoHangul([stdout.writes, contents]);
    expect(stdout.writes.join('')).toContain('Confirm save');
    expect(contents).toContain('# Other');
    expect(contents).toContain('# Unregistered keys');
  });

  it('localizes setup file problems and errors that stop setup', async () => {
    const root = makeRoot();
    const output = jest.fn();
    const tool = createEnvTool({ locale: 'en', fields: {} });
    await tool.setup({
      rootDir: root,
      files: ['target.env', 'missing.env'],
      prompts: makeSetupPrompts(),
      output,
    });
    expectNoHangul(output.mock.calls);
    expect(output.mock.calls.flat().join('\n')).toContain(
      'File problem — missing.env (not found). This file will be skipped.',
    );

    const invalidGenerate = createEnvTool({
      locale: 'en',
      fields: {
        PORT: { required: true, generate: () => 'not-a-number', value: { type: 'number', integer: true } },
      },
    });
    await expect(invalidGenerate.setup({ rootDir: root, mode: 'prompts', prompts: makeSetupPrompts(), output: jest.fn() }))
      .rejects.toThrow('Generated value for PORT is invalid. Check its generation function.');

    await expect(tool.setup({ rootDir: root, mode: 'editor', output: jest.fn() }))
      .rejects.toThrow('Run this command in a terminal.');
  });

  it('finds Hangul in source string literals but ignores comments and the catalog and legacy header exceptions', () => {
    const sourceRoot = path.join(process.cwd(), 'src');
    const files: string[] = [];
    const visit = (directory: string): void => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) visit(file);
        else if (entry.isFile() && file.endsWith('.ts')) files.push(file);
      }
    };
    visit(sourceRoot);
    const errors: string[] = [];
    for (const file of files) {
      if (file === path.join(sourceRoot, 'messages', 'ko.ts')) continue;
      const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
      const inspect = (node: ts.Node): void => {
        let value: string | undefined;
        if (
          ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node) ||
          ts.isTemplateHead(node) ||
          ts.isTemplateMiddle(node) ||
          ts.isTemplateTail(node)
        ) value = node.text;
        if (value && HANGUL.test(value)) {
          const legacyHeader = file === path.join(sourceRoot, 'tidy.ts') &&
            value === '# [기타] 사용자 설정' && ts.isVariableDeclaration(node.parent) &&
            ts.isIdentifier(node.parent.name) && node.parent.name.text === 'LEGACY_DEFAULT_GROUP_HEADER';
          if (!legacyHeader) {
            const location = source.getLineAndCharacterOfPosition(node.getStart(source));
            errors.push(`${path.relative(process.cwd(), file)}:${location.line + 1} ${node.getText(source)}. 화면 문구는 src/messages/ko.ts와 src/messages/en.ts에 넣으세요.`);
          }
        }
        ts.forEachChild(node, inspect);
      };
      inspect(source);
    }
    expect(errors).toEqual([]);
  });
});
