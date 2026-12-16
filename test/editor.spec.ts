import { stripVTControlCharacters } from 'node:util';
import { Project } from '../src/project';
import { EditorModel } from '../src/editor/model';
import { renderEditor } from '../src/editor/view';
import { visibleWidth } from '../src/editor/text';
import type { EnvConfig, Values } from '../src/types';

const config: EnvConfig = {
  title: '서비스 설정',
  fields: {
    APP_ENV: {},
    MAIL_ENABLED: { toggle: '메일 발송', default: 'false' },
    MAIL_TOKEN: { required: { when: 'MAIL_ENABLED' }, secret: true, group: '메일', description: '발급한 비밀값' },
    STORE_KEY: { required: true, protect: true, generate: () => 'new-protected-value', group: '보안' },
    GENERATED_KEY: { required: true, generate: () => 'generated-secret-value', group: '보안' },
    COUNT: { group: '보안', value: { type: 'number', integer: true, min: 1, max: 8 }, unit: 'day' },
    SESSION_LENGTH: { group: '보안', value: { type: 'duration' } },
    NOTE: { group: '보안', description: '저장 위치 설명' },
  },
  environment: { key: 'APP_ENV', values: ['development', 'production'] },
};

function makeModel(cols: number, rows: number, values: Values = {}, env = 'development') {
  const text = Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n');
  const project = new Project(config, env);
  const model = new EditorModel({
    project,
    rootDir: '/service',
    target: '/service/.env',
    clean: false,
    originalText: text,
    fileExists: !!text,
    setEnvironmentKey: false,
    buildFile: (_next, _project, originalText, _fileExists) => ({
      contents: originalText,
      actions: new Map(),
      retiredKeys: [],
      blankKeys: [],
    }),
  });
  model.resize(cols, rows);
  return model;
}

function plainLines(screen: string): string[] {
  const value = stripVTControlCharacters(screen);
  return (value.startsWith('\u001b[H') ? value.slice(3) : value).split('\r\n');
}

describe('SDK full screen editor view and model', () => {
  it.each([[80, 24], [100, 30]])('keeps the quiet screen within %i by %i cells', (cols, rows) => {
    const model = makeModel(cols, rows);
    const screen = renderEditor(model).screen;
    const lines = plainLines(screen);
    expect(lines).toHaveLength(rows);
    lines.slice(0, -1).forEach((line) => expect(visibleWidth(line)).toBe(cols));
    expect(visibleWidth(lines[rows - 1])).toBe(cols - 1);
    expect(screen).not.toContain('·');
    expect(screen).not.toMatch(/[═║╔╗╚╝]/u);
  });

  it('marks required and conditional keys, and updates conditional requirements when toggled', () => {
    const model = makeModel(100, 30);
    expect(model.project.required('STORE_KEY', model.values)).toBe(true);
    expect(model.project.required('MAIL_TOKEN', model.values)).toBe(false);
    model.focusKey('MAIL_ENABLED');
    model.dispatch({ type: 'key', key: 'space' });
    expect(model.values.MAIL_ENABLED).toBe('true');
    expect(model.project.required('MAIL_TOKEN', model.values)).toBe(true);
    expect(model.missingKeys).toContain('MAIL_TOKEN');
    model.dispatch({ type: 'key', key: 'ctrl-n' });
    expect(model.fieldKey).toBe('MAIL_TOKEN');
    const screen = renderEditor(model).screen;
    expect(screen).toContain('\u001b[0;49;91m*');
  });

  it('renders F1 help and save, environment, and protect dialogs without changing supplied wording', () => {
    const model = makeModel(80, 24);
    model.dispatch({ type: 'key', key: 'f1' });
    let screen = renderEditor(model).screen;
    expect(stripVTControlCharacters(screen)).toContain('위/아래');
    expect(stripVTControlCharacters(screen)).toContain('Esc, F10');
    expect(plainLines(screen)).toHaveLength(24);
    expect(screen).not.toContain('·');

    model.dispatch({ type: 'key', key: 'esc' });
    model.focusKey('APP_ENV');
    model.dispatch({ type: 'key', key: 'enter' });
    screen = renderEditor(model).screen;
    expect(stripVTControlCharacters(screen)).toContain('실행 환경 선택');
    model.dispatch({ type: 'key', key: 'esc' });
    model.focusKey('STORE_KEY');
    model.dispatch({ type: 'key', key: 'ctrl-g' });
    screen = renderEditor(model).screen;
    expect(stripVTControlCharacters(screen)).toContain('기존 키를 이어 쓰지 않는 새 환경');
    expect(model.modal?.selected).toBe(1);
  });

  it('keeps generated and secret values masked and shows unit notes', () => {
    const model = makeModel(100, 30, {
      APP_ENV: 'development', STORE_KEY: 'protected-secret', COUNT: '1',
    });
    model.focusKey('COUNT');
    let screen = renderEditor(model).screen;
    expect(stripVTControlCharacters(screen)).toContain('1 일');
    model.focusKey('GENERATED_KEY');
    screen = renderEditor(model).screen;
    expect(screen).not.toContain('generated-secret-value');
    model.focusKey('MAIL_TOKEN');
    model.values.MAIL_ENABLED = 'true';
    model.values.MAIL_TOKEN = 'hidden-mail-token';
    screen = renderEditor(model).screen;
    expect(screen).not.toContain('hidden-mail-token');
    model.dispatch({ type: 'key', key: 'enter' });
    screen = renderEditor(model).screen;
    expect(screen).not.toContain('hidden-mail-token');
    expect(model.editing?.buffer.join('')).toBe('');
    model.dispatch({ type: 'key', key: 'enter' });
    expect(model.values.MAIL_TOKEN).toBe('hidden-mail-token');
    model.dispatch({ type: 'key', key: 'enter' });
    screen = renderEditor(model).screen;
    expect(screen).not.toContain('hidden-mail-token');
  });

  it('positions the edit cursor by source width for Korean, masked, and scrolled values', () => {
    const korean = makeModel(100, 30, { APP_ENV: 'development', NOTE: '가AB' });
    korean.focusKey('NOTE');
    korean.dispatch({ type: 'key', key: 'enter' });
    const koreanEnd = renderEditor(korean).cursor!;
    korean.dispatch({ type: 'key', key: 'left' });
    const koreanLeft = renderEditor(korean).cursor!;
    expect(koreanEnd.x - koreanLeft.x).toBe(1);

    const secret = makeModel(100, 30, {
      APP_ENV: 'development', MAIL_ENABLED: 'true', MAIL_TOKEN: 'existing-secret',
    });
    secret.focusKey('MAIL_TOKEN');
    secret.dispatch({ type: 'key', key: 'enter' });
    expect(secret.editing?.buffer.join('')).toBe('');
    secret.dispatch({ type: 'text', text: 'abcd' });
    const secretEnd = renderEditor(secret);
    secret.dispatch({ type: 'key', key: 'left' });
    const secretLeft = renderEditor(secret);
    expect(secretEnd.cursor!.x - secretLeft.cursor!.x).toBe(1);
    expect(secretEnd.screen).not.toContain('existing-secret');
    expect(secretEnd.screen).not.toContain('abcd');

    const long = makeModel(100, 30, { APP_ENV: 'development', NOTE: 'z'.repeat(100) });
    long.focusKey('NOTE');
    long.dispatch({ type: 'key', key: 'enter' });
    const longEnd = renderEditor(long);
    long.dispatch({ type: 'key', key: 'left' });
    const longLeft = renderEditor(long);
    expect((stripVTControlCharacters(longEnd.screen).match(/z/g) ?? []).length).toBe(38);
    expect((stripVTControlCharacters(longLeft.screen).match(/z/g) ?? []).length).toBe(39);
    expect(longLeft.cursor!.x).toBe(longEnd.cursor!.x);
  });

  it('lets unsaved protected values be corrected or cleared, then locks them after save', () => {
    const model = makeModel(100, 30, { APP_ENV: 'development' });
    model.values.STORE_KEY = 'new-protected-value';
    model.focusKey('STORE_KEY');
    expect(model.status('STORE_KEY')).not.toBe('보호됨');
    model.dispatch({ type: 'key', key: 'enter' });
    expect(model.editing?.buffer.join('')).toBe('');
    model.dispatch({ type: 'text', text: 'corrected-value' });
    model.dispatch({ type: 'key', key: 'enter' });
    expect(model.values.STORE_KEY).toBe('corrected-value');
    model.dispatch({ type: 'key', key: 'delete' });
    expect(model.values.STORE_KEY).toBeUndefined();

    model.values.STORE_KEY = 'saved-protected-value';
    model.saved('APP_ENV=development\nSTORE_KEY=saved-protected-value\n');
    expect(model.status('STORE_KEY')).toBe('보호됨');
    model.dispatch({ type: 'key', key: 'delete' });
    expect(model.values.STORE_KEY).toBe('saved-protected-value');
  });

  it('uses visible display width to align F1 help descriptions', () => {
    const model = makeModel(80, 24);
    model.dispatch({ type: 'key', key: 'f1' });
    const entries: [string, string][] = [
      ['위/아래', '항목 이동'], ['좌/우, Tab', '창 전환'], ['Enter', '편집'], ['Space', '켜기/끄기'],
      ['Delete', '값 지우기'], ['Ctrl+G', '새 키'], ['Ctrl+N', '다음 빈칸'], ['Ctrl+S', '저장 확인'],
      ['PageUp/PageDown', '그룹 이동'], ['F1', '도움말'], ['Esc, F10', '종료'],
    ];
    const target = Math.max(...entries.map(([key]) => visibleWidth(key))) + 2;
    expect(model.modal?.lines.map((line, index) => {
      const description = entries[index][1];
      return visibleWidth(line.slice(0, line.indexOf(description)));
    })).toEqual(entries.map(() => target));
  });

  it('deduplicates errors per key and prefers template validation errors', () => {
    const project = new Project({
      fields: { COUNT: { value: { type: 'number', integer: true, min: 1 } } },
      validate: () => [
        { key: 'COUNT', type: 'application.first', message: '첫 검사 오류' },
        { key: 'COUNT', type: 'application.second', message: '중복 검사 오류' },
      ],
    });
    expect(project.validate({ COUNT: '0' })).toEqual([
      { key: 'COUNT', type: 'number.min', message: '1 이상이어야 합니다' },
    ]);
    expect(project.validate({ COUNT: '2' })).toEqual([
      { key: 'COUNT', type: 'application.first', message: '첫 검사 오류' },
    ]);

    const duplicateProject = new Project({
      fields: { URL: {} },
      validate: () => [
        { key: 'URL', type: 'url.first', message: '첫 URL 오류' },
        { key: 'URL', type: 'url.second', message: '중복 URL 오류' },
      ],
    });
    const originalText = 'URL=http://api.example.org/v1\n';
    const duplicateModel = new EditorModel({
      project: duplicateProject,
      rootDir: '/service',
      target: '/service/.env',
      clean: false,
      originalText,
      fileExists: true,
      setEnvironmentKey: false,
      buildFile: () => ({ contents: originalText, actions: new Map(), retiredKeys: [], blankKeys: [] }),
    });
    duplicateModel.resize(100, 30);
    duplicateModel.dispatch({ type: 'key', key: 'ctrl-s' });
    expect(duplicateModel.issues.filter((issue) => issue.key === 'URL')).toHaveLength(1);
    expect(duplicateModel.modal?.lines.filter((line) => line.startsWith('URL 오류:'))).toEqual([
      'URL 오류: 첫 URL 오류',
    ]);
  });

  it('does not allow editing, clearing, or regenerating an existing protected key', () => {
    const model = makeModel(100, 30, { APP_ENV: 'development', STORE_KEY: 'protected-secret' });
    model.focusKey('STORE_KEY');
    model.dispatch({ type: 'key', key: 'enter' });
    expect(model.editing).toBeNull();
    expect(model.message).toBe('보호 중인 키는 바꿀 수 없습니다');
    model.dispatch({ type: 'key', key: 'delete' });
    expect(model.values.STORE_KEY).toBe('protected-secret');
    model.dispatch({ type: 'key', key: 'ctrl-g' });
    expect(model.modal).toBeNull();
    expect(model.message).toBe('보호 중인 키는 바꿀 수 없습니다');
  });

  it('shows the save and unchanged-exit dialogs and focuses the first required repair', () => {
    const model = makeModel(100, 30);
    expect(model.fieldKey).toBe('STORE_KEY');
    model.dispatch({ type: 'key', key: 'ctrl-s' });
    expect(model.modal?.kind).toBe('save');
    expect(stripVTControlCharacters(renderEditor(model).screen)).toContain('빈칸으로 이동');
    model.dispatch({ type: 'key', key: 'esc' });

    const unchanged = makeModel(100, 30, {
      APP_ENV: 'development', STORE_KEY: 'protected-value', GENERATED_KEY: 'generated-value',
    });
    unchanged.dispatch({ type: 'key', key: 'esc' });
    expect(unchanged.modal?.kind).toBe('exit');
    expect(stripVTControlCharacters(renderEditor(unchanged).screen)).toContain('설정 편집을 마칠까요?');
  });
});
