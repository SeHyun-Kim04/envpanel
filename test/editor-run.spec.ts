import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parse } from 'dotenv';
import { createEnvTool } from '../src';
import { tokenBytes, type TerminalInput, type TerminalOutput } from '../src/editor/terminal';
import type { EnvConfig, SetupPrompts } from '../src/types';

class FakeStdin extends EventEmitter implements TerminalInput {
  isTTY = true;
  isRaw = false;
  modes: boolean[] = [];
  setRawMode(mode: boolean): this { this.isRaw = mode; this.modes.push(mode); return this; }
  pause(): this { return this; }
  resume(): this { return this; }
  send(...tokens: string[]): void { this.emit('data', Buffer.concat(tokens.map(tokenBytes))); }
  endInput(): void { this.emit('end'); }
}

class FakeStdout extends EventEmitter implements TerminalOutput {
  isTTY = true;
  columns = 100;
  rows = 30;
  writes: string[] = [];
  write(chunk: string): boolean { this.writes.push(chunk); return true; }
}

function config(): EnvConfig {
  return {
    title: '서비스 설정',
    fields: {
      APP_ENV: {},
      NAME: { required: true, group: '서비스' },
      ACCESS_KEY: { required: true, generate: () => 'generated-private-value', group: '보안' },
      STORE_KEY: { required: true, protect: true, group: '보안' },
      OPTIONAL_FLAG: { group: '서비스', value: { type: 'boolean' } },
      SECRET_TEXT: { group: '보안', secret: true },
    },
    environment: { key: 'APP_ENV', values: ['development', 'production'] },
    isRetired: (key) => key === 'OLD_SETTING',
  };
}

function makePrompts(): SetupPrompts {
  return {
    input: jest.fn(async () => ''),
    password: jest.fn(async () => ''),
    select: jest.fn(async () => ''),
    checkbox: jest.fn(async () => []),
    confirm: jest.fn(async ({ default: value }) => value),
  };
}

describe('SDK editor setup with fake terminal streams', () => {
  let rootDir: string;
  const file = '.env';
  beforeEach(() => { rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-sdk-editor-')); });
  afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  it('edits, saves, backs up, comments empty and retired keys, and keeps generated secrets hidden', async () => {
    const original = [
      'APP_ENV=production', 'NAME=before', 'ACCESS_KEY=existing-access-key',
      'STORE_KEY=existing-store-key', 'OPTIONAL_FLAG=', 'OLD_SETTING=old-value', '',
    ].join('\n');
    fs.writeFileSync(path.join(rootDir, file), original, { mode: 0o600 });
    const stdin = new FakeStdin();
    const stdout = new FakeStdout();
    const output = jest.fn();
    const tool = createEnvTool(config());
    const running = tool.setup({
      rootDir, file, mode: 'editor', terminal: { stdin, stdout }, output,
    });
    setImmediate(() => stdin.send(
      'down', 'enter', 'ctrl-a', 'ctrl-u', 'text:after', 'enter',
      'ctrl-s', 'enter', 'ctrl-q',
    ));
    const result = await running;

    const contents = fs.readFileSync(path.join(rootDir, file), 'utf8');
    expect(result.changed).toBe(true);
    expect(result.backupFile).toBeDefined();
    expect(fs.readFileSync(result.backupFile!, 'utf8')).toBe(original);
    expect(parse(contents)).toMatchObject({ APP_ENV: 'production', NAME: 'after', STORE_KEY: 'existing-store-key' });
    expect(contents).toContain('# OPTIONAL_FLAG=');
    expect(contents).toContain('# OLD_SETTING=old-value');
    expect(stdout.writes.join('')).not.toContain('existing-access-key');
    expect(stdout.writes.join('')).not.toContain('existing-store-key');
    expect(stdout.writes.join('')).not.toContain('generated-private-value');
    expect(stdin.modes).toEqual([true, false]);
    expect(output.mock.calls.flat().join('\n')).toContain('저장 완료: .env');
  });

  it('keeps the first backup as the original and labels later save backups separately', async () => {
    const original = 'APP_ENV=production\nNAME=before\n';
    fs.writeFileSync(path.join(rootDir, file), original);
    const stdin = new FakeStdin();
    const stdout = new FakeStdout();
    const tool = createEnvTool({
      fields: { APP_ENV: {}, NAME: { required: true } },
      environment: { key: 'APP_ENV', values: ['development', 'production'] },
    });
    const running = tool.setup({ rootDir, file, mode: 'editor', terminal: { stdin, stdout }, output: jest.fn() });
    setImmediate(() => {
      stdin.send('down');
      stdin.send('enter');
      stdin.send('ctrl-a');
      stdin.send('ctrl-u');
      stdin.send('text:first');
      stdin.send('enter');
      stdin.send('ctrl-s');
      stdin.send('enter');
      stdin.send('enter');
      stdin.send('ctrl-a');
      stdin.send('ctrl-u');
      stdin.send('text:second');
      stdin.send('enter');
      stdin.send('ctrl-s');
      stdin.send('enter');
      stdin.send('ctrl-q');
    });
    const result = await running;
    const backups = fs.readdirSync(rootDir).filter((name) => name.startsWith('.env.bak-'));
    expect(result.changed).toBe(true);
    expect(backups).toHaveLength(2);
    const firstBackup = result.backupFile!;
    const otherBackup = path.join(rootDir, backups.find((name) => path.join(rootDir, name) !== firstBackup)!);
    expect(fs.readFileSync(firstBackup, 'utf8')).toBe(original);
    expect(fs.readFileSync(otherBackup, 'utf8')).toBe('APP_ENV=production\nNAME=first\n');
    const frames = stdout.writes.join('');
    expect(frames).toContain('저장했습니다. 원본 백업:');
    expect(frames).toContain('저장했습니다. 이전 내용 백업:');
  });

  it('discards unsaved edits and reports signal aborts with EnvSetupAborted', async () => {
    const original = 'APP_ENV=production\nNAME=before\nSTORE_KEY=protected\n';
    fs.writeFileSync(path.join(rootDir, file), original);
    const stdin = new FakeStdin();
    const stdout = new FakeStdout();
    const tool = createEnvTool(config());
    const running = tool.setup({ rootDir, file, mode: 'editor', terminal: { stdin, stdout }, output: jest.fn() });
    setImmediate(() => stdin.send('down', 'enter', 'ctrl-a', 'ctrl-u', 'text:after', 'enter', 'esc', 'left', 'enter'));
    const result = await running;
    expect(result.changed).toBe(false);
    expect(fs.readFileSync(path.join(rootDir, file), 'utf8')).toBe(original);

    const abortIn = new FakeStdin();
    const abortOut = new FakeStdout();
    const aborted = tool.setup({ rootDir, file, mode: 'editor', terminal: { stdin: abortIn, stdout: abortOut }, output: jest.fn() });
    setImmediate(() => abortIn.endInput());
    await expect(aborted).rejects.toMatchObject({ name: 'EnvSetupAborted', message: '중단했습니다. 저장하지 않은 변경은 버렸습니다.' });
  });

  it('confirms replacement of a generated key and saves the new value without displaying it', async () => {
    const original = 'APP_ENV=production\nNAME=ready\nACCESS_KEY=old-generated-key\nSTORE_KEY=protected-value\n';
    fs.writeFileSync(path.join(rootDir, file), original);
    const stdin = new FakeStdin();
    const stdout = new FakeStdout();
    const tool = createEnvTool(config());
    const running = tool.setup({ rootDir, file, mode: 'editor', terminal: { stdin, stdout }, output: jest.fn() });
    setImmediate(() => stdin.send('down', 'down', 'down', 'ctrl-g', 'left', 'enter', 'ctrl-s', 'enter', 'ctrl-q'));
    const result = await running;
    const contents = fs.readFileSync(path.join(rootDir, file), 'utf8');
    expect(result.changed).toBe(true);
    expect(parse(contents).ACCESS_KEY).toBe('generated-private-value');
    expect(contents).not.toContain('old-generated-key');
    expect(stdout.writes.join('')).not.toContain('generated-private-value');
    expect(fs.readFileSync(result.backupFile!, 'utf8')).toBe(original);
  });

  it('uses the environment in an existing file when setup has no explicit environment', async () => {
    const single: EnvConfig = {
      fields: { APP_ENV: { required: true } },
      environment: { key: 'APP_ENV', values: ['development', 'production'] },
    };
    fs.writeFileSync(path.join(rootDir, file), 'APP_ENV=production\n');
    const output = jest.fn();
    const result = await createEnvTool(single).setup({ rootDir, file, mode: 'prompts', prompts: makePrompts(), output });
    expect(result.check.env).toBe('production');
    expect(output.mock.calls.flat().join('\n')).toContain('환경 production');
  });

  it('uses sequential prompts for non-TTY, small terminals, and explicit prompts mode', async () => {
    const single: EnvConfig = {
      fields: { APP_ENV: { required: true } },
      environment: { key: 'APP_ENV', values: ['development', 'production'] },
    };
    fs.writeFileSync(path.join(rootDir, file), 'APP_ENV=development\n');
    const tool = createEnvTool(single);
    const nonTtyIn = new FakeStdin();
    nonTtyIn.isTTY = false;
    const nonTtyOut = new FakeStdout();
    nonTtyOut.isTTY = false;
    await tool.setup({ rootDir, file, terminal: { stdin: nonTtyIn, stdout: nonTtyOut }, output: jest.fn() });
    expect(nonTtyIn.modes).toEqual([]);

    const smallIn = new FakeStdin();
    const smallOut = new FakeStdout();
    smallOut.columns = 79;
    const lines: string[] = [];
    await tool.setup({ rootDir, file, terminal: { stdin: smallIn, stdout: smallOut }, output: (line) => lines.push(line) });
    expect(lines).toContain('터미널이 80×24보다 작아 한 항목씩 묻는 방식으로 진행합니다.');
    expect(smallIn.modes).toEqual([]);

    const explicitIn = new FakeStdin();
    const explicitOut = new FakeStdout();
    await tool.setup({ rootDir, file, mode: 'prompts', terminal: { stdin: explicitIn, stdout: explicitOut }, prompts: makePrompts(), output: jest.fn() });
    expect(explicitIn.modes).toEqual([]);
  });

  it('requires a TTY for explicit editor mode and keeps a small editor cancellable by Ctrl+C', async () => {
    const tool = createEnvTool(config());
    const nonTtyIn = new FakeStdin();
    const nonTtyOut = new FakeStdout();
    nonTtyIn.isTTY = false;
    nonTtyOut.isTTY = false;
    await expect(tool.setup({
      rootDir, file, mode: 'editor', terminal: { stdin: nonTtyIn, stdout: nonTtyOut }, output: jest.fn(),
    })).rejects.toThrow('터미널에서 실행해 주세요');

    const smallIn = new FakeStdin();
    const smallOut = new FakeStdout();
    smallOut.columns = 79;
    smallOut.rows = 23;
    const running = tool.setup({ rootDir, file, mode: 'editor', terminal: { stdin: smallIn, stdout: smallOut }, output: jest.fn() });
    setImmediate(() => {
      smallIn.send('ctrl-n');
      smallIn.send('enter');
      smallIn.send('ctrl-c');
    });
    await expect(running).rejects.toMatchObject({
      name: 'EnvSetupAborted',
      message: '중단했습니다. 저장하지 않은 변경은 버렸습니다.',
    });
    expect(smallOut.writes.join('')).toContain('창을 80×24 이상으로 키워 주세요 (현재 79×23). 중단하려면 Ctrl+C');
    expect(smallIn.modes).toEqual([true, false]);
    expect(fs.existsSync(path.join(rootDir, file))).toBe(false);
  });
});
