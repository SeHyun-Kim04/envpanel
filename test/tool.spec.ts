import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parse } from 'dotenv';
import { createEnvTool, envCheckPassed, formatCheckReport } from '../src';

describe('다른 프로젝트의 환경 변수 설정', () => {
  let rootDir: string;
  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-sdk-'));
  });
  afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  it('프로젝트가 선언한 스위치, 생성기, 발급처와 검증 함수만으로 설정하고 점검한다', async () => {
    const generate = jest.fn(() => 'generated-credential');
    const tool = createEnvTool({
      fields: {
        MAIL: { toggle: '메일 발송', group: '메일' },
        SMTP_LOGIN: {
          group: '메일',
          required: { when: 'MAIL' },
          secret: true,
          source: '메일 관리자에게 요청하세요.',
        },
        COOKIE: { group: '인증', required: true, generate },
        PORT: { default: '8080' },
      },
      validate: (values) =>
        values.SMTP_LOGIN === 'wrong'
          ? [{ key: 'SMTP_LOGIN', type: 'invalid', message: '로그인을 확인하세요.' }]
          : [],
    });
    const output = jest.fn();
    const prompts = {
      confirm: jest.fn(async () => true),
      input: jest.fn(),
      password: jest.fn().mockResolvedValueOnce('wrong').mockResolvedValueOnce('smtp-credential'),
      checkbox: jest.fn(async () => []),
      select: jest.fn(),
    };
    const options = { rootDir, file: '.service.env', output, prompts };
    const guide = tool.guide().join('\n');
    expect(guide.split('\n')[0]).toBe('환경 변수 안내. .env를 읽거나 변경하지 않습니다.');
    expect(guide).not.toContain('·');
    expect(guide).toContain('[필수] COOKIE');
    expect(guide).toContain('[MAIL=true일 때 필수] SMTP_LOGIN');
    expect(guide).toContain('메일 관리자에게 요청하세요.');
    expect(guide).toContain('[생략 가능] PORT (기본값 8080)');
    expect(tool.check(options).missingRequiredKeys).toEqual(['COOKIE']);
    const checkReport = formatCheckReport(tool.check(options), true);
    expect(checkReport[0]).toBe('파일 .service.env, 메일 발송 꺼짐 (MAIL)');
    expect(checkReport.join('\n')).not.toContain('·');
    expect(generate).not.toHaveBeenCalled();
    expect(fs.readdirSync(rootDir)).toEqual([]);

    const result = await tool.setup(options);
    expect(envCheckPassed(result.check)).toBe(true);
    expect(parse(fs.readFileSync(path.join(rootDir, options.file)))).toEqual({
      MAIL: 'true',
      SMTP_LOGIN: 'smtp-credential',
      COOKIE: 'generated-credential',
    });
    expect(prompts.password).toHaveBeenCalledTimes(2);
    expect(prompts.select).not.toHaveBeenCalled();
    expect(prompts.input).not.toHaveBeenCalled();
    expect(JSON.stringify([output.mock.calls, prompts.checkbox.mock.calls])).not.toContain('·');
    expect(output).toHaveBeenCalledWith(expect.stringContaining('로그인을 확인하세요.'));
    expect((await tool.setup(options)).changed).toBe(false);
    expect(generate).toHaveBeenCalledTimes(1);
    const logs = JSON.stringify([output.mock.calls, result, formatCheckReport(tool.check(options), true)]);
    expect(logs).not.toMatch(/generated-credential|smtp-credential|wrong|KB_ENABLED|NODE_ENV|Board/);
  });

  it('비밀 항목의 기본값을 안내에 노출하지 않고 조건부 누락을 점검한다', () => {
    const tool = createEnvTool({
      fields: {
        MAIL: { toggle: '메일', default: 'true' },
        SMTP_PASSWORD: { required: { when: 'MAIL' }, default: 'never-print' },
      },
    });
    expect(tool.guide().join('\n')).not.toContain('never-print');
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, 'MAIL=true\n');
    const result = tool.check({ file });
    expect(result.missingRequiredKeys).toEqual(['SMTP_PASSWORD']);
    expect(formatCheckReport(result).join('\n')).toContain('[MAIL=true일 때 필수] SMTP_PASSWORD');
    fs.writeFileSync(file, 'MAIL=false\n');
    expect(envCheckPassed(tool.check({ file }))).toBe(true);
    fs.writeFileSync(file, 'MAIL=typo\n');
    expect(tool.check({ file }).validationIssues).toContainEqual(
      expect.objectContaining({ key: 'MAIL', type: 'boolean' }),
    );
  });

  it('존재하지 않는 스위치를 참조한 경우 필수 항목을 조용히 생략하지 않는다', () => {
    const tool = createEnvTool({ fields: { SMTP_PASSWORD: { required: { when: 'UNKNOWN' } } } });
    expect(() => tool.check({ rootDir })).toThrow('UNKNOWN');
  });

  it('발급받아야 하는 보호 키는 빈 입력에 생성 여부를 묻지 않고 다시 입력받는다', async () => {
    const tool = createEnvTool({ fields: { API_KEY: { required: true, protect: true } } });
    const output = jest.fn();
    const prompts = {
      confirm: jest.fn(async () => true),
      password: jest.fn().mockResolvedValueOnce('').mockResolvedValueOnce('test-credential'),
      input: jest.fn(),
      checkbox: jest.fn(async () => []),
      select: jest.fn(),
    };
    const result = await tool.setup({ rootDir, output, prompts });
    expect(result.changed).toBe(true);
    expect(prompts.confirm).toHaveBeenCalledTimes(1);
    expect(prompts.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: '저장할까요?' }));
    expect(prompts.password).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(output.mock.calls)).not.toContain('test-credential');
    expect(parse(fs.readFileSync(path.join(rootDir, '.env'))).API_KEY).toBe('test-credential');
  });

  it('생성값이 검증을 통과하지 못하면 값을 노출하거나 저장하지 않는다', async () => {
    const tool = createEnvTool({
      fields: { SIGNING: { required: true, generate: () => 'bad-generated-value' } },
      validate: () => [{ key: 'SIGNING', type: 'invalid' }],
    });
    const output = jest.fn();
    await expect(tool.setup({ rootDir, output })).rejects.toThrow('SIGNING 자동 생성값이 유효하지 않습니다');
    expect(JSON.stringify(output.mock.calls)).not.toContain('bad-generated-value');
    expect(fs.readdirSync(rootDir)).toEqual([]);
  });

  it('CLI의 --plain은 TTY에서도 순차 설정을 선택한다', async () => {
    const tool = createEnvTool({
      fields: { APP_ENV: { required: true } },
      environment: { key: 'APP_ENV', values: ['development', 'production'] },
    });
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, 'APP_ENV=development\n');
    const stdin = process.stdin;
    const stdout = process.stdout;
    const savedDescriptors = [
      [stdin, 'isTTY'], [stdin, 'setRawMode'],
      [stdout, 'isTTY'], [stdout, 'columns'], [stdout, 'rows'],
    ] as const;
    const descriptors = savedDescriptors.map(([stream, key]) => Object.getOwnPropertyDescriptor(stream, key));
    const previousExitCode = process.exitCode;
    const rawMode = jest.fn();
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      Object.defineProperty(stdin, 'isTTY', { configurable: true, value: true });
      Object.defineProperty(stdin, 'setRawMode', { configurable: true, value: rawMode });
      Object.defineProperty(stdout, 'isTTY', { configurable: true, value: true });
      Object.defineProperty(stdout, 'columns', { configurable: true, value: 100 });
      Object.defineProperty(stdout, 'rows', { configurable: true, value: 30 });

      await tool.cli('setup', ['--plain', '--file', file]);

      expect(rawMode).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(expect.stringContaining('기존 설정 수정'));
      expect(process.exitCode).toBe(0);
    } finally {
      savedDescriptors.forEach(([stream, key], index) => {
        if (descriptors[index]) Object.defineProperty(stream, key, descriptors[index]!);
        else Reflect.deleteProperty(stream, key);
      });
      process.exitCode = previousExitCode;
      log.mockRestore();
    }
  });
});
