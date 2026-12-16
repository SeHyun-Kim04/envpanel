import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { createEnvTool } from '../src';
import { EditorModel, type EditorFilePlan } from '../src/editor/model';
import { renderEditor } from '../src/editor/view';
import { tokenBytes, type TerminalInput, type TerminalOutput } from '../src/editor/terminal';
import { visibleWidth } from '../src/editor/text';
import { Project } from '../src/project';
import type { EnvConfig, Values } from '../src/types';

class FakeStdin extends EventEmitter implements TerminalInput {
  isTTY = true;
  isRaw = false;
  setRawMode(mode: boolean): this { this.isRaw = mode; return this; }
  pause(): this { return this; }
  resume(): this { return this; }
  send(...tokens: string[]): void { this.emit('data', Buffer.concat(tokens.map(tokenBytes))); }
}

class FakeStdout extends EventEmitter implements TerminalOutput {
  isTTY = true;
  columns = 100;
  rows = 30;
  writes: string[] = [];
  write(chunk: string): boolean { this.writes.push(chunk); return true; }
}

function plan(contents: string, values: Values): EditorFilePlan {
  return { contents, actions: new Map(), retiredKeys: [], blankKeys: [] };
}

describe('선언을 적용하는 편집기', () => {
  let rootDir: string;

  beforeEach(() => { rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-editor-declarations-')); });
  afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  it('읽기 전용 파일의 값을 누락이나 자동 생성으로 다루지 않고 저장값에도 넣지 않는다', () => {
    const generate = jest.fn(() => 'generated-private-value');
    const config: EnvConfig = {
      fields: {
        REQUIRED: { required: true, group: '서비스' },
        GENERATED: { required: true, generate, group: '서비스' },
      },
    };
    const buildFile = jest.fn((values: Values) => plan('', values));
    const model = new EditorModel({
      project: new Project(config),
      rootDir,
      target: path.join(rootDir, 'target.env'),
      clean: false,
      originalText: '',
      fileExists: false,
      setEnvironmentKey: false,
      readOnlyValues: { REQUIRED: 'read-only-required-secret', GENERATED: 'read-only-generated-secret' },
      readOnlyFiles: ['other.env'],
      buildFile,
    });

    expect(model.status('REQUIRED')).toBe('다른 파일');
    expect(model.status('GENERATED')).toBe('다른 파일');
    expect(model.missingKeys).toEqual([]);
    expect(model.generated).toEqual(new Set());
    expect(model.recommended).toEqual(new Set());
    expect(generate).not.toHaveBeenCalled();
    model.dispatch({ type: 'key', key: 'ctrl-s' });
    expect(buildFile).toHaveBeenCalledTimes(1);
    expect(buildFile.mock.calls[0][0]).toEqual({});
    const screen = stripVTControlCharacters(renderEditor(model).screen);
    expect(screen).toContain('읽기 전용 1개');
    expect(screen).not.toMatch(/read-only-required-secret|read-only-generated-secret|generated-private-value/);
  });

  it('기능의 켜짐, 꺼짐, 일부 상태와 함께 필요한 필드를 표시하고 화면 폭을 지킨다', () => {
    const config: EnvConfig = {
      fields: {
        ON_A: { group: '켜진 묶음' },
        ON_B: { group: '켜진 묶음' },
        OFF_A: { group: '꺼진 묶음' },
        OFF_B: { group: '꺼진 묶음' },
        PART_A: { group: '일부 묶음', secret: true },
        PART_B: { group: '일부 묶음' },
      },
      features: [
        { name: '켜짐 기능', keys: ['ON_A', 'ON_B'] },
        { name: '꺼짐 기능', keys: ['OFF_A', 'OFF_B'] },
        { name: '일부 기능', keys: ['PART_A', 'PART_B'] },
      ],
    };
    const model = new EditorModel({
      project: new Project(config),
      rootDir,
      target: path.join(rootDir, '.env'),
      clean: false,
      originalText: 'ON_A=one\nON_B=two\nPART_A=partial-value\n',
      fileExists: true,
      setEnvironmentKey: false,
      buildFile: (values) => plan('', values),
    });
    model.focusKey('PART_B');

    expect(model.groupStatus(model.groups.find((group) => group.name === '켜진 묶음')!)).toBe('켜짐');
    expect(model.groupStatus(model.groups.find((group) => group.name === '꺼진 묶음')!)).toBe('꺼짐');
    expect(model.groupStatus(model.groups.find((group) => group.name === '일부 묶음')!)).toBe('일부만');
    expect(model.status('PART_B')).toBe('함께 필요');
    for (const [cols, rows] of [[80, 24], [100, 30]]) {
      model.resize(cols, rows);
      const screen = stripVTControlCharacters(renderEditor(model).screen);
      expect(screen).toContain('켜짐');
      expect(screen).toContain('꺼짐');
      expect(screen).toContain('일부만');
      expect(screen).toContain('함께 필요');
      const lines = screen.split('\n');
      expect(lines).toHaveLength(rows);
      lines.slice(0, -1).forEach((line) => expect(visibleWidth(line)).toBe(cols));
      expect(visibleWidth(lines[rows - 1])).toBe(cols - 1);
      expect(screen).not.toContain('partial-value');
    }
  });

  it('대체 키와 옛 이름의 값을 충족으로 세고 상태를 구분한다', () => {
    const config: EnvConfig = {
      fields: {
        REQUIRED: { required: true, alternatives: ['ALTERNATIVE'], group: '서비스' },
        NEW_NAME: { required: true, renamedFrom: 'OLD_NAME', group: '서비스' },
        ALTERNATIVE: { group: '서비스', secret: true },
      },
    };
    const model = new EditorModel({
      project: new Project(config),
      rootDir,
      target: path.join(rootDir, '.env'),
      clean: false,
      originalText: 'ALTERNATIVE=alternative-secret\nOLD_NAME=old-secret\n',
      fileExists: true,
      setEnvironmentKey: false,
      buildFile: (values) => plan('', values),
    });

    expect(model.status('REQUIRED')).toBe('대체 키 사용');
    expect(model.status('NEW_NAME')).toBe('옛 이름 사용');
    expect(model.requiredKeys).toEqual(['REQUIRED', 'NEW_NAME']);
    expect(model.missingKeys).toEqual([]);
    const screen = stripVTControlCharacters(renderEditor(model).screen);
    expect(screen).toContain('필수 2/2');
    expect(screen).not.toMatch(/alternative-secret|old-secret/);
  });

  it('on/off 선택형 스위치를 Space로 번갈아 바꾼다', () => {
    const model = new EditorModel({
      project: new Project({
        fields: { MODE: { value: { type: 'choice', options: ['on', 'off'] }, group: '설정' } },
      }),
      rootDir,
      target: path.join(rootDir, '.env'),
      clean: false,
      originalText: 'MODE=on\n',
      fileExists: true,
      setEnvironmentKey: false,
      buildFile: (values) => plan('', values),
    });

    model.dispatch({ type: 'key', key: 'space' });
    expect(model.values.MODE).toBe('off');
    model.dispatch({ type: 'key', key: 'space' });
    expect(model.values.MODE).toBe('on');
  });

  it('읽기 전용 스위치 상태를 표시하고 Space로 대상 파일에 재정의한다', () => {
    const model = new EditorModel({
      project: new Project({ fields: { MAIL: { toggle: '메일 발송', group: '설정' } } }),
      rootDir,
      target: path.join(rootDir, '.env'),
      clean: false,
      originalText: '',
      fileExists: false,
      setEnvironmentKey: false,
      readOnlyValues: { MAIL: 'true' },
      buildFile: (values) => plan('', values),
    });

    expect(model.valueDisplay('MAIL')).toBe('[X] 사용');
    expect(model.status('MAIL')).toBe('다른 파일');
    model.dispatch({ type: 'key', key: 'space' });
    expect(model.values.MAIL).toBe('false');
  });

  it('읽기 전용 choice는 표시하고 텍스트 값은 화면에 표시하지 않는다', () => {
    const model = new EditorModel({
      project: new Project({
        fields: {
          MODE: { value: { type: 'choice', options: ['development', 'production'] }, group: '설정' },
          TEXT: { group: '설정' },
        },
      }),
      rootDir,
      target: path.join(rootDir, '.env'),
      clean: false,
      originalText: '',
      fileExists: false,
      setEnvironmentKey: false,
      readOnlyValues: { MODE: 'production', TEXT: 'read-only-text-secret' },
      buildFile: (values) => plan('', values),
    });

    expect(model.valueDisplay('MODE')).toBe('< production >');
    expect(model.valueDisplay('TEXT')).toBe('');
    const screen = stripVTControlCharacters(renderEditor(model).screen);
    expect(screen).toContain('< production >');
    expect(screen).not.toContain('read-only-text-secret');
  });

  it('옛 이름만 있는 토글의 값과 상태를 표시한다', () => {
    const model = new EditorModel({
      project: new Project({ fields: { MAIL: { toggle: '메일 발송', renamedFrom: 'OLD_FLAG', group: '설정' } } }),
      rootDir,
      target: path.join(rootDir, '.env'),
      clean: false,
      originalText: 'OLD_FLAG=true\n',
      fileExists: true,
      setEnvironmentKey: false,
      buildFile: (values) => plan('', values),
    });

    expect(model.valueDisplay('MAIL')).toBe('[X] 사용');
    expect(model.status('MAIL')).toBe('옛 이름 사용');
  });

  it('옛 이름 모달에서 이름을 바꾸면 저장 요약과 파일에 새 이름을 쓴다', async () => {
    const target = path.join(rootDir, '.env');
    const oldValue = 'editor-old-private-value';
    fs.writeFileSync(target, `OLD_NAME='${oldValue}'\n`);
    const stdin = new FakeStdin();
    const stdout = new FakeStdout();
    const output = jest.fn();
    const tool = createEnvTool({ fields: { NEW_NAME: { required: true, renamedFrom: 'OLD_NAME', secret: true } } });
    const running = tool.setup({ rootDir, file: '.env', mode: 'editor', terminal: { stdin, stdout }, output });
    let saveDialog = '';
    setImmediate(() => {
      stdin.send('enter');
      setImmediate(() => {
        stdin.send('ctrl-s');
        saveDialog = stripVTControlCharacters(stdout.writes.join(''));
        setImmediate(() => {
          stdin.send('enter');
          setImmediate(() => stdin.send('ctrl-q'));
        });
      });
    });

    const result = await running;

    const contents = fs.readFileSync(target, 'utf8');
    expect(result.changed).toBe(true);
    expect(contents).toContain(`NEW_NAME='${oldValue}'`);
    expect(contents).not.toMatch(/^OLD_NAME=/m);
    expect(saveDialog).toContain('NEW_NAME 이름 변경 (옛 이름 OLD_NAME)');
    expect(stripVTControlCharacters(stdout.writes.join(''))).not.toContain(oldValue);
    expect(output.mock.calls.flat().join('\n')).not.toContain(oldValue);
    expect(JSON.stringify(result)).not.toContain(oldValue);
  });

  it.each([
    ['그대로 두기', ['right', 'enter', 'ctrl-q']],
    ['Esc', ['esc', 'ctrl-q']],
  ])('%s를 고르면 파일을 바꾸지 않는다', async (_label, tokens) => {
    const target = path.join(rootDir, '.env');
    const original = 'OLD_NAME=private-old-value\n';
    fs.writeFileSync(target, original);
    const stdin = new FakeStdin();
    const stdout = new FakeStdout();
    const tool = createEnvTool({ fields: { NEW_NAME: { renamedFrom: 'OLD_NAME' } } });
    const running = tool.setup({ rootDir, file: '.env', mode: 'editor', terminal: { stdin, stdout }, output: jest.fn() });
    setImmediate(() => stdin.send(...tokens));

    const result = await running;

    expect(result.changed).toBe(false);
    expect(fs.readFileSync(target, 'utf8')).toBe(original);
    expect(stripVTControlCharacters(stdout.writes.join(''))).not.toContain('private-old-value');
  });

  it('편집기에서 다른 파일의 값을 쓰지 않고 제목에 읽기 전용 파일 수를 표시한다', async () => {
    const target = path.join(rootDir, 'target.env');
    const other = path.join(rootDir, 'other.env');
    const otherText = 'OTHER_REQUIRED=other-private-value\n';
    fs.writeFileSync(target, 'NAME=target-private-value\n');
    fs.writeFileSync(other, otherText);
    const stdin = new FakeStdin();
    const stdout = new FakeStdout();
    const output = jest.fn();
    const tool = createEnvTool({
      fields: {
        NAME: { required: true, secret: true, group: '서비스' },
        OTHER_REQUIRED: { required: true, secret: true, group: '서비스' },
      },
    });
    const running = tool.setup({
      rootDir,
      files: ['target.env', 'other.env'],
      mode: 'editor',
      terminal: { stdin, stdout },
      output,
    });
    setImmediate(() => stdin.send('enter', 'ctrl-a', 'ctrl-u', 'text:new-private-value', 'enter', 'ctrl-s', 'enter', 'ctrl-q'));

    const result = await running;

    const frames = stripVTControlCharacters(stdout.writes.join(''));
    expect(result.changed).toBe(true);
    expect(result.check.missingRequiredKeys).toEqual([]);
    expect(frames).toContain('읽기 전용 1개');
    expect(frames).not.toMatch(/other-private-value|target-private-value|new-private-value/);
    expect(fs.readFileSync(other, 'utf8')).toBe(otherText);
    expect(fs.readFileSync(target, 'utf8')).toContain('NAME=new-private-value');
    expect(output.mock.calls.flat().join('\n')).not.toMatch(/other-private-value|target-private-value|new-private-value/);
  });
});
