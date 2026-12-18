import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { formatCheckReport, formatMissingReport, formatTidyReport } from '../src';

type MarkerKind = 'config' | 'input' | 'output';
type Marker = { kind: MarkerKind; id: string; file?: string; line: number };
type InputFile = { file: string };
type ExampleCase = {
  document: string;
  id: string;
  command: 'guide' | 'check' | 'missing' | 'tidy-preview' | 'tidy' | 'example';
  configMarker?: string;
  configDocument?: string;
  configFile?: string;
  inputId?: string;
  env?: string;
  inputs?: InputFile[];
};

const packageRoot = path.resolve(__dirname, '..');
const documents = ['README.md', 'README.en.md', 'GUIDE.md', 'GUIDE.en.md', 'examples/README.md', 'examples/README.en.md'];

const cases: ExampleCase[] = [
  { document: 'README.md', id: 'quick-start-guide', command: 'guide', configMarker: 'quick-start' },
  {
    document: 'README.md',
    id: 'quick-start-check',
    command: 'check',
    configMarker: 'quick-start',
    inputs: [{ file: '.env' }],
  },
  {
    document: 'README.md',
    id: 'quick-start-missing',
    command: 'missing',
    configMarker: 'quick-start',
    inputId: 'quick-start-check',
    inputs: [{ file: '.env' }],
  },
  { document: 'README.en.md', id: 'quick-start-guide', command: 'guide', configMarker: 'quick-start' },
  {
    document: 'README.en.md',
    id: 'quick-start-check',
    command: 'check',
    configMarker: 'quick-start',
    inputs: [{ file: '.env' }],
  },
  {
    document: 'README.en.md',
    id: 'quick-start-missing',
    command: 'missing',
    configMarker: 'quick-start',
    inputId: 'quick-start-check',
    inputs: [{ file: '.env' }],
  },
  {
    document: 'GUIDE.md',
    id: 'tidy-preview',
    command: 'tidy-preview',
    configDocument: 'README.md',
    configMarker: 'quick-start',
    inputs: [{ file: '.env' }],
  },
  {
    document: 'GUIDE.md',
    id: 'tidy-result',
    command: 'tidy',
    configDocument: 'README.md',
    configMarker: 'quick-start',
    inputId: 'tidy-preview',
    inputs: [{ file: '.env' }],
  },
  {
    document: 'GUIDE.md',
    id: 'example-quick-start',
    command: 'example',
    configDocument: 'README.md',
    configMarker: 'quick-start',
  },
  {
    document: 'GUIDE.en.md',
    id: 'tidy-preview',
    command: 'tidy-preview',
    configDocument: 'README.en.md',
    configMarker: 'quick-start',
    inputs: [{ file: '.env' }],
  },
  {
    document: 'GUIDE.en.md',
    id: 'tidy-result',
    command: 'tidy',
    configDocument: 'README.en.md',
    configMarker: 'quick-start',
    inputId: 'tidy-preview',
    inputs: [{ file: '.env' }],
  },
  {
    document: 'GUIDE.en.md',
    id: 'example-quick-start',
    command: 'example',
    configDocument: 'README.en.md',
    configMarker: 'quick-start',
  },
  {
    document: 'examples/README.md',
    id: 'environments-guide',
    command: 'guide',
    configFile: 'examples/environments/env.cjs',
    env: 'production',
  },
  {
    document: 'examples/README.md',
    id: 'environments-check',
    command: 'check',
    configFile: 'examples/environments/env.cjs',
    env: 'production',
    inputs: [{ file: '.env' }],
  },
  {
    document: 'examples/README.md',
    id: 'features-check',
    command: 'check',
    configFile: 'examples/features/env.cjs',
    inputs: [{ file: '.env' }],
  },
  {
    document: 'examples/README.md',
    id: 'secrets-guide',
    command: 'guide',
    configFile: 'examples/secrets/env.cjs',
  },
  {
    document: 'examples/README.md',
    id: 'nestjs-guide',
    command: 'guide',
    configFile: 'examples/nestjs/env.cjs',
  },
  {
    document: 'examples/README.md',
    id: 'nestjs-check',
    command: 'check',
    configFile: 'examples/nestjs/env.cjs',
    inputs: [{ file: '.env.development.local' }, { file: '.env.development' }],
  },
  {
    document: 'examples/README.en.md',
    id: 'environments-guide',
    command: 'guide',
    configFile: 'examples/environments/env.en.cjs',
    env: 'production',
  },
  {
    document: 'examples/README.en.md',
    id: 'environments-check',
    command: 'check',
    configFile: 'examples/environments/env.en.cjs',
    env: 'production',
    inputs: [{ file: '.env' }],
  },
  {
    document: 'examples/README.en.md',
    id: 'features-check',
    command: 'check',
    configFile: 'examples/features/env.en.cjs',
    inputs: [{ file: '.env' }],
  },
  {
    document: 'examples/README.en.md',
    id: 'secrets-guide',
    command: 'guide',
    configFile: 'examples/secrets/env.en.cjs',
  },
  {
    document: 'examples/README.en.md',
    id: 'nestjs-guide',
    command: 'guide',
    configFile: 'examples/nestjs/env.en.cjs',
  },
  {
    document: 'examples/README.en.md',
    id: 'nestjs-check',
    command: 'check',
    configFile: 'examples/nestjs/env.en.cjs',
    inputs: [{ file: '.env.development.local' }, { file: '.env.development' }],
  },
];

function readDocument(document: string): string {
  return fs.readFileSync(path.join(packageRoot, document), 'utf8');
}

function markersIn(document: string): Marker[] {
  const source = readDocument(document);
  const markers: Marker[] = [];
  const markerPattern = /^<!-- envpanel:(config|input|output) ([^\s]+)(?: ([^\s]+))? -->$/gm;
  for (const match of source.matchAll(markerPattern)) {
    const line = source.slice(0, match.index).split('\n').length - 1;
    markers.push({ kind: match[1] as MarkerKind, id: match[2], file: match[3], line });
  }
  return markers;
}

function blockAfter(document: string, marker: Marker): { language: string; content: string } {
  const lines = readDocument(document).split('\n');
  if (lines[marker.line + 1] !== '') throw new Error(`${document}: ${marker.kind} ${marker.id} needs a blank line after its marker`);
  const opening = lines[marker.line + 2];
  const match = opening.match(/^```([a-z]+)$/);
  if (!match) throw new Error(`${document}: ${marker.kind} ${marker.id} needs a fenced code block`);
  const closing = lines.indexOf('```', marker.line + 3);
  if (closing < 0) throw new Error(`${document}: ${marker.kind} ${marker.id} has no closing fence`);
  return { language: match[1], content: lines.slice(marker.line + 3, closing).join('\n') };
}

function markerSignature(marker: Marker): string {
  return `${marker.kind} ${marker.id}${marker.file ? ` ${marker.file}` : ''}`;
}

function expectedMarkers(document: string): string[] {
  const result: string[] = [];
  for (const example of cases.filter((item) => item.document === document)) {
    if (example.configMarker && !example.configDocument && !result.includes(`config ${example.configMarker}`))
      result.push(`config ${example.configMarker}`);
    if (!example.inputId) {
      for (const input of example.inputs ?? []) result.push(`input ${example.id} ${input.file}`);
    }
    result.push(`output ${example.id}`);
  }
  return result;
}

function onlyMarker(document: string, kind: MarkerKind, id: string, file?: string): Marker {
  const matches = markersIn(document).filter(
    (marker) => marker.kind === kind && marker.id === id && marker.file === file,
  );
  if (matches.length !== 1) throw new Error(`${document}: expected one ${kind} ${id}${file ? ` ${file}` : ''}, found ${matches.length}`);
  return matches[0];
}

function setupConfig(example: ExampleCase, rootDir: string): any {
  if (example.configFile) return require(path.join(packageRoot, example.configFile));
  if (!example.configMarker) throw new Error(`${example.document}: ${example.id} has no configuration source`);
  const configDocument = example.configDocument ?? example.document;
  const marker = onlyMarker(configDocument, 'config', example.configMarker);
  const block = blockAfter(configDocument, marker);
  const configPath = path.join(rootDir, 'env.cjs');
  fs.writeFileSync(configPath, block.content, 'utf8');
  return require(configPath);
}

describe('documented examples', () => {
  it('keeps every envpanel marker represented once with the correct code language', () => {
    const errors: string[] = [];
    for (const document of documents) {
      const source = readDocument(document);
      const allMarkers = [...source.matchAll(/<!--\s*envpanel:[\s\S]*?-->/g)];
      const parsedMarkers = markersIn(document);
      if (allMarkers.length !== parsedMarkers.length) errors.push(`${document}: contains a malformed envpanel marker`);
      const actual = parsedMarkers.map(markerSignature).sort();
      const expected = expectedMarkers(document).sort();
      if (actual.length !== expected.length || actual.some((marker, index) => marker !== expected[index])) {
        errors.push(`${document}: expected markers ${JSON.stringify(expected)}, found ${JSON.stringify(actual)}`);
      }
      for (const marker of parsedMarkers) {
        if (marker.kind === 'input' && !marker.file) errors.push(`${document}: input ${marker.id} has no file name`);
        try {
          const language = blockAfter(document, marker).language;
          const requiredLanguage = marker.kind === 'config' ? 'js' : marker.kind === 'input' ? 'dotenv' : 'text';
          if (language !== requiredLanguage) errors.push(`${document}: ${markerSignature(marker)} uses ${language}, expected ${requiredLanguage}`);
        } catch (error) {
          errors.push(error instanceof Error ? error.message : String(error));
        }
      }
    }
    expect(errors).toEqual([]);
  });

  it.each(cases)('$document: $id output matches the actual result', (example) => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-example-'));
    try {
      const tool = setupConfig(example, rootDir);
      for (const input of example.inputs ?? []) {
        const marker = onlyMarker(example.document, 'input', example.inputId ?? example.id, input.file);
        const content = blockAfter(example.document, marker).content;
        fs.writeFileSync(path.join(rootDir, input.file), `${content}\n`, 'utf8');
      }

      const options = { rootDir, ...(example.env ? { env: example.env } : {}) };
      let actual: string;
      if (example.command === 'guide') {
        actual = tool.guide(example.env ? { env: example.env } : {}).join('\n');
      } else if (example.command === 'missing') {
        actual = formatMissingReport(tool.check(options)).join('\n');
      } else if (example.command === 'tidy-preview') {
        actual = formatTidyReport(tool.tidy({ ...options, dryRun: true })).join('\n');
      } else if (example.command === 'tidy') {
        tool.tidy(options);
        const input = example.inputs?.[0];
        if (!input) throw new Error(`${example.document}: ${example.id} needs an input file`);
        actual = fs.readFileSync(path.join(rootDir, input.file), 'utf8').replace(/\n$/, '');
      } else if (example.command === 'example') {
        actual = tool.example(example.env ? { env: example.env } : {}).replace(/\n$/, '');
      } else {
        actual = formatCheckReport(tool.check(options)).join('\n');
      }
      const expected = blockAfter(example.document, onlyMarker(example.document, 'output', example.id)).content;
      expect(actual).toBe(expected);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it.each(['environments', 'features', 'secrets', 'nestjs'])('%s exports the complete tool API', (folder) => {
    const tool = require(path.join(packageRoot, 'examples', folder, 'env.cjs'));
    expect(['setup', 'check', 'guide', 'scan', 'tidy', 'example', 'cli'].every((name) => typeof tool[name] === 'function')).toBe(true);
  });
});
