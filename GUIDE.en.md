# envpanel guide

[한국어](GUIDE.md)

The prompts, the editor, guide output and error messages are currently in Korean only. Installation and quick start are in the [README](README.en.md).

## Commands and options

| Command | Options | Description |
| --- | --- | --- |
| `guide [KEY]` | `--env <environment>` | Prints guidance for all fields or one field. It does not read or write a file. An unregistered `KEY` is an error. |
| `setup` | `--file <path>`, `--env <environment>`, `--clean`, `--plain`, `--guide` | Configures `.env` interactively. The default for `--file` is `.env` in the current directory. |
| `check` | `--file <path>`, `--env <environment>`, `--verbose`, `--warn`, `--guide` | Checks the file for missing values and format errors. `--verbose` also prints unset fields by group. `--warn` writes the report to standard error and exits with code 0. |

Adding `--guide` to `setup` or `check` prints guidance without accessing the target file. Unknown options and `--env` or `--file` without a value are errors.

Exit codes:

- `guide` exits with 0.
- `check` exits with 0 when it passes and 1 when it fails.
- `setup` exits with 0 if the check passes after setup, and 1 otherwise. Errors, interruption, and cancellation exit with 1.
- `check --warn` always exits with 0.

When `--env` is omitted, `setup` continues with the environment value in an existing file if it is supported. Otherwise, it uses the first value in `environment.values`. `check` and `guide` use the first value. A new file records the selected environment.

## Field declarations

### EnvField

| Option | Type | Description |
| --- | --- | --- |
| `group` | `string` | Group name. If omitted, the field is placed in the `기타` (Other) group. |
| `description` | `string` | Describes the field's purpose. |
| `source` | `string` | Describes how to prepare the value and is shown as preparation guidance. |
| `docsUrl` | `string` | Issuer or documentation address shown on a separate line in guidance. |
| `required` | `boolean` or condition object | Sets whether the field is always required or required conditionally. |
| `toggle` | `string` | Display name for a feature switch. The field is treated as a true or false value. |
| `value` | `EnvValue` | Value format template. Defaults to text when omitted. |
| `unit` | `EnvUnit` | Unit for a number template. |
| `default` | `string` or function | Public default the app uses. Shown in guidance and setup screens, but never for secrets. The selected environment is passed to a function. |
| `secret` | `boolean` | Marks a value as secret. Set to `false` to disable name-based detection. |
| `generate` | `() => string` | Function that generates a missing required value. |
| `protect` | `boolean` | Marks a value such as a key needed to read existing encrypted data, so it cannot be replaced. |

### EnvConfig

| Option | Type | Description |
| --- | --- | --- |
| `fields` | `Record<string, EnvField>` | Environment variable keys and their field settings. |
| `title` | `string` | Title shown in the editor. |
| `groupHeaders` | `Record<string, string>` | Group header text used in files and guidance. |
| `environment` | `{ key, values }` | Runtime environment key and its allowed values. |
| `recommendations` | `{ when, keys, purpose }[]` | Fields recommended when a feature is enabled, but not required. |
| `validate` | `(values) => ValidationIssue[]` | Returns format validation issues. |
| `warnings` | `(values) => string[]` | Returns warnings that do not fail the check. |
| `isRetired` | `(key) => boolean` | Identifies retired keys. |

### Required conditions

- `required: true` is always required. `{ when: 'MAIL_ENABLED' }` is required when the specified feature switch is true. `when` must name a toggle field; otherwise `createEnvTool` throws an error.
- `{ env: 'production' }` or `{ env: ['staging', 'production'] }` is required in the selected environment. An `environment` configuration is required, and each value must be in `environment.values`. In TypeScript, an environment name outside the list is a compile error. Other fields may be omitted.
- Declare environment-dependent requirements with `required: { env: ... }` instead of checking them only in `validate`. This lets `setup`, `check`, and `guide` apply the same requirement.
- Keys must match `/^[A-Za-z_][A-Za-z0-9_]*$/`. They cannot start with a number. Other names are errors.
- Optional fields are written to the file only when the user chooses to set them. Put the value your app actually uses in `default`, and make the app fall back to the same default when the key is missing.

### Runtime environment

Declare `environment: { key: 'APP_ENV', values: ['local', 'production'] }`. `key` must be a key in `fields`, and `values` must not be empty. The environment key is treated as a choice field with one of the values. The selected environment is included in the values passed to `validate` and `warnings`.

### Secrets, generation, and protection

- If `secret` is omitted, a key is inferred to be secret when its name contains `SECRET`, `PASSWORD`, `TOKEN`, `PRIVATE_KEY`, `API_KEY`, or `INVOKE_URL`, ends in `_KEY`, or contains `_KEY_`. Use `secret: false` to disable name-based detection. A field with `generate` or `protect` is always secret.
- Secret values are masked while entering and on screen. Existing values are not displayed. Defaults are not suggested or shown for secrets.
- `generate` creates a value when a required field is empty. `randomSecret()` encodes 32 random bytes as Base64URL. Existing values for generated fields are kept and are replaced only when the user chooses manual entry. Use `secret: true` instead of `generate` for already issued external credentials.
- Use `protect` for values such as data encryption keys, where making a new key can make existing data unreadable. When empty, entering the existing key is the default. If input is left empty, generation requires confirming that this is a new environment in a confirmation prompt whose default is No. Existing values cannot be changed by automatic generation, additional settings, or the editor. If an existing protected key or manually entered protected key has a format error, `setup` stops without asking again.

### Validation, warnings, recommendations, and retired keys

- `validate(values)` returns format issues in the form `{ key, type, message? }[]`. If a key has both a value template error and a configured validation error, the template error takes precedence. Do not put actual passwords or keys in error or warning messages.
- `warnings(values)` returns `string[]`. Each message is displayed with `주의 — ...` (Warning — ...); it does not fail the check.
- Configure `recommendations`, for example, as `[{ when: 'MAIL_ENABLED', keys: ['FROM_NAME'], purpose: '발신자 이름 표시' }]`. If the switch is on and a key is empty, envpanel reports `발신자 이름 표시 설정 누락: FROM_NAME` (Sender name setting missing: FROM_NAME). This is a warning, not a failure, and `setup` asks whether to fill it in. `when` must be a toggle field and `keys` must exist in `fields`.
- A key present in the file but absent from `fields` is reported as a retired key when `isRetired(key)` returns true, or as a key not read by the app otherwise. Neither is a check failure.
- A check passes (`envCheckPassed`) when the file exists, no required fields are missing, and there are no format errors.

## Value templates

`value` can be `{ type: 'text' }`, `{ type: 'boolean' }`, `{ type: 'choice', options }`, `{ type: 'number', integer?, min?, max? }`, or `{ type: 'duration' }`. It defaults to text when omitted. Toggle fields are automatically boolean switches. Values other than true and false are format errors.

```js
fields: {
  MAIL_ENABLED: { toggle: 'Email delivery' },
  RETRIES: { value: { type: 'number', integer: true, min: 1, max: 8 } },
  STORE_TTL: { value: { type: 'number', integer: true, min: 1 }, unit: 'day' },
  SESSION_LENGTH: { value: { type: 'duration' } },
  LOG_LEVEL: { value: { type: 'choice', options: ['info', 'debug'] } },
},
title: 'Service settings',
```

`duration` accepts a number and a unit. It supports `ms`, `s`, `m`, `h`, `d`, `w`, `y` and longer forms such as `sec`, `min`, `hour`, and `day`. For example, `15m` and `7d` also show a human-readable duration. Choose `unit` from `'ms'`, `'s'`, `'min'`, `'h'`, `'day'`, `'KB'`, `'MB'`, and `'GB'`. Number rules include the unit in their description. Time units also show a human-readable duration.

Convert the result of Joi schema `describe()` with `valueFromJoi(description)`.

```js
const Joi = require('joi')
const { valueFromJoi } = require('envpanel')

valueFromJoi(Joi.number().port().default(8080).describe())
// { default: '8080', value: { type: 'number', integer: true, min: 0, max: 65535 } }

valueFromJoi(Joi.string().valid('info', 'debug').default('info').describe())
// { default: 'info', value: { type: 'choice', options: ['info', 'debug'] } }
```

It reads `boolean`, string choices fixed with `valid()`, number integer, minimum, maximum, positive, and port rules, and `default`. Other types return an empty object. envpanel does not load Joi; it reads only the JSON returned by `describe()`. Spread the result into a field, for example `PORT: { group: 'Server', ...valueFromJoi(portSchema.describe()) }`.

## setup behavior

### Display modes

`mode: 'auto'` is the default. The editor opens when stdin and stdout are TTYs and the terminal is at least 80×24. In a smaller window, setup displays a notice and switches to sequential prompts. Non-TTY input also uses sequential prompts. Passing the `prompts` option selects sequential prompts. `mode: 'prompts'` or `--plain` selects sequential prompts. `mode: 'editor'` requires a TTY. It opens even in a small window and displays a size notice.

### Full-screen editor

The editor shows feature switches, keys in the current group, and help on one screen. Required fields, errors, and the number of changes appear at the top. Values stay in memory until saved. Secret values are masked on screen and while editing; editing starts with an empty input. Pressing Enter with it empty keeps the existing value. An existing protected key cannot be changed. The editor does not use a mouse, and terminal text selection and copying continue to work.

| Shortcut | Action |
| --- | --- |
| Up, Down | Move between fields |
| Left, Right, Tab, Shift+Tab | Switch between the feature list and key list |
| PageUp, PageDown | Move between groups |
| Enter | Edit a value. Choose choice values from a list. |
| Space | Toggle a switch |
| Delete, Backspace | Clear a value |
| Ctrl+G, F5 | Generate a key |
| Ctrl+N, F4 | Move to the next missing required value or format error |
| Ctrl+S, F2 | Confirm saving |
| F1 | Show all shortcuts |
| Esc | Confirm exit |
| Ctrl+C, Ctrl+Q, F10 | Exit. Unsaved changes can be discarded. |

### Sequential prompts

1. Shows the target file and environment. Existing values are not displayed. Ctrl+C can cancel before saving.
2. Asks whether to use each feature switch.
3. Generates empty required fields marked for generation and prompts for the rest by group. Invalid values are requested again.
4. If a recommendation for an enabled feature is empty, asks whether to fill it in.
5. Additional settings let users choose a group and keys to fill optional values or change existing ones.
6. If retired keys exist, asks whether to comment them out. The default answer is Yes.
7. Shows a change summary and asks to save. Then prints the check result.

### File handling

- By default, existing comments, order, and unregistered keys are preserved. New files have a `# [Group name]` header for each group, or the header from `groupHeaders`.
- Retired keys and optional keys cleared of their values are moved under `# --- setup-env: <reason> (<YYYY-MM-DD>) ---` at the end of the file as comments. The reasons are `코드에서 읽지 않는 키` (Key not read by the code) and `기본값 사용` (Using the default), respectively. Cleared keys keep their names but not their values.
- `--clean` rewrites fields in group order. Comments and retired keys remain only in the original backup. Other unregistered keys are grouped under `# [기타] 사용자 설정` (Other user settings). Saving stops if a line cannot be parsed, keys are duplicated, or values differ before and after cleanup.
- When saving an existing file, envpanel backs it up as `<file>.bak-<UTC timestamp>`, for example, `.env.bak-2026-12-16T01-02-03-456Z`. It writes a temporary file in the same directory and then replaces the target. If the target changes while setup is running, it stops without overwriting it.
- New files and backups have permission `0600`. Existing file permissions and ownership are preserved, and the backup retains the original owner.
- Only regular files are handled. Symbolic links and `.env.example` are rejected. If there are no changes, the file is not written.

## Programmatic use

The package is CommonJS and can also be imported from ESM with `import { createEnvTool } from 'envpanel'`. Type declarations are included.

`createEnvTool(config)` returns `setup`, `check`, `guide`, and `cli`. All options are optional. The default target is `.env` in the current directory.

| Function | Signature and result |
| --- | --- |
| `guide` | `guide({ env?, key? })` returns an array of guidance strings (`string[]`). |
| `check` | `check({ rootDir?, file?, env? })` returns `EnvCheckResult`, with `env`, `file`, `fileExists`, `switches`, `warnings`, `validationIssues`, `missingCodeKeys`, `missingRequiredKeys`, `missingHelp`, `missingCodeKeyGroups`, `unusedKeys`, and `retiredKeys`. |
| `setup` | `setup({ rootDir?, file?, env?, clean?, mode?, prompts?, output?, terminal? })` returns `Promise<{ changed, backupFile?, check }>`. |
| `cli` | `cli(command, args = process.argv.slice(2))` prints the result and sets `process.exitCode`. command is `setup`, `check`, or `guide`. |

`prompts` is a `SetupPrompts` object with `input`, `password`, `select`, `checkbox`, and `confirm` functions. `output` is a function that prints a line, defaulting to `console.log`. `terminal` accepts editor input, output, and an abort signal as `{ stdin, stdout, signal }`.

Helper functions:

| Function | Result |
| --- | --- |
| `envCheckPassed(result)` | A `boolean` indicating whether the check passed. |
| `formatCheckReport(result, verbose?)` | Check report lines as `string[]`. |
| `randomSecret()` | A Base64URL string from 32 random bytes. |
| `parseEnvFile(text)` | An `EnvFile` that preserves comments when edited. |
| `formatValue(value)` | A representation dotenv reads back as the same value. |
| `checkValue(value, raw)` | A template format issue or `undefined`. |
| `ruleText(value, unit?)`, `valueNote(value, unit, raw)` | Format rule and value description strings. |
| `unitLabel(unit)`, `switchStates(value)` | Return the unit label and switch states. |
| `valueFromJoi(description)` | Returns `{ value?, default? }` from Joi description JSON. |

Main types: `EnvConfig`, `EnvField`, `EnvValue`, `EnvUnit`, `RequiredCondition`, `ValidationIssue`, `EnvOptions`, `SetupOptions`, `SetupPrompts`, `SetupResult`, `EnvCheckResult`, `EnvLine`, `EnvLineKind`, and `Values`.

## Development

After `pnpm install`, run `pnpm verify`. It runs typecheck, test, and build in that order. You can also run each command separately.

```sh
pnpm install
pnpm verify
pnpm typecheck
pnpm test
pnpm build
```

`pnpm build` creates JavaScript and type declarations in `dist`. Tests are in `test/` and run the editor to completion with fake terminal streams. `test/package.spec.ts` fails if `src` or `test` imports a package not declared in `package.json` or a file outside the repository.

