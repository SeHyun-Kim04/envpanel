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
import type { SetupAction } from './messages/types';
import { visibleWidth } from './editor/text';
import { messagesFor } from './messages';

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
  const document = parseEnvFile(originalText, project.locale);
  const actions = new Map<string, SetupAction>();
  const today = options.today ?? new Date().toISOString().slice(0, 10);
  for (const [oldKey, newKey] of options.renames ?? []) {
    renameDocument(document, oldKey, newKey, today);
    actions.set(oldKey, { kind: 'rename', to: newKey });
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
        actions.set(key, { kind: previous === undefined || !hasValue(previous) ? 'add' : 'change' });
      }
      continue;
    }
    const explicitlyRemoved = !Object.prototype.hasOwnProperty.call(values, key);
    const blankOptional = previous !== undefined && !hasValue(previous) && !project.required(key, mergedValues);
    if (previous !== undefined && (explicitlyRemoved || blankOptional)) {
      for (const moved of document.commentOut([key], today, project.messages.files.commentReasonDefault(), true)) actions.set(moved, { kind: 'comment' });
    }
  }

  const retiredKeys = [...document.activeKeys()].filter((key) => project.isRetiredKey(key, mergedValues));
  if (options.clean) {
    for (const key of retiredKeys) actions.set(key, { kind: 'backup' });
  } else {
    for (const key of document.commentOut(options.retiredToComment ?? retiredKeys, today)) actions.set(key, { kind: 'comment' });
  }

  const blankKeys = [...actions].filter(([key, action]) => action.kind === 'comment' && project.keys.includes(key)).map(([key]) => key);
  const keepGroups = alreadyGrouped && ![...actions.values()].some((action) => action.kind === 'comment');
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
    document.commentOut([oldKey], today, messagesFor(document.locale).files.commentReasonMoved(), true);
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
    throw new Error(project.messages.setup.regularFileOnly());
  if (path.basename(target) === '.env.example')
    throw new Error(project.messages.setup.exampleTarget());
  const originalText = stat ? fs.readFileSync(target, 'utf8') : '';
  const document = parseEnvFile(originalText, project.locale);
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
    throw new Error(project.messages.setup.terminalRequired());
  if (wantsEditor && terminalAvailable) {
    const cols = terminalOut.columns ?? 80;
    const rows = terminalOut.rows ?? 24;
    if ((cols < 80 || rows < 24) && mode !== 'editor') {
      (options.output ?? console.log)(project.messages.setup.smallTerminal(cols, rows));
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
        save: (contents, prior) => writeEnvFile(target, contents, prior, project.locale),
      });
      if (result.aborted) {
        const error = new Error(project.messages.setup.aborted());
        error.name = 'EnvSetupAborted';
        throw error;
      }
      const finalOptions = { ...options, env: model.project.env };
      if (model.savedAny) {
        (options.output ?? console.log)(project.messages.setup.saved(displayTarget(root, target)));
        if (model.backupFile) (options.output ?? console.log)(project.messages.setup.backup(displayTarget(root, model.backupFile)));
        outputGitWarnings([target, ...(model.backupFile ? [model.backupFile] : [])]);
      } else (options.output ?? console.log)(project.messages.setup.notSaved());
      const checkResult = runCheck(model.project, finalOptions, resolvedFiles);
      for (const line of formatCheckReport(checkResult)) (options.output ?? console.log)(line);
      return { changed: model.savedAny, ...(model.backupFile ? { backupFile: model.backupFile } : {}), check: checkResult };
    }
  }
  const prompts = options.prompts ?? DEFAULT_PROMPTS;
  const actions = new Map<string, SetupAction>();
  const currentValues = () => Object.fromEntries(document.activeValues());
  const mergedValues = (): Record<string, string> => ({ ...readOnlyValues, ...currentValues() });
  const { config, groups, keys, toggles, env } = project;
  const { fields } = config;
  const asked = new Set<string>(toggles);
  const check = () => runCheck(project, options, resolvedFiles);
  const today = new Date().toISOString().slice(0, 10);
  let protectedGenerationCancelled = false;

  output(
    project.messages.setup.header(displayTarget(root, target), env, !!stat),
  );
  outputReadOnlyInfo();
  output(project.messages.setup.hideValues());
  if (options.clean && stat) output(project.messages.setup.cleanInfo());
  const renames = new Map<string, string>();
  for (const { key, preferred } of findRenameCandidates(project, document, readOnlyValues)) {
    if (!(await prompts.confirm({
      message: project.messages.setup.confirmRename(key, preferred),
      default: true,
    }))) continue;
    renameDocument(document, key, preferred, today);
    renames.set(key, preferred);
    actions.set(key, { kind: 'rename', to: preferred });
  }
  const initial = currentValues();
  if (environment) {
    asked.add(environment.key);
    if (!stat) setAndRecord(environment.key, env);
  }

  const always = keys.filter((key) => fields[key].required === true);
  if (always.length) listKeys(project.messages.setup.alwaysRequired(), always);
  const environmentRequired = keys.filter((key) => {
    const rule = fields[key].required;
    return typeof rule === 'object' && 'env' in rule && project.required(key, initial);
  });
  if (environmentRequired.length) listKeys(project.messages.setup.environmentRequired(env), environmentRequired);
  for (const key of toggles) {
    const conditional = keys.filter((name) => {
      const rule = fields[name].required;
      return typeof rule === 'object' && 'when' in rule && rule.when === key;
    });
    if (conditional.length) listKeys(project.messages.setup.conditionalRequired(key), conditional);
    for (const line of project.help(key)) output(line);
    const mergedBefore = mergedValues();
    const enabled = await prompts.confirm({
      message: project.messages.setup.confirmToggle(fields[key].toggle ?? '', key),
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
  output(project.messages.setup.requiredCount(required.size - missing.length, required.size));
  if (manual.length) listKeys(project.messages.setup.manualGroup(), manual);
  if (automatic.length) {
    listKeys(project.messages.setup.automaticGroup(), automatic);
    output(project.messages.setup.existingKeyHint());
    for (const source of new Set(automatic.map((key) => fields[key].source))) {
      if (source) output(`    ${source}`);
    }
  }

  const blank = keys.filter(
    (key) => !asked.has(key) && !required.has(key) && values[key] !== undefined && !hasValue(values[key]),
  );
  for (const key of document.commentOut(blank, today, project.messages.files.commentReasonDefault(), true)) actions.set(key, { kind: 'comment' });

  for (const key of automatic) {
    if (!project.satisfied(key, mergedValues())) generate(key);
  }
  for (const group of groups) {
    const pending = group.keys.filter((key) => manual.includes(key));
    if (!pending.length) continue;
    output(project.messages.setup.requiredGroup(group.name));
    for (const key of pending) {
      if (!project.satisfied(key, mergedValues())) await askAndStore(key);
      if (protectedGenerationCancelled) return cancelledResult();
    }
  }
  await repairInvalidValues();
  if (protectedGenerationCancelled) return cancelledResult();

  for (const { purpose, keys: pending } of project.recommendations(mergedValues())) {
    listKeys(project.messages.setup.recommendationHeading(purpose), pending);
    if (
      await prompts.confirm({
        message: project.messages.setup.fillRecommendation(purpose),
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
    listKeys(project.messages.setup.featureHeading(feature.name), feature.missing);
    if (
      await prompts.confirm({
        message: project.messages.setup.fillFeature(feature.name),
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
      message: project.messages.setup.extraSettingsPrompt(),
      pageSize: 12,
      choices: editable.map((group) => ({
        name: group.sectionComment?.replace(/^#\s*/, '') ?? group.name,
        value: group.name,
      })),
    });
    for (const group of editable.filter((group) => selected.includes(group.name))) {
      const current = currentValues();
      const selectedKeys = await prompts.checkbox({
        message: project.messages.setup.groupPrompt(group.name),
        pageSize: 12,
        choices: group.keys.map((key) => {
          const fallback = project.suggestion(key);
          const merged = mergedValues();
          const status = hasValue(current[key])
            ? project.messages.setup.statusSet()
            : hasValue(readOnlyValues[key])
              ? project.messages.setup.statusOtherFile()
              : project.filled(key, merged)
                ? project.messages.setup.statusOldName()
                : project.satisfied(key, merged)
                  ? project.messages.setup.statusAlternate()
                  : fallback
                    ? project.messages.setup.statusDefault(fallback)
                    : project.messages.setup.statusMissing();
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
    for (const key of retired) actions.set(key, { kind: 'backup' });
  } else if (
    retired.length &&
    (await prompts.confirm({
      message: project.messages.setup.retiredPrompt(retired.join(', ')),
      default: true,
    }))
  ) {
    for (const key of document.commentOut(retired, today)) actions.set(key, { kind: 'comment' });
  }

  const filePlan = buildSetupFile(project, originalText, currentValues(), {
    fileExists: !!stat,
    clean: options.clean,
    today,
    retiredToComment: options.clean ? [] : retired.filter((key) => actions.get(key)?.kind === 'comment'),
    renames,
    readOnlyValues,
  });
  for (const [key, action] of filePlan.actions) if (!actions.has(key)) actions.set(key, action);
  const contents = filePlan.contents;
  if (contents === originalText) {
    output(project.messages.setup.noChanges());
    return { changed: false, check: report() };
  }

  output(project.messages.setup.summaryTitle());
  if (options.clean && stat) output(project.messages.setup.cleanSummary());
  for (const [key, action] of actions) output(`  ${key} ${project.messages.setup.action(action)}`);
  if (!(await prompts.confirm({ message: project.messages.setup.savePrompt(), default: true }))) {
    output(project.messages.setup.notSaved());
    return { changed: false, check: check() };
  }

  const backupFile = writeEnvFile(target, contents, stat ? originalText : undefined, project.locale);
  output(project.messages.setup.saved(displayTarget(root, target)));
  if (backupFile) output(project.messages.setup.backup(displayTarget(root, backupFile)));
  outputGitWarnings([target, ...(backupFile ? [backupFile] : [])]);
  return { changed: true, ...(backupFile ? { backupFile } : {}), check: report() };

  // 한글 레이블은 두 칸으로 계산하고 긴 키 목록은 키 사이에서만 줄을 바꾼다.
  function listKeys(label: string, names: string[]): void {
    const width = process.stdout.columns || 80;
    let line = label + ':';
    for (const [index, name] of names.entries()) {
      const entry = index === names.length - 1 ? name : name + ',';
      if (visibleWidth(line) + visibleWidth(entry) + 1 > width) {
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
    output(project.messages.setup.cancelledGeneration());
    return { changed: false, check: report() };
  }

  function outputReadOnlyInfo(): void {
    for (const problem of readOnly.fileProblems) {
      output(`${project.messages.check.fileProblem(problem.file, problem.reason)}. ${project.messages.setup.skipFileProblem()}`);
    }
    if (readOnly.files.length) output(project.messages.setup.readOnlyFiles(readOnly.files.join(', ')));
  }

  function outputGitWarnings(files: string[]): void {
    for (const warning of gitIgnoreWarnings(root, files, project.locale)) output(warning);
  }

  function setAndRecord(key: string, value: string, action?: SetupAction): void {
    const previous = document.activeValues().get(key);
    if (fields[key].protect && hasValue(previous) && previous !== value) {
      throw new Error(project.messages.setup.protectedReplacement(key));
    }
    if (previous === value) return;
    document.setValue(key, value);
    actions.set(key, action ?? { kind: hasValue(initial[key]) ? 'change' : 'add' });
  }

  function generate(key: string, confirmedNewEnvironment = false): void {
    if (fields[key].protect && hasValue(currentValues()[key])) return;
    if (fields[key].protect && !confirmedNewEnvironment) {
      throw new Error(project.messages.setup.protectedGeneration(key));
    }
    const value = fields[key].generate!();
    if (
      !hasValue(value) ||
      project.validate({ ...mergedValues(), [key]: value }).some((issue) => issue.key === key)
    ) {
      throw new Error(project.messages.setup.invalidGenerated(key));
    }
    setAndRecord(key, value, { kind: 'generate' });
  }

  async function repairInvalidValues(): Promise<void> {
    while (true) {
      const issue = project.validate(mergedValues())[0];
      if (!issue) return;
      if (!keys.includes(issue.key) || toggles.includes(issue.key) || issue.key === environment?.key) {
        throw new Error(project.messages.setup.invalidValue(issue.key, issue.message ?? issue.type));
      }
      if (fields[issue.key].protect) {
        throw new Error(project.messages.setup.protectedInvalid(issue.key));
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
      ? project.messages.setup.keepExistingHint()
      : elsewhere
        ? project.messages.setup.skipHint()
        : protectedKey && fields[key].generate
          ? project.messages.setup.protectedHint()
          : !required.has(key) && !suggested
            ? project.messages.setup.optionalHint()
            : '';
    const title = `[${project.label(key)}] ${key}`;
    const message = hint ? `${title} (${hint})` : title;
    const rule = project.rule(key);
    if (rule) output(rule);
    for (const line of project.help(key)) output(line);

    while (true) {
      if (fields[key].generate && !protectedKey) {
        const choice = await prompts.select({
          message: project.messages.setup.inputMethod(title),
          choices: [
            ...(keep ? [{ name: project.messages.setup.keepKey(), value: 'keep' }] : elsewhere ? [{ name: project.messages.setup.skip(), value: 'keep' }] : []),
            { name: project.messages.setup.generateKey(), value: 'generate' },
            { name: project.messages.setup.enterManually(), value: 'manual' },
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
        if (required.has(key) && elsewhere) choices.push({ name: project.messages.setup.skip(), value: '' });
        else if (!required.has(key)) choices.push({ name: project.messages.setup.leaveEmpty(), value: '' });
        value = await prompts.select({ message, choices });
        if (value === '' && required.has(key) && elsewhere) return;
        if (value === '' && !required.has(key)) {
          if (document.hasKey(key, 'active')) {
            for (const removed of document.commentOut([key], today, project.messages.files.commentReasonDefault(), true)) actions.set(removed, { kind: 'comment' });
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
            message: project.messages.setup.confirmProtectedGeneration(key),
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
            document.commentOut([key], today, project.messages.files.commentReasonDefault(), true);
            actions.set(key, { kind: 'comment' });
          }
          return;
        } else {
          output(project.messages.setup.requiredValue(key));
          continue;
        }
      }
      const issue = project.validate({ ...mergedValues(), [key]: value }).find((item) => item.key === key);
      if (issue) {
        if (protectedKey) {
          throw new Error(project.messages.setup.protectedInputInvalid(key));
        }
        output(project.messages.setup.retryInput(key, issue.message ?? issue.type));
        continue;
      }
      setAndRecord(key, value);
      return;
    }
  }
}
