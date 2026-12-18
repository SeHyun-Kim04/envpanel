import type { EnvCodeSite, EnvLocale, EnvScanResult } from '../types';
import { messagesFor } from '../messages';

export function scanPassed(result: EnvScanResult): boolean {
  return result.undeclaredKeys.length === 0 && result.retiredKeys.length === 0;
}

function locations(sites: readonly EnvCodeSite[], locale: EnvLocale): string {
  const shown = sites.slice(0, 3).map(({ file, line }) => file + ':' + line).join(', ');
  return messagesFor(locale).scan.locations(shown, sites.length - 3);
}

export function formatScanReport(result: EnvScanResult, verbose = false): string[] {
  const locale = result.locale ?? 'ko';
  const messages = messagesFor(locale).scan;
  const lines = [messages.header(result.include.join(', '), result.fileCount)];
  if (scanPassed(result)) lines.push(messages.passed(result.keys.length));
  if (result.undeclaredKeys.length) {
    lines.push(messages.undeclaredCount(result.undeclaredKeys.length));
    for (const item of result.undeclaredKeys) lines.push(messages.keyLocations(item.key, locations(item.sites, locale)));
  }
  if (result.retiredKeys.length) {
    lines.push(messages.retiredCount(result.retiredKeys.length));
    for (const item of result.retiredKeys) lines.push(messages.keyLocations(item.key, locations(item.sites, locale)));
  }
  if (result.unknownReads.length) {
    lines.push(messages.unknownReadsCount(result.unknownReads.length));
    for (const item of result.unknownReads) lines.push(messages.unknownRead(item.file, item.line, item.text));
  }
  if (result.unreadFiles.length) {
    lines.push(messages.unreadFilesCount(result.unreadFiles.length));
    for (const item of result.unreadFiles) lines.push(messages.unreadFile(item.file, item.line, item.message));
  }
  if (verbose && result.unreadFields.length) {
    lines.push(messages.unreadFieldsCount(result.unreadFields.length, result.unreadFields.join(', ')));
  }
  return lines;
}

