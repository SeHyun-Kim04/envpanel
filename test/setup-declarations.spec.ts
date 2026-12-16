import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createEnvTool, envCheckPassed } from '../src';
import type { SetupPrompts } from '../src/types';

jest.mock('@inquirer/prompts', () => ({
  input: jest.fn(async () => 'cli-value'),
  password: jest.fn(async () => 'cli-value'),
  select: jest.fn(async () => 'manual'),
  checkbox: jest.fn(async () => []),
  confirm: jest.fn(async () => true),
}));

describe('여러 파일과 선언을 적용하는 순차 설정', () => {
  let rootDir: string;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-setup-declarations-'));
  });

  afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  function prompts(overrides: Partial<SetupPrompts> = {}): SetupPrompts {
    return {
      input: jest.fn(async () => 'entered-secret-value'),
      password: jest.fn(async () => 'entered-secret-value'),
      select: jest.fn(async () => 'manual'),
      checkbox: jest.fn(async () => []),
      confirm: jest.fn(async () => true),
      ...overrides,
    };
  }

  it('다른 파일의 필수 값과 생성 키를 재사용하고 대상만 새로 만든다', async () => {
    const other = path.join(rootDir, 'other.env');
    const target = path.join(rootDir, 'target.env');
    const otherText = 'REQUIRED=other-secret-value\nGENERATED=other-generated-value\n';
    fs.writeFileSync(other, otherText);
    const generate = jest.fn(() => 'new-generated-value');
    const output = jest.fn();
    const tool = createEnvTool({
      fields: {
        REQUIRED: { required: true },
        GENERATED: { required: true, generate },
      },
    });
    const promptSet = prompts();

    const result = await tool.setup({
      rootDir,
      files: ['target.env', 'other.env'],
      prompts: promptSet,
      output,
    });

    expect(result.changed).toBe(true);
    expect(envCheckPassed(result.check)).toBe(true);
    expect(fs.existsSync(target)).toBe(true);
    expect(fs.readFileSync(other, 'utf8')).toBe(otherText);
    expect(generate).not.toHaveBeenCalled();
    expect(promptSet.input).not.toHaveBeenCalled();
    expect(promptSet.password).not.toHaveBeenCalled();
    expect(output).toHaveBeenCalledWith('값만 읽는 파일: other.env');
    expect(JSON.stringify([output.mock.calls, result])).not.toMatch(/other-secret-value|other-generated-value|new-generated-value/);
  });

  it('추가 설정에서 대상 파일에 값이 있는 키를 다시 묻는다', async () => {
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, 'TOKEN=old-value\n');
    const promptSet = prompts({
      checkbox: jest.fn().mockResolvedValueOnce(['API']).mockResolvedValueOnce(['TOKEN']),
      input: jest.fn(async () => 'new-value'),
    });
    const output = jest.fn();
    const tool = createEnvTool({ fields: { TOKEN: { group: 'API', secret: false } } });

    const result = await tool.setup({ rootDir, file: '.env', prompts: promptSet, output });

    expect(promptSet.input).toHaveBeenCalledTimes(1);
    expect(promptSet.input).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining('엔터로 기존 값 유지'),
    }));
    expect(fs.readFileSync(file, 'utf8')).toContain('TOKEN=new-value');
    expect(result.changed).toBe(true);
    expect(JSON.stringify([output.mock.calls, result])).not.toMatch(/old-value|new-value/);
  });

  it('다른 파일에서 충족된 필수 키는 건너뛸 수 있고 대상에 쓰지 않는다', async () => {
    const other = path.join(rootDir, 'other.env');
    const target = path.join(rootDir, 'target.env');
    const otherText = 'REQUIRED=other-required-secret\n';
    fs.writeFileSync(other, otherText);
    const promptSet = prompts({
      checkbox: jest.fn().mockResolvedValueOnce(['API']).mockResolvedValueOnce(['REQUIRED']),
      input: jest.fn(async () => ''),
    });
    const output = jest.fn();
    const tool = createEnvTool({ fields: { REQUIRED: { required: true, group: 'API' } } });

    const result = await tool.setup({
      rootDir,
      files: ['target.env', 'other.env'],
      prompts: promptSet,
      output,
    });

    expect(promptSet.input).toHaveBeenCalledTimes(1);
    expect(promptSet.input).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining('엔터로 건너뛰기'),
    }));
    const choices = (promptSet.checkbox as jest.Mock).mock.calls[1][0].choices as { name: string; value: string }[];
    expect(choices[0].name).toContain('(다른 파일)');
    expect(output.mock.calls.flat().join('\n')).not.toContain('REQUIRED 값이 필요합니다.');
    expect(fs.existsSync(target)).toBe(true);
    expect(fs.readFileSync(target, 'utf8')).not.toMatch(/^REQUIRED=/m);
    expect(fs.readFileSync(other, 'utf8')).toBe(otherText);
    expect(result.check.missingRequiredKeys).toEqual([]);
    expect(JSON.stringify([output.mock.calls, result])).not.toContain('other-required-secret');
  });

  it('대체 키로 충족된 항목을 추가 설정 선택지에 표시한다', async () => {
    const file = path.join(rootDir, '.env');
    const original = 'ALTERNATIVE=alternative-secret\n';
    fs.writeFileSync(file, original);
    const promptSet = prompts({
      checkbox: jest.fn().mockResolvedValueOnce(['API']).mockResolvedValueOnce(['TOKEN']),
      input: jest.fn(async () => ''),
    });
    const output = jest.fn();
    const tool = createEnvTool({
      fields: {
        ALTERNATIVE: { group: 'API' },
        TOKEN: { group: 'API', alternatives: ['ALTERNATIVE'], secret: false },
      },
    });

    const result = await tool.setup({ rootDir, file: '.env', prompts: promptSet, output });

    const choices = (promptSet.checkbox as jest.Mock).mock.calls[1][0].choices as { name: string; value: string }[];
    expect(choices.find(({ value }) => value === 'TOKEN')?.name).toContain('(대체 키 사용)');
    expect(fs.readFileSync(file, 'utf8')).toBe(original);
    expect(result.changed).toBe(false);
    expect(JSON.stringify([output.mock.calls, result])).not.toContain('alternative-secret');
  });

  it('defaultFiles의 첫 후보를 대상으로 쓰고 둘째 파일은 값만 읽는다', async () => {
    const other = path.join(rootDir, 'second.env');
    fs.writeFileSync(other, 'TOKEN=second-file-secret\n');
    const output = jest.fn();
    const tool = createEnvTool({
      fields: { TOKEN: { required: true } },
      defaultFiles: ['first.env', 'second.env'],
    });

    const result = await tool.setup({ rootDir, prompts: prompts(), output });

    expect(result.changed).toBe(true);
    expect(result.check.files).toEqual(['first.env', 'second.env']);
    expect(fs.existsSync(path.join(rootDir, 'first.env'))).toBe(true);
    expect(fs.readFileSync(other, 'utf8')).toBe('TOKEN=second-file-secret\n');
    expect(output).toHaveBeenCalledWith('값만 읽는 파일: second.env');
    expect(JSON.stringify([output.mock.calls, result])).not.toContain('second-file-secret');
  });

  it('명시한 읽기 전용 파일이 없으면 문제를 알리고 계속 진행한다', async () => {
    const output = jest.fn();
    const tool = createEnvTool({ fields: {} });

    const result = await tool.setup({
      rootDir,
      files: ['target.env', 'missing.env'],
      prompts: prompts(),
      output,
    });

    expect(output).toHaveBeenCalledWith(
      '파일 문제 — missing.env (없습니다). 이 파일은 읽지 않고 진행합니다.',
    );
    expect(result.check.fileProblems).toEqual([{ file: 'missing.env', reason: 'missing' }]);
    expect(envCheckPassed(result.check)).toBe(false);
  });

  it('대체 키로 권장과 필수 항목을 충족하고 다시 묻거나 생성하지 않는다', async () => {
    const target = path.join(rootDir, '.env');
    fs.writeFileSync(target, 'B=existing-alternative-value\n');
    const generateA = jest.fn(() => 'generated-a-value');
    const output = jest.fn();
    const promptSet = prompts({ input: jest.fn(async () => 'path-secret-value') });
    const tool = createEnvTool({
      fields: {
        APP_ENV: {},
        A: { required: true, alternatives: ['B'], generate: generateA },
        B: {},
        PATH: { alternatives: ['PRIVATE_KEY'] },
        PROJECT_ID: { alternatives: ['PATH'] },
        CLIENT_EMAIL: { alternatives: ['PATH'] },
        PRIVATE_KEY: { alternatives: ['PATH'] },
      },
      environment: { key: 'APP_ENV', values: ['development', 'production'] },
      recommendations: [{ purpose: '인증', env: 'production', keys: ['PATH', 'PROJECT_ID', 'CLIENT_EMAIL', 'PRIVATE_KEY'] }],
    });

    const result = await tool.setup({ rootDir, file: '.env', env: 'production', prompts: promptSet, output });

    expect(generateA).not.toHaveBeenCalled();
    expect(promptSet.input).toHaveBeenCalledTimes(1);
    expect(promptSet.input).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('PATH') }));
    expect(result.check.missingRequiredKeys).toEqual([]);
    expect(output.mock.calls.flat().join('\n')).not.toMatch(/path-secret-value|existing-alternative-value|generated-a-value/);
    expect(JSON.stringify(result)).not.toMatch(/path-secret-value|existing-alternative-value|generated-a-value/);
  });

  it('부분 기능만 채운 경우 선택적으로 나머지를 묻고 꺼진 기능은 묻지 않는다', async () => {
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, 'FEATURE_A=existing-feature-value\n');
    const output = jest.fn();
    const promptSet = prompts({ input: jest.fn(async () => 'feature-b-secret') });
    const tool = createEnvTool({
      fields: { FEATURE_A: {}, FEATURE_B: {}, OFF_A: {}, OFF_B: {} },
      features: [
        { name: '부분 기능', keys: ['FEATURE_A', 'FEATURE_B'] },
        { name: '꺼진 기능', keys: ['OFF_A', 'OFF_B'] },
      ],
    });

    await tool.setup({ rootDir, file: '.env', prompts: promptSet, output });

    expect(promptSet.confirm).toHaveBeenCalledWith(expect.objectContaining({
      message: '부분 기능 기능에 필요한 값을 채울까요?',
      default: true,
    }));
    expect(promptSet.input).toHaveBeenCalledTimes(1);
    expect(promptSet.input).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('FEATURE_B') }));
    expect((promptSet.confirm as jest.Mock).mock.calls.some(([item]: [{ message: string }]) => item.message === '꺼진 기능 기능에 필요한 값을 채울까요?')).toBe(false);
    expect(output.mock.calls.flat().join('\n')).not.toMatch(/existing-feature-value|feature-b-secret/);

    const declinedFile = path.join(rootDir, 'declined.env');
    const declinedOriginal = 'FEATURE_A=declined-feature-secret\n';
    fs.writeFileSync(declinedFile, declinedOriginal);
    const declined = prompts({ confirm: jest.fn(async ({ message }) => message !== '부분 기능 기능에 필요한 값을 채울까요?') });
    const declinedTool = createEnvTool({
      fields: { FEATURE_A: {}, FEATURE_B: {}, OFF_A: {}, OFF_B: {} },
      features: [
        { name: '부분 기능', keys: ['FEATURE_A', 'FEATURE_B'] },
        { name: '꺼진 기능', keys: ['OFF_A', 'OFF_B'] },
      ],
    });
    const unchanged = await declinedTool.setup({ rootDir, file: 'declined.env', prompts: declined, output: jest.fn() });
    expect(declined.input).not.toHaveBeenCalled();
    expect(unchanged.changed).toBe(false);
    expect(fs.readFileSync(declinedFile, 'utf8')).toBe(declinedOriginal);
  });

  it('환경 권장 질문은 지정한 환경에서만 나온다', async () => {
    const tool = createEnvTool({
      fields: { APP_ENV: {}, TOKEN: {} },
      environment: { key: 'APP_ENV', values: ['development', 'production'] },
      recommendations: [{ purpose: '외부 연결', env: 'production', keys: ['TOKEN'] }],
    });
    const production = prompts();
    const development = prompts();
    const productionOutput = jest.fn();
    const developmentOutput = jest.fn();

    const productionResult = await tool.setup({ rootDir, file: 'production.env', env: 'production', prompts: production, output: productionOutput });
    const developmentResult = await tool.setup({ rootDir, file: 'development.env', env: 'development', prompts: development, output: developmentOutput });

    expect(production.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: '외부 연결에 필요한 값을 채울까요?' }));
    expect((development.confirm as jest.Mock).mock.calls.some(([item]: [{ message: string }]) => item.message === '외부 연결에 필요한 값을 채울까요?')).toBe(false);
    expect(JSON.stringify([productionOutput.mock.calls, developmentOutput.mock.calls, productionResult, developmentResult])).not.toContain('entered-secret-value');
  });

  it('옛 이름을 같은 줄 위치와 따옴표로 바꾸고 요약에 변경을 표시한다', async () => {
    const file = path.join(rootDir, '.env');
    const original = "FIRST=one\n  export OLD_NAME = 'old-secret-value'\nLAST=two\n";
    fs.writeFileSync(file, original);
    const output = jest.fn();
    const promptSet = prompts();
    const tool = createEnvTool({ fields: { FIRST: {}, NEW_NAME: { renamedFrom: 'OLD_NAME' }, LAST: {} } });

    const result = await tool.setup({ rootDir, file: '.env', prompts: promptSet, output });

    expect(promptSet.confirm).toHaveBeenCalledWith(expect.objectContaining({
      message: 'OLD_NAME 대신 NEW_NAME 이름으로 바꿀까요? 값은 그대로 둡니다.',
      default: true,
    }));
    expect(fs.readFileSync(file, 'utf8')).toBe("FIRST=one\n  export NEW_NAME = 'old-secret-value'\nLAST=two\n");
    expect(output).toHaveBeenCalledWith('  OLD_NAME NEW_NAME 이름으로 변경');
    expect(JSON.stringify([output.mock.calls, result])).not.toContain('old-secret-value');
  });

  it('이름 변경을 거절하면 옛 이름을 유지하고 새 이름을 묻지 않는다', async () => {
    const file = path.join(rootDir, '.env');
    const original = 'OLD_NAME=old-value-secret\n';
    fs.writeFileSync(file, original);
    const promptSet = prompts({ confirm: jest.fn(async ({ message }) => message !== 'OLD_NAME 대신 NEW_NAME 이름으로 바꿀까요? 값은 그대로 둡니다.') });
    const tool = createEnvTool({ fields: { NEW_NAME: { renamedFrom: 'OLD_NAME' } } });
    const output = jest.fn();

    const result = await tool.setup({ rootDir, file: '.env', prompts: promptSet, output });

    expect(fs.readFileSync(file, 'utf8')).toBe(original);
    expect(promptSet.input).not.toHaveBeenCalled();
    expect(promptSet.password).not.toHaveBeenCalled();
    expect(result.changed).toBe(false);
    expect(JSON.stringify([output.mock.calls, result])).not.toContain('old-value-secret');
  });

  it('새 이름 빈 줄에는 옛 값을 옮기고 옛 줄의 값을 지운다', async () => {
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, 'OLD_NAME=old-secret-value\nNEW_NAME=\n');
    const tool = createEnvTool({ fields: { NEW_NAME: { renamedFrom: 'OLD_NAME' } } });
    const output = jest.fn();

    const result = await tool.setup({ rootDir, file: '.env', prompts: prompts(), output });

    const contents = fs.readFileSync(file, 'utf8');
    expect(contents).toMatch(/# OLD_NAME=\n/);
    expect(contents).toMatch(/NEW_NAME=old-secret-value/);
    expect(contents).not.toMatch(/^OLD_NAME=/m);
    expect(contents).not.toMatch(/# OLD_NAME=old-secret-value/);
    expect(JSON.stringify([output.mock.calls, result])).not.toContain('old-secret-value');
  });

  it('사용 중인 옛 이름은 폐기 키로 묻거나 주석 처리하지 않는다', async () => {
    const file = path.join(rootDir, '.env');
    const original = 'OLD_NAME=old-retired-secret\n';
    fs.writeFileSync(file, original);
    const promptSet = prompts();
    const output = jest.fn();
    const tool = createEnvTool({
      fields: { NEW_NAME: { renamedFrom: 'OLD_NAME' } },
      isRetired: (key) => key === 'OLD_NAME',
    });

    const result = await tool.setup({ rootDir, file: '.env', prompts: promptSet, output });

    expect((promptSet.confirm as jest.Mock).mock.calls.some(([item]: [{ message: string }]) => item.message.includes('폐기된 키'))).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe('NEW_NAME=old-retired-secret\n');
    expect(result.check.retiredKeys).toEqual([]);
    expect(JSON.stringify([output.mock.calls, result])).not.toContain('old-retired-secret');
  });

  it('CLI에서 setup의 --file을 여러 번 받아 첫 파일에만 쓴다', async () => {
    const target = path.join(rootDir, 'target.env');
    const other = path.join(rootDir, 'other.env');
    const otherText = 'REQUIRED=cli-other-secret\n';
    fs.writeFileSync(other, otherText);
    const tool = createEnvTool({ fields: { REQUIRED: { required: true } } });
    const previousExitCode = process.exitCode;
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await tool.cli('setup', ['--plain', '--file', target, '--file', other]);

      expect(process.exitCode).toBe(0);
      expect(fs.existsSync(target)).toBe(true);
      expect(fs.readFileSync(other, 'utf8')).toBe(otherText);
      expect(log.mock.calls.flat().join('\n')).toContain(`값만 읽는 파일: ${other}`);
      expect(error).not.toHaveBeenCalled();
      expect(log.mock.calls.flat().join('\n')).not.toContain('cli-other-secret');
    } finally {
      process.exitCode = previousExitCode;
      log.mockRestore();
      error.mockRestore();
    }
  });
});
