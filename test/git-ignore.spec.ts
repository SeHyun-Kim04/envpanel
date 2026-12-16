import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createEnvTool } from '../src';
import type { SetupPrompts } from '../src/types';

describe('저장 파일의 git 무시 여부 안내', () => {
  let rootDir: string;
  let previousGitEnvironment: Record<string, string | undefined>;

  beforeEach(() => {
    const keys = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'];
    previousGitEnvironment = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    delete process.env.GIT_DIR;
    delete process.env.GIT_WORK_TREE;
    delete process.env.GIT_INDEX_FILE;
    process.env.GIT_CONFIG_GLOBAL = os.devNull;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-git-ignore-'));
  });

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(previousGitEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  function promptSet(): SetupPrompts {
    return {
      input: jest.fn(async () => 'git-secret-value'),
      password: jest.fn(async () => 'git-secret-value'),
      select: jest.fn(async () => 'manual'),
      checkbox: jest.fn(async () => []),
      confirm: jest.fn(async () => true),
    };
  }

  function initRepository(): void {
    execFileSync('git', ['init', '-q'], { cwd: rootDir, stdio: ['ignore', 'ignore', 'pipe'] });
  }

  it('무시되지 않는 저장 파일과 백업을 각각 경고한다', async () => {
    initRepository();
    fs.writeFileSync(path.join(rootDir, '.env'), 'MAIL=false\n');
    const output = jest.fn();
    const tool = createEnvTool({ fields: { MAIL: { toggle: '메일 발송' } } });

    const result = await tool.setup({ rootDir, file: '.env', prompts: promptSet(), output });

    expect(result.changed).toBe(true);
    expect(result.backupFile).toBeDefined();
    expect(output).toHaveBeenCalledWith(
      'git에서 무시되지 않는 파일입니다. 커밋하지 않도록 주의하세요: .env',
    );
    expect(output).toHaveBeenCalledWith(
      `git에서 무시되지 않는 파일입니다. 커밋하지 않도록 주의하세요: ${path.basename(result.backupFile!)}`,
    );
    expect(JSON.stringify([output.mock.calls, result])).not.toContain('git-secret-value');
  });

  it('.gitignore에서 env 파일을 무시하면 경고하지 않는다', async () => {
    initRepository();
    fs.writeFileSync(path.join(rootDir, '.gitignore'), '.env*\n');
    const output = jest.fn();
    const tool = createEnvTool({ fields: { TOKEN: { required: true } } });

    const result = await tool.setup({ rootDir, file: '.env', prompts: promptSet(), output });

    expect(result.changed).toBe(true);
    expect(output.mock.calls.some(([line]) => String(line).startsWith('git에서 무시되지 않는 파일입니다.'))).toBe(false);
    expect(JSON.stringify([output.mock.calls, result])).not.toContain('git-secret-value');
  });

  it('저장소 밖에서는 경고하지 않는다', async () => {
    const output = jest.fn();
    const tool = createEnvTool({ fields: { TOKEN: { required: true } } });

    const result = await tool.setup({ rootDir, file: '.env', prompts: promptSet(), output });

    expect(result.changed).toBe(true);
    expect(output.mock.calls.some(([line]) => String(line).startsWith('git에서 무시되지 않는 파일입니다.'))).toBe(false);
    expect(JSON.stringify([output.mock.calls, result])).not.toContain('git-secret-value');
  });
});
