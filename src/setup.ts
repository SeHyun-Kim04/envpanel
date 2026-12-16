import * as fs from 'node:fs';
import * as path from 'node:path';
import { checkbox, confirm, input, password, select } from '@inquirer/prompts';
import { parseEnvFile, SECTION_DIVIDER } from './env-file';
import { formatCheckReport, readEnvFiles, resolveEnvFiles, runCheck, type EnvCheckResult } from './check';
import { displayTarget, hasValue, Project } from './project';
import { gitIgnoreWarnings } from './git';
import { writeEnvFile } from './storage';
import { EditorModel, type EditorFilePlan } from './editor/model';
import { runEditor } from './editor/run';
import type { SetupOptions, SetupPrompts, Values } from './types';

export interface SetupResult {
  changed: boolean;
  backupFile?: string;
  check: EnvCheckResult;
}

const DEFAULT_PROMPTS: SetupPrompts = { input, password, select, checkbox, confirm };

export function buildSetupFile(
  project: Project,
  originalText: string,
  values: Values,
  options: {
    fileExists: boolean;
    clean?: boolean;
    today?: string;
    retiredToComment?: readonly string[];
    renames?: ReadonlyMap<string, string>;
    readOnlyValues?: Values;
  },
): EditorFilePlan {
  const document = parseEnvFile(originalText);
  const actions = new Map<string, string>();
  const today = options.today ?? new Date().toISOString().slice(0, 10);
  for (const [oldKey, newKey] of options.renames ?? []) {
    renameDocument(document, oldKey, newKey, today);
    actions.set(oldKey, `${newKey} 이름으로 변경`);
  }
  const originalValues = document.activeValues();
  const mergedValues = { ...(options.readOnlyValues ?? {}), ...values };
  const firstLine = document.lines[0]?.raw.replace(/(?:\r\n|\r|\n)$/, '').trim();
  const hasGroupHeader = firstLine === SECTION_DIVIDER;
  let alreadyGrouped = false;
  if (options.clean || hasGroupHeader) {
    try {
      alreadyGrouped = document.groupedText(project.groups, new Set()) === originalText;
    } catch {
      alreadyGrouped = false;
    }
  }

  for (const key of project.keys) {
    const previous = originalValues.get(key);
    const next = values[key];
    if (hasValue(next)) {
      if (previous !== next) {
        document.setValue(key, next);
        actions.set(key, previous === undefined || !hasValue(previous) ? '추가' : '변경');
      }
      continue;
    }
    const explicitlyRemoved = !Object.prototype.hasOwnProperty.call(values, key);
    const blankOptional = previous !== undefined && !hasValue(previous) && !project.required(key, mergedValues);
    if (previous !== undefined && (explicitlyRemoved || blankOptional)) {
      for (const moved of document.commentOut([key], today, '기본값 사용', true)) actions.set(moved, '주석 처리');
    }
  }

  const retiredKeys = [...document.activeKeys()].filter((key) => project.isRetiredKey(key, mergedValues));
  if (options.clean) {
    for (const key of retiredKeys) actions.set(key, '백업에만 보관');
  } else {
    for (const key of document.commentOut(options.retiredToComment ?? retiredKeys, today)) actions.set(key, '주석 처리');
  }

  const blankKeys = [...actions].filter(([key, action]) => action === '주석 처리' && project.keys.includes(key)).map(([key]) => key);
  const keepGroups = alreadyGrouped && ![...actions.values()].includes('주석 처리');
  const contents = !options.fileExists || options.clean || keepGroups
    ? document.groupedText(project.groups, new Set(options.clean ? retiredKeys : []))
    : document.toString();
  return { contents, actions, retiredKeys, blankKeys };
}

export function renameDocument(document: ReturnType<typeof parseEnvFile>, oldKey: string, newKey: string, today: string): void {
  const oldValue = document.activeValues().get(oldKey);
  if (oldValue === undefined) return;
  if (document.activeKeys().has(newKey)) {
    document.setValue(newKey, oldValue);
    document.setValue(oldKey, '');
    document.commentOut([oldKey], today, '새 이름으로 옮김', true);
  } else document.rename(oldKey, newKey);
}

export function findRenameCandidates(
  project: Project,
  document: ReturnType<typeof parseEnvFile>,
  readOnlyValues: Values,
): { key: string; preferred: string }[] {
  const targetValues = Object.fromEntries(document.activeValues());
  const merged = { ...readOnlyValues, ...targetValues };
  const activeKeys = document.activeKeys();
  const seenPreferred = new Set<string>();
  return project.legacyInUse(merged).filter(({ key, preferred }) => {
    if (!activeKeys.has(key) || !hasValue(targetValues[key]) || seenPreferred.has(preferred)) return false;
    seenPreferred.add(preferred);
    return true;
  });
}

export async function setup(project: Project, options: SetupOptions): Promise<SetupResult> {
  const resolvedFiles = resolveEnvFiles(project, options);
  const root = resolvedFiles.root;
  const target = resolvedFiles.paths[0] ?? path.resolve(root, '.env');
  const output = options.output ?? console.log;
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (stat && !stat.isFile())
    throw new Error('일반 파일만 설정할 수 있습니다. 심볼릭 링크는 지원하지 않습니다.');
  if (path.basename(target) === '.env.example')
    throw new Error('예시 파일 대신 실제 설정 파일을 지정하세요.');
  const originalText = stat ? fs.readFileSync(target, 'utf8') : '';
  const document = parseEnvFile(originalText);
  const readOnly = readEnvFiles({ ...resolvedFiles, paths: resolvedFiles.paths.slice(1) });
  const readOnlyValues = readOnly.values;
  const environment = project.config.environment;
  if (options.env === undefined && stat && environment) {
    const savedEnvironment = document.activeValues().get(environment.key);
    if (savedEnvironment && environment.values.includes(savedEnvironment)) {
      project = new Project(project.config, savedEnvironment);
      options = { ...options, env: savedEnvironment };
    }
  }
  const terminalIn = options.terminal?.stdin ?? process.stdin;
  const terminalOut = options.terminal?.stdout ?? process.stdout;
  const mode = options.mode ?? 'auto';
  const wantsEditor = mode === 'editor' || (mode === 'auto' && !options.prompts);
  const terminalAvailable = !!terminalIn.isTTY && !!terminalOut.isTTY && typeof terminalIn.setRawMode === 'function';
  if (wantsEditor && mode === 'editor' && !terminalAvailable)
    throw new Error('터미널에서 실행해 주세요');
  if (wantsEditor && terminalAvailable) {
    const cols = terminalOut.columns ?? 80;
    const rows = terminalOut.rows ?? 24;
    if ((cols < 80 || rows < 24) && mode !== 'editor') {
      (options.output ?? console.log)('터미널이 80×24보다 작아 한 항목씩 묻는 방식으로 진행합니다.');
    } else {
      outputReadOnlyInfo();
      const renameCandidates = findRenameCandidates(project, document, readOnlyValues);
      const model = new EditorModel({
        project,
        rootDir: root,
        target,
        clean: !!options.clean,
        originalText,
        fileExists: !!stat,
        setEnvironmentKey: !stat,
        readOnlyValues,
        readOnlyFiles: readOnly.files,
        renameCandidates,
        buildFile: (values, activeProject, activeOriginalText, fileExists, renames) => buildSetupFile(activeProject, activeOriginalText, values, {
          fileExists,
          clean: options.clean,
          renames,
          readOnlyValues,
        }),
      });
      model.resize(cols, rows);
      const result = await runEditor(model, {
        stdin: terminalIn,
        stdout: terminalOut,
        signal: options.terminal?.signal,
        save: (contents, prior) => writeEnvFile(target, contents, prior),
      });
      if (result.aborted) {
        const error = new Error('중단했습니다. 저장하지 않은 변경은 버렸습니다.');
        error.name = 'EnvSetupAborted';
        throw error;
      }
      const finalOptions = { ...options, env: model.project.env };
      if (model.savedAny) {
        (options.output ?? console.log)(`저장 완료: ${displayTarget(root, target)}`);
        if (model.backupFile) (options.output ?? console.log)(`원본 백업: ${displayTarget(root, model.backupFile)}`);
        outputGitWarnings([target, ...(model.backupFile ? [model.backupFile] : [])]);
      } else (options.output ?? console.log)('저장하지 않았습니다.');
      const checkResult = runCheck(model.project, finalOptions, resolvedFiles);
      for (const line of formatCheckReport(checkResult)) (options.output ?? console.log)(line);
      return { changed: model.savedAny, ...(model.backupFile ? { backupFile: model.backupFile } : {}), check: checkResult };
    }
  }
  const prompts = options.prompts ?? DEFAULT_PROMPTS;
  const actions = new Map<string, string>();
  const currentValues = () => Object.fromEntries(document.activeValues());
  const mergedValues = (): Record<string, string> => ({ ...readOnlyValues, ...currentValues() });
  const { config, groups, keys, toggles, env } = project;
  const { fields } = config;
  const asked = new Set<string>(toggles);
  const check = () => runCheck(project, options, resolvedFiles);
  const today = new Date().toISOString().slice(0, 10);
  let protectedGenerationCancelled = false;

  output(
    `파일 ${displayTarget(root, target)}${env ? `, 환경 ${env}` : ''}, ${stat ? '기존 설정 수정' : '새 파일 만들기'}`,
  );
  outputReadOnlyInfo();
  output('기존 값은 표시하지 않습니다. 저장 전까지 Ctrl+C로 취소할 수 있습니다.');
  if (options.clean && stat) output('정리할 때 기존 주석과 폐기된 키는 원본 백업에만 남깁니다.');
  const renames = new Map<string, string>();
  for (const { key, preferred } of findRenameCandidates(project, document, readOnlyValues)) {
    if (!(await prompts.confirm({
      message: `${key} 대신 ${preferred} 이름으로 바꿀까요? 값은 그대로 둡니다.`,
      default: true,
    }))) continue;
    renameDocument(document, key, preferred, today);
    renames.set(key, preferred);
    actions.set(key, `${preferred} 이름으로 변경`);
  }
  const initial = currentValues();
  if (environment) {
    asked.add(environment.key);
    if (!stat) setAndRecord(environment.key, env);
  }

  const always = keys.filter((key) => fields[key].required === true);
  if (always.length) listKeys('항상 필수', always);
  const environmentRequired = keys.filter((key) => {
    const rule = fields[key].required;
    return typeof rule === 'object' && 'env' in rule && project.required(key, initial);
  });
  if (environmentRequired.length) listKeys(`${env} 환경 필수`, environmentRequired);
  for (const key of toggles) {
    const conditional = keys.filter((name) => {
      const rule = fields[name].required;
      return typeof rule === 'object' && 'when' in rule && rule.when === key;
    });
    if (conditional.length) listKeys(`${key}=true일 때만 필수`, conditional);
    for (const line of project.help(key)) output(line);
    const mergedBefore = mergedValues();
    const enabled = await prompts.confirm({
      message: `${fields[key].toggle} 기능을 사용할까요? (${key})`,
      default: project.enabled(key, mergedBefore),
    });
    const targetValue = currentValues()[key];
    if (
      targetValue === undefined &&
      project.filled(key, readOnlyValues) &&
      enabled === project.enabled(key, readOnlyValues)
    ) continue;
    if (!stat || targetValue !== undefined || enabled !== project.enabled(key, mergedBefore)) {
      setAndRecord(key, String(enabled));
    }
  }

  const values = currentValues();
  const effective = mergedValues();
  const required = new Set(keys.filter((key) => project.required(key, effective)));
  const missing = [...required].filter((key) => !project.satisfied(key, effective));
  const manual = missing.filter((key) => !fields[key].generate || fields[key].protect);
  const automatic = missing.filter((key) => fields[key].generate && !fields[key].protect);
  output(`필수 ${required.size}개 중 ${required.size - missing.length}개 설정됨`);
  if (manual.length) listKeys('  직접 입력 또는 추천값 확인', manual);
  if (automatic.length) {
    listKeys('  자동 생성', automatic);
    output('    기존 키를 가져오려면 추가 설정에서 직접 입력하세요.');
    for (const source of new Set(automatic.map((key) => fields[key].source))) {
      if (source) output(`    ${source}`);
    }
  }

  const blank = keys.filter(
    (key) => !asked.has(key) && !required.has(key) && values[key] !== undefined && !hasValue(values[key]),
  );
  for (const key of document.commentOut(blank, today, '기본값 사용', true)) actions.set(key, '주석 처리');

  for (const key of automatic) {
    if (!project.satisfied(key, mergedValues())) generate(key);
  }
  for (const group of groups) {
    const pending = group.keys.filter((key) => manual.includes(key));
    if (!pending.length) continue;
    output(`필수 항목: ${group.name}`);
    for (const key of pending) {
      if (!project.satisfied(key, mergedValues())) await askAndStore(key);
      if (protectedGenerationCancelled) return cancelledResult();
    }
  }
  await repairInvalidValues();
  if (protectedGenerationCancelled) return cancelledResult();

  for (const { purpose, keys: pending } of project.recommendations(mergedValues())) {
    listKeys(`${purpose} 시 필요 (생략 가능)`, pending);
    if (
      await prompts.confirm({
        message: `${purpose}에 필요한 값을 채울까요?`,
        default: true,
      })
    ) {
      for (const key of pending) {
        if (!project.satisfied(key, mergedValues())) await askAndStore(key);
        if (protectedGenerationCancelled) return cancelledResult();
      }
    }
  }

  for (const feature of project.features(mergedValues()).filter((item) => item.state === 'partial')) {
    listKeys(`${feature.name} 기능에 함께 필요 (생략 가능)`, feature.missing);
    if (
      await prompts.confirm({
        message: `${feature.name} 기능에 필요한 값을 채울까요?`,
        default: true,
      })
    ) {
      for (const key of feature.missing) {
        if (!project.satisfied(key, mergedValues())) await askAndStore(key);
        if (protectedGenerationCancelled) return cancelledResult();
      }
    }
  }

  const editable = groups
    .map((group) => ({
      ...group,
      keys: group.keys.filter(
        (key) =>
          !asked.has(key) &&
          (!fields[key].protect || !hasValue(currentValues()[key])),
      ),
    }))
    .filter((group) => group.keys.length);
  if (editable.length) {
    const selected = await prompts.checkbox({
      message: '추가 설정: 생략 가능한 항목을 입력하거나 기존 값을 바꿉니다 (스페이스로 선택, 엔터로 건너뛰기)',
      pageSize: 12,
      choices: editable.map((group) => ({
        name: group.sectionComment?.replace(/^#\s*/, '') ?? group.name,
        value: group.name,
      })),
    });
    for (const group of editable.filter((group) => selected.includes(group.name))) {
      const current = currentValues();
      const selectedKeys = await prompts.checkbox({
        message: `${group.name}: 입력하거나 변경할 키`,
        pageSize: 12,
        choices: group.keys.map((key) => {
          const fallback = project.suggestion(key);
          const merged = mergedValues();
          const status = hasValue(current[key])
            ? '설정됨'
            : hasValue(readOnlyValues[key])
              ? '다른 파일'
              : project.filled(key, merged)
                ? '옛 이름 사용'
                : project.satisfied(key, merged)
                  ? '대체 키 사용'
                  : fallback
                    ? `기본값 ${fallback}`
                    : '미설정';
          return { name: `[${project.label(key)}] ${key} (${status})`, value: key };
        }),
      });
      for (const key of group.keys) {
        if (selectedKeys.includes(key)) await askAndStore(key);
        if (protectedGenerationCancelled) return cancelledResult();
      }
    }
  }
  await repairInvalidValues();
  if (protectedGenerationCancelled) return cancelledResult();

  const retired = [...document.activeKeys()].filter((key) => project.isRetiredKey(key, mergedValues()));
  if (options.clean) {
    for (const key of retired) actions.set(key, '백업에만 보관');
  } else if (
    retired.length &&
    (await prompts.confirm({
      message: `폐기된 키를 주석 처리할까요? ${retired.join(', ')}`,
      default: true,
    }))
  ) {
    for (const key of document.commentOut(retired, today)) actions.set(key, '주석 처리');
  }

  const filePlan = buildSetupFile(project, originalText, currentValues(), {
    fileExists: !!stat,
    clean: options.clean,
    today,
    retiredToComment: options.clean ? [] : retired.filter((key) => actions.get(key) === '주석 처리'),
    renames,
    readOnlyValues,
  });
  for (const [key, action] of filePlan.actions) if (!actions.has(key)) actions.set(key, action as '추가' | '변경' | '자동 생성' | '주석 처리' | '백업에만 보관');
  const contents = filePlan.contents;
  if (contents === originalText) {
    output('변경 사항이 없습니다.');
    return { changed: false, check: report() };
  }

  output('변경 요약');
  if (options.clean && stat) output('  기존 주석을 백업하고 설정을 기능별로 정렬');
  for (const [key, action] of actions) output(`  ${key} ${action}`);
  if (!(await prompts.confirm({ message: '저장할까요?', default: true }))) {
    output('저장하지 않았습니다.');
    return { changed: false, check: check() };
  }

  const backupFile = writeEnvFile(target, contents, stat ? originalText : undefined);
  output(`저장 완료: ${displayTarget(root, target)}`);
  if (backupFile) output(`원본 백업: ${displayTarget(root, backupFile)}`);
  outputGitWarnings([target, ...(backupFile ? [backupFile] : [])]);
  return { changed: true, ...(backupFile ? { backupFile } : {}), check: report() };

  // 한글 레이블은 두 칸으로 계산하고 긴 키 목록은 키 사이에서만 줄을 바꾼다.
  function listKeys(label: string, names: string[]): void {
    const width = process.stdout.columns || 80;
    let line = label + ':';
    for (const [index, name] of names.entries()) {
      const entry = index === names.length - 1 ? name : name + ',';
      if (line.replace(/[가-힣]/g, '  ').length + entry.length + 1 > width) {
        output(line);
        line = '   ';
      }
      line += ' ' + entry;
    }
    output(line);
  }

  function report(): EnvCheckResult {
    const result = check();
    for (const line of formatCheckReport(result)) output(line);
    return result;
  }

  function cancelledResult(): SetupResult {
    output('새 키 생성을 취소했습니다. 파일은 변경되지 않았습니다.');
    return { changed: false, check: report() };
  }

  function outputReadOnlyInfo(): void {
    for (const problem of readOnly.fileProblems) {
      const reason = problem.reason === 'missing'
        ? '없습니다'
        : problem.reason === 'directory'
          ? '디렉터리입니다'
          : '일반 파일이 아닙니다';
      output(`파일 문제 — ${problem.file} (${reason}). 이 파일은 읽지 않고 진행합니다.`);
    }
    if (readOnly.files.length) output(`값만 읽는 파일: ${readOnly.files.join(', ')}`);
  }

  function outputGitWarnings(files: string[]): void {
    for (const warning of gitIgnoreWarnings(root, files)) output(warning);
  }

  function setAndRecord(key: string, value: string, action?: '자동 생성'): void {
    const previous = document.activeValues().get(key);
    if (fields[key].protect && hasValue(previous) && previous !== value) {
      throw new Error(`${key} 보호 키는 교체할 수 없습니다.`);
    }
    if (previous === value) return;
    document.setValue(key, value);
    actions.set(key, action ?? (hasValue(initial[key]) ? '변경' : '추가'));
  }

  function generate(key: string, confirmedNewEnvironment = false): void {
    if (fields[key].protect && hasValue(currentValues()[key])) return;
    if (fields[key].protect && !confirmedNewEnvironment) {
      throw new Error(`${key} 보호 키는 새 환경 확인 없이 생성할 수 없습니다.`);
    }
    const value = fields[key].generate!();
    if (
      !hasValue(value) ||
      project.validate({ ...mergedValues(), [key]: value }).some((issue) => issue.key === key)
    ) {
      throw new Error(`${key} 자동 생성값이 유효하지 않습니다. 생성 규칙을 확인하세요.`);
    }
    setAndRecord(key, value, '자동 생성');
  }

  async function repairInvalidValues(): Promise<void> {
    while (true) {
      const issue = project.validate(mergedValues())[0];
      if (!issue) return;
      if (!keys.includes(issue.key) || toggles.includes(issue.key) || issue.key === environment?.key) {
        throw new Error(`검증 오류: ${issue.key} (${issue.message ?? issue.type})`);
      }
      if (fields[issue.key].protect) {
        throw new Error(`${issue.key} 보호 키가 유효하지 않습니다. 자동 또는 수동 교체를 중단했습니다.`);
      }
      output(`${issue.key}: ${issue.message ?? issue.type}`);
      await askAndStore(issue.key, true);
    }
  }

  async function askAndStore(key: string, repair = false): Promise<void> {
    asked.add(key);
    const current = currentValues();
    if (fields[key].protect && hasValue(current[key])) return;
    const keep = !repair && hasValue(current[key]);
    const elsewhere = !repair && !keep && project.satisfied(key, mergedValues());
    const protectedKey = !!fields[key].protect;
    const secret = project.secret(key);
    const suggested = project.suggestion(key);
    const hint = keep
      ? '엔터로 기존 값 유지'
      : elsewhere
        ? '엔터로 건너뛰기'
        : protectedKey && fields[key].generate
          ? '기존 암호화 키 입력'
          : !required.has(key) && !suggested
            ? '엔터로 생략'
            : '';
    const title = `[${project.label(key)}] ${key}`;
    const message = hint ? `${title} (${hint})` : title;
    const rule = project.rule(key);
    if (rule) output(rule);
    for (const line of project.help(key)) output(line);

    while (true) {
      if (fields[key].generate && !protectedKey) {
        const choice = await prompts.select({
          message: `${title} 입력 방법`,
          choices: [
            ...(keep ? [{ name: '기존 키 유지', value: 'keep' }] : elsewhere ? [{ name: '건너뛰기', value: 'keep' }] : []),
            { name: '새 키 생성', value: 'generate' },
            { name: '직접 입력', value: 'manual' },
          ],
        });
        if (choice === 'keep') return;
        if (choice === 'generate') return generate(key);
      }
      const valueType = project.valueOf(key);
      let value: string;
      if (
        !fields[key].toggle &&
        key !== environment?.key &&
        (valueType.type === 'boolean' || valueType.type === 'choice')
      ) {
        const options = valueType.type === 'boolean' ? ['true', 'false'] : [...valueType.options];
        const currentOption = hasValue(current[key]) && options.includes(current[key]) ? current[key] : undefined;
        const suggestedOption = suggested && options.includes(suggested) ? suggested : undefined;
        const preferred = currentOption ?? suggestedOption;
        const ordered = preferred && options.includes(preferred)
          ? [preferred, ...options.filter((option) => option !== preferred)]
          : options;
        const choices = ordered.map((option) => ({ name: option, value: option }));
        if (required.has(key) && elsewhere) choices.push({ name: '건너뛰기', value: '' });
        else if (!required.has(key)) choices.push({ name: '비워 두기', value: '' });
        value = await prompts.select({ message, choices });
        if (value === '' && required.has(key) && elsewhere) return;
        if (value === '' && !required.has(key)) {
          if (document.hasKey(key, 'active')) {
            for (const removed of document.commentOut([key], today, '기본값 사용', true)) actions.set(removed, '주석 처리');
          }
          return;
        }
      } else {
        value = secret
          ? await prompts.password({ message, mask: '*' })
          : await prompts.input({ message, ...(!keep && !elsewhere && suggested ? { default: suggested } : {}) });
      }

      if (!hasValue(value)) {
        if (keep || elsewhere) return;
        if (protectedKey && fields[key].generate) {
          const confirmedNewEnvironment = await prompts.confirm({
            message: `${key} 새 암호화 키를 생성합니다. 기존 키를 이어 쓰지 않는 새 환경이 맞습니까?`,
            default: false,
          });
          if (!confirmedNewEnvironment) {
            protectedGenerationCancelled = true;
            return;
          }
          return generate(key, true);
        }
        if (suggested) value = suggested;
        else if (!required.has(key)) {
          if (repair) {
            document.commentOut([key], today, '기본값 사용', true);
            actions.set(key, '주석 처리');
          }
          return;
        } else {
          output(`${key} 값이 필요합니다.`);
          continue;
        }
      }
      const issue = project.validate({ ...mergedValues(), [key]: value }).find((item) => item.key === key);
      if (issue) {
        if (protectedKey) {
          throw new Error(`${key} 보호 키 입력값이 유효하지 않습니다. 기존 키를 확인하세요.`);
        }
        output(`${key}: ${issue.message ?? issue.type}. 다시 입력해 주세요.`);
        continue;
      }
      setAndRecord(key, value);
      return;
    }
  }
}
