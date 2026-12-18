import {
  envCheckPassed,
  formatCheckReport,
  formatMissingReport,
  missingCheckPassed,
  runCheck,
} from './check';
import { runExample, renderExample } from './example';
import { Project } from './project';
import { formatScanReport, runScan, scanPassed } from './scan';
import { setup } from './setup';
import { formatTidyReport, runTidy } from './tidy';
import type { TidyOptions } from './tidy';
import type { EnvConfig, EnvLocale, EnvOptions, SetupOptions } from './types';
import { isLocale, messagesFor } from './messages';
import type { Messages } from './messages/types';

export {
  envCheckPassed,
  formatCheckReport,
  formatMissingReport,
  missingCheckPassed,
  type EnvCheckResult,
} from './check';
export { EnvFile, formatValue, parseEnvFile, type EnvLine, type EnvLineKind } from './env-file';
export { randomSecret } from './project';
export { formatScanReport, scanPassed } from './scan';
export { formatTidyReport, type TidyOptions, type TidyResult } from './tidy';
export {
  checkValue,
  ruleText,
  switchStates,
  unitLabel,
  valueFromJoi,
  valueNote,
} from './values';
export type { SetupResult } from './setup';
export type * from './types';

const COMMANDS = ['setup', 'check', 'guide', 'scan', 'tidy', 'example'] as const;
type Command = (typeof COMMANDS)[number];

function isCommand(command: string): command is Command {
  return COMMANDS.includes(command as Command);
}

type ConfiguredEnvironment<TConfig> = TConfig extends {
  environment: { values: readonly (infer TEnvironment)[] };
}
  ? Extract<TEnvironment, string>
  : string;

function parseArgs(command: Command, args: string[], messages: Messages['cli']) {
  const options: EnvOptions & {
    clean?: boolean;
    warn?: boolean;
    verbose?: boolean;
    guide?: boolean;
    missing?: boolean;
    dryRun?: boolean;
    write?: boolean;
    checkFile?: boolean;
    key?: string;
    mode?: SetupOptions['mode'];
  } = {};
  const files: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (command === 'scan') {
      if (flag === '--verbose') options.verbose = true;
      else if (flag === '--warn') options.warn = true;
      else throw new Error(messages.unknownOption(flag));
      continue;
    }
    if (command === 'tidy') {
      if (flag === '--dry-run') options.dryRun = true;
      else if (flag === '--env' || flag === '--file') {
        const value = args[++index];
        if (!value || value.startsWith('--')) throw new Error(messages.valueRequired(flag));
        if (flag === '--env') options.env = value;
        else files.push(value);
      } else throw new Error(messages.unknownOption(flag));
      continue;
    }
    if (command === 'example') {
      if (flag === '--write') options.write = true;
      else if (flag === '--check') options.checkFile = true;
      else if (flag === '--env' || flag === '--file') {
        const value = args[++index];
        if (!value || value.startsWith('--')) throw new Error(messages.valueRequired(flag));
        if (flag === '--env') options.env = value;
        else files.push(value);
      } else throw new Error(messages.unknownOption(flag));
      continue;
    }
    if (flag === '--guide') options.guide = true;
    else if ((command === 'guide' || options.guide) && !flag.startsWith('-') && !options.key)
      options.key = flag;
    else if (command === 'setup' && flag === '--clean') options.clean = true;
    else if (command === 'setup' && flag === '--plain') options.mode = 'prompts';
    else if (command === 'check' && flag === '--verbose') options.verbose = true;
    else if (command === 'check' && flag === '--warn') options.warn = true;
    else if (command === 'check' && flag === '--missing') options.missing = true;
    else if (flag === '--env' || flag === '--file') {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(messages.valueRequired(flag));
      if (flag === '--env') options.env = value;
      else files.push(value);
    } else throw new Error(messages.unknownOption(flag));
  }
  if (command === 'example' && files.length > 1) {
    throw new Error(messages.exampleFileRepeated());
  }
  if (command === 'example' && options.write && options.checkFile) {
    throw new Error(messages.exampleWriteAndCheck());
  }
  if (command === 'check' && options.missing && options.verbose) {
    throw new Error(messages.checkMissingAndVerbose());
  }
  if (files.length > 1 && (command === 'guide' || options.guide)) {
    throw new Error(messages.guideFileRepeated());
  }
  if (files.length === 1) options.file = files[0];
  if (files.length > 1) options.files = files;
  return options;
}

export function createEnvTool<const TConfig extends EnvConfig>(
  config: TConfig & EnvConfig<ConfiguredEnvironment<TConfig>>,
) {
  const requestedLocale = (config as { locale?: unknown }).locale;
  if (requestedLocale !== undefined && !isLocale(requestedLocale)) {
    throw new Error(messagesFor('en').errors.unsupportedLocale(String(requestedLocale)));
  }
  const locale: EnvLocale = requestedLocale ?? 'ko';
  const messages = messagesFor(locale);
  const guide = (options: { env?: string; key?: string } = {}) =>
    new Project(config, options.env).guide(options.key);
  const check = (options: EnvOptions = {}) => runCheck(new Project(config, options.env), options);
  const scan = (options: { rootDir?: string } = {}) => runScan(new Project(config), options);
  const runSetup = (options: SetupOptions = {}) => setup(new Project(config, options.env), options);
  const tidy = (options: TidyOptions = {}) => runTidy(new Project(config, options.env), options);
  const example = (options: { env?: string } = {}) => renderExample(new Project(config, options.env));

  async function cli(command: string, args = process.argv.slice(2)): Promise<void> {
    if (!isCommand(command)) {
      console.error(messages.cli.unknownCommand(command, COMMANDS.join(', ')));
      process.exitCode = 1;
      return;
    }
    let warn = false;
    try {
      const options = parseArgs(command, args, messages.cli);
      warn = !!options.warn;
      if (command === 'scan') {
        const result = scan();
        const log = warn ? console.warn : console.log;
        for (const line of formatScanReport(result, options.verbose)) log(line);
        process.exitCode = warn || scanPassed(result) ? 0 : 1;
        return;
      }
      if (command === 'tidy') {
        const result = tidy(options);
        for (const line of formatTidyReport(result)) console.log(line);
        process.exitCode = 0;
        return;
      }
      if (command === 'example') {
        const mode = options.write ? 'write' : options.checkFile ? 'check' : 'print';
        const result = runExample(new Project(config, options.env), { file: options.file, mode });
        for (const line of result.lines) console.log(line);
        process.exitCode = result.passed ? 0 : 1;
        return;
      }
      if (command === 'guide' || options.guide) {
        console.log(guide(options).join('\n'));
        process.exitCode = 0;
        return;
      }
      const result = command === 'setup' ? (await runSetup(options)).check : check(options);
      if (command === 'check') {
        const log = warn ? console.warn : console.log;
        if (options.missing) {
          for (const line of formatMissingReport(result)) log(line);
          process.exitCode = warn || missingCheckPassed(result) ? 0 : 1;
          return;
        }
        for (const line of formatCheckReport(result, options.verbose)) log(line);
      }
      process.exitCode = warn || envCheckPassed(result) ? 0 : 1;
    } catch (error) {
      if (error instanceof Error && error.name === 'EnvSetupAborted') {
        console.log(error.message);
        process.exitCode = 1;
      } else if (error instanceof Error && error.name === 'ExitPromptError') {
        console.log(messages.cli.cancelled());
      } else if (command === 'scan') {
        const message = error instanceof Error ? error.message : String(error);
        if (warn) console.warn(messages.cli.scanWarning(message));
        else console.error(messages.cli.scanFailed(message));
      } else if (command === 'tidy') {
        const message = error instanceof Error ? error.message : String(error);
        console.error(messages.cli.tidyFailed(message));
      } else if (command === 'example') {
        const message = error instanceof Error ? error.message : String(error);
        console.error(messages.cli.exampleFailed(message));
      } else {
        const message = error instanceof Error ? error.message : String(error);
        if (warn) console.warn(messages.cli.checkWarning(message));
        else console.error(command === 'setup' ? messages.cli.setupFailed(message) : messages.cli.checkFailed(message));
      }
      process.exitCode = warn ? 0 : 1;
    }
  }

  return { setup: runSetup, check, guide, scan, tidy, example, cli };
}
