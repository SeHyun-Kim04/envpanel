import * as fs from 'node:fs';
import * as path from 'node:path';
import * as dotenv from 'dotenv';
import { displayTarget, hasValue, Project } from './project';
import type { EnvOptions, Values } from './types';

export interface ResolvedEnvFiles {
  root: string;
  paths: readonly string[];
  missingIsProblem: boolean;
  directoryIsProblem: boolean;
}

export interface EnvFileProblem {
  file: string;
  reason: 'missing' | 'directory' | 'not-file';
}

export interface EnvFileReadResult {
  values: Values;
  files: string[];
  activeKeys: string[];
  fileProblems: EnvFileProblem[];
}

function candidatesFrom(project: Project, options: EnvOptions): {
  candidates: readonly string[];
  missingIsProblem: boolean;
  directoryIsProblem: boolean;
} {
  if (options.file !== undefined && options.files !== undefined) {
    throw new Error('file과 files는 함께 지정할 수 없습니다.');
  }
  if (options.files !== undefined) {
    if (!options.files.length) throw new Error('files는 빈 배열일 수 없습니다.');
    return { candidates: options.files, missingIsProblem: true, directoryIsProblem: true };
  }
  if (options.file !== undefined) {
    return { candidates: [options.file], missingIsProblem: false, directoryIsProblem: false };
  }
  if (project.config.defaultFiles !== undefined) {
    const candidates = typeof project.config.defaultFiles === 'function'
      ? project.config.defaultFiles(project.env)
      : project.config.defaultFiles;
    if (!candidates.length) throw new Error('defaultFiles는 빈 목록일 수 없습니다.');
    return { candidates, missingIsProblem: false, directoryIsProblem: true };
  }
  return { candidates: ['.env'], missingIsProblem: false, directoryIsProblem: false };
}

export function resolveEnvFiles(project: Project, options: EnvOptions): ResolvedEnvFiles {
  const root = path.resolve(options.rootDir ?? process.cwd());
  const { candidates, missingIsProblem, directoryIsProblem } = candidatesFrom(project, options);
  const paths = [...new Set(candidates.map((file) => path.resolve(root, file)))];
  return {
    root,
    paths,
    missingIsProblem,
    directoryIsProblem,
  };
}

export function readEnvFiles(resolved: ResolvedEnvFiles): EnvFileReadResult {
  const values: Record<string, string> = {};
  const files: string[] = [];
  const activeKeys = new Set<string>();
  const fileProblems: EnvFileProblem[] = [];

  for (const target of resolved.paths) {
    let stat: fs.Stats | undefined;
    try {
      stat = fs.statSync(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && (error as NodeJS.ErrnoException).code !== 'ENOTDIR') {
        throw error;
      }
    }
    const display = displayTarget(resolved.root, target);
    if (!stat) {
      if (resolved.missingIsProblem) fileProblems.push({ file: display, reason: 'missing' });
      continue;
    }
    if (!stat.isFile()) {
      if (resolved.directoryIsProblem) {
        fileProblems.push({ file: display, reason: stat.isDirectory() ? 'directory' : 'not-file' });
      }
      continue;
    }
    files.push(display);
    const parsed = dotenv.parse(fs.readFileSync(target, 'utf8'));
    for (const [key, value] of Object.entries(parsed)) {
      activeKeys.add(key);
      if (!Object.prototype.hasOwnProperty.call(values, key)) values[key] = value;
    }
  }
  return { values, files, activeKeys: [...activeKeys], fileProblems };
}

export type EnvCheckResult = ReturnType<typeof runCheck>;

export function runCheck(
  project: Project,
  options: EnvOptions,
  resolvedFiles = resolveEnvFiles(project, options),
) {
  const input = readEnvFiles(resolvedFiles);
  const values = input.values;
  const { config, keys, env } = project;
  const switches = project.toggles.map((key) => ({
    key,
    name: config.fields[key].toggle,
    enabled: project.enabled(key, values),
  }));
  const missingCodeKeys = keys.filter((key) => !hasValue(values[key]));
  const missingRequiredKeys = keys
    .filter((key) => project.required(key, values) && !project.satisfied(key, values))
    .sort();
  const missingHelp = missingRequiredKeys.map((key) => {
    const rule = project.rule(key);
    return {
      key,
      label: project.label(key, values),
      help: [...(rule ? [rule] : []), ...project.help(key)],
    };
  });
  const validationIssues = project.validate(values);
  const warnings = project
    .recommendations(values)
    .map((item) => `${item.purpose} 설정 누락: ${item.keys.join(', ')}`);
  warnings.push(...(config.warnings?.(project.effectiveValues(values)) ?? []));
  const missingCodeKeyGroups = project.groups
    .map((group) => {
      const missing = group.keys.filter((key) => missingCodeKeys.includes(key));
      const optional = missing.filter((key) => !missingRequiredKeys.includes(key));
      return {
        name: group.name,
        required: missing.filter((key) => missingRequiredKeys.includes(key)),
        optional: optional.filter((key) => project.suggestion(key) === undefined),
        optionalWithDefaults: optional.filter((key) => project.suggestion(key) !== undefined),
      };
    })
    .filter((group) => group.required.length || group.optional.length || group.optionalWithDefaults.length);

  const legacyKeys = project.legacyInUse(values);
  const legacyNames = new Set(legacyKeys.map(({ key }) => key));
  const unknown = input.activeKeys.filter((key) => !keys.includes(key) && !legacyNames.has(key)).sort();
  const retiredKeys = unknown.filter((key) => project.isRetiredKey(key, values));
  const libraryKeys = unknown.filter(
    (key) => !retiredKeys.includes(key) && !!config.isLibraryKey?.(key),
  );
  const classified = new Set([...retiredKeys, ...libraryKeys]);

  return {
    env,
    file: displayTarget(resolvedFiles.root, resolvedFiles.paths[0] ?? path.resolve(resolvedFiles.root, '.env')),
    files: input.files,
    fileExists: input.files.length > 0,
    fileProblems: input.fileProblems,
    switches,
    features: project.features(values),
    warnings,
    validationIssues,
    missingCodeKeys,
    missingRequiredKeys,
    missingHelp,
    missingCodeKeyGroups,
    legacyKeys,
    libraryKeys,
    unusedKeys: unknown.filter((key) => !classified.has(key)),
    retiredKeys,
  };
}

export function envCheckPassed(result: EnvCheckResult): boolean {
  return result.fileExists && !result.fileProblems.length && !result.missingRequiredKeys.length && !result.validationIssues.length;
}

export function missingCheckPassed(result: EnvCheckResult): boolean {
  return result.fileExists && !result.fileProblems.length && !result.missingRequiredKeys.length;
}

function fileProblemReason(reason: EnvFileProblem['reason']): string {
  return reason === 'missing'
    ? '없습니다'
    : reason === 'directory'
      ? '디렉터리입니다'
      : '일반 파일이 아닙니다';
}

export function formatMissingReport(result: EnvCheckResult): string[] {
  const lines = result.fileProblems.map(
    (problem) => `파일 문제 — ${problem.file} (${fileProblemReason(problem.reason)})`,
  );
  if (!result.fileExists) lines.push('파일이 없습니다. 대화형 설정으로 생성하세요.');
  lines.push(result.missingRequiredKeys.length
    ? `필수 항목 누락 ${result.missingRequiredKeys.length}개 — ${result.missingRequiredKeys.join(', ')}`
    : '필수 항목 누락 없음');
  return lines;
}

export function formatCheckReport(result: EnvCheckResult, verbose = false): string[] {
  const switches = result.switches.map(
    (item) => `${item.name} ${item.enabled ? '켜짐' : '꺼짐'} (${item.key})`,
  );
  const shownFiles = result.files.length ? result.files.join(', ') : result.file;
  const lines = [
    `파일 ${shownFiles}${result.env ? `, 환경 ${result.env}` : ''}${switches.map((item) => `, ${item}`).join('')}`,
  ];
  for (const problem of result.fileProblems) {
    lines.push(`파일 문제 — ${problem.file} (${fileProblemReason(problem.reason)})`);
  }
  if (!result.fileExists) lines.push('파일이 없습니다. 대화형 설정으로 생성하세요.');
  if (envCheckPassed(result)) lines.push('필수 항목과 형식 검사 통과');
  if (result.missingHelp.length) lines.push(`필수 항목 누락 ${result.missingHelp.length}개`);
  for (const { key, label, help } of result.missingHelp) {
    lines.push(`  [${label}] ${key}`);
    lines.push(...help.map((line) => '    ' + line));
  }
  for (const issue of result.validationIssues) {
    if (!result.missingRequiredKeys.includes(issue.key))
      lines.push(`형식 오류 — ${issue.key} (${issue.message ?? issue.type})`);
  }
  for (const warning of result.warnings) lines.push(`주의 — ${warning}`);
  for (const feature of result.features.filter((item) => item.state === 'partial')) {
    lines.push(`기능 일부만 설정됨 — ${feature.name}: ${feature.missing.join(', ')}`);
  }
  const disabledFeatures = result.features.filter((item) => item.state === 'off').map((item) => item.name);
  if (disabledFeatures.length) lines.push(`꺼진 기능 — ${disabledFeatures.join(', ')}`);
  for (const { key, preferred } of result.legacyKeys) {
    lines.push(`옛 이름 — ${key} 대신 ${preferred} 권장`);
  }
  if (result.retiredKeys.length) lines.push(`폐기된 키 — ${result.retiredKeys.join(', ')}`);
  if (result.unusedKeys.length) lines.push(`앱에서 읽지 않는 키 — ${result.unusedKeys.join(', ')}`);
  if (result.libraryKeys.length) lines.push(`라이브러리가 읽는 키 — ${result.libraryKeys.join(', ')}`);
  if (verbose) {
    lines.push(`미설정 항목 ${result.missingCodeKeys.length}개`);
    for (const group of result.missingCodeKeyGroups) {
      lines.push(`  [${group.name}]`);
      if (group.required.length) lines.push(`    필수: ${group.required.join(', ')}`);
      if (group.optional.length) lines.push(`    생략 가능: ${group.optional.join(', ')}`);
      if (group.optionalWithDefaults.length)
        lines.push(`    기본값 사용: ${group.optionalWithDefaults.join(', ')}`);
    }
  }
  return lines;
}
