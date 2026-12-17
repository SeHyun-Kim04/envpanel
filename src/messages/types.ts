import type { EnvUnit } from '../types';

export type SetupAction =
  | { kind: 'add' }
  | { kind: 'change' }
  | { kind: 'generate' }
  | { kind: 'comment' }
  | { kind: 'backup' }
  | { kind: 'rename'; to: string };

export type PromptKeyAction = 'navigate' | 'select' | 'all' | 'invert' | 'submit';

export type EditorStatusCode =
  | 'editing' | 'optional' | 'default' | 'invalid' | 'empty' | 'protected'
  | 'generated' | 'suggested' | 'changed' | 'set' | 'other-file'
  | 'old-name' | 'alternate' | 'needed';

export type EditorGroupStatusCode =
  | { kind: 'error'; count: number }
  | { kind: 'left'; count: number }
  | { kind: 'partial' | 'on' | 'off' | 'done' | 'none' };

export interface Messages {
  errors: {
    unsupportedLocale(locale: string): string;
  };
  values: {
    invalidBooleanInput(): string;
    invalidChoiceInput(options: string): string;
    invalidNumber(): string;
    invalidInteger(): string;
    outsideRange(min: number, max: number): string;
    belowMinimum(min: number): string;
    aboveMaximum(max: number): string;
    invalidDuration(): string;
    booleanRule(): string;
    choiceRule(options: string): string;
    integerKind(): string;
    numberKind(): string;
    numberRangeRule(min: number, max: number, kind: string): string;
    numberMinRule(min: number, kind: string): string;
    numberMaxRule(max: number, kind: string): string;
    durationRule(): string;
    unitLabel(unit: EnvUnit): string;
    numberUnitRule(unit: EnvUnit): string;
    timePart(count: number, unit: 'day' | 'hour' | 'minute' | 'second'): string;
  };
  config: {
    environmentRequired(): string;
    unsupportedEnvironment(env: string): string;
    invalidKey(key: string): string;
    invalidAlternativeKey(key: string): string;
    selfAlternative(key: string): string;
    alternativeNotField(key: string, alternative: string): string;
    invalidOldKey(key: string): string;
    selfOldName(key: string): string;
    oldNameIsField(key: string): string;
    duplicateOldName(key: string): string;
    requiredSwitchMissing(key: string, toggle: string): string;
    requiredEnvironmentMissing(key: string): string;
    recommendationKeysMissing(): string;
    environmentRecommendationMissing(): string;
    duplicateFeatureName(name: string): string;
    featureNameOrKeysMissing(): string;
    defaultGroup(): string;
    environmentLabel(): string;
    requiredLabel(): string;
    requiredWhen(toggle: string): string;
    requiredInEnvironment(env: string): string;
    optionalRequiredInEnvironments(envs: string): string;
    optionalWithFeature(name: string): string;
    optionalForPurpose(purpose: string): string;
    recommendedInEnvironments(envs: string): string;
    optionalLabel(label?: string): string;
    howToGet(source: string): string;
    alternativeKeys(keys: string): string;
    oldNames(keys: string): string;
    generateProtected(): string;
    generateValue(): string;
    protectValue(): string;
  };
  guide: {
    unknownEnvironmentKey(key: string): string;
    title(env: string): string;
    suggestedLabel(): string;
    defaultLabel(): string;
  };
  check: {
    fileAndFiles(): string;
    filesEmpty(): string;
    defaultFilesEmpty(): string;
    recommendationMissing(purpose: string, keys: string): string;
    fileProblem(file: string, reason: 'missing' | 'directory' | 'not-file'): string;
    fileNotFound(): string;
    missingRequired(count: number, keys: string): string;
    noMissingRequired(): string;
    switchState(name: string | undefined, enabled: boolean, key: string): string;
    header(file: string, env: string, switches: string[]): string;
    passed(): string;
    missingRequiredCount(count: number): string;
    formatError(key: string, message: string): string;
    warning(message: string): string;
    partialFeature(name: string, missing: string): string;
    disabledFeatures(names: string): string;
    legacyKey(key: string, preferred: string): string;
    retiredKeys(keys: string): string;
    unusedKeys(keys: string): string;
    libraryKeys(keys: string): string;
    missingCodeCount(count: number): string;
    groupTitle(name: string): string;
    groupRequired(keys: string): string;
    groupOptional(keys: string): string;
    groupDefaults(keys: string): string;
  };
  files: {
    unreadableLine(line: number): string;
    duplicateLineKey(key: string): string;
    valuesChangedDuringCleanup(): string;
    unregisteredKeys(): string;
    invalidKey(): string;
    commentReasonUnused(): string;
    commentReasonDefault(): string;
    commentReasonMoved(): string;
    unsupportedValueFormat(): string;
  };
  storage: {
    changedDuringInput(): string;
  };
  git: {
    notIgnored(file: string): string;
  };
  tidy: {
    notRegularFile(): string;
    exampleFile(): string;
    fileNotFound(file: string): string;
    unchanged(file: string): string;
    complete(file: string): string;
    preview(file: string): string;
    renamed(key: string, preferred: string): string;
    blankRemoved(key: string, fallback?: string): string;
    retiredRemoved(keys: string): string;
    commentsRemoved(count: number): string;
    unregisteredKeys(keys: string): string;
    sortedByGroup(): string;
    backup(file: string): string;
  };
  example: {
    invalidFileName(file: string): string;
    notRegularFile(file: string): string;
    alreadyCurrent(file: string): string;
    saved(file: string): string;
    notFound(file: string): string;
    matches(file: string): string;
    differs(file: string): string;
  };
  cli: {
    unknownCommand(command: string, commands: string): string;
    unknownOption(flag: string): string;
    valueRequired(flag: string): string;
    exampleFileRepeated(): string;
    exampleWriteAndCheck(): string;
    checkMissingAndVerbose(): string;
    guideFileRepeated(): string;
    cancelled(): string;
    scanFailed(message: string): string;
    scanWarning(message: string): string;
    tidyFailed(message: string): string;
    exampleFailed(message: string): string;
    setupFailed(message: string): string;
    checkFailed(message: string): string;
    checkWarning(message: string): string;
  };
  scan: {
    pathMissing(path: string): string;
    unsupportedFile(path: string): string;
    noFiles(paths: string): string;
    emptyInclude(): string;
    invalidCall(call: string): string;
    header(include: string, fileCount: number): string;
    passed(keyCount: number): string;
    undeclaredCount(count: number): string;
    retiredCount(count: number): string;
    unknownReadsCount(count: number): string;
    unreadFilesCount(count: number): string;
    unreadFieldsCount(count: number, fields: string): string;
    locations(shown: string, extraCount: number): string;
    keyLocations(key: string, locations: string): string;
    unknownRead(file: string, line: number, text: string): string;
    unreadFile(file: string, line: number, message: string): string;
  };
  setup: {
    regularFileOnly(): string;
    exampleTarget(): string;
    terminalRequired(): string;
    unknownKeyToken(token: string): string;
    smallTerminal(cols: number, rows: number): string;
    aborted(): string;
    saved(file: string): string;
    backup(file: string): string;
    notSaved(): string;
    header(file: string, env: string, existing: boolean): string;
    hideValues(): string;
    cleanInfo(): string;
    confirmRename(key: string, preferred: string): string;
    action(action: SetupAction): string;
    alwaysRequired(): string;
    environmentRequired(env: string): string;
    conditionalRequired(key: string): string;
    confirmToggle(toggle: string, key: string): string;
    requiredCount(set: number, total: number): string;
    manualGroup(): string;
    automaticGroup(): string;
    existingKeyHint(): string;
    requiredGroup(name: string): string;
    recommendationHeading(purpose: string): string;
    fillRecommendation(purpose: string): string;
    featureHeading(name: string): string;
    fillFeature(name: string): string;
    extraSettingsPrompt(): string;
    groupPrompt(name: string): string;
    statusSet(): string;
    statusOtherFile(): string;
    statusOldName(): string;
    statusAlternate(): string;
    statusDefault(value: string): string;
    statusMissing(): string;
    retiredPrompt(keys: string): string;
    noChanges(): string;
    summaryTitle(): string;
    cleanSummary(): string;
    savePrompt(): string;
    cancelledGeneration(): string;
    skipFileProblem(): string;
    readOnlyFiles(files: string): string;
    protectedReplacement(key: string): string;
    protectedGeneration(key: string): string;
    invalidGenerated(key: string): string;
    invalidValue(key: string, message: string): string;
    protectedInvalid(key: string): string;
    keepExistingHint(): string;
    skipHint(): string;
    protectedHint(): string;
    optionalHint(): string;
    inputMethod(title: string): string;
    keepKey(): string;
    skip(): string;
    generateKey(): string;
    enterManually(): string;
    leaveEmpty(): string;
    confirmProtectedGeneration(key: string): string;
    requiredValue(key: string): string;
    protectedInputInvalid(key: string): string;
    retryInput(key: string, message: string): string;
    promptKeyAction(action: PromptKeyAction): string;
  };
  editor: {
    status(code: EditorStatusCode): string;
    groupStatus(code: EditorGroupStatusCode): string;
    toggle(enabled: boolean): string;
    smallWindow(cols: number, rows: number): string;
    existingFile(): string;
    newFile(): string;
    readOnly(count: number): string;
    defaultTitle(): string;
    groupsPane(): string;
    requiredSummary(set: number, total: number): string;
    errorsSummary(count: number): string;
    changedSummary(count: number): string;
    hotkey(key: 'Enter' | 'Space' | 'Ctrl+G' | 'Ctrl+N' | 'Ctrl+S' | 'F1' | 'Esc'): string;
    helpEntry(key: string, description: string, gap: number): string;
    keyboardHelp(): string;
    close(): string;
    save(): string;
    cancel(): string;
    saveAnyway(): string;
    goToEmpty(): string;
    goToError(): string;
    quit(): string;
    saveAndQuit(): string;
    discardAndQuit(): string;
    rename(): string;
    keep(): string;
    select(): string;
    apply(): string;
    saved(): string;
    savedBackup(original: boolean, file: string): string;
    numberOnly(): string;
    protectedKey(): string;
    invalidValue(): string;
    noIssues(): string;
    notGeneratable(): string;
    newKeyCreated(): string;
    invalidGenerated(key: string): string;
    renamed(): string;
    newEnvironmentTitle(): string;
    newEnvironmentBody(): string;
    newKeyTitle(): string;
    replaceGeneratedBody(): string;
    renameTitle(): string;
    renameCandidate(key: string, preferred: string): string;
    renameBody(): string;
    noChangesToSave(): string;
    addedChange(key: string): string;
    changedChange(key: string): string;
    removedChange(key: string): string;
    renamedChange(key: string, preferred: string): string;
    generatedNote(): string;
    suggestedNote(): string;
    more(count: number): string;
    requiredSet(set: number, total: number): string;
    retiredBackup(count: number): string;
    retiredComment(count: number): string;
    emptyComment(count: number): string;
    emptyKeys(keys: string): string;
    issue(key: string, message: string): string;
    moreErrors(count: number): string;
    saveTitle(): string;
    exitTitle(): string;
    quitBody(): string;
    changedExit(count: number): string;
    environmentTitle(): string;
    chooseKey(key: string): string;
    valueTitle(): string;
    helpMove(): string;
    helpMoveKey(): string;
    helpSwitchPane(): string;
    helpSwitchPaneKey(): string;
    helpEdit(): string;
    helpToggle(): string;
    helpClear(): string;
    helpNewKey(): string;
    helpNextEmpty(): string;
    helpReviewSave(): string;
    helpMoveGroup(): string;
    helpHelp(): string;
    helpQuit(): string;
  };
}
