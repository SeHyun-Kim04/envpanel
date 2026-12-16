import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseEnvFile } from '../src/env-file';
import { Project, randomSecret } from '../src/project';
import { buildSetupFile } from '../src/setup';
import { formatTidyReport, runTidy } from '../src/tidy';

function createProject(groupHeaders?: Record<string, string>): Project {
  return new Project({
    fields: {
      PORT: { group: '서버', default: '8080', description: 'HTTP 포트' },
      SESSION_SECRET: {
        group: '서버',
        required: true,
        generate: randomSecret,
        renamedFrom: 'SESSION_KEY',
      },
      MAIL_ENABLED: { group: '메일', toggle: '메일 발송', default: 'false' },
      MAIL_FROM: { group: '메일' },
      SMTP_PASSWORD: {
        group: '메일',
        required: { when: 'MAIL_ENABLED' },
        secret: true,
        source: '메일 서비스의 SMTP 설정에서 앱 비밀번호를 발급하세요.',
      },
    },
    isRetired: (key) => key.startsWith('LEGACY_'),
    ...(groupHeaders ? { groupHeaders } : {}),
  });
}

describe('env 파일 정리', () => {
  let rootDir: string;
  let project: Project;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-tidy-'));
    project = createProject();
  });

  afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  it('옛 이름, 빈 값, 폐기 키, 주석과 그룹 순서를 정리하고 원본을 백업한다', () => {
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

    const result = runTidy(project, { rootDir });
    const expected = [
      '# ==========================================================',
      '# 서버',
      '# ==========================================================',
      'SESSION_SECRET=old-secret-value',
      '',
      '# ==========================================================',
      '# 메일',
      '# ==========================================================',
      'MAIL_ENABLED=true',
      'SMTP_PASSWORD=app-pass-1234',
      '',
      '# ==========================================================',
      '# 등록하지 않은 키',
      '# ==========================================================',
      'NODE_OPTIONS=--max-old-space-size=4096',
      '',
    ].join('\n');

    expect(fs.readFileSync(target, 'utf8')).toBe(expected);
    expect(result).toMatchObject({
      env: '',
      file: '.env',
      changed: true,
      written: true,
      renamed: [{ key: 'SESSION_KEY', preferred: 'SESSION_SECRET' }],
      blankRemoved: [{ key: 'PORT', fallback: '8080' }],
      retiredRemoved: ['LEGACY_MODE'],
      commentLinesRemoved: 1,
      unregisteredKeys: ['NODE_OPTIONS'],
    });
    expect(result.backupFile).toMatch(/^\.env\.bak-/);
    expect(fs.readFileSync(path.join(rootDir, result.backupFile!), 'utf8')).toBe(original);
    const report = formatTidyReport(result);
    expect(report).toEqual([
      '정리 완료: .env',
      '  이름 변경 — SESSION_KEY 대신 SESSION_SECRET',
      '  빈 값 제거 — PORT (기본값 8080 사용)',
      '  폐기된 키 제거 — LEGACY_MODE',
      '  주석 제거 — 1줄',
      '  등록하지 않은 키 — NODE_OPTIONS (맨 아래로 이동)',
      expect.stringMatching(/^원본 백업: \.env\.bak-/),
    ]);
    expect(JSON.stringify([result, report])).not.toMatch(/app-pass-1234|old-secret-value|max-old-space-size/);
  });

  it('미리보기는 파일과 폴더를 그대로 둔다', () => {
    const target = path.join(rootDir, '.env');
    fs.writeFileSync(target, 'PORT=\n');
    const before = fs.readdirSync(rootDir);

    const result = runTidy(project, { rootDir, dryRun: true });

    expect(fs.readFileSync(target, 'utf8')).toBe('PORT=\n');
    expect(fs.readdirSync(rootDir)).toEqual(before);
    expect(result).toMatchObject({ changed: true, written: false });
    expect(result.backupFile).toBeUndefined();
    expect(formatTidyReport(result)[0]).toBe('정리 미리 보기: .env (저장하지 않음)');
  });

  it('정리된 파일을 다시 실행하면 변경과 백업이 생기지 않는다', () => {
    fs.writeFileSync(path.join(rootDir, '.env'), 'PORT=8080\n');
    runTidy(project, { rootDir });
    const before = fs.readdirSync(rootDir);

    const result = runTidy(project, { rootDir });

    expect(result.changed).toBe(false);
    expect(result.written).toBe(false);
    expect(result.backupFile).toBeUndefined();
    expect(formatTidyReport(result)).toEqual(['정리할 내용이 없습니다: .env']);
    expect(fs.readdirSync(rootDir)).toEqual(before);
  });

  it('없는 파일, 심볼릭 링크와 예시 파일을 거부한다', () => {
    expect(() => runTidy(project, { rootDir })).toThrow('정리할 파일이 없습니다: .env');

    const linkTarget = path.join(rootDir, 'target.env');
    const link = path.join(rootDir, 'link.env');
    fs.writeFileSync(linkTarget, 'PORT=8080\n');
    fs.symlinkSync(linkTarget, link);
    expect(() => runTidy(project, { rootDir, file: 'link.env' })).toThrow(
      '일반 파일만 정리할 수 있습니다. 심볼릭 링크는 지원하지 않습니다.',
    );

    fs.writeFileSync(path.join(rootDir, '.env.example'), 'PORT=8080\n');
    expect(() => runTidy(project, { rootDir, file: '.env.example' })).toThrow(
      '예시 파일은 정리하지 않습니다. example 명령으로 다시 만드세요.',
    );
  });

  it('중복 키와 해석할 수 없는 줄을 그대로 두고 중단한다', () => {
    const target = path.join(rootDir, '.env');
    const duplicate = 'PORT=8080\nPORT=9090\n';
    fs.writeFileSync(target, duplicate);
    expect(() => runTidy(project, { rootDir })).toThrow('PORT 항목이 중복되어 정리를 중단합니다.');
    expect(fs.readFileSync(target, 'utf8')).toBe(duplicate);

    const invalid = '이 줄은 env 설정이 아닙니다\n';
    fs.writeFileSync(target, invalid);
    expect(() => runTidy(project, { rootDir })).toThrow('1행을 해석할 수 없어 정리를 중단합니다.');
    expect(fs.readFileSync(target, 'utf8')).toBe(invalid);
  });

  it('CRLF 줄 끝을 유지한다', () => {
    const target = path.join(rootDir, '.env');
    fs.writeFileSync(target, 'MAIL_ENABLED=true\r\nPORT=8080\r\n');

    runTidy(project, { rootDir });

    const result = fs.readFileSync(target, 'utf8');
    expect(result).toContain('# 서버\r\n');
    expect(result).toContain('PORT=8080\r\n');
    expect(result.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('파일 환경을 추론하고 명시한 환경을 우선한다', () => {
    const environmentProject = new Project({
      fields: {
        APP_ENV: {},
        CORS_ORIGINS: { required: { env: 'production' } },
      },
      environment: { key: 'APP_ENV', values: ['local', 'production'] },
    });
    const target = path.join(rootDir, '.env');
    fs.writeFileSync(target, 'APP_ENV=production\nCORS_ORIGINS=\n');

    runTidy(environmentProject, { rootDir });
    expect(fs.readFileSync(target, 'utf8')).toContain('CORS_ORIGINS=\n');

    fs.writeFileSync(target, 'APP_ENV=production\nCORS_ORIGINS=\n');
    runTidy(environmentProject, { rootDir, env: 'local' });
    expect(fs.readFileSync(target, 'utf8')).not.toContain('CORS_ORIGINS=');
  });

  it('다른 파일의 값으로 필수 조건을 판단하고 두 번째 파일은 쓰지 않는다', () => {
    const first = path.join(rootDir, 'first.env');
    const second = path.join(rootDir, 'second.env');
    fs.writeFileSync(first, 'SMTP_PASSWORD=\n');
    fs.writeFileSync(second, 'MAIL_ENABLED=true\n');

    runTidy(project, { rootDir, files: ['first.env', 'second.env'] });

    expect(fs.readFileSync(first, 'utf8')).toContain('SMTP_PASSWORD=\n');
    expect(fs.readFileSync(second, 'utf8')).toBe('MAIL_ENABLED=true\n');
  });

  it('옛 그룹 머리줄은 제거 수에 포함하지 않고 새 머리줄로 바꾼다', () => {
    fs.writeFileSync(path.join(rootDir, '.env'), '# [서버]\nPORT=8080\n');

    const result = runTidy(project, { rootDir });

    expect(result.commentLinesRemoved).toBe(0);
    expect(fs.readFileSync(path.join(rootDir, '.env'), 'utf8')).toContain('# ==========================================================\n# 서버\n');
  });

  it('그룹 제목의 키 모양 줄을 안전하게 주석 처리한다', () => {
    const custom = createProject({ 서버: 'NAME=header\n추가 안내' });
    fs.writeFileSync(path.join(rootDir, '.env'), 'PORT=8080\n');

    runTidy(custom, { rootDir });

    const output = fs.readFileSync(path.join(rootDir, '.env'), 'utf8');
    expect(output).toContain('# > NAME=header\n# 추가 안내\n');
  });

  it('새 파일과 기존 그룹 파일을 buildSetupFile로 정렬한다', () => {
    const newFile = buildSetupFile(project, '', { PORT: '8080' }, { fileExists: false });
    expect(newFile.contents).toContain('# ==========================================================\n# 서버\n# ==========================================================\nPORT=8080');

    const original = [
      '# ==========================================================',
      '# 서버',
      '# ==========================================================',
      'PORT=8080',
      '',
      '# ==========================================================',
      '# 메일',
      '# ==========================================================',
      'MAIL_ENABLED=false',
      '',
    ].join('\n');
    const plan = buildSetupFile(project, original, {
      PORT: '8080',
      MAIL_ENABLED: 'true',
      MAIL_FROM: 'noreply@example.test',
    }, { fileExists: true });
    expect(plan.contents.indexOf('# 메일')).toBeGreaterThan(plan.contents.indexOf('PORT=8080'));
    expect(plan.contents).toContain('MAIL_ENABLED=true');
    expect(plan.contents).toContain('MAIL_ENABLED=true\nMAIL_FROM=noreply@example.test');
  });

  it('보고와 결과 객체에 환경 값을 넣지 않는다', () => {
    fs.writeFileSync(path.join(rootDir, '.env'), 'SMTP_PASSWORD=private-smtp-value\nSESSION_KEY=private-session-value\n');

    const result = runTidy(project, { rootDir });

    expect(JSON.stringify([result, formatTidyReport(result)])).not.toMatch(/private-smtp-value|private-session-value/);
    expect(parseEnvFile(fs.readFileSync(path.join(rootDir, '.env'), 'utf8')).activeKeys()).toContain('SMTP_PASSWORD');
  });
});
