import { stripVTControlCharacters } from 'node:util';

export function visibleWidth(value: string): number {
  let width = 0;
  for (const character of stripVTControlCharacters(value)) {
    const code = character.codePointAt(0) ?? 0;
    if (code === 0 || code < 32 || (code >= 0x7f && code < 0xa0)) continue;
    if (/\p{Mark}|\u200d/u.test(character)) continue;
    const wide =
      code >= 0x1100 &&
      (code <= 0x115f ||
        code === 0x2329 ||
        code === 0x232a ||
        (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
        (code >= 0xac00 && code <= 0xd7a3) ||
        (code >= 0xf900 && code <= 0xfaff) ||
        (code >= 0xfe10 && code <= 0xfe19) ||
        (code >= 0xfe30 && code <= 0xfe6f) ||
        (code >= 0xff00 && code <= 0xff60) ||
        (code >= 0xffe0 && code <= 0xffe6) ||
        (code >= 0x1f300 && code <= 0x1faff) ||
        (code >= 0x20000 && code <= 0x3fffd));
    width += wide ? 2 : 1;
  }
  return width;
}

export function fit(value: string, width: number): string {
  const limit = Math.max(0, Math.floor(width));
  if (limit === 0) return '';
  if (visibleWidth(value) <= limit) return value;
  if (limit <= 3) return '.'.repeat(limit);

  let result = '';
  let used = 0;
  for (const character of stripVTControlCharacters(value)) {
    const characterWidth = visibleWidth(character);
    if (used + characterWidth > limit - 3) break;
    result += character;
    used += characterWidth;
  }
  return `${result.replace(/\.+$/g, '')}...`;
}

export function wrap(value: string, width: number): string[] {
  const limit = Math.floor(width);
  const sourceLines = stripVTControlCharacters(value).split('\n');
  if (limit <= 0) return sourceLines.map(() => '');

  const output: string[] = [];
  for (const sourceLine of sourceLines) {
    let line = '';
    let used = 0;
    for (const character of sourceLine) {
      if (character === '\t') {
        const spaces = 4 - (used % 4);
        if (used + spaces > limit && line) {
          output.push(line);
          line = '';
          used = 0;
        }
        const tabWidth = Math.min(spaces, limit);
        line += ' '.repeat(tabWidth);
        used += tabWidth;
        continue;
      }

      const characterWidth = visibleWidth(character);
      if (used + characterWidth > limit && line) {
        output.push(line);
        line = '';
        used = 0;
      }
      if (characterWidth > limit) continue;
      line += character;
      used += characterWidth;
    }
    output.push(line);
  }
  return output;
}
