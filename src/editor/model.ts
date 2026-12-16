import { checkValue, switchStates, valueNote } from '../values';
import { displayTarget, hasValue, Project } from '../project';
import { parseEnvFile } from '../env-file';
import type { EnvKeyGroup, Values } from '../types';
import type { KeyEvent } from './terminal';
import { visibleWidth } from './text';

export type EditorIssue = { key: string; type: string; message?: string };
export type EditorButton = { label: string; run: () => void };
export type EditorModal = {
  kind: 'save' | 'exit' | 'generate' | 'env' | 'choice' | 'help' | 'rename';
  title: string;
  lines: string[];
  buttons: EditorButton[];
  selected: number;
  options?: string[];
  selectedOption?: number;
};
export type EditorFilePlan = {
  contents: string;
  actions: Map<string, string>;
  retiredKeys: string[];
  blankKeys: string[];
};

export type EditorModelOptions = {
  project: Project;
  rootDir: string;
  target: string;
  clean: boolean;
  originalText: string;
  fileExists: boolean;
  setEnvironmentKey: boolean;
  readOnlyValues?: Values;
  readOnlyFiles?: string[];
  renameCandidates?: { key: string; preferred: string }[];
  buildFile: (
    values: Values,
    project: Project,
    originalText: string,
    fileExists: boolean,
    renames: ReadonlyMap<string, string>,
  ) => EditorFilePlan;
};

type Editing = {
  key: string;
  original: string | undefined;
  buffer: string[];
  cursor: number;
};

export class EditorModel {
  project: Project;
  values: Record<string, string>;
  baseline: Record<string, string>;
  readonly readOnlyValues: Values;
  readonly readOnlyFiles: string[];
  readonly renames = new Map<string, string>();
  generated = new Set<string>();
  recommended = new Set<string>();
  selectedGroup = 0;
  selectedField = 0;
  focus: 'groups' | 'fields' = 'fields';
  editing: Editing | null = null;
  modal: EditorModal | null = null;
  message = '';
  messageVersion = 0;
  closed = false;
  aborted = false;
  cols = 100;
  rows = 30;
  fileExists: boolean;
  originalText: string;
  savedAny = false;
  backupFile?: string;
  lastPlan?: EditorFilePlan;
  private saveThenExit = false;

  constructor(readonly options: EditorModelOptions) {
    this.project = options.project;
    this.fileExists = options.fileExists;
    this.originalText = options.originalText;
    this.readOnlyValues = options.readOnlyValues ?? {};
    this.readOnlyFiles = options.readOnlyFiles ?? [];
    this.values = {};
    this.baseline = {};
    const parsed = parseEnvFile(options.originalText);
    this.values = Object.fromEntries(parsed.activeValues());
    this.baseline = { ...this.values };
    const environment = this.project.config.environment;
    if (environment && options.setEnvironmentKey && this.values[environment.key] !== this.project.env) {
      this.values[environment.key] = this.project.env;
    }
    this.refreshRequiredDefaults();
    const first = this.project.keys.find((key) => this.fieldIssue(key) || this.isMissing(key)) ?? this.project.keys[0];
    if (first) this.focusKey(first);
    if (options.renameCandidates?.length) this.openRenames(options.renameCandidates);
  }

  get groups(): EnvKeyGroup[] {
    return this.project.groups;
  }

  get group(): EnvKeyGroup {
    return this.groups[this.selectedGroup] ?? this.groups[0] ?? { name: '기타', keys: [] };
  }

  get fieldKey(): string {
    return this.group.keys[this.selectedField] ?? this.group.keys[0] ?? '';
  }

  get environmentKey(): string | undefined {
    return this.project.config.environment?.key;
  }

  get requiredKeys(): string[] {
    return this.project.keys.filter((key) => this.project.required(key, this.effectiveValues));
  }

  get missingKeys(): string[] {
    return this.project.keys.filter((key) => this.isMissing(key));
  }

  get issues(): EditorIssue[] {
    const values = this.editing ? this.valuesForBuffer(this.editing.buffer.join('')) : this.values;
    const effective = this.withReadOnly(values);
    return this.project.validate(effective).filter((issue) => hasValue(effective[issue.key]));
  }

  get effectiveValues(): Record<string, string> {
    return this.withReadOnly(this.values);
  }

  get changedKeys(): string[] {
    const keys = new Set([...Object.keys(this.baseline), ...Object.keys(this.values)]);
    return [...keys].filter((key) => normalize(this.baseline[key]) !== normalize(this.values[key]));
  }

  get displayFile(): string {
    return displayTarget(this.options.rootDir, this.options.target);
  }

  status(key: string): string {
    if (this.editing?.key === key) return '입력 중';
    const value = this.values[key];
    const effective = this.effectiveValues;
    const switchValue = switchStates(this.project.valueOf(key));
    if (!hasValue(value) && switchValue && !this.project.filled(key, effective) && !this.project.required(key, effective)) {
      return this.project.suggestion(key) === undefined ? '생략 가능' : '기본값';
    }
    if (this.fieldIssue(key)) return '형식 오류';
    if (this.project.required(key, effective) && !this.project.satisfied(key, effective)) return '비어 있음';
    if (this.isProtectedBaseline(key)) return '보호됨';
    if (this.generated.has(key)) return '자동 생성됨';
    if (this.recommended.has(key)) return '추천값 확인';
    if (hasValue(value) && this.changedKeys.includes(key)) return '변경됨';
    if (hasValue(value)) return '입력됨';
    if (value === undefined && hasValue(this.readOnlyValues[key])) return '다른 파일';
    if (!hasValue(value) && this.project.filled(key, effective)) return '옛 이름 사용';
    if (!this.project.filled(key, effective) && this.project.satisfied(key, effective)) return '대체 키 사용';
    if (this.isPartialFeatureKey(key)) return '함께 필요';
    if (this.project.suggestion(key) !== undefined) return '기본값';
    return '생략 가능';
  }

  groupStatus(group: EnvKeyGroup): string {
    const errors = this.issues.filter((issue) => group.keys.includes(issue.key)).length;
    if (errors) return `오류 ${errors}`;
    const missing = group.keys.filter((key) => this.isMissing(key)).length;
    if (missing) return `${missing}개 남음`;
    const features = this.project.features(this.effectiveValues)
      .filter((feature) => feature.keys.some((key) => group.keys.includes(key)));
    if (features.some((feature) => feature.state === 'partial')) return '일부만';
    if (group.keys.some((key) => this.project.toggles.includes(key) && !this.project.enabled(key, this.effectiveValues))) return '꺼짐';
    if (features.length && features.every((feature) => feature.state === 'off')) return '꺼짐';
    if (features.some((feature) => feature.state === 'on')) return '켜짐';
    if (group.keys.some((key) => this.project.required(key, this.effectiveValues))) return '완료';
    return '';
  }

  isMissing(key: string): boolean {
    const effective = this.effectiveValues;
    if (!this.project.required(key, effective) || this.project.satisfied(key, effective)) return false;
    const value = this.project.valueOf(key);
    return !(switchStates(value) && this.project.suggestion(key) !== undefined);
  }

  valueDisplay(key: string): string {
    const type = this.project.valueOf(key);
    const value = this.values[key];
    const states = switchStates(type);
    if (states) {
      const stored = this.project.storedValue(key, this.effectiveValues);
      const displayed = hasValue(stored) ? stored : this.project.suggestion(key);
      return displayed === states.on ? '[X] 사용' : '[ ] 사용 안 함';
    }
    if (this.environmentKey === key || type.type === 'choice') {
      const stored = this.project.storedValue(key, this.effectiveValues);
      const displayed = hasValue(stored) ? stored : this.project.suggestion(key);
      return `< ${displayed ?? ''} >`;
    }
    if (!hasValue(value)) return this.project.suggestion(key) ?? '';
    return this.project.secret(key) ? '********' : value;
  }

  valueSuffix(key: string, raw: string): string {
    if (!hasValue(raw)) return '';
    return valueNote(this.project.valueOf(key), this.project.unitOf(key), raw) ?? '';
  }

  requirement(key: string): string {
    return this.project.label(key, this.effectiveValues);
  }

  help(key: string): string[] {
    const type = this.project.valueOf(key);
    const rule = this.project.rule(key);
    const notes = this.project.help(key);
    if (rule && (type.type === 'number' || type.type === 'duration')) notes.unshift(rule);
    return notes;
  }

  fieldIssue(key: string): EditorIssue | undefined {
    return this.issues.find((issue) => issue.key === key);
  }

  issueForEdit(): EditorIssue | undefined {
    if (!this.editing) return undefined;
    const issue = checkValue(this.project.valueOf(this.editing.key), this.editing.buffer.join(''));
    if (issue) return { key: this.editing.key, ...issue };
    return this.project.validate(this.withReadOnly(this.valuesForBuffer(this.editing.buffer.join(''))))
      .find((item) => item.key === this.editing?.key);
  }

  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
  }

  focusKey(key: string): void {
    const groupIndex = this.groups.findIndex((group) => group.keys.includes(key));
    if (groupIndex < 0) return;
    this.selectedGroup = groupIndex;
    this.selectedField = Math.max(0, this.group.keys.indexOf(key));
    this.focus = 'fields';
  }

  dispatch(event: KeyEvent): void {
    if (this.closed) return;
    if (this.cols < 80 || this.rows < 24) {
      if (event.type === 'key' && event.key === 'ctrl-c') this.abort();
      return;
    }
    if (this.modal) {
      this.handleModal(event);
      return;
    }
    if (this.editing) {
      this.handleEdit(event);
      return;
    }
    if (event.type !== 'key') return;
    const key = event.key;
    if (key === 'up') this.move(-1);
    else if (key === 'down') this.move(1);
    else if (key === 'left' || key === 'right' || key === 'tab' || key === 'shift-tab') this.switchPane();
    else if (key === 'pageup') this.moveGroup(-1);
    else if (key === 'pagedown') this.moveGroup(1);
    else if (key === 'enter') this.activate();
    else if (key === 'space') this.toggle(this.fieldKey);
    else if (key === 'delete' || key === 'backspace') this.clearField();
    else if (key === 'ctrl-g' || key === 'f5') this.openGenerate();
    else if (key === 'ctrl-n' || key === 'f4') this.nextMissing();
    else if (key === 'ctrl-s' || key === 'f2') this.openSave();
    else if (key === 'f1') this.openHelp();
    else if (key === 'esc') this.requestClose(true);
    else if (key === 'ctrl-c' || key === 'ctrl-q' || key === 'f10') this.requestClose(false);
  }

  consumeEffect(): { contents: string; originalText?: string } | undefined {
    const effect = this.effect;
    this.effect = undefined;
    return effect;
  }

  saved(contents: string, backupFile?: string): void {
    const firstSave = !this.savedAny;
    this.savedAny = true;
    this.fileExists = true;
    this.originalText = contents;
    if (firstSave) this.backupFile = backupFile;
    this.baseline = Object.fromEntries(Object.entries(this.values).filter(([, value]) => hasValue(value)));
    this.generated.clear();
    this.recommended.clear();
    this.renames.clear();
    this.message = backupFile
      ? `저장했습니다. ${firstSave ? '원본' : '이전 내용'} 백업: ${displayTarget(this.options.rootDir, backupFile)}`
      : '저장했습니다.';
    this.messageVersion++;
    if (this.saveThenExit) this.closed = true;
  }

  saveFailed(message: string): void {
    this.message = message;
    this.messageVersion++;
  }

  expireMessage(version: number): void {
    if (this.messageVersion === version) this.message = '';
  }

  abort(): void {
    this.closed = true;
    this.aborted = true;
    this.modal = null;
    this.editing = null;
  }

  private effect?: { contents: string; originalText?: string };

  private handleEdit(event: KeyEvent): void {
    const edit = this.editing;
    if (!edit) return;
    if (event.type === 'text' || event.type === 'paste') {
      let chars = Array.from(event.text.replace(/[\r\n]/g, ''));
      const type = this.project.valueOf(edit.key);
      if (type.type === 'number') {
        const numeric = chars.filter((char) => /^[0-9.+-]$/.test(char));
        if (numeric.length !== chars.length) this.setMessage('숫자만 입력할 수 있습니다');
        chars = numeric;
      }
      edit.buffer.splice(edit.cursor, 0, ...chars);
      edit.cursor += chars.length;
      return;
    }
    if (event.type !== 'key') return;
    const key = event.key;
    if (key === 'space') {
      if (this.project.valueOf(edit.key).type === 'number') this.setMessage('숫자만 입력할 수 있습니다');
      else {
        edit.buffer.splice(edit.cursor, 0, ' ');
        edit.cursor++;
      }
    } else if (key === 'left') edit.cursor = Math.max(0, edit.cursor - 1);
    else if (key === 'right') edit.cursor = Math.min(edit.buffer.length, edit.cursor + 1);
    else if (key === 'home' || key === 'ctrl-a') edit.cursor = 0;
    else if (key === 'end' || key === 'ctrl-e') edit.cursor = edit.buffer.length;
    else if (key === 'backspace') {
      if (edit.cursor) edit.buffer.splice(--edit.cursor, 1);
    } else if (key === 'delete') {
      if (edit.cursor < edit.buffer.length) edit.buffer.splice(edit.cursor, 1);
    } else if (key === 'ctrl-u') {
      edit.buffer = [];
      edit.cursor = 0;
    } else if (key === 'esc') this.editing = null;
    else if (key === 'enter') this.commitEdit();
    else if (key === 'tab' || key === 'shift-tab') {
      if (this.commitEdit()) this.moveFieldAcross(key === 'tab' ? 1 : -1);
    } else if (key === 'ctrl-c' || key === 'ctrl-q' || key === 'f10') {
      this.editing = null;
      this.requestClose(false);
    }
  }

  private handleModal(event: KeyEvent): void {
    const modal = this.modal;
    if (!modal) return;
    if (event.type !== 'key') return;
    const key = event.key;
    if (key === 'esc') {
      this.modal = null;
      this.saveThenExit = false;
      return;
    }
    if (key === 'ctrl-c' || key === 'ctrl-q' || key === 'f10') {
      this.modal = null;
      this.requestClose(false);
      return;
    }
    if ((modal.kind === 'env' || modal.kind === 'choice') && (key === 'up' || key === 'down')) {
      const count = modal.options?.length ?? 0;
      if (count) modal.selectedOption = ((modal.selectedOption ?? 0) + (key === 'down' ? 1 : -1) + count) % count;
      return;
    }
    if (key === 'left' || key === 'up' || key === 'shift-tab') modal.selected = (modal.selected - 1 + modal.buttons.length) % modal.buttons.length;
    else if (key === 'right' || key === 'down' || key === 'tab') modal.selected = (modal.selected + 1) % modal.buttons.length;
    else if (key === 'enter' || key === 'space') modal.buttons[modal.selected]?.run();
  }

  private activate(): void {
    if (this.focus === 'groups') {
      this.focus = 'fields';
      this.selectedField = 0;
      return;
    }
    const key = this.fieldKey;
    if (!key) return;
    if (this.isProtectedBaseline(key)) return this.setMessage('보호 중인 키는 바꿀 수 없습니다');
    if (switchStates(this.project.valueOf(key))) return this.toggle(key);
    if (key === this.environmentKey || this.project.valueOf(key).type === 'choice') return this.openChoice(key);
    this.beginEdit(key);
  }

  private beginEdit(key: string): void {
    if (this.isProtectedBaseline(key)) return this.setMessage('보호 중인 키는 바꿀 수 없습니다');
    const original = this.values[key];
    const initial = this.project.secret(key) && hasValue(original)
      ? ''
      : original ?? this.project.suggestion(key) ?? '';
    const buffer = Array.from(initial);
    this.editing = { key, original, buffer, cursor: buffer.length };
    this.focusKey(key);
  }

  private commitEdit(): boolean {
    const edit = this.editing;
    if (!edit) return true;
    const value = edit.buffer.join('');
    const issue = this.editIssueFor(edit.key, value);
    if (issue) {
      this.setMessage(issue.message ?? '값을 확인해 주세요');
      return false;
    }
    if (!hasValue(value) && edit.original && this.project.config.fields[edit.key].protect) {
      this.values[edit.key] = edit.original;
    } else if (!hasValue(value) && edit.original && this.project.secret(edit.key)) {
      this.values[edit.key] = edit.original;
    } else if (hasValue(value)) this.values[edit.key] = value;
    else delete this.values[edit.key];
    this.generated.delete(edit.key);
    this.recommended.delete(edit.key);
    this.editing = null;
    this.refreshRequiredDefaults();
    return true;
  }

  private editIssueFor(key: string, value: string): EditorIssue | undefined {
    if (!hasValue(value)) return undefined;
    const templateIssue = checkValue(this.project.valueOf(key), value);
    if (templateIssue) return { key, ...templateIssue };
    return this.project.validate(this.withReadOnly({ ...this.values, [key]: value }))
      .find((issue) => issue.key === key);
  }

  private valuesForBuffer(buffer: string): Record<string, string> {
    if (!this.editing) return this.values;
    const next = { ...this.values };
    if (hasValue(buffer)) next[this.editing.key] = buffer;
    else delete next[this.editing.key];
    return next;
  }

  private toggle(key: string): void {
    if (!key) return;
    const states = switchStates(this.project.valueOf(key));
    if (!states) return;
    if (this.isProtectedBaseline(key)) return this.setMessage('보호 중인 키는 바꿀 수 없습니다');
    const current = this.project.storedValue(key, this.effectiveValues) ?? this.project.suggestion(key) ?? states.off;
    this.values[key] = current === states.on ? states.off : states.on;
    this.refreshRequiredDefaults();
  }

  private clearField(): void {
    const key = this.fieldKey;
    if (!key || key === this.environmentKey) return;
    if (this.isProtectedBaseline(key)) return this.setMessage('보호 중인 키는 바꿀 수 없습니다');
    delete this.values[key];
    this.generated.delete(key);
    this.recommended.delete(key);
    this.refreshRequiredDefaults();
  }

  private refreshRequiredDefaults(): void {
    for (const key of [...this.generated]) {
      if (!this.project.required(key, this.effectiveValues)) {
        delete this.values[key];
        this.generated.delete(key);
      }
    }
    for (const key of [...this.recommended]) {
      if (!this.project.required(key, this.effectiveValues)) {
        delete this.values[key];
        this.recommended.delete(key);
      }
    }
    for (const key of this.project.keys) {
      const effective = this.effectiveValues;
      if (!this.project.required(key, effective) || this.project.satisfied(key, effective)) continue;
      const suggestion = this.project.suggestion(key);
      if (suggestion !== undefined) {
        this.values[key] = suggestion;
        this.recommended.add(key);
      } else {
        const field = this.project.config.fields[key];
        if (field.generate && !field.protect) {
          this.values[key] = field.generate();
          this.generated.add(key);
        }
      }
    }
  }

  private move(delta: number): void {
    if (!this.groups.length) return;
    if (this.focus === 'groups') {
      this.selectedGroup = (this.selectedGroup + delta + this.groups.length) % this.groups.length;
      this.selectedField = 0;
      return;
    }
    const next = this.selectedField + delta;
    if (next >= 0 && next < this.group.keys.length) {
      this.selectedField = next;
      return;
    }
    const groupIndex = this.selectedGroup + (delta > 0 ? 1 : -1);
    if (groupIndex < 0 || groupIndex >= this.groups.length) return;
    this.selectedGroup = groupIndex;
    this.selectedField = delta > 0 ? 0 : Math.max(0, this.group.keys.length - 1);
  }

  private moveGroup(delta: number): void {
    if (!this.groups.length) return;
    this.selectedGroup = (this.selectedGroup + delta + this.groups.length) % this.groups.length;
    this.selectedField = 0;
    this.focus = 'fields';
  }

  private moveFieldAcross(delta: number): void {
    const flat = this.project.keys;
    const index = flat.indexOf(this.fieldKey);
    if (index >= 0 && flat.length) this.focusKey(flat[(index + delta + flat.length) % flat.length]);
  }

  private switchPane(): void {
    this.focus = this.focus === 'fields' ? 'groups' : 'fields';
  }

  private repairKeys(): string[] {
    const issueKeys = new Set(this.issues.map((issue) => issue.key));
    return this.project.keys.filter((key) => this.isMissing(key) || issueKeys.has(key));
  }

  nextMissing(): void {
    const keys = this.repairKeys();
    if (!keys.length) return this.setMessage('고칠 항목이 없습니다');
    const current = keys.indexOf(this.fieldKey);
    this.focusKey(keys[(current + 1 + keys.length) % keys.length]);
  }

  private openGenerate(): void {
    const key = this.fieldKey;
    const field = this.project.config.fields[key];
    if (!field || (!field.generate && !field.protect)) return this.setMessage('새로 만들 수 있는 키가 아닙니다');
    if (field.protect && !field.generate) return this.setMessage('새로 만들 수 있는 키가 아닙니다');
    if (this.isProtectedBaseline(key)) return this.setMessage('보호 중인 키는 바꿀 수 없습니다');
    if (field.protect) {
      const create = () => {
        this.values[key] = field.generate?.() ?? '';
        this.generated.add(key);
        this.modal = null;
        this.setMessage('새 키를 만들었습니다. 저장해야 파일에 반영됩니다');
      };
      this.modal = {
        kind: 'generate', title: '새 환경 확인',
        lines: ['기존 키를 이어 쓰지 않는 새 환경이 맞습니까?'], selected: 1,
        buttons: [{ label: '새 키 만들기', run: create }, { label: '취소', run: () => { this.modal = null; } }],
      };
      return;
    }
    const create = () => {
      const value = field.generate!();
      const issue = this.project.validate(this.withReadOnly({ ...this.values, [key]: value }))
        .find((item) => item.key === key);
      if (issue) return this.setMessage(`${key} 자동 생성값이 유효하지 않습니다`);
      this.values[key] = value;
      this.generated.add(key);
      this.recommended.delete(key);
      this.modal = null;
      this.setMessage('새 키를 만들었습니다. 저장해야 파일에 반영됩니다');
    };
    if (!hasValue(this.values[key])) return create();
    this.modal = {
      kind: 'generate', title: '새 키 만들기',
      lines: ['기존 키를 바꾸면 이 키를 쓰던 토큰이나 데이터가 무효가 될 수 있습니다.'], selected: 1,
      buttons: [{ label: '새 키 만들기', run: create }, { label: '취소', run: () => { this.modal = null; } }],
    };
  }

  private openRenames(candidates: { key: string; preferred: string }[]): void {
    const rename = () => {
      for (const { key, preferred } of candidates) {
        const value = this.values[key];
        if (value === undefined) continue;
        this.values[preferred] = value;
        delete this.values[key];
        this.renames.set(key, preferred);
        this.generated.delete(preferred);
        this.recommended.delete(preferred);
      }
      this.refreshRequiredDefaults();
      this.modal = null;
      this.setMessage('이름을 바꿨습니다. 저장해야 파일에 반영됩니다');
    };
    this.modal = {
      kind: 'rename',
      title: '옛 이름 키',
      lines: [
        ...candidates.map(({ key, preferred }) => `${key} 대신 ${preferred}`),
        '값은 그대로 두고 새 이름으로 바꿉니다.',
      ],
      buttons: [
        { label: '이름 바꾸기', run: rename },
        { label: '그대로 두기', run: () => { this.modal = null; } },
      ],
      selected: 0,
    };
  }

  private openSave(): void {
    let plan: EditorFilePlan;
    try {
      plan = this.options.buildFile(this.values, this.project, this.originalText, this.fileExists, this.renames);
    } catch (error) {
      this.setMessage(error instanceof Error ? error.message : String(error));
      return;
    }
    const changed = plan.contents !== this.originalText;
    const issues = this.issues;
    const missing = this.missingKeys;
    const changedKeys = this.changedKeys;
    const renamedKeys = new Set<string>();
    const lines: string[] = [];
    if (!changed) lines.push('저장할 변경이 없습니다');
    else {
      const changes = [...this.renames].map(([key, preferred]) => {
        renamedKeys.add(key);
        renamedKeys.add(preferred);
        return `${preferred} 이름 변경 (옛 이름 ${key})`;
      });
      for (const key of changedKeys.filter((item) => !renamedKeys.has(item))) {
        const before = this.baseline[key];
        const after = this.values[key];
        const action = !hasValue(before) && hasValue(after) ? '추가' : !hasValue(after) ? '삭제' : '변경';
        const note = this.generated.has(key) ? ' (자동 생성)' : this.recommended.has(key) ? ' (추천값)' : '';
        changes.push(`${key} ${action}${note}`);
      }
      lines.push(...changes.slice(0, 5));
      if (changes.length > 5) lines.push(`외 ${changes.length - 5}개`);
    }
    lines.push(`필수 ${this.requiredKeys.length}개 중 ${this.requiredKeys.length - missing.length}개 입력`);
    if (plan.retiredKeys.length) lines.push(this.options.clean ? `폐기된 키 ${plan.retiredKeys.length}개 백업에만 보관` : `폐기된 키 ${plan.retiredKeys.length}개 주석 처리`);
    if (plan.blankKeys.length) lines.push(`빈 값 ${plan.blankKeys.length}개 주석 처리`);
    if (missing.length) lines.push(`빈 키: ${missing.join(', ')}`);
    for (const issue of issues.slice(0, 3)) lines.push(`${issue.key} 오류: ${issue.message ?? issue.type}`);
    if (issues.length > 3) lines.push(`외 오류 ${issues.length - 3}개`);
    const problems = missing.length > 0 || issues.length > 0;
    const close = () => { this.modal = null; this.saveThenExit = false; };
    const move = () => {
      this.modal = null;
      this.nextMissing();
    };
    const save = () => {
      this.lastPlan = plan;
      this.effect = { contents: plan.contents, ...(this.fileExists ? { originalText: this.originalText } : {}) };
      this.modal = null;
    };
    let buttons: EditorButton[];
    if (!changed) buttons = problems ? [{ label: missing.length ? '빈칸으로 이동' : '오류로 이동', run: move }, { label: '닫기', run: close }] : [{ label: '닫기', run: close }];
    else if (problems) buttons = [{ label: missing.length ? '빈칸으로 이동' : '오류로 이동', run: move }, { label: '그래도 저장', run: save }, { label: '취소', run: close }];
    else buttons = [{ label: '저장', run: save }, { label: '취소', run: close }];
    this.modal = { kind: 'save', title: '저장 확인', lines, buttons, selected: 0 };
  }

  private requestClose(confirmWithoutChanges: boolean): void {
    if (!this.changedKeys.length) {
      if (!confirmWithoutChanges) {
        this.closed = true;
        return;
      }
      this.modal = {
        kind: 'exit', title: '종료 확인', lines: ['설정 편집을 마칠까요?'], selected: 0,
        buttons: [{ label: '종료', run: () => { this.closed = true; this.modal = null; } }, { label: '취소', run: () => { this.modal = null; } }],
      };
      return;
    }
    this.modal = {
      kind: 'exit', title: '종료 확인', lines: [`저장하지 않은 변경 ${this.changedKeys.length}개`], selected: 2,
      buttons: [
        { label: '저장 후 종료', run: () => { this.saveThenExit = true; this.modal = null; this.openSave(); } },
        { label: '버리고 종료', run: () => { this.closed = true; this.modal = null; } },
        { label: '취소', run: () => { this.modal = null; } },
      ],
    };
  }

  private openChoice(key: string): void {
    const environment = key === this.environmentKey;
    const value = this.project.valueOf(key);
    if (value.type !== 'choice') return this.beginEdit(key);
    const options = [...value.options];
    const current = this.values[key] ?? this.project.suggestion(key) ?? '';
    const apply = () => {
      const selected = options[this.modal?.selectedOption ?? 0];
      if (environment) this.changeEnvironment(selected);
      else {
        this.values[key] = selected;
        this.modal = null;
      }
    };
    this.modal = {
      kind: environment ? 'env' : 'choice',
      title: environment ? '실행 환경 선택' : `${key} 선택`,
      lines: [], selected: 0, options, selectedOption: Math.max(0, options.indexOf(current)),
      buttons: [{ label: environment ? '선택' : '적용', run: apply }, { label: '취소', run: () => { this.modal = null; } }],
    };
  }

  private changeEnvironment(env: string): void {
    const environment = this.project.config.environment;
    if (!environment || !environment.values.includes(env)) return;
    this.project = new Project(this.project.config, env);
    this.values[environment.key] = env;
    this.modal = null;
    this.refreshRequiredDefaults();
  }

  private openHelp(): void {
    const entries: [string, string][] = [
      ['위/아래', '항목 이동'], ['좌/우, Tab', '창 전환'], ['Enter', '편집'], ['Space', '켜기/끄기'],
      ['Delete', '값 지우기'], ['Ctrl+G', '새 키'], ['Ctrl+N', '다음 빈칸'], ['Ctrl+S', '저장 확인'],
      ['PageUp/PageDown', '그룹 이동'], ['F1', '도움말'], ['Esc, F10', '종료'],
    ];
    const width = Math.max(...entries.map(([key]) => visibleWidth(key))) + 2;
    this.modal = {
      kind: 'help', title: '단축키 도움말',
      lines: entries.map(([key, description]) => `${key}${' '.repeat(width - visibleWidth(key))}${description}`),
      selected: 0, buttons: [{ label: '닫기', run: () => { this.modal = null; } }],
    };
  }

  private setMessage(message: string): void {
    this.message = message;
    this.messageVersion++;
  }

  private isProtectedBaseline(key: string): boolean {
    return !!this.project.config.fields[key].protect && hasValue(this.baseline[key]);
  }

  private withReadOnly(values: Values): Record<string, string> {
    return { ...this.readOnlyValues, ...values };
  }

  private isPartialFeatureKey(key: string): boolean {
    return this.project.features(this.effectiveValues).some(
      (feature) => feature.state === 'partial' && feature.missing.includes(key),
    );
  }
}

function normalize(value: string | undefined): string | undefined {
  return hasValue(value) ? value : undefined;
}
