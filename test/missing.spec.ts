import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { formatCheckReport, formatMissingReport, missingCheckPassed, runCheck } from '../src/check';
import { Project, randomSecret } from '../src/project';

describe('필수 항목 점검', () => {
  let rootDir: string;
  let project: Project;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-missing-'));
    project = new Project({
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
      validate(values) {
        if (values.PORT && !/^\d+$/.test(values.PORT)) {
          return [{ key: 'PORT', type: 'number', message: '포트 번호를 입력하세요.' }];
        }
        return [];
      },
    });
  });

  afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  it('누락 항목만 실패 사유로 보고 형식 오류는 판정에서 제외한다', () => {
    fs.writeFileSync(path.join(rootDir, '.env'), 'PORT=80a\nMAIL_ENABLED=true\n');
    const result = runCheck(project, { rootDir });

    expect(formatMissingReport(result)).toEqual(['필수 항목 누락 2개 — SESSION_SECRET, SMTP_PASSWORD']);
    expect(missingCheckPassed(result)).toBe(false);
    expect(formatCheckReport(result)).toEqual([
      '파일 .env, 메일 발송 켜짐 (MAIL_ENABLED)',
      '필수 항목 누락 2개',
      '  [필수] SESSION_SECRET',
      '    필수값이 비어 있으면 자동 생성합니다. 기존 값은 유지합니다.',
      '  [MAIL_ENABLED=true일 때 필수] SMTP_PASSWORD',
      '    준비 방법: 메일 서비스의 SMTP 설정에서 앱 비밀번호를 발급하세요.',
      '형식 오류 — PORT (포트 번호를 입력하세요.)',
    ]);
    expect(JSON.stringify(formatMissingReport(result))).not.toContain('80a');
    expect(JSON.stringify(formatCheckReport(result))).not.toContain('80a');
  });

  it('필수 항목이 있으면 형식 오류가 있어도 통과한다', () => {
    fs.writeFileSync(
      path.join(rootDir, '.env'),
      'PORT=80a\nSESSION_SECRET=session-value\nMAIL_ENABLED=true\nSMTP_PASSWORD=smtp-value\n',
    );
    const result = runCheck(project, { rootDir });

    expect(result.validationIssues).toContainEqual(expect.objectContaining({ key: 'PORT' }));
    expect(formatMissingReport(result)).toEqual(['필수 항목 누락 없음']);
    expect(missingCheckPassed(result)).toBe(true);
  });

  it('파일이 없으면 파일 안내 다음에 필수 누락을 표시한다', () => {
    const result = runCheck(project, { rootDir });

    expect(formatMissingReport(result)).toEqual([
      '파일이 없습니다. 대화형 설정으로 생성하세요.',
      '필수 항목 누락 1개 — SESSION_SECRET',
    ]);
    expect(missingCheckPassed(result)).toBe(false);
  });

  it('files에서 찾지 못한 파일 문제를 먼저 표시한다', () => {
    fs.writeFileSync(path.join(rootDir, 'present.env'), '');
    const result = runCheck(new Project({ fields: {} }), {
      rootDir,
      files: ['present.env', 'missing.env'],
    });

    expect(formatMissingReport(result)).toEqual([
      '파일 문제 — missing.env (없습니다)',
      '필수 항목 누락 없음',
    ]);
    expect(missingCheckPassed(result)).toBe(false);
  });
});
