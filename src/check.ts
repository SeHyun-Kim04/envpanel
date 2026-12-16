import * as fs from 'node:fs';
import * as path from 'node:path';
import * as dotenv from 'dotenv';
import { displayTarget, hasValue, Project } from './project';
import type { EnvLocale, EnvOptions, Values } from './types';
import { messagesFor } from './messages';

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
    throw new Error(project.messages.check.fileAndFiles());
  }
  if (options.files !== undefined) {
    if (!options.files.length) throw new Error(project.messages.check.filesEmpty());
    return { candidates: options.files, missingIsProblem: true, directoryIsProblem: true };
  }
  if (options.file !== undefined) {
    return { candidates: [options.file], missingIsProblem: false, directoryIsProblem: false };
  }
  if (project.config.defaultFiles !== undefined) {
    const candidates = typeof project.config.defaultFiles === 'function'
      ? project.config.defaultFiles(project.env)
      : project.config.defaultFiles;
    if (!candidates.length) throw new Error(project.messages.check.defaultFilesEmpty());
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

export type EnvCheckResult = Omit<ReturnType<typeof runCheck>, 'locale'> & { locale?: EnvLocale };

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
    .map((item) => project.messages.check.recommendationMissing(item.purpose, item.keys.join(', ')));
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
    locale: project.locale,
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

export function formatMissingReport(result: EnvCheckResult): string[] {
  const messages = messagesFor(result.locale ?? 'ko').check;
  const lines = result.fileProblems.map(
    (problem) => messages.fileProblem(problem.file, problem.reason),
  );
  if (!result.fileExists) lines.push(messages.fileNotFound());
  lines.push(result.missingRequiredKeys.length
    ? messages.missingRequired(result.missingRequiredKeys.length, result.missingRequiredKeys.join(', '))
    : messages.noMissingRequired());
  return lines;
}

export function formatCheckReport(result: EnvCheckResult, verbose = false): string[] {
  const messages = messagesFor(result.locale ?? 'ko').check;
  const switches = result.switches.map(
    (item) => messages.switchState(item.name, item.enabled, item.key),
  );
  const shownFiles = result.files.length ? result.files.join(', ') : result.file;
  const lines = [messages.header(shownFiles, result.env, switches)];
  for (const problem of result.fileProblems) {
    lines.push(messages.fileProblem(problem.file, problem.reason));
  }
  if (!result.fileExists) lines.push(messages.fileNotFound());
  if (envCheckPassed(result)) lines.push(messages.passed());
  if (result.missingHelp.length) lines.push(messages.missingRequiredCount(result.missingHelp.length));
  for (const { key, label, help } of result.missingHelp) {
    lines.push(`  [${label}] ${key}`);
    lines.push(...help.map((line) => '    ' + line));
  }
  for (const issue of result.validationIssues) {
    if (!result.missingRequiredKeys.includes(issue.key))
      lines.push(messages.formatError(issue.key, issue.message ?? issue.type));
  }
  for (const warning of result.warnings) lines.push(messages.warning(warning));
  for (const feature of result.features.filter((item) => item.state === 'partial')) {
    lines.push(messages.partialFeature(feature.name, feature.missing.join(', ')));
  }
  const disabledFeatures = result.features.filter((item) => item.state === 'off').map((item) => item.name);
  if (disabledFeatures.length) lines.push(messages.disabledFeatures(disabledFeatures.join(', ')));
  for (const { key, preferred } of result.legacyKeys) {
    lines.push(messages.legacyKey(key, preferred));
  }
  if (result.retiredKeys.length) lines.push(messages.retiredKeys(result.retiredKeys.join(', ')));
  if (result.unusedKeys.length) lines.push(messages.unusedKeys(result.unusedKeys.join(', ')));
  if (result.libraryKeys.length) lines.push(messages.libraryKeys(result.libraryKeys.join(', ')));
  if (verbose) {
    lines.push(messages.missingCodeCount(result.missingCodeKeys.length));
    for (const group of result.missingCodeKeyGroups) {
      lines.push(messages.groupTitle(group.name));
      if (group.required.length) lines.push(messages.groupRequired(group.required.join(', ')));
      if (group.optional.length) lines.push(messages.groupOptional(group.optional.join(', ')));
      if (group.optionalWithDefaults.length)
        lines.push(messages.groupDefaults(group.optionalWithDefaults.join(', ')));
    }
  }
  return lines;
}
