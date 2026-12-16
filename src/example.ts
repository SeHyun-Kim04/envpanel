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
      const value = suggestion === undefined ? '' : formatValue(suggestion, project.locale);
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
  const messages = project.messages.example;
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
      throw new Error(messages.invalidFileName(file));
    }
    if (stat && !stat.isFile()) {
      throw new Error(messages.notRegularFile(file));
    }
    if (stat && normalizeLineEndings(fs.readFileSync(target, 'utf8')) === contents) {
      return { lines: [messages.alreadyCurrent(file)], passed: true };
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents, 'utf8');
    return { lines: [messages.saved(file)], passed: true };
  }

  if (!stat) {
    return { lines: [messages.notFound(file)], passed: false };
  }
  if (!stat.isFile()) {
    throw new Error(messages.notRegularFile(file));
  }
  const current = normalizeLineEndings(fs.readFileSync(target, 'utf8'));
  if (current === contents) {
    return { lines: [messages.matches(file)], passed: true };
  }
  return { lines: [messages.differs(file)], passed: false };
}

function normalizeLineEndings(contents: string): string {
  return contents.replace(/\r\n|\r/g, '\n');
}
