import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Binding, Info, ScanState } from './types';
import { SOURCE_EXTENSIONS } from './types';
import { folderSourceFile } from './files';
import { memberName, unwrap } from './parse';

export function getImportBinding(binding: Binding): { source: string; name: string } | undefined {
  if (binding.kind !== 'import' || !binding.importSource || !binding.importName) return undefined;
  return { source: binding.importSource, name: binding.importName };
}

export function moduleFor(root: string, from: Info, specifier: string, files: Map<string, Info>, aliases: AliasConfig): Info | undefined {
  const target = resolveSpecifier(root, from.abs, specifier, aliases, from.state);
  return target ? files.get(target) || from.state.ensureFile?.(target) : undefined;
}

export function sourceMayExportName(
  root: string,
  from: Info,
  specifier: string,
  name: string,
  aliases: AliasConfig,
): boolean {
  return true;
}

export type AliasConfig = {
  baseUrl: string;
  paths: Array<{ pattern: string; targets: string[]; baseUrl?: string }>;
  pathsConfigured?: boolean;
};

export function removeJsonComments(text: string): string {
  let result = '';
  let quote = '';
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    const next = text[index + 1];
    if (lineComment) {
      if (char === '\n') { lineComment = false; result += char; }
      else result += ' ';
      continue;
    }
    if (blockComment) {
      if (char === '*' && next === '/') { result += '  '; index++; blockComment = false; }
      else result += char === '\n' ? '\n' : ' ';
      continue;
    }
    if (quote) {
      result += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") { quote = char; result += char; continue; }
    if (char === '/' && next === '/') { result += '  '; index++; lineComment = true; continue; }
    if (char === '/' && next === '*') { result += '  '; index++; blockComment = true; continue; }
    result += char;
  }
  return result.replace(/,\s*([}\]])/g, '$1');
}

export function readAliasConfig(root: string): AliasConfig {
  const configFile = findConfigFile(root, root);
  return configFile ? compilerSettings(configFile, new Set()) : { baseUrl: root, paths: [] };
}

function readJson(file: string): any | undefined {
  try { return JSON.parse(removeJsonComments(fs.readFileSync(file, 'utf8'))); }
  catch { return undefined; }
}

function configPath(base: string): string {
  const absolute = path.resolve(base);
  try { if (fs.statSync(absolute).isDirectory()) return path.join(absolute, 'tsconfig.json'); }
  catch { /* checked by caller */ }
  return path.extname(absolute) ? absolute : absolute + '.json';
}

function resolveExtends(configFile: string, specifier: string): string | undefined {
  const directory = path.dirname(configFile);
  if (specifier.startsWith('.') || path.isAbsolute(specifier)) {
    const candidate = configPath(path.resolve(directory, specifier));
    try { return fs.statSync(candidate).isFile() ? candidate : undefined; } catch { return undefined; }
  }
  let current = directory;
  while (true) {
    const candidate = configPath(path.join(current, 'node_modules', specifier));
    try { if (fs.statSync(candidate).isFile()) return candidate; } catch { /* try next ancestor */ }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return undefined;
}

function compilerSettings(configFile: string, seen: Set<string>): AliasConfig {
  const absolute = path.resolve(configFile);
  if (seen.has(absolute)) return { baseUrl: '', paths: [], pathsConfigured: false };
  seen.add(absolute);
  const json = readJson(absolute);
  if (!json) return { baseUrl: '', paths: [], pathsConfigured: false };
  const parents = Array.isArray(json.extends) ? json.extends : json.extends ? [json.extends] : [];
  let inherited: AliasConfig = { baseUrl: '', paths: [], pathsConfigured: false };
  for (const parent of parents) {
    if (typeof parent !== 'string') continue;
    const target = resolveExtends(absolute, parent);
    if (target) inherited = mergeAliasConfig(inherited, compilerSettings(target, seen));
  }
  const options = json.compilerOptions || {};
  const baseUrl = typeof options.baseUrl === 'string'
    ? path.resolve(path.dirname(absolute), options.baseUrl)
    : inherited.baseUrl;
  const pathsConfigured = Object.prototype.hasOwnProperty.call(options, 'paths') &&
    options.paths && typeof options.paths === 'object' && !Array.isArray(options.paths);
  let paths = inherited.paths;
  if (pathsConfigured) {
    paths = Object.entries(options.paths).flatMap(([pattern, targets]) => Array.isArray(targets) ? [{
      pattern,
      targets: targets.filter((target): target is string => typeof target === 'string'),
      baseUrl: baseUrl || path.dirname(absolute),
    }] : []);
  }
  if (baseUrl) paths = paths.map((item) => ({ ...item, baseUrl }));
  return { baseUrl, paths, pathsConfigured: !!pathsConfigured || inherited.pathsConfigured };
}

function mergeAliasConfig(base: AliasConfig, override: AliasConfig): AliasConfig {
  return {
    baseUrl: override.baseUrl || base.baseUrl,
    paths: override.pathsConfigured ? override.paths : base.paths,
    pathsConfigured: override.pathsConfigured || base.pathsConfigured,
  };
}

function findConfigFile(root: string, from: string): string | undefined {
  let current = from === root ? from : path.dirname(from);
  while (insideRoot(root, current)) {
    const tsconfig = path.join(current, 'tsconfig.json');
    const jsconfig = path.join(current, 'jsconfig.json');
    try { if (fs.statSync(tsconfig).isFile()) return tsconfig; } catch { /* jsconfig may be present */ }
    try { if (fs.statSync(jsconfig).isFile()) return jsconfig; } catch { /* continue upward */ }
    if (current === root) break;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return undefined;
}

function normalizeConfigPath(value: string): string {
  let normalized = value.replace(/\\/g, '/');
  while (normalized.startsWith('./')) normalized = normalized.slice(2);
  return normalized.replace(/\/+$/, '');
}

function includeCovers(configFile: string, include: unknown, files: unknown, targetFile: string): boolean {
  const relative = normalizeConfigPath(path.relative(path.dirname(configFile), targetFile));
  const coveredByFiles = Array.isArray(files) && files.some((entry) =>
    typeof entry === 'string' && normalizeConfigPath(entry) === relative);
  if (Array.isArray(include)) {
    const coveredByInclude = include.some((pattern) => {
      if (typeof pattern !== 'string') return false;
      const normalized = normalizeConfigPath(pattern);
      const fixed = normalizeConfigPath(normalized.split('*')[0]);
      if (!fixed) return true;
      return relative === fixed || relative.startsWith(fixed + '/') ||
        (!normalized.includes('*') && relative === normalized);
    });
    return coveredByInclude || coveredByFiles;
  }
  if (Array.isArray(files)) return coveredByFiles;
  return true;
}

function aliasesForFile(root: string, from: string, fallback: AliasConfig, state: ScanState): AliasConfig {
  const directory = path.dirname(from);
  const cached = state.reference ? undefined : state.resolutionConfigs.get(directory);
  if (cached) return cached;
  const configFile = findConfigFile(root, from);
  if (!configFile) { if (!state.reference) state.resolutionConfigs.set(directory, fallback); return fallback; }
  let result = compilerSettings(configFile, new Set());
  const config = readJson(configFile);
  const references = Array.isArray(config?.references) ? config.references : [];
  for (const reference of references) {
    if (typeof reference?.path !== 'string') continue;
    const referenced = configPath(path.resolve(path.dirname(configFile), reference.path));
    const referencedConfig = readJson(referenced);
    if (!referencedConfig || !includeCovers(referenced, referencedConfig.include, referencedConfig.files, from)) continue;
    result = compilerSettings(referenced, new Set());
    break;
  }
  if (!state.reference) state.resolutionConfigs.set(directory, result);
  return result;
}

function packageImportsForFile(root: string, from: string, state: ScanState): { directory: string; imports: Record<string, unknown> } | undefined {
  let current = path.dirname(from);
  while (insideRoot(root, current)) {
    const cached = state.reference ? undefined : state.packageImports.get(current);
    if (cached) return { directory: current, imports: cached };
    const packageFile = path.join(current, 'package.json');
    const json = readJson(packageFile);
    if (json) {
      const imports = json.imports && typeof json.imports === 'object' ? json.imports as Record<string, unknown> : {};
      if (!state.reference) state.packageImports.set(current, imports);
      return { directory: current, imports };
    }
    if (current === root) break;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return undefined;
}

function importTarget(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    for (const item of value) { const found = importTarget(item); if (found) return found; }
    return undefined;
  }
  if (!value || typeof value !== 'object') return undefined;
  const conditions = value as Record<string, unknown>;
  for (const key of ['import', 'require', 'node', 'default']) {
    const found = importTarget(conditions[key]);
    if (found) return found;
  }
  return undefined;
}

function packageImportTarget(root: string, from: string, specifier: string, state: ScanState): string | undefined {
  const packageInfo = packageImportsForFile(root, from, state);
  if (!packageInfo) return undefined;
  const entries = Object.entries(packageInfo.imports);
  let exact: { target: unknown; replacement: string } | undefined;
  let patternMatch: { target: unknown; replacement: string; prefixLength: number; suffixLength: number } | undefined;
  for (const [pattern, target] of entries) {
    const star = pattern.indexOf('*');
    if (star < 0) {
      if (pattern === specifier) exact = { target, replacement: '' };
      continue;
    }
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (specifier.startsWith(prefix) && specifier.endsWith(suffix) && specifier.length >= prefix.length + suffix.length) {
      const candidate = { target, replacement: specifier.slice(prefix.length, specifier.length - suffix.length),
        prefixLength: prefix.length, suffixLength: suffix.length };
      if (!patternMatch || candidate.prefixLength > patternMatch.prefixLength ||
        (candidate.prefixLength === patternMatch.prefixLength && candidate.suffixLength > patternMatch.suffixLength)) {
        patternMatch = candidate;
      }
    }
  }
  const match = exact || patternMatch;
  const resolved = match && importTarget(match.target);
  return resolved ? path.resolve(packageInfo.directory, resolved.replace('*', match!.replacement)) : undefined;
}

export function insideRoot(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

export function candidateFiles(base: string, state: ScanState): string[] {
  const cached = state.reference ? undefined : state.candidates.get(base);
  if (cached) return cached;
  const extension = path.extname(base);
  const out: string[] = [];
  if (SOURCE_EXTENSIONS.has(extension)) {
    out.push(base);
    if (extension === '.js') out.push(base.slice(0, -3) + '.ts');
    if (extension === '.jsx') out.push(base.slice(0, -4) + '.tsx');
  } else {
    for (const ext of ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']) out.push(base + ext);
  }
  for (const ext of ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']) out.push(path.join(base, 'index' + ext));
  if (!state.reference) state.candidates.set(base, out);
  return out;
}

export function resolveSpecifier(root: string, from: string, specifier: string, aliases: AliasConfig, state: ScanState): string | undefined {
  const moduleKey = path.dirname(from) + '\0' + specifier;
  if (!state.reference && state.modulePathCache.has(moduleKey)) return state.modulePathCache.get(moduleKey) || undefined;
  const candidates: string[] = [];
  if (specifier.startsWith('.') || specifier.startsWith('/')) candidates.push(...candidateFiles(path.resolve(path.dirname(from), specifier), state));
  else if (specifier.startsWith('#')) {
    const target = packageImportTarget(root, from, specifier, state);
    if (target) candidates.push(...candidateFiles(target, state));
  }
  else {
    const fileAliases = aliasesForFile(root, from, aliases, state);
    for (const alias of fileAliases.paths) {
      const star = alias.pattern.indexOf('*');
      if (star < 0) {
        if (specifier !== alias.pattern) continue;
        for (const target of alias.targets) candidates.push(...candidateFiles(path.resolve(alias.baseUrl || fileAliases.baseUrl, target), state));
      } else {
        const prefix = alias.pattern.slice(0, star);
        const suffix = alias.pattern.slice(star + 1);
        if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue;
        const middle = specifier.slice(prefix.length, specifier.length - suffix.length);
        for (const target of alias.targets) candidates.push(...candidateFiles(path.resolve(alias.baseUrl || fileAliases.baseUrl, target.replace('*', middle)), state));
      }
    }
  }
  for (const candidate of candidates) {
    const absolute = path.resolve(candidate);
    if (!insideRoot(root, absolute) || absolute.split(path.sep).includes('node_modules')) continue;
    let exists = state.reference ? undefined : state.fileExists.get(absolute);
    if (exists === undefined) {
      try { exists = fs.statSync(absolute).isFile(); }
      catch { exists = false; }
      if (!state.reference) state.fileExists.set(absolute, exists);
    }
    if (exists && folderSourceFile(absolute)) {
      if (!state.reference) state.modulePathCache.set(moduleKey, absolute);
      return absolute;
    }
  }
  if (!state.reference) state.modulePathCache.set(moduleKey, null);
  return undefined;
}

