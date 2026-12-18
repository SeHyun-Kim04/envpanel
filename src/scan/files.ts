import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Project } from '../project';
import { SOURCE_EXTENSIONS } from './types';

export function toDisplayPath(root: string, file: string): string {
  const relative = path.relative(root, file);
  if (relative === '') return '.';
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    return file.split(path.sep).join('/');
  }
  return relative.split(path.sep).join('/');
}

export function recognizedExtension(file: string): boolean {
  return SOURCE_EXTENSIONS.has(path.extname(file));
}

export function folderSourceFile(file: string): boolean {
  return recognizedExtension(file) && !/\.d\.(?:ts|mts|cts)$/.test(path.basename(file));
}

export function testFile(file: string): boolean {
  return /\.(?:e2e-)?(?:spec|test)\.[^.]+$/.test(path.basename(file));
}

export function readFiles(
  root: string,
  includes: readonly string[],
  exclude: ((file: string) => boolean) | undefined,
  messages: Project['messages']['scan'],
) {
  const displayIncludes: string[] = [];
  const seenIncludes = new Set<string>();
  const files = new Set<string>();
  for (const original of includes) {
    const target = path.resolve(root, original);
    if (seenIncludes.has(target)) continue;
    seenIncludes.add(target);
    displayIncludes.push(toDisplayPath(root, target));
    let stats: fs.Stats;
    try {
      stats = fs.statSync(target);
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      if (code === 'ENOENT' || code === 'ENOTDIR') throw new Error(messages.pathMissing(original));
      throw error;
    }
    if (stats.isFile()) {
      if (!recognizedExtension(target)) throw new Error(messages.unsupportedFile(original));
      files.add(target);
      continue;
    }
    if (!stats.isDirectory()) throw new Error(messages.unsupportedFile(original));
    const visit = (directory: string): void => {
      const entries = fs.readdirSync(directory, { withFileTypes: true })
        .sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
      for (const entry of entries) {
        const child = path.join(directory, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules' || entry.name.startsWith('.') ||
            entry.name === '__tests__' || entry.name === '__mocks__' || entry.name === '__fixtures__') continue;
          visit(child);
          continue;
        }
        if (!entry.isFile() || !folderSourceFile(child) || testFile(child)) continue;
        const displayed = toDisplayPath(root, child);
        if (exclude?.(displayed)) continue;
        files.add(child);
      }
    };
    visit(target);
  }
  if (files.size === 0) {
    throw new Error(messages.noFiles(displayIncludes.join(', ')));
  }
  return { displayIncludes, files: [...files].sort() };
}

export function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

