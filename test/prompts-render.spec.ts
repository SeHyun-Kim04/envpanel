import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import { checkbox, select } from '@inquirer/prompts';
import { messagesFor } from '../src/messages';
import { keysHelpTip } from '../src/prompts';

type FakeInput = PassThrough & {
  isTTY: boolean;
  isRaw: boolean;
  setRawMode(mode: boolean): FakeInput;
};

interface PromptOutput {
  text: string;
  rawText: string;
}

function fakeStreams(): {
  input: FakeInput;
  output: PassThrough;
  text(): string;
} {
  const input = new PassThrough() as FakeInput;
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = (mode) => {
    input.isRaw = mode;
    return input;
  };

  const output = new PassThrough();
  Object.assign(output, { columns: 80, rows: 24, isTTY: true });
  let text = '';
  output.on('data', (chunk: Buffer) => { text += chunk.toString(); });
  return { input, output, text: () => text };
}

async function waitForOutput(
  output: PassThrough,
  getText: () => string,
  expected: string,
): Promise<void> {
  const matches = () => stripVTControlCharacters(getText()).includes(expected);
  if (matches()) return;

  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout);
      output.off('data', check);
    };
    const check = () => {
      if (!matches()) return;
      cleanup();
      resolve();
    };
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`Prompt did not render its key guide within 2 seconds: ${expected}`));
    }, 2000);
    output.on('data', check);
    check();
  });
}

async function waitForPrompt(prompt: Promise<unknown>): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Prompt did not finish within 2 seconds')), 2000);
    prompt.then(
      () => {
        clearTimeout(timeout);
        resolve();
      },
      (error: unknown) => {
        clearTimeout(timeout);
        reject(error);
      },
    );
  });
}

async function renderPrompt(
  kind: 'select' | 'checkbox',
  helpTip?: (keys: [key: string, action: string][]) => string,
  expectedTip?: string,
): Promise<PromptOutput> {
  const streams = fakeStreams();
  const theme = helpTip ? { style: { keysHelpTip: helpTip } } : undefined;
  const prompt = kind === 'select'
    ? select({ message: 'Choose one', choices: [{ name: 'One', value: 'one' }], ...(theme ? { theme } : {}) }, streams)
    : checkbox({ message: 'Choose any', choices: [{ name: 'One', value: 'one' }], ...(theme ? { theme } : {}) }, streams);
  const expected = expectedTip ?? (kind === 'select'
    ? '↑↓ navigate • ⏎ select'
    : '↑↓ navigate • space select • a all • i invert • ⏎ submit');

  try {
    await waitForOutput(streams.output, streams.text, expected);
    streams.input.write('\r');
    await waitForPrompt(prompt);
    const rawText = streams.text();
    return { rawText, text: stripVTControlCharacters(rawText) };
  } finally {
    streams.input.destroy();
    streams.output.destroy();
  }
}

describe('실제 Inquirer 키 안내 렌더링', () => {
  it('한국어 테마는 select와 checkbox 안내를 한국어로 출력한다', async () => {
    const messages = messagesFor('ko');
    const selectOutput = await renderPrompt('select', keysHelpTip(messages), '↑↓ 이동 • ⏎ 선택');
    const checkboxOutput = await renderPrompt(
      'checkbox',
      keysHelpTip(messages),
      '↑↓ 이동 • space 선택 • a 전체 • i 반전 • ⏎ 확인',
    );

    expect(selectOutput.text).toContain('↑↓ 이동 • ⏎ 선택');
    expect(checkboxOutput.text).toContain('↑↓ 이동 • space 선택 • a 전체 • i 반전 • ⏎ 확인');
    expect(`${selectOutput.text}\n${checkboxOutput.text}`).not.toMatch(/navigate|submit|invert/);
  });

  it('영어 테마는 기본 Inquirer 출력과 같다', async () => {
    const messages = messagesFor('en');
    for (const kind of ['select', 'checkbox'] as const) {
      const english = await renderPrompt(kind, keysHelpTip(messages));
      const defaultOutput = await renderPrompt(kind);
      expect(english.rawText).toBe(defaultOutput.rawText);
    }
  });
});
