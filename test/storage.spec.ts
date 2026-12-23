import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { writeEnvFile } from '../src/storage';

const originalContents = 'KEY=before\n';
const updatedContents = 'KEY=after\n';
const itWhenGetuidExists = typeof process.getuid === 'function' ? it : it.skip;

function errorWithCode(code: string): NodeJS.ErrnoException {
  const error = new Error(`rename failed: ${code}`) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

describe('env 파일 저장', () => {
  let rootDir: string;
  let target: string;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-storage-'));
    target = path.join(rootDir, 'one.env');
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it.each(['EBUSY', 'EXDEV', 'EPERM'])('renameSync의 %s에서는 대상에 직접 쓴다', (code) => {
    fs.writeFileSync(target, originalContents, 'utf8');
    fs.chmodSync(target, 0o640);
    const prior = fs.statSync(target);
    const renameError = errorWithCode(code);
    jest.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw renameError;
    });

    const backup = writeEnvFile(target, updatedContents, originalContents);

    expect(backup).toBeDefined();
    expect(fs.readFileSync(backup!, 'utf8')).toBe(originalContents);
    expect(fs.statSync(backup!).mode & 0o7777).toBe(0o600);
    expect(fs.readFileSync(target, 'utf8')).toBe(updatedContents);
    const current = fs.statSync(target);
    expect(current.mode & 0o7777).toBe(0o640);
    expect(current.uid).toBe(prior.uid);
    expect(current.gid).toBe(prior.gid);
    expect(current.ino).toBe(prior.ino);
    expect(fs.readdirSync(rootDir).filter((name) => name.includes('.tmp-'))).toEqual([]);
  });

  it('지원하지 않는 renameSync 오류는 대상에 직접 쓰지 않고 그대로 던진다', () => {
    fs.writeFileSync(target, originalContents, 'utf8');
    const renameError = errorWithCode('EACCES');
    const rename = jest.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw renameError;
    });

    expect(() => writeEnvFile(target, updatedContents, originalContents)).toThrow(renameError);

    expect(fs.readFileSync(target, 'utf8')).toBe(originalContents);
    expect(rename).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(rootDir).filter((name) => name.includes('.tmp-'))).toEqual([]);
  });

  it('직접 쓰기 오류는 그대로 던지고 원본을 유지하며 임시 파일을 남기지 않는다', () => {
    fs.writeFileSync(target, originalContents, 'utf8');
    const renameError = errorWithCode('EBUSY');
    const writeError = errorWithCode('EROFS');
    jest.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw renameError;
    });
    const writeFileSync = fs.writeFileSync;
    const write = jest.spyOn(fs, 'writeFileSync').mockImplementation((file, data, options) => {
      if (file === target) throw writeError;
      return writeFileSync(file, data, options);
    });

    expect(() => writeEnvFile(target, updatedContents, originalContents)).toThrow(writeError);

    expect(write).toHaveBeenCalledWith(target, updatedContents, { encoding: 'utf8', mode: 0o600 });
    expect(fs.readFileSync(target, 'utf8')).toBe(originalContents);
    expect(fs.readdirSync(rootDir).filter((name) => name.includes('.tmp-'))).toEqual([]);
  });

  itWhenGetuidExists('chownSync의 EPERM은 직접 쓰기나 rename 없이 그대로 던진다', () => {
    fs.writeFileSync(target, originalContents, 'utf8');
    const rename = jest.spyOn(fs, 'renameSync');
    const getuid = process.getuid!();
    jest.spyOn(process, 'getuid').mockReturnValue(getuid + 1);
    const chownSync = fs.chownSync;
    const chownError = errorWithCode('EPERM');
    const chown = jest.spyOn(fs, 'chownSync').mockImplementationOnce((file, uid, gid) => {
      chownSync(file, uid, gid);
    }).mockImplementationOnce(() => {
      throw chownError;
    });
    const writeFileSync = fs.writeFileSync;
    const write = jest.spyOn(fs, 'writeFileSync').mockImplementation((file, data, options) => {
      if (file === target) throw new Error('대상에 직접 쓰면 안 됩니다.');
      return writeFileSync(file, data, options);
    });

    expect(() => writeEnvFile(target, updatedContents, originalContents)).toThrow(chownError);

    expect(chown).toHaveBeenCalledTimes(2);
    expect(write).not.toHaveBeenCalledWith(target, updatedContents, expect.anything());
    expect(rename).not.toHaveBeenCalled();
    expect(fs.readFileSync(target, 'utf8')).toBe(originalContents);
    expect(fs.readdirSync(rootDir).filter((name) => name.includes('.tmp-'))).toEqual([]);
  });

  it('새 파일에서 renameSync의 EPERM이 나도 저장하고 권한 0600을 설정한다', () => {
    const renameError = errorWithCode('EPERM');
    jest.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw renameError;
    });

    const backup = writeEnvFile(target, updatedContents, undefined);

    expect(backup).toBeUndefined();
    expect(fs.readFileSync(target, 'utf8')).toBe(updatedContents);
    expect(fs.statSync(target).mode & 0o7777).toBe(0o600);
    expect(fs.readdirSync(rootDir).filter((name) => name.includes('.tmp-'))).toEqual([]);
  });

  it('renameSync로 교체할 수 있으면 새 내용으로 저장한다', () => {
    fs.writeFileSync(target, originalContents, 'utf8');

    writeEnvFile(target, updatedContents, originalContents);

    expect(fs.readFileSync(target, 'utf8')).toBe(updatedContents);
    expect(fs.readdirSync(rootDir).filter((name) => name.includes('.tmp-'))).toEqual([]);
  });
});
