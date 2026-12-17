import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as inquirer from '@inquirer/prompts';
import { stripVTControlCharacters } from 'node:util';
import { createEnvTool } from '../src';
import { messagesFor } from '../src/messages';
import { defaultPrompts, keysHelpTip } from '../src/prompts';

jest.mock('@inquirer/prompts', () => ({
  input: jest.fn(async () => 'input-value'),
  password: jest.fn(async () => 'password-value'),
  select: jest.fn(async () => 'selected-value'),
  checkbox: jest.fn(async () => []),
  confirm: jest.fn(async () => true),
}));

const roots: string[] = [];

beforeEach(() => {
  jest.clearAllMocks();
});

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('순차 질문 키 안내', () => {
  it('한국어와 영어 키 안내를 만들고 알 수 없는 동작은 그대로 둔다', () => {
    const selectKeys: [string, string][] = [['↑↓', 'navigate'], ['⏎', 'select']];
    const checkboxKeys: [string, string][] = [
      ['↑↓', 'navigate'], ['space', 'select'], ['a', 'all'], ['i', 'invert'], ['⏎', 'submit'],
    ];

    expect(stripVTControlCharacters(keysHelpTip(messagesFor('ko'))(selectKeys)))
      .toBe('↑↓ 이동 • ⏎ 선택');
    expect(stripVTControlCharacters(keysHelpTip(messagesFor('ko'))(checkboxKeys)))
      .toBe('↑↓ 이동 • space 선택 • a 전체 • i 반전 • ⏎ 확인');
    expect(stripVTControlCharacters(keysHelpTip(messagesFor('en'))(selectKeys)))
      .toBe('↑↓ navigate • ⏎ select');
    expect(stripVTControlCharacters(keysHelpTip(messagesFor('en'))(checkboxKeys)))
      .toBe('↑↓ navigate • space select • a all • i invert • ⏎ submit');
    expect(stripVTControlCharacters(keysHelpTip(messagesFor('ko'))([['x', 'jump']])))
      .toBe('x jump');
  });

  it('기본 select와 checkbox 옵션에 키 안내 테마만 더하고 나머지 프롬프트는 그대로 전달한다', async () => {
    const prompts = defaultPrompts(messagesFor('ko'));
    const selectOptions = {
      message: 'select message',
      choices: [{ name: 'one', value: 'one' }],
    };
    const checkboxOptions = {
      message: 'checkbox message',
      choices: [{ name: 'two', value: 'two' }],
      pageSize: 12,
    };

    await prompts.select(selectOptions);
    await prompts.checkbox(checkboxOptions);
    const receivedSelect = (inquirer.select as jest.Mock).mock.calls[0][0];
    const receivedCheckbox = (inquirer.checkbox as jest.Mock).mock.calls[0][0];
    expect(receivedSelect).toMatchObject({ ...selectOptions, theme: { style: { keysHelpTip: expect.any(Function) } } });
    expect(Object.keys(receivedSelect).sort()).toEqual(['choices', 'message', 'theme']);
    expect(receivedSelect.theme).toEqual({ style: { keysHelpTip: expect.any(Function) } });
    expect(receivedCheckbox).toMatchObject({ ...checkboxOptions, theme: { style: { keysHelpTip: expect.any(Function) } } });
    expect(Object.keys(receivedCheckbox).sort()).toEqual(['choices', 'message', 'pageSize', 'theme']);
    expect(receivedCheckbox.theme).toEqual({ style: { keysHelpTip: expect.any(Function) } });

    await prompts.input({ message: 'input message', default: 'default-value' });
    await prompts.password({ message: 'password message', mask: '*' });
    await prompts.confirm({ message: 'confirm message', default: true });
    expect(inquirer.input).toHaveBeenCalledWith({ message: 'input message', default: 'default-value' });
    expect(inquirer.password).toHaveBeenCalledWith({ message: 'password message', mask: '*' });
    expect(inquirer.confirm).toHaveBeenCalledWith({ message: 'confirm message', default: true });
    for (const prompt of [inquirer.input, inquirer.password, inquirer.confirm]) {
      expect('theme' in (prompt as jest.Mock).mock.calls[0][0]).toBe(false);
    }
  });

  it.each([
    ['ko', '↑↓ 이동 • ⏎ 선택', '↑↓ 이동 • space 선택 • a 전체 • i 반전 • ⏎ 확인'],
    ['en', '↑↓ navigate • ⏎ select', '↑↓ navigate • space select • a all • i invert • ⏎ submit'],
  ] as const)('%s 설정의 기본 setup이 그 언어의 키 안내를 전달한다', async (locale, selectTip, checkboxTip) => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-prompts-'));
    roots.push(rootDir);
    (inquirer.select as jest.Mock).mockResolvedValue('development');
    (inquirer.checkbox as jest.Mock).mockResolvedValue([]);
    (inquirer.confirm as jest.Mock).mockResolvedValue(true);

    const tool = createEnvTool({
      ...(locale === 'en' ? { locale } : {}),
      fields: {
        APP_MODE: { required: true, value: { type: 'choice', options: ['development', 'production'] } },
        OPTIONAL_KEY: { group: 'Optional' },
      },
    });
    await tool.setup({ rootDir, mode: 'prompts', output: jest.fn() });

    const selected = (inquirer.select as jest.Mock).mock.calls[0][0];
    const checked = (inquirer.checkbox as jest.Mock).mock.calls[0][0];
    expect(stripVTControlCharacters(selected.theme.style.keysHelpTip([['↑↓', 'navigate'], ['⏎', 'select']])))
      .toBe(selectTip);
    expect(stripVTControlCharacters(checked.theme.style.keysHelpTip([
      ['↑↓', 'navigate'], ['space', 'select'], ['a', 'all'], ['i', 'invert'], ['⏎', 'submit'],
    ]))).toBe(checkboxTip);
  });
});
