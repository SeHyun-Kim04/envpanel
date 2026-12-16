import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parse } from 'dotenv';
import { parseEnvFile } from '../src/env-file';
import { Project, randomSecret } from '../src/project';
import { renderExample, runExample } from '../src/example';

describe('예시 환경 파일', () => {
  let rootDir: string;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-example-'));
  });

  afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  it('선언과 도움말을 그룹별 예시 파일로 렌더링한다', () => {
    const project = new Project({
      fields: {
        PORT: { group: '서버', default: '8080', description: 'HTTP 포트' },
        SESSION_SECRET: { group: '서버', required: true, generate: randomSecret },
        MAIL_ENABLED: { group: '메일', toggle: '메일 발송', default: 'false' },
        SMTP_PASSWORD: {
          group: '메일',
          required: { when: 'MAIL_ENABLED' },
          secret: true,
          source: '메일 서비스의 SMTP 설정에서 앱 비밀번호를 발급하세요.',
        },
      },
    });

    expect(renderExample(project)).toBe([
      '# ==========================================================',
      '# 서버',
      '# ==========================================================',
      '# [생략 가능] HTTP 포트',
      '# PORT=8080',
      '',
      '# [필수] 필수값이 비어 있으면 자동 생성합니다. 기존 값은 유지합니다.',
      'SESSION_SECRET=',
      '',
      '# ==========================================================',
      '# 메일',
      '# ==========================================================',
      '# [생략 가능] true 또는 false',
      '# MAIL_ENABLED=false',
      '',
      '# [MAIL_ENABLED=true일 때 필수] 준비 방법: 메일 서비스의 SMTP 설정에서 앱 비밀번호를 발급하세요.',
      '# SMTP_PASSWORD=',
      '',
    ].join('\n'));
  });

  it('환경별 필수 조건과 기본값을 반영한다', () => {
    const projectConfig = {
      fields: {
        APP_ENV: { group: '환경' },
        CORS_ORIGINS: { group: '서버', required: { env: ['staging', 'production'] as const } },
        LOG_LEVEL: { group: '서버', default: (env: string) => env === 'local' ? 'debug' : 'info' },
        SENTRY_DSN: { group: '서버', secret: true },
      },
      environment: { key: 'APP_ENV', values: ['local', 'staging', 'production'] as const },
      recommendations: [{ env: 'production', keys: ['SENTRY_DSN'], purpose: '운영 오류 수집' }],
    };
    const production = renderExample(new Project(projectConfig, 'production'));
    const productionLines = production.split('\n');
    expect(productionLines).toContain('APP_ENV=production');
    expect(productionLines).toContain('CORS_ORIGINS=');
    expect(productionLines).toContain('# LOG_LEVEL=info');
    expect(productionLines).toContain('# [production에서 권장]');
    expect(productionLines).toContain('# SENTRY_DSN=');
    expect(productionLines).not.toContain('# CORS_ORIGINS=');

    const local = renderExample(new Project(projectConfig, 'local'));
    const localLines = local.split('\n');
    expect(localLines).toContain('APP_ENV=local');
    expect(localLines).toContain('# [생략 가능 (staging, production에서는 필수)]');
    expect(localLines).toContain('# CORS_ORIGINS=');
    expect(localLines).toContain('# LOG_LEVEL=debug');
    expect(localLines).not.toContain('CORS_ORIGINS=');
  });

  it('비밀 기본값을 숨기고 여러 줄 설명의 키 모양 문장을 보호한다', () => {
    const project = new Project({
      fields: {
        ACTIVE: { required: true },
        PRIVATE_DEFAULT: { secret: true, default: 'never-print' },
        OPTIONAL: { default: 'a b', description: '첫 설명\nNAME=value\n마지막 설명' },
      },
    });
    const rendered = renderExample(project);

    expect(rendered).not.toContain('never-print');
    expect(rendered).toContain('# [생략 가능] 첫 설명\n# > NAME=value\n# 마지막 설명\n# OPTIONAL=\'a b\'');
    expect([...parseEnvFile(rendered).commentedKeys()]).toEqual(['PRIVATE_DEFAULT', 'OPTIONAL']);
    expect(parse(rendered)).toEqual({ ACTIVE: '' });

    const optionalLine = rendered.split('\n').find((line) => line.startsWith('# OPTIONAL='));
    expect(optionalLine).toBeDefined();
    expect(parse(optionalLine!.slice(2))).toEqual({ OPTIONAL: 'a b' });
  });

  it('print는 파일에 손대지 않고 write와 check가 선언을 비교한다', () => {
    const project = new Project({ fields: { TOKEN: { required: true } } });
    const rendered = renderExample(project);
    const printed = runExample(project, { rootDir });
    expect(printed).toEqual({
      lines: rendered.slice(0, -1).split('\n'),
      passed: true,
    });
    expect(fs.readdirSync(rootDir)).toEqual([]);

    const file = 'nested/settings.example';
    const outputLines = [...printed.lines];
    const written = runExample(project, { rootDir, file, mode: 'write' });
    expect(written).toEqual({
      lines: ['저장 완료: nested/settings.example'],
      passed: true,
    });
    outputLines.push(...written.lines);
    expect(fs.readFileSync(path.join(rootDir, file), 'utf8')).toBe(rendered);
    const latest = runExample(project, { rootDir, file, mode: 'write' });
    expect(latest).toEqual({
      lines: ['예시 파일이 이미 최신입니다 — nested/settings.example'],
      passed: true,
    });
    outputLines.push(...latest.lines);
    const checked = runExample(project, { rootDir, file, mode: 'check' });
    expect(checked).toEqual({
      lines: ['예시 파일이 선언과 같습니다 — nested/settings.example'],
      passed: true,
    });
    outputLines.push(...checked.lines);

    fs.writeFileSync(path.join(rootDir, file), rendered.replace(/\n/g, '\r\n'));
    const crlfCheck = runExample(project, { rootDir, file, mode: 'check' });
    expect(crlfCheck.passed).toBe(true);
    outputLines.push(...crlfCheck.lines);
    fs.writeFileSync(path.join(rootDir, file), 'OTHER=value\n');
    const mismatch = runExample(project, { rootDir, file, mode: 'check' });
    expect(mismatch).toEqual({
      lines: ['예시 파일이 선언과 다릅니다 — nested/settings.example. --write로 다시 만드세요.'],
      passed: false,
    });
    outputLines.push(...mismatch.lines);
    const missing = runExample(project, { rootDir, file: 'missing.example', mode: 'check' });
    expect(missing).toEqual({
      lines: ['예시 파일이 없습니다 — missing.example. --write로 만드세요.'],
      passed: false,
    });
    outputLines.push(...missing.lines);
    expect(outputLines.every((line) => !line.startsWith('['))).toBe(true);
    expect(() => runExample(project, { rootDir, file: 'settings.env', mode: 'write' })).toThrow(
      '예시 파일 이름은 .example로 끝나야 합니다: settings.env',
    );
  });

  it('write와 check는 폴더 대상을 일반 파일로 취급하지 않는다', () => {
    const project = new Project({ fields: {} });
    fs.mkdirSync(path.join(rootDir, '.env.example'));

    expect(() => runExample(project, { rootDir, mode: 'write' })).toThrow(
      '일반 파일만 쓸 수 있습니다. 심볼릭 링크는 지원하지 않습니다: .env.example',
    );
    expect(() => runExample(project, { rootDir, mode: 'check' })).toThrow(
      '일반 파일만 쓸 수 있습니다. 심볼릭 링크는 지원하지 않습니다: .env.example',
    );
  });

  it('출력에 가운뎃점을 넣지 않는다', () => {
    const project = new Project({ fields: { TOKEN: { required: true } } });
    const report = runExample(project, { rootDir });

    expect(JSON.stringify([renderExample(project), report])).not.toContain('·');
  });
});
