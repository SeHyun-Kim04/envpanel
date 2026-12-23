import * as fs from 'node:fs';
import * as path from 'node:path';

const root = path.resolve(__dirname, '..');
const HANGUL = /[ㄱ-ㆎ가-힣]/;

function hangulLines(file: string): string[] {
  const absolute = path.join(root, file);
  return fs.readFileSync(absolute, 'utf8')
    .split('\n')
    .flatMap((line, index) => HANGUL.test(line) ? [`${file}:${index + 1}: ${line}`] : []);
}

describe('document language boundaries', () => {
  it('keeps English documents free of Korean except for the language switch link', () => {
    const documents = [
      { file: 'README.en.md', switchLine: '[한국어](README.md)' },
      { file: 'GUIDE.en.md', switchLine: '[한국어](GUIDE.md)' },
      { file: 'examples/README.en.md', switchLine: '[한국어](README.md)' },
      { file: 'CHANGELOG.en.md', switchLine: '[한국어](CHANGELOG.md)' },
      { file: 'SECURITY.md', switchLine: undefined },
    ];
    const errors: string[] = [];
    for (const { file, switchLine } of documents) {
      const matches = hangulLines(file);
      for (const match of matches) {
        if (!switchLine || !match.endsWith(`: ${switchLine}`)) errors.push(match);
      }
      if (switchLine && matches.filter((match) => match.endsWith(`: ${switchLine}`)).length !== 1) {
        errors.push(`${file}: expected one language switch link: ${switchLine}`);
      }
    }
    expect(errors).toEqual([]);
  });

  it('keeps English example configs and generated screenshots free of Korean', () => {
    const exampleRoot = path.join(root, 'examples');
    const exampleFiles = fs.readdirSync(exampleRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `examples/${entry.name}/env.en.cjs`)
      .filter((file) => fs.existsSync(path.join(root, file)));
    const screenshotFiles = fs.readdirSync(path.join(root, 'docs', 'images'))
      .filter((file) => file.endsWith('.en.svg'))
      .map((file) => `docs/images/${file}`);
    const files = [...exampleFiles, ...screenshotFiles];
    expect(exampleFiles).toEqual(expect.arrayContaining([
      'examples/environments/env.en.cjs',
      'examples/features/env.en.cjs',
      'examples/secrets/env.en.cjs',
      'examples/nestjs/env.en.cjs',
    ]));
    expect(screenshotFiles).toEqual(expect.arrayContaining([
      'docs/images/editor.en.svg',
      'docs/images/save.en.svg',
    ]));
    const errors = files.flatMap((file) => hangulLines(file));
    expect(errors).toEqual([]);
  });
});
