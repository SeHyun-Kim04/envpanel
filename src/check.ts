import * as fs from 'node:fs';
import * as path from 'node:path';
import * as dotenv from 'dotenv';
import { displayTarget, hasValue, Project } from './project';
import type { EnvOptions } from './types';

export type EnvCheckResult = ReturnType<typeof runCheck>;

export function runCheck(project: Project, options: EnvOptions) {
  const root = path.resolve(options.rootDir ?? process.cwd());
  const target = path.resolve(root, options.file ?? '.env');
  const fileExists = fs.existsSync(target) && fs.statSync(target).isFile();
  const values = fileExists ? dotenv.parse(fs.readFileSync(target, 'utf8')) : {};
  const { config, keys, env } = project;
  const activeKeys = Object.keys(values);
  const switches = project.toggles.map((key) => ({
    key,
    name: config.fields[key].toggle,
    enabled: project.enabled(key, values),
  }));
  const missingCodeKeys = keys.filter((key) => !hasValue(values[key]));
  const missingRequiredKeys = missingCodeKeys.filter((key) => project.required(key, values)).sort();
  const missingHelp = missingRequiredKeys.map((key) => {
    const rule = project.rule(key);
    return {
      key,
      label: project.label(key),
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

  const unknown = activeKeys.filter((key) => !keys.includes(key)).sort();
  return {
    env,
    file: displayTarget(root, target),
    fileExists,
    switches,
    warnings,
    validationIssues,
    missingCodeKeys,
    missingRequiredKeys,
    missingHelp,
    missingCodeKeyGroups,
    unusedKeys: unknown.filter((key) => !config.isRetired?.(key)),
    retiredKeys: unknown.filter((key) => config.isRetired?.(key)),
  };
}

export function envCheckPassed(result: EnvCheckResult): boolean {
  return result.fileExists && !result.missingRequiredKeys.length && !result.validationIssues.length;
}

export function formatCheckReport(result: EnvCheckResult, verbose = false): string[] {
  const switches = result.switches.map(
    (item) => `${item.name} ${item.enabled ? '켜짐' : '꺼짐'} (${item.key})`,
  );
  const lines = [
    `파일 ${result.file}${result.env ? `, 환경 ${result.env}` : ''}${switches.map((item) => `, ${item}`).join('')}`,
  ];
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
  if (result.retiredKeys.length) lines.push(`폐기된 키 — ${result.retiredKeys.join(', ')}`);
  if (result.unusedKeys.length) lines.push(`앱에서 읽지 않는 키 — ${result.unusedKeys.join(', ')}`);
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
