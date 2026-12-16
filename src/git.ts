import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { displayTarget } from './project';
import type { EnvLocale } from './types';
import { messagesFor } from './messages';

export function gitIgnoreWarnings(root: string, files: readonly string[], locale: EnvLocale = 'ko'): string[] {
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
          warnings.push(messagesFor(locale).git.notIgnored(displayTarget(root, file)));
        }
      }
    } catch {
      continue;
    }
  }
  return warnings;
}
