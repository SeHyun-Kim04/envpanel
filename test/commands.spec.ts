import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  createEnvTool,
  formatMissingReport,
  formatTidyReport,
  missingCheckPassed,
  randomSecret,
} from '../src';
import type { EnvConfig } from '../src/types';

function makeConfig(): EnvConfig {
  return {
    fields: {
      PORT: { group: '서버', default: '8080', description: 'HTTP 포트' },
      SESSION_SECRET: {
        group: '서버',
        required: true,
        generate: randomSecret,
        renamedFrom: 'SESSION_KEY',
      },
      MAIL_ENABLED: { group: '메일', toggle: '메일 발송', default: 'false' },
      SMTP_PASSWORD: {
        group: '메일',
        required: { when: 'MAIL_ENABLED' },
        secret: true,
        source: '메일 서비스의 SMTP 설정에서 앱 비밀번호를 발급하세요.',
      },
    },
    isRetired: (key) => key.startsWith('LEGACY_'),
    validate(values) {
      if (values.PORT && !/^\d+$/.test(values.PORT)) {
        return [{ key: 'PORT', type: 'number', message: '포트 번호를 입력하세요.' }];
      }
      return [];
    },
  };
}

describe('CLI 명령 연결', () => {
  let rootDir: string;
  let oldExitCode: NodeJS.Process['exitCode'];
  let tool: ReturnType<typeof createEnvTool>;
  let log: jest.SpyInstance;
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    oldExitCode = process.exitCode;
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-commands-'));
    jest.spyOn(process, 'cwd').mockReturnValue(rootDir);
    log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    tool = createEnvTool(makeConfig());
  });

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
    process.exitCode = oldExitCode;
    jest.restoreAllMocks();
  });

  async function cli(command: string, args: string[] = []): Promise<void> {
    process.exitCode = undefined;
    log.mockClear();
    warn.mockClear();
    error.mockClear();
    await tool.cli(command, args);
  }

  function lines(spy: jest.SpyInstance): unknown[] {
    return spy.mock.calls.map(([line]) => line);
  }

  it('알 수 없는 명령을 --warn과 무관하게 실패시킨다', async () => {
    const expected = '알 수 없는 명령입니다: nope. setup, check, guide, scan, tidy, example 중 하나를 쓰세요.';
    await cli('nope', []);
    expect(error).toHaveBeenCalledWith(expected);
    expect(process.exitCode).toBe(1);
    expect(fs.readdirSync(rootDir)).toEqual([]);

    await cli('nope', ['--warn']);
    expect(error).toHaveBeenCalledWith(expected);
    expect(process.exitCode).toBe(1);
    expect(fs.readdirSync(rootDir)).toEqual([]);
  });

  it('check --missing은 누락만 판정하고 경고 모드로 통과시킨다', async () => {
    fs.writeFileSync(path.join(rootDir, '.env'), 'PORT=80a\nMAIL_ENABLED=true\n');
    await cli('check', ['--missing']);
    expect(lines(log)).toEqual(['필수 항목 누락 2개 — SESSION_SECRET, SMTP_PASSWORD']);
    expect(process.exitCode).toBe(1);
    expect(error).not.toHaveBeenCalled();

    fs.writeFileSync(
      path.join(rootDir, '.env'),
      'PORT=80a\nSESSION_SECRET=s\nMAIL_ENABLED=true\nSMTP_PASSWORD=p\n',
    );
    await cli('check', ['--missing']);
    expect(lines(log)).toEqual(['필수 항목 누락 없음']);
    expect(process.exitCode).toBe(0);

    fs.writeFileSync(path.join(rootDir, '.env'), 'PORT=80a\nMAIL_ENABLED=true\n');
    await cli('check', ['--missing', '--warn']);
    expect(lines(warn)).toEqual(['필수 항목 누락 2개 — SESSION_SECRET, SMTP_PASSWORD']);
    expect(log).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
    expect(JSON.stringify([lines(log), lines(warn), lines(error)])).not.toContain('80a');
  });

  it('check의 충돌 옵션과 기존 상세 점검을 유지한다', async () => {
    await cli('check', ['--missing', '--verbose']);
    expect(error).toHaveBeenCalledWith('환경 변수 점검 실패: --missing과 --verbose는 함께 쓸 수 없습니다.');
    expect(process.exitCode).toBe(1);

    fs.writeFileSync(path.join(rootDir, '.env'), 'PORT=80a\nMAIL_ENABLED=true\n');
    await cli('check', []);
    expect(log.mock.calls[0]?.[0]).toBe('파일 .env, 메일 발송 켜짐 (MAIL_ENABLED)');
    expect(process.exitCode).toBe(1);
  });

  it('tidy 미리보기, 저장, 재실행을 보고하고 비밀값은 출력하지 않는다', async () => {
    const original = [
      'MAIL_ENABLED=true',
      '# 운영에서 받은 값',
      'SMTP_PASSWORD=app-pass-1234',
      'PORT=',
      'NODE_OPTIONS=--max-old-space-size=4096',
      'SESSION_KEY=old-secret-value',
      'LEGACY_MODE=on',
      '',
    ].join('\n');
    const target = path.join(rootDir, '.env');
    fs.writeFileSync(target, original);
    const before = fs.readdirSync(rootDir);

    await cli('tidy', ['--dry-run']);
    expect(fs.readFileSync(target, 'utf8')).toBe(original);
    expect(fs.readdirSync(rootDir)).toEqual(before);
    expect(log.mock.calls[0]?.[0]).toBe('정리 미리 보기: .env (저장하지 않음)');
    expect(process.exitCode).toBe(0);

    await cli('tidy', []);
    expect(lines(log).slice(0, 6)).toEqual([
      '정리 완료: .env',
      '  이름 변경 — SESSION_KEY 대신 SESSION_SECRET',
      '  빈 값 제거 — PORT (기본값 8080 사용)',
      '  폐기된 키 제거 — LEGACY_MODE',
      '  주석 제거 — 1줄',
      '  등록하지 않은 키 — NODE_OPTIONS (맨 아래로 이동)',
    ]);
    expect(log.mock.calls[6]?.[0]).toEqual(expect.stringMatching(/^원본 백업: \.env\.bak-/));
    expect(process.exitCode).toBe(0);
    expect(fs.readFileSync(target, 'utf8').split('\n').slice(0, 3)).toEqual([
      '# ' + '='.repeat(58),
      '# 서버',
      '# ' + '='.repeat(58),
    ]);
    expect(JSON.stringify(lines(log))).not.toMatch(/app-pass-1234|old-secret-value|max-old-space-size/);

    await cli('tidy', []);
    expect(lines(log)).toEqual(['정리할 내용이 없습니다: .env']);
    expect(process.exitCode).toBe(0);
  });

  it('tidy 옵션 오류와 파일 누락을 명령 전용 문구로 보고한다', async () => {
    await cli('tidy', []);
    expect(error).toHaveBeenCalledWith('환경 변수 정리 실패: 정리할 파일이 없습니다: .env');
    expect(process.exitCode).toBe(1);

    await cli('tidy', ['--verbose']);
    expect(error).toHaveBeenCalledWith('환경 변수 정리 실패: 알 수 없는 옵션입니다: --verbose');
    expect(process.exitCode).toBe(1);

    await cli('tidy', ['--guide']);
    expect(error).toHaveBeenCalledWith('환경 변수 정리 실패: 알 수 없는 옵션입니다: --guide');
    expect(process.exitCode).toBe(1);

    await cli('tidy', ['--file']);
    expect(error).toHaveBeenCalledWith('환경 변수 정리 실패: --file 뒤에 값이 필요합니다.');
    expect(process.exitCode).toBe(1);
  });

  it('tidy는 여러 파일 중 첫 파일만 정리한다', async () => {
    const first = path.join(rootDir, 'first.env');
    const second = path.join(rootDir, 'second.env');
    fs.writeFileSync(first, 'SMTP_PASSWORD=\n');
    fs.writeFileSync(second, 'MAIL_ENABLED=true\n');

    await cli('tidy', ['--file', 'first.env', '--file', 'second.env']);

    expect(fs.readFileSync(first, 'utf8').split('\n')).toContain('SMTP_PASSWORD=');
    expect(fs.readFileSync(second, 'utf8')).toBe('MAIL_ENABLED=true\n');
    expect(process.exitCode).toBe(0);
  });

  it('example을 출력하고 파일 쓰기와 check 결과를 반환한다', async () => {
    await cli('example', []);
    const printed = lines(log) as string[];
    expect(`${printed.join('\n')}\n`).toBe(tool.example());
    expect(printed[0]).toBe('# ' + '='.repeat(58));
    expect(process.exitCode).toBe(0);
    expect(fs.readdirSync(rootDir)).toEqual([]);

    await cli('example', ['--write']);
    expect(lines(log)).toEqual(['저장 완료: .env.example']);
    expect(fs.readFileSync(path.join(rootDir, '.env.example'), 'utf8')).toBe(tool.example());
    expect(process.exitCode).toBe(0);

    await cli('example', ['--write']);
    expect(lines(log)).toEqual(['예시 파일이 이미 최신입니다 — .env.example']);
    expect(process.exitCode).toBe(0);

    await cli('example', ['--check']);
    expect(lines(log)).toEqual(['예시 파일이 선언과 같습니다 — .env.example']);
    expect(process.exitCode).toBe(0);

    fs.writeFileSync(path.join(rootDir, '.env.example'), 'OTHER=value\n');
    await cli('example', ['--check']);
    expect(lines(log)).toEqual(['예시 파일이 선언과 다릅니다 — .env.example. --write로 다시 만드세요.']);
    expect(process.exitCode).toBe(1);

    await cli('example', ['--file', 'settings.example', '--check']);
    expect(lines(log)).toEqual(['예시 파일이 없습니다 — settings.example. --write로 만드세요.']);
    expect(process.exitCode).toBe(1);
  });

  it('example 옵션 오류는 예시 파일 생성 실패로 보고한다', async () => {
    await cli('example', ['--write', '--check']);
    expect(error).toHaveBeenCalledWith('환경 변수 예시 파일 생성 실패: --write와 --check는 함께 쓸 수 없습니다.');
    expect(process.exitCode).toBe(1);

    await cli('example', ['--file', 'a.example', '--file', 'b.example']);
    expect(error).toHaveBeenCalledWith('환경 변수 예시 파일 생성 실패: --file은 example에서 여러 번 지정할 수 없습니다.');
    expect(process.exitCode).toBe(1);

    await cli('example', ['--dry-run']);
    expect(error).toHaveBeenCalledWith('환경 변수 예시 파일 생성 실패: 알 수 없는 옵션입니다: --dry-run');
    expect(process.exitCode).toBe(1);

    await cli('example', ['--file', 'settings.env', '--write']);
    expect(error).toHaveBeenCalledWith(
      '환경 변수 예시 파일 생성 실패: 예시 파일 이름은 .example로 끝나야 합니다: settings.env',
    );
    expect(process.exitCode).toBe(1);
  });

  it('example은 선택한 환경의 기본값과 필수 조건을 반영한다', async () => {
    tool = createEnvTool({
      fields: {
        APP_ENV: {},
        CORS_ORIGINS: { required: { env: 'production' } },
      },
      environment: { key: 'APP_ENV', values: ['local', 'production'] },
    });

    await cli('example', ['--env', 'production']);
    const productionLines = lines(log) as string[];
    expect(productionLines).toContain('APP_ENV=production');
    expect(productionLines).toContain('CORS_ORIGINS=');

    await cli('example', []);
    const localLines = lines(log) as string[];
    expect(localLines).toContain('APP_ENV=local');
    expect(localLines).toContain('# CORS_ORIGINS=');

    await cli('example', ['--env', 'staging']);
    expect(error).toHaveBeenCalledWith('환경 변수 예시 파일 생성 실패: 지원하지 않는 --env 값입니다: staging');
    expect(process.exitCode).toBe(1);
  });

  it('API에서 tidy와 example, 관련 report 함수를 사용할 수 있다', () => {
    const target = path.join(rootDir, '.env');
    fs.writeFileSync(target, 'PORT=\n');
    const before = fs.readdirSync(rootDir);

    const tidyResult = tool.tidy({ rootDir, dryRun: true });
    const checkResult = tool.check({ rootDir });

    expect(tidyResult.changed).toBe(true);
    expect(tidyResult.written).toBe(false);
    expect(fs.readdirSync(rootDir)).toEqual(before);
    expect(tool.example()).toEqual(expect.any(String));
    expect(formatMissingReport(checkResult)).toEqual(expect.any(Array));
    expect(missingCheckPassed(checkResult)).toBe(false);
    expect(formatTidyReport(tidyResult)[0]).toBe('정리 미리 보기: .env (저장하지 않음)');
  });

  it('guide와 setup --guide 회귀 동작을 유지한다', async () => {
    await cli('guide', []);
    expect(process.exitCode).toBe(0);
    expect(log).toHaveBeenCalled();

    await cli('setup', ['--guide']);
    expect(process.exitCode).toBe(0);
    expect(log).toHaveBeenCalled();
    expect(fs.readdirSync(rootDir)).toEqual([]);
  });
});
