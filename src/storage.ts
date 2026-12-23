import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { EnvLocale } from './types';
import { messagesFor } from './messages';

export function writeEnvFile(
  target: string,
  contents: string,
  original: string | undefined,
  locale: EnvLocale = 'ko',
): string | undefined {
  const directory = path.dirname(target);
  fs.mkdirSync(directory, { recursive: true });
  const prior = fs.lstatSync(target, { throwIfNoEntry: false });
  if (prior ? !prior.isFile() || fs.readFileSync(target, 'utf8') !== original : original !== undefined) {
    throw new Error(messagesFor(locale).storage.changedDuringInput());
  }

  let backupFile: string | undefined;
  if (prior && original !== undefined) {
    backupFile = uniqueBackupPath(target);
    fs.writeFileSync(backupFile, original, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
    preserveMetadata(backupFile, prior, 0o600);
  }

  const temporary = path.join(
    directory,
    `.${path.basename(target)}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`,
  );
  try {
    fs.writeFileSync(temporary, contents, {
      encoding: 'utf8',
      flag: 'wx',
      mode: prior ? prior.mode & 0o7777 : 0o600,
    });
    if (prior) preserveMetadata(temporary, prior);
    else fs.chmodSync(temporary, 0o600);
    try {
      fs.renameSync(temporary, target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EBUSY' && code !== 'EXDEV' && code !== 'EPERM') throw error;

      // 컨테이너에 파일 하나만 마운트하면 그 파일을 교체할 수 없다.
      // 원본은 이미 백업했으므로 대상 파일에 직접 쓴다.
      fs.unlinkSync(temporary);
      fs.writeFileSync(target, contents, { encoding: 'utf8', mode: 0o600 });
    }
  } catch (error) {
    try {
      fs.unlinkSync(temporary);
    } catch {
      // The temporary file may not have been created.
    }
    throw error;
  }

  return backupFile;
}

function preserveMetadata(file: string, prior: fs.Stats, mode = prior.mode & 0o7777): void {
  const uid = process.getuid?.();
  const gid = process.getgid?.();
  if ((uid !== prior.uid || gid !== prior.gid) && typeof uid === 'number' && typeof gid === 'number') {
    fs.chownSync(file, prior.uid, prior.gid);
  }
  fs.chmodSync(file, mode);
}

function uniqueBackupPath(target: string): string {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  let suffix = 0;
  while (true) {
    const extra = suffix ? `-${suffix}` : '';
    const candidate = `${target}.bak-${timestamp}${extra}`;
    if (!fs.existsSync(candidate)) return candidate;
    suffix++;
  }
}
