import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createEnvTool, envCheckPassed, formatCheckReport } from '../src';

describe('여러 env 파일 점검', () => {
  let rootDir: string;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-files-'));
  });

  afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  it('앞 파일의 값과 빈 값이 우선하고 뒤 파일의 새 키도 읽는다', () => {
    let observed: Record<string, string> = {};
    const tool = createEnvTool({
      fields: {
        FIRST: { required: true },
        EMPTY: { required: true },
        ONLY_B: { required: true },
      },
      validate: (values) => {
        observed = { ...values };
        return [];
      },
    });
    fs.writeFileSync(path.join(rootDir, 'a.env'), 'FIRST=first-value\nEMPTY=\n');
    fs.writeFileSync(path.join(rootDir, 'b.env'), 'FIRST=second-value\nEMPTY=filled-later\nONLY_B=from-b\n');

    const result = tool.check({ rootDir, files: ['a.env', 'b.env'] });

    expect(result.files).toEqual(['a.env', 'b.env']);
    expect(result.fileExists).toBe(true);
    expect(observed).toMatchObject({ FIRST: 'first-value', EMPTY: '', ONLY_B: 'from-b' });
    expect(result.missingRequiredKeys).toEqual(['EMPTY']);
  });

  it('같은 절대 경로는 처음 한 번만 읽는다', () => {
    const tool = createEnvTool({ fields: { KEY: { required: true } } });
    fs.writeFileSync(path.join(rootDir, 'a.env'), 'KEY=first-value\n');

    const result = tool.check({ rootDir, files: ['a.env', './a.env'] });

    expect(result.files).toEqual(['a.env']);
  });

  it('명시한 파일이 없으면 문제를 기록하고 실패한다', () => {
    const tool = createEnvTool({ fields: { KEY: { required: true } } });
    fs.writeFileSync(path.join(rootDir, 'a.env'), 'KEY=value\n');

    const result = tool.check({ rootDir, files: ['a.env', 'missing.env'] });

    expect(result.fileProblems).toEqual([{ file: 'missing.env', reason: 'missing' }]);
    expect(envCheckPassed(result)).toBe(false);
    expect(formatCheckReport(result)).toContain('파일 문제 — missing.env (없습니다)');
  });

  it('files로 지정한 디렉터리를 문제로 보고한다', () => {
    const tool = createEnvTool({ fields: {} });
    fs.mkdirSync(path.join(rootDir, 'config'));

    const result = tool.check({ rootDir, files: ['config'] });

    expect(result.fileProblems).toEqual([{ file: 'config', reason: 'directory' }]);
    expect(envCheckPassed(result)).toBe(false);
    expect(formatCheckReport(result)).toContain('파일 문제 — config (디렉터리입니다)');
  });

  it('defaultFiles로 지정한 디렉터리를 문제로 보고한다', () => {
    const tool = createEnvTool({ fields: {}, defaultFiles: ['config'] });
    fs.mkdirSync(path.join(rootDir, 'config'));

    const result = tool.check({ rootDir });

    expect(result.fileProblems).toEqual([{ file: 'config', reason: 'directory' }]);
    expect(envCheckPassed(result)).toBe(false);
    expect(formatCheckReport(result)).toContain('파일 문제 — config (디렉터리입니다)');
  });

  it('defaultFiles 함수는 환경별 후보를 읽고 없는 후보는 문제로 보지 않는다', () => {
    const chooseFiles = jest.fn((env: string) => [`${env}-missing.env`, `${env}.env`]);
    const tool = createEnvTool({ fields: { KEY: { required: true } }, defaultFiles: chooseFiles });
    fs.writeFileSync(path.join(rootDir, 'production.env'), 'KEY=value\n');

    const result = tool.check({ rootDir, env: 'production' });

    expect(chooseFiles).toHaveBeenCalledWith('production');
    expect(result.files).toEqual(['production.env']);
    expect(result.fileProblems).toEqual([]);
    expect(envCheckPassed(result)).toBe(true);
  });

  it('defaultFiles 배열에서도 하나를 읽으면 통과한다', () => {
    const tool = createEnvTool({ fields: { KEY: { required: true } }, defaultFiles: ['a.env', 'b.env'] });
    fs.writeFileSync(path.join(rootDir, 'b.env'), 'KEY=value\n');

    const result = tool.check({ rootDir });

    expect(result.files).toEqual(['b.env']);
    expect(result.fileProblems).toEqual([]);
    expect(envCheckPassed(result)).toBe(true);
  });

  it('defaultFiles 후보가 모두 없으면 파일 문제 없이 실패한다', () => {
    const tool = createEnvTool({ fields: { KEY: { required: true } }, defaultFiles: ['a.env', 'b.env'] });

    const result = tool.check({ rootDir });

    expect(result.fileExists).toBe(false);
    expect(result.fileProblems).toEqual([]);
    expect(envCheckPassed(result)).toBe(false);
  });

  it('defaultFiles의 둘째 후보가 읽히면 보고 첫 줄에 그 파일을 쓴다', () => {
    const tool = createEnvTool({ fields: { KEY: { required: true } }, defaultFiles: ['a.env', 'b.env'] });
    fs.writeFileSync(path.join(rootDir, 'b.env'), 'KEY=value\n');

    const report = formatCheckReport(tool.check({ rootDir }));

    expect(report[0]).toBe('파일 b.env');
  });

  it('file과 files를 함께 지정하면 오류가 난다', () => {
    const tool = createEnvTool({ fields: {} });

    expect(() => tool.check({ rootDir, file: 'a.env', files: ['b.env'] })).toThrow(
      'file과 files는 함께 지정할 수 없습니다.',
    );
  });

  it('files가 빈 배열이면 오류가 난다', () => {
    const tool = createEnvTool({ fields: {} });

    expect(() => tool.check({ rootDir, files: [] })).toThrow('files는 빈 배열일 수 없습니다.');
  });

  it('defaultFiles 후보가 빈 목록이면 오류가 난다', () => {
    const tool = createEnvTool({ fields: {}, defaultFiles: [] });

    expect(() => tool.check({ rootDir })).toThrow('defaultFiles는 빈 목록일 수 없습니다.');
  });

  it('기존 단일 file은 같은 결과를 내고 빈 fileProblems를 유지한다', () => {
    const tool = createEnvTool({ fields: { KEY: { required: true } } });
    fs.writeFileSync(path.join(rootDir, '.env'), 'KEY=value\n');

    const result = tool.check({ rootDir, file: '.env' });

    expect(result.file).toBe('.env');
    expect(result.files).toEqual(['.env']);
    expect(result.fileExists).toBe(true);
    expect(result.fileProblems).toEqual([]);
    expect(result.features).toEqual([]);
    expect(result.legacyKeys).toEqual([]);
    expect(result.libraryKeys).toEqual([]);
  });

  it('기존 단일 file이 없으면 예전 보고 문구만 출력한다', () => {
    const tool = createEnvTool({ fields: {} });

    const result = tool.check({ rootDir, file: '.env' });
    const report = formatCheckReport(result);

    expect(result.fileExists).toBe(false);
    expect(result.fileProblems).toEqual([]);
    expect(report).toContain('파일이 없습니다. 대화형 설정으로 생성하세요.');
    expect(report.some((line) => line.startsWith('파일 문제 —'))).toBe(false);
  });

  it('모든 파일의 미등록 키를 합쳐 unusedKeys에 담는다', () => {
    const tool = createEnvTool({ fields: { KEY: { required: true } } });
    fs.writeFileSync(path.join(rootDir, 'a.env'), 'KEY=value\nEXTRA_A=one\n');
    fs.writeFileSync(path.join(rootDir, 'b.env'), 'EXTRA_B=two\n');

    const result = tool.check({ rootDir, files: ['a.env', 'b.env'] });

    expect(result.unusedKeys).toEqual(['EXTRA_A', 'EXTRA_B']);
  });

  it('CLI는 --file을 여러 번 받아 두 파일을 읽고 통과 코드를 반환한다', async () => {
    const tool = createEnvTool({ fields: { A: { required: true }, B: { required: true } } });
    fs.writeFileSync(path.join(rootDir, 'a.env'), 'A=one\n');
    fs.writeFileSync(path.join(rootDir, 'b.env'), 'B=two\n');
    const previousExitCode = process.exitCode;
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await tool.cli('check', ['--file', path.join(rootDir, 'a.env'), '--file', path.join(rootDir, 'b.env')]);

      expect(process.exitCode).toBe(0);
      expect(log.mock.calls.flat().join('\n')).toContain('필수 항목과 형식 검사 통과');
      expect(error).not.toHaveBeenCalled();
    } finally {
      process.exitCode = previousExitCode;
      log.mockRestore();
      error.mockRestore();
    }
  });

  it('CLI는 지정한 파일이 없으면 실패 코드를 반환한다', async () => {
    const tool = createEnvTool({ fields: {} });
    fs.writeFileSync(path.join(rootDir, 'a.env'), 'A=value\n');
    const previousExitCode = process.exitCode;
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await tool.cli('check', ['--file', path.join(rootDir, 'a.env'), '--file', path.join(rootDir, 'missing.env')]);

      expect(process.exitCode).toBe(1);
      expect(log.mock.calls.flat().join('\n')).toContain(
        `파일 문제 — ${path.join(rootDir, 'missing.env')} (없습니다)`,
      );
      expect(error).not.toHaveBeenCalled();
    } finally {
      process.exitCode = previousExitCode;
      log.mockRestore();
      error.mockRestore();
    }
  });
});
