import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parse } from 'dotenv';
import { createEnvTool, envCheckPassed, formatCheckReport } from '../src';
import { Project } from '../src/project';
import { EditorModel } from '../src/editor/model';
import { renderEditor } from '../src/editor/view';

function typeCheckEnvironmentRequirements(): void {
  createEnvTool({
    fields: {
      APP_ENV: {},
      STORE_ENCRYPTION_KEY: { required: { env: 'production' } },
    },
    environment: { key: 'APP_ENV', values: ['development', 'production'] },
  });

  // @ts-expect-error Environment requirements must use a value listed in environment.values.
  createEnvTool({ fields: { APP_ENV: {}, PREVIEW_KEY: { required: { env: 'preview' } } }, environment: { key: 'APP_ENV', values: ['development', 'production'] } });
}

void typeCheckEnvironmentRequirements;

describe('독립 프로젝트에서 사용하는 envpanel', () => {
  let rootDir: string;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-cross-project-'));
  });

  afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  function makeTool(generate = jest.fn(() => 'generated-encryption-key')) {
    const tool = createEnvTool({
      fields: {
        APP_ENV: { group: 'runtime' },
        API_ENABLED: { group: 'api', toggle: '외부 API', default: 'false' },
        API_TOKEN: { group: 'api', required: { when: 'API_ENABLED' }, secret: true },
        STORE_ENCRYPTION_KEY: {
          group: 'storage',
          required: { env: ['production', 'staging'] },
          protect: true,
          generate,
          description: '데이터 암호화에 쓰는 기존 환경의 키를 준비하세요.',
          docsUrl: 'https://keys.example.test/issue',
        },
      },
      environment: { key: 'APP_ENV', values: ['development', 'production', 'staging'] },
      validate: (values) =>
        values.STORE_ENCRYPTION_KEY === 'invalid-key'
          ? [{ key: 'STORE_ENCRYPTION_KEY', type: 'invalid', message: '키 형식을 확인하세요.' }]
          : [],
    });
    return { tool, generate };
  }

  function makePrompts() {
    return {
      confirm: jest.fn(async (_options: { message: string; default: boolean }) => true),
      input: jest.fn(async () => ''),
      password: jest.fn(async () => ''),
      select: jest.fn(async () => 'manual'),
      checkbox: jest.fn(async () => [] as string[]),
    };
  }

  it('환경 조건을 guide, check, setup에서 동일하게 판정하고 기존 토글 조건도 유지한다', async () => {
    const { tool } = makeTool();
    const developmentGuide = tool.guide({ env: 'development' }).join('\n');
    const productionGuide = tool.guide({ env: 'production' }).join('\n');
    expect(developmentGuide).toContain('[생략 가능 (production, staging에서는 필수)] STORE_ENCRYPTION_KEY');
    expect(productionGuide).toContain('[production에서 필수] STORE_ENCRYPTION_KEY');
    expect(productionGuide).toContain('데이터 암호화에 쓰는 기존 환경의 키를 준비하세요.\n');
    expect(productionGuide).toMatch(/기존 환경의 키를 준비하세요\.\n.*https:\/\/keys\.example\.test\/issue/);
    expect(productionGuide).toContain('[API_ENABLED=true일 때 필수] API_TOKEN');

    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, 'APP_ENV=development\nAPI_ENABLED=false\n');
    expect(tool.check({ file, env: 'development' }).missingRequiredKeys).toEqual([]);
    expect(tool.check({ file, env: 'production' }).missingRequiredKeys).toEqual([
      'STORE_ENCRYPTION_KEY',
    ]);
    expect(tool.check({ file, env: 'staging' }).missingRequiredKeys).toEqual([
      'STORE_ENCRYPTION_KEY',
    ]);

    const developmentPrompts = makePrompts();
    developmentPrompts.confirm.mockResolvedValueOnce(false);
    const developmentOutput = jest.fn();
    const developmentSetup = await tool.setup({
      rootDir,
      file: '.env',
      env: 'development',
      prompts: developmentPrompts,
      output: developmentOutput,
    });
    expect(developmentSetup.changed).toBe(false);
    expect(developmentSetup.check.missingRequiredKeys).toEqual([]);
    expect(developmentPrompts.password).not.toHaveBeenCalled();

    fs.writeFileSync(file, 'APP_ENV=production\nAPI_ENABLED=false\n');
    const prompts = makePrompts();
    prompts.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    prompts.password.mockResolvedValueOnce('existing-encryption-key');
    const output = jest.fn();
    const result = await tool.setup({ rootDir, file: '.env', env: 'production', prompts, output });
    expect(envCheckPassed(result.check)).toBe(true);
    expect(parse(fs.readFileSync(file, 'utf8')).STORE_ENCRYPTION_KEY).toBe(
      'existing-encryption-key',
    );
    expect(prompts.password).toHaveBeenCalledTimes(1);
    expect(prompts.select).not.toHaveBeenCalled();
    expect(JSON.stringify(output.mock.calls)).not.toContain('existing-encryption-key');
  });

  it('보호된 기존 암호화 키는 재생성하거나 추가 설정에서 교체하지 않는다', async () => {
    const { tool, generate } = makeTool();
    const file = path.join(rootDir, '.env');
    const original =
      'APP_ENV=production\nAPI_ENABLED=false\nSTORE_ENCRYPTION_KEY=existing-encryption-key\n';
    fs.writeFileSync(file, original);
    const prompts = makePrompts();
    prompts.confirm.mockResolvedValueOnce(false);

    const result = await tool.setup({ rootDir, file: '.env', env: 'production', prompts });

    expect(result.changed).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe(original);
    expect(generate).not.toHaveBeenCalled();
    expect(prompts.password).not.toHaveBeenCalled();
    expect(prompts.select).not.toHaveBeenCalled();
    expect(JSON.stringify(prompts.checkbox.mock.calls)).not.toContain('STORE_ENCRYPTION_KEY');
  });

  it('빈 보호 키는 기존 키 입력을 먼저 받고 새 환경 확인을 거절하면 저장하지 않는다', async () => {
    const { tool, generate } = makeTool();
    const file = path.join(rootDir, '.env');
    const prompts = makePrompts();
    prompts.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    prompts.password.mockResolvedValueOnce('');
    const output = jest.fn();

    const result = await tool.setup({
      rootDir,
      file: '.env',
      env: 'production',
      prompts,
      output,
    });

    expect(result.changed).toBe(false);
    expect(result.check.missingRequiredKeys).toContain('STORE_ENCRYPTION_KEY');
    expect(fs.existsSync(file)).toBe(false);
    expect(prompts.password).toHaveBeenCalledTimes(1);
    expect(prompts.confirm.mock.calls[1][0]).toMatchObject({ default: false });
    expect(prompts.confirm.mock.calls[1][0].message).toContain('새 환경');
    expect(generate).not.toHaveBeenCalled();
    expect(JSON.stringify(output.mock.calls)).not.toContain('generated-encryption-key');
  });

  it('새 환경을 명시 확인한 경우만 생성하고 다음 setup에서도 기존 키를 유지한다', async () => {
    const { tool, generate } = makeTool();
    const file = path.join(rootDir, '.env');
    const firstPrompts = makePrompts();
    firstPrompts.confirm
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true);
    firstPrompts.password.mockResolvedValueOnce('');
    const output = jest.fn();

    const first = await tool.setup({
      rootDir,
      file: '.env',
      env: 'production',
      prompts: firstPrompts,
      output,
    });
    const saved = parse(fs.readFileSync(file, 'utf8'));
    expect(envCheckPassed(first.check)).toBe(true);
    expect(saved.STORE_ENCRYPTION_KEY).toBe('generated-encryption-key');
    expect(generate).toHaveBeenCalledTimes(1);

    const secondPrompts = makePrompts();
    secondPrompts.confirm.mockResolvedValueOnce(false);
    const second = await tool.setup({
      rootDir,
      file: '.env',
      env: 'production',
      prompts: secondPrompts,
      output,
    });
    expect(second.changed).toBe(false);
    expect(parse(fs.readFileSync(file, 'utf8')).STORE_ENCRYPTION_KEY).toBe(
      'generated-encryption-key',
    );
    expect(generate).toHaveBeenCalledTimes(1);
    expect(secondPrompts.password).not.toHaveBeenCalled();
    expect(JSON.stringify([output.mock.calls, first, second, formatCheckReport(second.check)])).not.toContain(
      'generated-encryption-key',
    );
  });

  it('유효하지 않은 기존 보호 키는 비밀을 노출하지 않고 중단한다', async () => {
    const { tool } = makeTool();
    const file = path.join(rootDir, '.env');
    const original = 'APP_ENV=production\nAPI_ENABLED=false\nSTORE_ENCRYPTION_KEY=invalid-key\n';
    fs.writeFileSync(file, original);
    const prompts = makePrompts();
    prompts.confirm.mockResolvedValueOnce(false);
    const output = jest.fn();

    await expect(
      tool.setup({ rootDir, file: '.env', env: 'production', prompts, output }),
    ).rejects.toThrow('STORE_ENCRYPTION_KEY 보호 키가 유효하지 않습니다');

    expect(prompts.password).not.toHaveBeenCalled();
    expect(prompts.select).not.toHaveBeenCalled();
    expect(fs.readFileSync(file, 'utf8')).toBe(original);
    expect(JSON.stringify(output.mock.calls)).not.toContain('invalid-key');
  });

  it('형식이 틀린 보호 키 입력은 사유를 보여 주고 그 키만 다시 묻는다', async () => {
    const { tool, generate } = makeTool();
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, 'APP_ENV=production\nAPI_ENABLED=false\n');
    const prompts = makePrompts();
    prompts.confirm.mockResolvedValueOnce(false);
    prompts.password
      .mockResolvedValueOnce('invalid-key')
      .mockResolvedValueOnce('existing-encryption-key');
    const output = jest.fn();

    const result = await tool.setup({ rootDir, file: '.env', env: 'production', prompts, output });

    expect(result.changed).toBe(true);
    expect(envCheckPassed(result.check)).toBe(true);
    expect(prompts.password).toHaveBeenCalledTimes(2);
    expect(parse(fs.readFileSync(file, 'utf8')).STORE_ENCRYPTION_KEY).toBe('existing-encryption-key');
    expect(JSON.stringify(output.mock.calls)).toContain('키 형식을 확인하세요.');
    expect(JSON.stringify(output.mock.calls)).not.toContain('invalid-key');
    expect(JSON.stringify(output.mock.calls)).not.toContain('existing-encryption-key');
    expect(generate).not.toHaveBeenCalled();
    expect(prompts.confirm.mock.calls.some(([options]) => options.message.includes('새 환경'))).toBe(false);
  });

  it('보호 키 검증 문구에 입력값이 있으면 보여 주지 않고, 앞서 입력한 값은 유지한다', async () => {
    const tool = createEnvTool({
      fields: {
        SERVICE_NAME: { required: true },
        DATA_KEY: { required: true, protect: true },
      },
      validate: (values) =>
        values.DATA_KEY && !/^[0-9a-f]{8}$/.test(values.DATA_KEY)
          ? [{
              key: 'DATA_KEY',
              type: 'invalid',
              message: `"DATA_KEY" with value "${values.DATA_KEY}" fails to match the required pattern`,
            }]
          : [],
    });
    const file = path.join(rootDir, '.env');
    const prompts = makePrompts();
    prompts.input.mockResolvedValueOnce('my-service');
    prompts.password.mockResolvedValueOnce('wrong-secret').mockResolvedValueOnce('0123abcd');
    const output = jest.fn();

    const result = await tool.setup({ rootDir, file: '.env', prompts, output });

    expect(result.changed).toBe(true);
    expect(prompts.input).toHaveBeenCalledTimes(1);
    expect(prompts.password).toHaveBeenCalledTimes(2);
    expect(parse(fs.readFileSync(file, 'utf8'))).toMatchObject({
      SERVICE_NAME: 'my-service',
      DATA_KEY: '0123abcd',
    });
    expect(JSON.stringify(output.mock.calls)).not.toContain('wrong-secret');
    expect(JSON.stringify(output.mock.calls)).toContain('DATA_KEY 보호 키 입력값이 유효하지 않습니다');
  });

  it('환경 키 없이 value, unit, protect 설정을 편집기에서 적용한다', () => {
    const project = new Project({
      title: '메일 서비스',
      fields: {
        ENABLED: { value: { type: 'boolean' }, group: '메일' },
        MODE: { value: { type: 'choice', options: ['fast', 'safe'] }, group: '메일' },
        CACHE_TTL: { value: { type: 'number', integer: true, min: 1 }, unit: 's', group: '메일' },
        ENCRYPTION_KEY: { protect: true, group: '보안' },
      },
    });
    const originalText = 'ENABLED=false\nMODE=fast\nCACHE_TTL=120\nENCRYPTION_KEY=protected-value\n';
    const model = new EditorModel({
      project,
      rootDir,
      target: path.join(rootDir, '.env'),
      clean: false,
      originalText,
      fileExists: true,
      setEnvironmentKey: false,
      buildFile: () => ({ contents: originalText, actions: new Map(), retiredKeys: [], blankKeys: [] }),
    });
    model.resize(100, 30);

    expect(model.environmentKey).toBeUndefined();
    model.focusKey('CACHE_TTL');
    expect(renderEditor(model).screen).toContain('120 초 (2분)');
    model.focusKey('ENCRYPTION_KEY');
    model.dispatch({ type: 'key', key: 'enter' });
    expect(model.editing).toBeNull();
    expect(model.message).toBe('보호 중인 키는 바꿀 수 없습니다');
    model.focusKey('ENABLED');
    model.dispatch({ type: 'key', key: 'space' });
    expect(model.values.ENABLED).toBe('true');
    model.focusKey('MODE');
    model.dispatch({ type: 'key', key: 'enter' });
    expect(model.modal?.kind).toBe('choice');
  });

  it('toggle 질문에는 규칙을 출력하지 않고 프로젝트 도움말은 유지한다', async () => {
    const tool = createEnvTool({
      fields: {
        FEATURE: { toggle: '기능', default: 'false', description: '이 기능을 켜는 설명입니다.' },
      },
    });
    const output = jest.fn();
    await tool.setup({ rootDir, file: '.env', prompts: makePrompts(), output });
    const lines = output.mock.calls.flat().join('\n');
    expect(lines).toContain('이 기능을 켜는 설명입니다.');
    expect(lines).not.toContain('true 또는 false');
  });
});
