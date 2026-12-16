import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { displayTarget } from './project';

export function gitIgnoreWarnings(root: string, files: readonly string[]): string[] {
  const warnings: string[] = [];
  for (const file of files) {
    try {
      const repository = execFileSync(
        'git',
        ['-C', path.dirname(file), 'rev-parse', '--show-toplevel'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      ).trim();
      const realRepository = fs.realpathSync(repository);
      const realFile = fs.realpathSync(file);
      const relative = path.relative(realRepository, realFile);
      if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
      try {
        execFileSync(
          'git',
          ['-C', realRepository, 'check-ignore', '-q', '--', relative.split(path.sep).join('/')],
          { stdio: 'ignore' },
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException & { status?: number }).status === 1) {
          warnings.push(
            `git에서 무시되지 않는 파일입니다. 커밋하지 않도록 주의하세요: ${displayTarget(root, file)}`,
          );
        }
      }
    } catch {
      continue;
    }
  }
  return warnings;
}
