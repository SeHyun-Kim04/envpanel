import * as fs from 'node:fs';
import * as path from 'node:path';
import { formatValue, sectionHeaderLines, sectionTitle } from './env-file';
import { displayTarget, Project } from './project';

export function renderExample(project: Project): string {
  const groups = project.groups.map((group) => {
    const lines = sectionHeaderLines(sectionTitle(group));
    group.keys.forEach((key, index) => {
      if (index > 0) lines.push('');
      const descriptions = [project.rule(key), ...project.help(key)]
        .filter((line): line is string => line !== undefined)
        .flatMap((line) => line.split(/\r\n|\r|\n/))
        .filter((line) => line.trim().length > 0);
      const firstDescription = descriptions[0];
      lines.push(`# [${project.label(key)}]${firstDescription ? ` ${firstDescription}` : ''}`);
      for (const description of descriptions.slice(1)) {
        lines.push(`# ${/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(description) ? '> ' : ''}${description}`);
      }

      const suggestion = project.suggestion(key);
      const value = suggestion === undefined ? '' : formatValue(suggestion);
      const active = project.config.environment?.key === key || project.required(key, {});
      const row = `${key}=${value}`;
      lines.push(active ? row : `# ${row}`);
    });
    return lines.join('\n');
  });
  return `${groups.join('\n\n')}\n`;
}

export function runExample(
  project: Project,
  options?: { rootDir?: string; file?: string; mode?: 'print' | 'write' | 'check' },
): { lines: string[]; passed: boolean } {
  const contents = renderExample(project);
  const mode = options?.mode ?? 'print';
  if (mode === 'print') {
    const lines = contents.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    return { lines, passed: true };
  }

  const root = path.resolve(options?.rootDir ?? process.cwd());
  const target = path.resolve(root, options?.file ?? '.env.example');
  const file = displayTarget(root, target);
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });

  if (mode === 'write') {
    if (!path.basename(target).endsWith('.example')) {
      throw new Error(`예시 파일 이름은 .example로 끝나야 합니다: ${file}`);
    }
    if (stat && !stat.isFile()) {
      throw new Error(`일반 파일만 쓸 수 있습니다. 심볼릭 링크는 지원하지 않습니다: ${file}`);
    }
    if (stat && normalizeLineEndings(fs.readFileSync(target, 'utf8')) === contents) {
      return { lines: [`예시 파일이 이미 최신입니다 — ${file}`], passed: true };
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents, 'utf8');
    return { lines: [`저장 완료: ${file}`], passed: true };
  }

  if (!stat) {
    return { lines: [`예시 파일이 없습니다 — ${file}. --write로 만드세요.`], passed: false };
  }
  if (!stat.isFile()) {
    throw new Error(`일반 파일만 쓸 수 있습니다. 심볼릭 링크는 지원하지 않습니다: ${file}`);
  }
  const current = normalizeLineEndings(fs.readFileSync(target, 'utf8'));
  if (current === contents) {
    return { lines: [`예시 파일이 선언과 같습니다 — ${file}`], passed: true };
  }
  return { lines: [`예시 파일이 선언과 다릅니다 — ${file}. --write로 다시 만드세요.`], passed: false };
}

function normalizeLineEndings(contents: string): string {
  return contents.replace(/\r\n|\r/g, '\n');
}
