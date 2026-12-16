import * as fs from 'node:fs';
import * as path from 'node:path';
import { findRenameCandidates, buildSetupFile, renameDocument } from './setup';
import { parseEnvFile } from './env-file';
import { readEnvFiles, resolveEnvFiles } from './check';
import { displayTarget, hasValue, Project } from './project';
import { gitIgnoreWarnings } from './git';
import { writeEnvFile } from './storage';
import type { EnvOptions } from './types';

export interface TidyOptions extends EnvOptions {
  /** true면 파일을 쓰지 않고 바뀔 내용만 돌려준다 */
  dryRun?: boolean;
}

export interface TidyResult {
  env: string;
  /** 대상 파일의 표시 경로 */
  file: string;
  /** 정리 결과가 원문과 다른지 */
  changed: boolean;
  /** 저장했는지. dryRun이면 항상 false */
  written: boolean;
  /** 원본 백업의 표시 경로 */
  backupFile?: string;
  renamed: { key: string; preferred: string }[];
  blankRemoved: { key: string; fallback?: string }[];
  retiredRemoved: string[];
  commentLinesRemoved: number;
  unregisteredKeys: string[];
  /** git에서 무시되지 않는 파일 경고 */
  warnings: string[];
}

export function runTidy(project: Project, options: TidyOptions = {}): TidyResult {
  const resolved = resolveEnvFiles(project, options);
  const root = resolved.root;
  const target = resolved.paths[0] ?? path.resolve(root, '.env');
  const file = displayTarget(root, target);
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) {
    throw new Error('일반 파일만 정리할 수 있습니다. 심볼릭 링크는 지원하지 않습니다.');
  }
  if (path.basename(target) === '.env.example') {
    throw new Error('예시 파일은 정리하지 않습니다. example 명령으로 다시 만드세요.');
  }
  if (!stat) throw new Error(`정리할 파일이 없습니다: ${file}`);

  const originalText = fs.readFileSync(target, 'utf8');
  const document = parseEnvFile(originalText);
  const readOnly = readEnvFiles({ ...resolved, paths: resolved.paths.slice(1) });
  const readOnlyValues = readOnly.values;
  const environment = project.config.environment;
  if (options.env === undefined && environment) {
    const savedEnvironment = document.activeValues().get(environment.key);
    if (savedEnvironment && environment.values.includes(savedEnvironment)) {
      project = new Project(project.config, savedEnvironment);
    }
  }

  const renamed = findRenameCandidates(project, document, readOnlyValues);
  const renamedDocument = parseEnvFile(originalText);
  const today = new Date().toISOString().slice(0, 10);
  for (const { key, preferred } of renamed) {
    renameDocument(renamedDocument, key, preferred, today);
  }
  const values = Object.fromEntries(renamedDocument.activeValues());
  const plan = buildSetupFile(project, originalText, values, {
    fileExists: true,
    clean: true,
    today,
    renames: new Map(renamed.map(({ key, preferred }) => [key, preferred])),
    readOnlyValues,
  });
  const contents = plan.contents;
  const changed = contents !== originalText;
  let written = false;
  let backupFile: string | undefined;
  let warnings: string[] = [];
  if (changed && !options.dryRun) {
    const backup = writeEnvFile(target, contents, originalText);
    written = true;
    if (backup) backupFile = displayTarget(root, backup);
    warnings = gitIgnoreWarnings(root, [target, ...(backup ? [backup] : [])]);
  }

  const blankKeys = new Set(plan.blankKeys);
  const blankRemoved = project.keys
    .filter((key) => blankKeys.has(key))
    .map((key) => {
      const fallback = project.suggestion(key);
      return {
        key,
        ...(hasValue(fallback) ? { fallback } : {}),
      };
    });
  const resultDocument = parseEnvFile(contents);
  const commentLinesRemoved = countRemovedComments(document, resultDocument, project);
  const unregisteredKeys = [...resultDocument.activeKeys()].filter((key) => !project.keys.includes(key));

  return {
    env: project.env,
    file,
    changed,
    written,
    ...(backupFile ? { backupFile } : {}),
    renamed,
    blankRemoved,
    retiredRemoved: plan.retiredKeys,
    commentLinesRemoved,
    unregisteredKeys,
    warnings,
  };
}

export function formatTidyReport(result: TidyResult): string[] {
  if (!result.changed) return [`정리할 내용이 없습니다: ${result.file}`];

  const lines = [result.written
    ? `정리 완료: ${result.file}`
    : `정리 미리 보기: ${result.file} (저장하지 않음)`];
  for (const { key, preferred } of result.renamed) {
    lines.push(`  이름 변경 — ${key} 대신 ${preferred}`);
  }
  for (const { key, fallback } of result.blankRemoved) {
    lines.push(`  빈 값 제거 — ${key}${fallback ? ` (기본값 ${fallback} 사용)` : ''}`);
  }
  if (result.retiredRemoved.length) {
    lines.push(`  폐기된 키 제거 — ${result.retiredRemoved.join(', ')}`);
  }
  if (result.commentLinesRemoved > 0) {
    lines.push(`  주석 제거 — ${result.commentLinesRemoved}줄`);
  }
  if (result.unregisteredKeys.length) {
    lines.push(`  등록하지 않은 키 — ${result.unregisteredKeys.join(', ')} (맨 아래로 이동)`);
  }
  if (lines.length === 1) lines.push('  그룹 순서로 정렬');
  if (result.backupFile) lines.push(`원본 백업: ${result.backupFile}`);
  lines.push(...result.warnings);
  return lines;
}

function countRemovedComments(
  original: ReturnType<typeof parseEnvFile>,
  result: ReturnType<typeof parseEnvFile>,
  project: Project,
): number {
  const oldHeaders = new Set([
    '# [기타] 사용자 설정',
    ...project.groups.flatMap((group) => [
      `# [${group.name}]`,
      ...(group.sectionComment?.split(/\r\n|\r|\n/) ?? []),
    ]),
  ].map(normalizeLine));
  const resultLines = new Set(result.lines.map((line) => normalizeLine(line.raw)));
  return original.lines.filter((line) => {
    if (line.kind !== 'comment' && line.kind !== 'commented') return false;
    const normalized = normalizeLine(line.raw);
    return !oldHeaders.has(normalized) && !resultLines.has(normalized);
  }).length;
}

function normalizeLine(line: string): string {
  return line.replace(/(?:\r\n|\r|\n)$/, '').trim();
}
