import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createEnvTool, envCheckPassed, formatCheckReport } from '../src';
import { Project } from '../src/project';

function typeCheckEnvironmentRecommendations(): void {
  createEnvTool({
    fields: { APP_ENV: {}, BACKUP_REGION: {} },
    environment: { key: 'APP_ENV', values: ['development', 'production'] },
    recommendations: [{ env: 'production', keys: ['BACKUP_REGION'], purpose: '백업' }],
  });

  // @ts-expect-error Environment recommendations must use a listed environment.
  createEnvTool({ fields: { APP_ENV: {}, BACKUP_REGION: {} }, environment: { key: 'APP_ENV', values: ['development', 'production'] }, recommendations: [{ env: 'preview', keys: ['BACKUP_REGION'], purpose: '백업' }] });
}

void typeCheckEnvironmentRecommendations;

describe('env 선언과 점검 결과', () => {
  let rootDir: string;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-declarations-'));
  });

  afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  it('기능 묶음의 off, partial, on과 guide 라벨을 출력한다', () => {
    const tool = createEnvTool({
      fields: {
        MAIL_TOKEN: {},
        MAIL_SECRET: {},
      },
      features: [{ name: '메일', keys: ['MAIL_TOKEN', 'MAIL_SECRET'] }],
    });
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, '');
    const off = tool.check({ file });
    expect(off.features).toEqual([{ name: '메일', keys: ['MAIL_TOKEN', 'MAIL_SECRET'], state: 'off', missing: [] }]);

    fs.writeFileSync(file, 'MAIL_TOKEN=feature-secret\n');
    const partial = tool.check({ file });
    expect(partial.features).toEqual([{ name: '메일', keys: ['MAIL_TOKEN', 'MAIL_SECRET'], state: 'partial', missing: ['MAIL_SECRET'] }]);
    expect(envCheckPassed(partial)).toBe(true);
    expect(formatCheckReport(partial)).toContain('기능 일부만 설정됨 — 메일: MAIL_SECRET');
    expect(tool.guide().join('\n')).toContain('생략 가능 (메일 기능에 함께 필요)');

    fs.writeFileSync(file, 'MAIL_TOKEN=feature-secret\nMAIL_SECRET=other-secret\n');
    const on = tool.check({ file });
    expect(on.features).toEqual([{ name: '메일', keys: ['MAIL_TOKEN', 'MAIL_SECRET'], state: 'on', missing: [] }]);
    expect(formatCheckReport(off)).toContain('꺼진 기능 — 메일');
    expect(JSON.stringify([off, partial, on, formatCheckReport(partial), tool.guide()])).not.toContain(
      'feature-secret',
    );
    expect(JSON.stringify([off, partial, on, formatCheckReport(partial), tool.guide()])).not.toContain(
      'other-secret',
    );
  });

  it('대체 키로 기능 일부만 채우면 off이고 모두 채우면 on이다', () => {
    const tool = createEnvTool({
      fields: {
        STORAGE_ID: { alternatives: ['OLD_STORAGE_ID'] },
        OLD_STORAGE_ID: {},
        STORAGE_SECRET: { alternatives: ['OLD_STORAGE_SECRET'] },
        OLD_STORAGE_SECRET: {},
      },
      features: [{ name: '저장', keys: ['STORAGE_ID', 'STORAGE_SECRET'] }],
    });
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, 'OLD_STORAGE_ID=stored-id\n');
    expect(tool.check({ file }).features).toEqual([
      { name: '저장', keys: ['STORAGE_ID', 'STORAGE_SECRET'], state: 'off', missing: [] },
    ]);

    fs.writeFileSync(file, 'OLD_STORAGE_ID=stored-id\nOLD_STORAGE_SECRET=stored-secret\n');
    expect(tool.check({ file }).features).toEqual([
      { name: '저장', keys: ['STORAGE_ID', 'STORAGE_SECRET'], state: 'on', missing: [] },
    ]);
  });

  it('환경 권장은 해당 환경에서만 경고하고 통과를 유지한다', () => {
    const tool = createEnvTool({
      fields: { APP_ENV: {}, BACKUP_REGION: {} },
      environment: { key: 'APP_ENV', values: ['development', 'production'] },
      recommendations: [{ env: 'production', keys: ['BACKUP_REGION'], purpose: '백업' }],
    });
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, '');

    const production = tool.check({ file, env: 'production' });
    const development = tool.check({ file, env: 'development' });

    expect(production.warnings).toContain('백업 설정 누락: BACKUP_REGION');
    expect(development.warnings).toEqual([]);
    expect(envCheckPassed(production)).toBe(true);
    expect(envCheckPassed(development)).toBe(true);
    expect(formatCheckReport(production)).toContain('주의 — 백업 설정 누락: BACKUP_REGION');
    expect(tool.guide({ env: 'production' }).join('\n')).toContain(
      '[production에서 권장] BACKUP_REGION',
    );
    expect(tool.guide({ env: 'development' }).join('\n')).toContain(
      '[생략 가능 (production에서 권장)] BACKUP_REGION',
    );
  });

  it('환경 권장에 없는 환경을 지정하면 생성 시 오류가 난다', () => {
    const tool = createEnvTool({
      fields: { APP_ENV: {}, BACKUP_REGION: {} },
      environment: { key: 'APP_ENV', values: ['development', 'production'] },
      recommendations: [{ env: 'production', keys: ['BACKUP_REGION'], purpose: '백업' }],
    });

    expect(() => tool.check({ rootDir, env: 'preview' })).toThrow('지원하지 않는 --env 값입니다: preview');
  });

  it('환경 권장에 없는 키를 지정하면 생성 시 오류가 난다', () => {
    const tool = createEnvTool({
      fields: { APP_ENV: {} },
      environment: { key: 'APP_ENV', values: ['development', 'production'] },
      recommendations: [{ env: 'production', keys: ['MISSING'], purpose: '백업' }],
    });

    expect(() => tool.check({ rootDir })).toThrow('추가 설정에 지정한 스위치 또는 키가 없습니다.');
  });

  it('Project.recommendations는 현재 환경의 권장만 반환한다', () => {
    const config = {
      fields: { APP_ENV: {}, BACKUP_REGION: {} },
      environment: { key: 'APP_ENV', values: ['development', 'production'] as const },
      recommendations: [{ env: ['production'] as const, keys: ['BACKUP_REGION'], purpose: '백업' }],
    };

    expect(new Project(config, 'production').recommendations({})).toEqual([
      { env: ['production'], keys: ['BACKUP_REGION'], purpose: '백업' },
    ]);
    expect(new Project(config, 'development').recommendations({})).toEqual([]);
  });

  it('대체 키로 필수 항목과 권장이 충족되고 guide와 누락 도움말에 표시한다', () => {
    const tool = createEnvTool({
      fields: {
        APP_ENV: {},
        NEW_TOKEN: { required: true, alternatives: ['OLD_TOKEN'] },
        OLD_TOKEN: {},
      },
      environment: { key: 'APP_ENV', values: ['development', 'production'] },
      recommendations: [{ env: 'production', keys: ['NEW_TOKEN'], purpose: '서비스' }],
    });
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, 'OLD_TOKEN=legacy-secret\n');

    const satisfied = tool.check({ file, env: 'production' });
    expect(satisfied.missingRequiredKeys).toEqual([]);
    expect(satisfied.warnings).toEqual([]);
    expect(envCheckPassed(satisfied)).toBe(true);
    expect(tool.guide().join('\n')).toContain('대체 키: OLD_TOKEN');

    fs.writeFileSync(file, '');
    const missing = tool.check({ file, env: 'production' });
    expect(missing.missingHelp[0]?.help).toContain(
      '대체 키: OLD_TOKEN. 이 중 하나에 값이 있으면 비워 둘 수 있습니다.',
    );
  });

  it('대체 키의 대체 키는 필수 판정에 이어서 적용하지 않는다', () => {
    const tool = createEnvTool({
      fields: {
        TARGET: { required: true, alternatives: ['ALTERNATE'] },
        ALTERNATE: { alternatives: ['SOURCE'] },
        SOURCE: {},
      },
    });
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, 'SOURCE=value\n');

    const result = tool.check({ file });

    expect(result.missingRequiredKeys).toEqual(['TARGET']);
    expect(envCheckPassed(result)).toBe(false);
  });

  it('fields에 없는 대체 키는 생성 오류가 난다', () => {
    const tool = createEnvTool({ fields: { TOKEN: { alternatives: ['OLD_TOKEN'] } } });

    expect(() => tool.check({ rootDir })).toThrow('TOKEN의 대체 키가 fields에 없습니다: OLD_TOKEN');
  });

  it('대체 키의 옛 이름으로도 필수 항목을 충족한다', () => {
    const tool = createEnvTool({
      fields: {
        TOKEN: { required: true, alternatives: ['ALTERNATE'] },
        ALTERNATE: { renamedFrom: 'OLD_ALTERNATE' },
      },
    });
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, 'OLD_ALTERNATE=old-value\n');

    const result = tool.check({ file });

    expect(result.missingRequiredKeys).toEqual([]);
    expect(result.legacyKeys).toEqual([{ key: 'OLD_ALTERNATE', preferred: 'ALTERNATE' }]);
    expect(envCheckPassed(result)).toBe(true);
  });

  it('대체 키 값은 숫자 형식 검사와 validate 입력을 바꾸지 않는다', () => {
    const validate = jest.fn((values: Readonly<Record<string, string>>) => {
      void values;
      return [];
    });
    const tool = createEnvTool({
      fields: { K: { required: true, value: { type: 'number' }, alternatives: ['X'] }, X: {} },
      validate,
    });
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, 'X=not-a-number\n');

    const result = tool.check({ file });

    expect(result.validationIssues).toEqual([]);
    expect(result.missingRequiredKeys).toEqual([]);
    expect(envCheckPassed(result)).toBe(true);
    expect(validate).toHaveBeenCalledWith({ X: 'not-a-number' });
    expect(validate.mock.calls[0][0]).not.toHaveProperty('K');
  });

  it('toggle의 enabled 판정은 alternatives 값을 보지 않는다', () => {
    const tool = createEnvTool({
      fields: {
        FEATURE: { toggle: '기능', alternatives: ['FEATURE_ALIAS'] },
        FEATURE_ALIAS: {},
        FEATURE_TOKEN: { required: { when: 'FEATURE' } },
      },
    });
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, 'FEATURE_ALIAS=true\n');

    const result = tool.check({ file });

    expect(result.switches[0]?.enabled).toBe(false);
    expect(result.missingRequiredKeys).toEqual([]);
  });

  it('기능과 when 권장에 함께 든 키는 기능 label을 사용한다', () => {
    const tool = createEnvTool({
      fields: { MAIL_ENABLED: { toggle: '메일' }, MAIL_TOKEN: {} },
      recommendations: [{ when: 'MAIL_ENABLED', keys: ['MAIL_TOKEN'], purpose: '메일' }],
      features: [{ name: '메일', keys: ['MAIL_TOKEN'] }],
    });

    expect(tool.guide().join('\n')).toContain('[생략 가능 (메일 기능에 함께 필요)] MAIL_TOKEN');
  });

  it('기능 묶음 이름이 겹치면 지정된 오류가 난다', () => {
    const tool = createEnvTool({
      fields: { TOKEN: {} },
      features: [
        { name: '인증', keys: ['TOKEN'] },
        { name: '인증', keys: ['TOKEN'] },
      ],
    });

    expect(() => tool.check({ rootDir })).toThrow('기능 묶음 이름이 겹칩니다: 인증');
  });

  it('자기 자신을 대체 키로 지정하면 생성 오류가 난다', () => {
    const tool = createEnvTool({ fields: { TOKEN: { alternatives: ['TOKEN'] } } });

    expect(() => tool.check({ rootDir })).toThrow('TOKEN의 대체 키는 자기 자신일 수 없습니다.');
  });

  it('renamedFrom 값으로 필수를 충족하고 사용된 옛 이름을 별도로 보고한다', () => {
    const tool = createEnvTool({
      fields: { NEW_TOKEN: { required: true, renamedFrom: 'OLD_TOKEN' } },
      isRetired: (key) => key === 'OLD_TOKEN',
    });
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, 'OLD_TOKEN=legacy-secret\n');

    const result = tool.check({ file });

    expect(result.missingRequiredKeys).toEqual([]);
    expect(result.legacyKeys).toEqual([{ key: 'OLD_TOKEN', preferred: 'NEW_TOKEN' }]);
    expect(result.retiredKeys).toEqual([]);
    expect(result.unusedKeys).toEqual([]);
    expect(formatCheckReport(result)).toContain('옛 이름 — OLD_TOKEN 대신 NEW_TOKEN 권장');
    expect(tool.guide().join('\n')).toContain('옛 이름: OLD_TOKEN');
  });

  it('renamedFrom 배열의 이름 두 개를 순서대로 충족과 legacyKeys에 반영한다', () => {
    const tool = createEnvTool({
      fields: {
        FIRST_TOKEN: { required: true, renamedFrom: ['OLD_FIRST', 'OLD_FIRST_ALT'] },
        SECOND_TOKEN: { renamedFrom: 'OLD_SECOND' },
      },
    });
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, 'OLD_SECOND=second\nOLD_FIRST_ALT=first-alt\nOLD_FIRST=first\n');

    const result = tool.check({ file });

    expect(result.missingRequiredKeys).toEqual([]);
    expect(result.legacyKeys).toEqual([
      { key: 'OLD_FIRST', preferred: 'FIRST_TOKEN' },
      { key: 'OLD_FIRST_ALT', preferred: 'FIRST_TOKEN' },
      { key: 'OLD_SECOND', preferred: 'SECOND_TOKEN' },
    ]);
    expect(tool.guide().join('\n')).toContain(
      '옛 이름: OLD_FIRST, OLD_FIRST_ALT. 옛 이름에 값이 있어도 채워진 것으로 보지만 새 이름을 권장합니다.',
    );
  });

  it('새 이름이 사용되면 옛 이름 경고를 내지 않고 다른 키는 미등록으로 분류한다', () => {
    const tool = createEnvTool({
      fields: { NEW_TOKEN: { required: true, renamedFrom: 'OLD_TOKEN' } },
      isRetired: (key) => key === 'OLD_TOKEN',
    });
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, 'NEW_TOKEN=current-secret\nOLD_TOKEN=legacy-secret\nUNRELATED=value\n');

    const result = tool.check({ file });

    expect(result.legacyKeys).toEqual([]);
    expect(result.retiredKeys).toEqual(['OLD_TOKEN']);
    expect(result.unusedKeys).toEqual(['UNRELATED']);
  });

  it('값이 빈 옛 이름은 legacyKeys에서 제외하고 폐기 판정에 맡긴다', () => {
    const tool = createEnvTool({
      fields: { NEW_TOKEN: { renamedFrom: 'OLD_TOKEN' } },
      isRetired: (key) => key === 'OLD_TOKEN',
    });
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, 'OLD_TOKEN=\n');

    const result = tool.check({ file });

    expect(result.legacyKeys).toEqual([]);
    expect(result.retiredKeys).toEqual(['OLD_TOKEN']);
  });

  it('옛 이름으로 toggle과 when 필수 조건을 판정한다', () => {
    const tool = createEnvTool({
      fields: {
        MAIL_ENABLED: { toggle: '메일', renamedFrom: 'OLD_MAIL_ENABLED' },
        MAIL_PASSWORD: { required: { when: 'MAIL_ENABLED' } },
      },
    });
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, 'OLD_MAIL_ENABLED=true\n');

    const result = tool.check({ file });

    expect(result.switches).toEqual([{ key: 'MAIL_ENABLED', name: '메일', enabled: true }]);
    expect(result.missingRequiredKeys).toEqual(['MAIL_PASSWORD']);
  });

  it('renamedFrom이 fields에 있는 이름이면 생성 오류가 난다', () => {
    const tool = createEnvTool({
      fields: { NEW_TOKEN: { renamedFrom: 'OLD_TOKEN' }, OLD_TOKEN: {} },
    });

    expect(() => tool.check({ rootDir })).toThrow('옛 이름은 fields에 있는 이름을 쓸 수 없습니다: OLD_TOKEN');
  });

  it('두 필드가 같은 옛 이름을 지정하면 생성 오류가 난다', () => {
    const tool = createEnvTool({
      fields: {
        NEW_TOKEN: { renamedFrom: 'OLD_TOKEN' },
        NEW_SECRET: { renamedFrom: 'OLD_TOKEN' },
      },
    });

    expect(() => tool.check({ rootDir })).toThrow('옛 이름을 두 번 지정할 수 없습니다: OLD_TOKEN');
  });

  it('잘못된 옛 이름이면 생성 오류가 난다', () => {
    const tool = createEnvTool({ fields: { NEW_TOKEN: { renamedFrom: 'OLD-TOKEN' } } });

    expect(() => tool.check({ rootDir })).toThrow('잘못된 옛 env 키 이름: OLD-TOKEN');
  });

  it('renamedFrom 배열의 각 이름을 검증한다', () => {
    const tool = createEnvTool({ fields: { NEW_TOKEN: { renamedFrom: ['OLD_TOKEN', 'OLD-TOKEN'] } } });

    expect(() => tool.check({ rootDir })).toThrow('잘못된 옛 env 키 이름: OLD-TOKEN');
  });

  it('자기 자신을 옛 이름으로 지정하면 생성 오류가 난다', () => {
    const tool = createEnvTool({ fields: { TOKEN: { renamedFrom: 'TOKEN' } } });

    expect(() => tool.check({ rootDir })).toThrow('TOKEN의 옛 이름은 자기 자신일 수 없습니다.');
  });

  it('라이브러리 키는 libraryKeys로 분류하고 미등록 키에서는 뺀다', () => {
    const tool = createEnvTool({
      fields: { KEY: { required: true } },
      isLibraryKey: (key) => key === 'LIBRARY_OPTION',
    });
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, 'KEY=value\nLIBRARY_OPTION=setting\n');

    const result = tool.check({ file });

    expect(result.libraryKeys).toEqual(['LIBRARY_OPTION']);
    expect(result.unusedKeys).toEqual([]);
    expect(formatCheckReport(result)).toContain('라이브러리가 읽는 키 — LIBRARY_OPTION');
  });

  it('isLibraryKey가 없으면 키를 예전처럼 unusedKeys에 둔다', () => {
    const tool = createEnvTool({ fields: { KEY: { required: true } } });
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(file, 'KEY=value\nLIBRARY_OPTION=setting\n');

    expect(tool.check({ file }).unusedKeys).toEqual(['LIBRARY_OPTION']);
  });

  it('경고만 있으면 check와 CLI를 통과시키고 필수 누락과 형식 오류는 실패시킨다', async () => {
    const warningTool = createEnvTool({
      fields: {
        APP_ENV: {},
        NEW_TOKEN: { renamedFrom: 'OLD_TOKEN' },
        BACKUP_KEY: {},
      },
      environment: { key: 'APP_ENV', values: ['development', 'production'] },
      recommendations: [{ env: 'production', keys: ['BACKUP_KEY'], purpose: '백업' }],
      features: [{ name: '서비스', keys: ['NEW_TOKEN'] }],
      isLibraryKey: (key) => key === 'LIBRARY_OPTION',
    });
    const warningFile = path.join(rootDir, 'warnings.env');
    fs.writeFileSync(warningFile, 'OLD_TOKEN=legacy-secret\nLIBRARY_OPTION=setting\n');
    const warningResult = warningTool.check({ file: warningFile, env: 'production' });
    expect(envCheckPassed(warningResult)).toBe(true);

    const invalidTool = createEnvTool({ fields: { REQUIRED_FLAG: { required: true, toggle: '기능' } } });
    const invalidFile = path.join(rootDir, 'invalid.env');
    fs.writeFileSync(invalidFile, 'REQUIRED_FLAG=invalid\n');
    const invalidResult = invalidTool.check({ file: invalidFile });
    expect(envCheckPassed(invalidResult)).toBe(false);
    expect(invalidResult.validationIssues).toHaveLength(1);
    const requiredTool = createEnvTool({ fields: { REQUIRED_KEY: { required: true } } });
    const requiredFile = path.join(rootDir, 'required.env');
    fs.writeFileSync(requiredFile, '');
    expect(envCheckPassed(requiredTool.check({ file: requiredFile }))).toBe(false);

    const previousExitCode = process.exitCode;
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await warningTool.cli('check', ['--env', 'production', '--file', warningFile]);
      expect(process.exitCode).toBe(0);
      expect(log.mock.calls.flat().join('\n')).toContain('백업 설정 누락: BACKUP_KEY');
      await requiredTool.cli('check', ['--file', requiredFile]);
      expect(process.exitCode).toBe(1);
      await invalidTool.cli('check', ['--file', invalidFile]);
      expect(process.exitCode).toBe(1);
      expect(error).not.toHaveBeenCalled();
    } finally {
      process.exitCode = previousExitCode;
      log.mockRestore();
      error.mockRestore();
    }
  });

  it('결과 객체와 보고, guide에는 입력한 값이 포함되지 않는다', () => {
    const tool = createEnvTool({
      fields: {
        API_TOKEN: { required: true, renamedFrom: 'OLD_API_TOKEN', secret: true },
        LOG_LEVEL: {},
      },
      features: [{ name: 'API', keys: ['API_TOKEN'] }],
      isLibraryKey: (key) => key === 'LIBRARY_OPTION',
    });
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(
      file,
      'OLD_API_TOKEN=actual-legacy-value\nLOG_LEVEL=actual-log-value\nLIBRARY_OPTION=actual-library-value\n',
    );
    const result = tool.check({ file });
    const output = JSON.stringify([result, formatCheckReport(result), tool.guide()]);

    expect(output).not.toContain('actual-legacy-value');
    expect(output).not.toContain('actual-log-value');
    expect(output).not.toContain('actual-library-value');
  });

  it('보고 줄을 경고, 기능, 옛 이름, 폐기, 미등록, 라이브러리 순서로 둔다', () => {
    const tool = createEnvTool({
      fields: {
        FEATURE_A: {},
        FEATURE_B: {},
        FEATURE_C: {},
        FEATURE_D: {},
        CURRENT_TOKEN: { renamedFrom: 'OLD_TOKEN' },
      },
      features: [
        { name: '일부', keys: ['FEATURE_A', 'FEATURE_B'] },
        { name: '꺼짐', keys: ['FEATURE_C', 'FEATURE_D'] },
      ],
      warnings: () => ['권장 확인'],
      isRetired: (key) => key === 'RETIRED_KEY',
      isLibraryKey: (key) => key === 'LIBRARY_KEY',
    });
    const file = path.join(rootDir, '.env');
    fs.writeFileSync(
      file,
      'FEATURE_A=set\nOLD_TOKEN=legacy\nRETIRED_KEY=old\nUNUSED_KEY=value\nLIBRARY_KEY=setting\n',
    );
    const result = tool.check({ file });
    const report = formatCheckReport(result, true);
    const position = (line: string) => report.indexOf(line);

    expect(position('주의 — 권장 확인')).toBeLessThan(position('기능 일부만 설정됨 — 일부: FEATURE_B'));
    expect(position('기능 일부만 설정됨 — 일부: FEATURE_B')).toBeLessThan(position('꺼진 기능 — 꺼짐'));
    expect(position('꺼진 기능 — 꺼짐')).toBeLessThan(position('옛 이름 — OLD_TOKEN 대신 CURRENT_TOKEN 권장'));
    expect(position('옛 이름 — OLD_TOKEN 대신 CURRENT_TOKEN 권장')).toBeLessThan(position('폐기된 키 — RETIRED_KEY'));
    expect(position('폐기된 키 — RETIRED_KEY')).toBeLessThan(position('앱에서 읽지 않는 키 — UNUSED_KEY'));
    expect(position('앱에서 읽지 않는 키 — UNUSED_KEY')).toBeLessThan(position('라이브러리가 읽는 키 — LIBRARY_KEY'));
    expect(report).toContain('미설정 항목 4개');
  });
});
