import * as fs from 'node:fs';
import * as path from 'node:path';
import { findRenameCandidates, buildSetupFile, renameDocument } from './setup';
import { parseEnvFile } from './env-file';
import { readEnvFiles, resolveEnvFiles } from './check';
import { displayTarget, hasValue, Project } from './project';
import { gitIgnoreWarnings } from './git';
import { writeEnvFile } from './storage';
import type { EnvLocale, EnvOptions } from './types';
import { messagesFor } from './messages';

export interface TidyOptions extends EnvOptions {
  /** true면 파일을 쓰지 않고 바뀔 내용만 돌려준다 */
  dryRun?: boolean;
}

export interface TidyResult {
  locale?: EnvLocale;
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
    throw new Error(project.messages.tidy.notRegularFile());
  }
  if (path.basename(target) === '.env.example') {
    throw new Error(project.messages.tidy.exampleFile());
  }
  if (!stat) throw new Error(project.messages.tidy.fileNotFound(file));

  const originalText = fs.readFileSync(target, 'utf8');
  const document = parseEnvFile(originalText, project.locale);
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
  const renamedDocument = parseEnvFile(originalText, project.locale);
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
    const backup = writeEnvFile(target, contents, originalText, project.locale);
    written = true;
    if (backup) backupFile = displayTarget(root, backup);
    warnings = gitIgnoreWarnings(root, [target, ...(backup ? [backup] : [])], project.locale);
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
  const resultDocument = parseEnvFile(contents, project.locale);
  const commentLinesRemoved = countRemovedComments(document, resultDocument, project);
  const unregisteredKeys = [...resultDocument.activeKeys()].filter((key) => !project.keys.includes(key));

  return {
    locale: project.locale,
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
  const messages = messagesFor(result.locale ?? 'ko').tidy;
  if (!result.changed) return [messages.unchanged(result.file)];

  const lines = [result.written
    ? messages.complete(result.file)
    : messages.preview(result.file)];
  for (const { key, preferred } of result.renamed) {
    lines.push(messages.renamed(key, preferred));
  }
  for (const { key, fallback } of result.blankRemoved) {
    lines.push(messages.blankRemoved(key, fallback));
  }
  if (result.retiredRemoved.length) {
    lines.push(messages.retiredRemoved(result.retiredRemoved.join(', ')));
  }
  if (result.commentLinesRemoved > 0) {
    lines.push(messages.commentsRemoved(result.commentLinesRemoved));
  }
  if (result.unregisteredKeys.length) {
    lines.push(messages.unregisteredKeys(result.unregisteredKeys.join(', ')));
  }
  if (lines.length === 1) lines.push(messages.sortedByGroup());
  if (result.backupFile) lines.push(messages.backup(result.backupFile));
  lines.push(...result.warnings);
  return lines;
}

function countRemovedComments(
  original: ReturnType<typeof parseEnvFile>,
  result: ReturnType<typeof parseEnvFile>,
  project: Project,
): number {
  const oldHeaders = new Set([
    LEGACY_DEFAULT_GROUP_HEADER,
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

// 이전 버전에서 기록한 머리말을 정리 입력으로 인식한다.
const LEGACY_DEFAULT_GROUP_HEADER = '# [기타] 사용자 설정';

function normalizeLine(line: string): string {
  return line.replace(/(?:\r\n|\r|\n)$/, '').trim();
}

