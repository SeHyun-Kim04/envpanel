# envpanel guide

[한국어](GUIDE.md)

Installation and quick start are in the [README](README.en.md).

## Commands and options

| Command | Options | Description |
| --- | --- | --- |
| `guide [KEY]` | `--env <environment>` | Prints guidance for all fields or one field. It does not read or write a file. An unregistered `KEY` is an error. |
| `setup` | `--file <path>`, `--env <environment>`, `--clean`, `--plain`, `--guide` | Configures `.env` interactively. The default for `--file` is `.env` in the current directory. Repeating `--file` writes only to the first file and reads values from the rest. |
| `check` | `--file <path>`, `--env <environment>`, `--verbose`, `--missing`, `--warn`, `--guide` | Checks the file for missing values and format errors. Repeating `--file` checks the files together. `--verbose` also prints unset fields by group. `--missing` prints only missing required keys on one line and does not count format errors as failures. It cannot be used with `--verbose`. `--warn` writes the report to standard error and exits with code 0. |
| `scan` | `--verbose`, `--warn` | Reads source code to find keys read by the code but not declared. It does not read `.env`. `--verbose` also lists declarations not found in the code. `--warn` writes the result to standard error and exits with code 0. |
| `tidy` | `--file <path>`, `--env <environment>`, `--dry-run` | Rewrites existing files in group order without prompting. Repeated `--file` options tidy only the first file and read values from the rest. `--dry-run` shows what would change without writing the file. |
| `example` | `--env <environment>`, `--file <path>`, `--write`, `--check` | Generates example file contents from the declaration and prints them. `--write` saves to a file; `--check` compares a file with the declaration. The default for `--file` is `.env.example` in the current directory. |

Adding `--guide` to `setup` or `check` prints guidance without accessing the target file. Unknown options and `--env` or `--file` without a value are errors. `guide` does not accept repeated `--file` options. If `--file` is omitted and `defaultFiles` is declared, that list is read. The `scan` command accepts no options other than `--verbose` and `--warn`. `tidy` and `example` accept only the options listed in the table and do not accept `--guide`. `example` accepts `--file` only once, and `--write` and `--check` cannot be used together. An unlisted command prints `Unknown command: <command>. Use one of <commands>.`.

Exit codes:

- `guide` exits with 0, or with 1 if `KEY` is not registered.
- `check` exits with 0 when it passes and 1 when it fails.
- `setup` exits with 0 if the check passes after setup, and 1 otherwise. Errors, interruption, and cancellation exit with 1.
- `scan` exits with 1 if it finds undeclared keys or keys read by the code that are retired, and 0 otherwise. Configuration errors also exit with 1.
- `check --missing` exits with 0 when there are no missing required keys or file problems, and 1 otherwise. It ignores format errors.
- `tidy` exits with 0 if it tidies the file or has nothing to change, and 1 on error.
- `example` exits with 0 when printing or using `--write`. With `--check`, it exits with 0 if the file matches the declaration, and 1 if it differs or is missing. Errors exit with 1.
- An unlisted command exits with 1.
- `check --warn` and `scan --warn` exit with 0 regardless of the result. Usage errors such as an unknown option exit with 1.

When `--env` is omitted, `setup` and `tidy` continue with the environment value in an existing file if it is supported. Otherwise, they use the first value in `environment.values`. `check`, `guide`, and `example` use the first value. A new file records the selected environment.

## Field declarations

### EnvField

| Option | Type | Description |
| --- | --- | --- |
| `group` | `string` | Group name. If omitted, the field is placed in the `Other` group. |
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
| `alternatives` | `string[]` | Other keys that can be used instead of this key. If any has a value, this key counts as filled when empty. |
| `renamedFrom` | `string` or `string[]` | Old names for this key. A value under an old name counts as filled and the new name is recommended. |

### EnvConfig

| Option | Type | Description |
| --- | --- | --- |
| `fields` | `Record<string, EnvField>` | Environment variable keys and their field settings. |
| `title` | `string` | Title shown in the editor. |
| `groupHeaders` | `Record<string, string>` | Title line for each group file header and text displayed in guidance. It does not need a leading `#`. |
| `environment` | `{ key, values }` | Runtime environment key and its allowed values. |
| `defaultFiles` | `string[]` or `(env) => string[]` | Files read when `--file` is omitted. A function receives the selected environment. |
| `recommendations` | `{ when or env, keys, purpose }[]` | Fields recommended when a feature is enabled or in a specified environment, but not required. |
| `features` | `{ name, keys }[]` | Feature bundles enabled by their values. |
| `validate` | `(values) => ValidationIssue[]` | Returns format validation issues. |
| `warnings` | `(values) => string[]` | Returns warnings that do not fail the check. |
| `isRetired` | `(key) => boolean` | Identifies retired keys. |
| `isLibraryKey` | `(key) => boolean` | Identifies keys read by a library rather than app code. |
| `scan` | `EnvScanConfig` | Code scan scope and rules. See Code scan. |
| `locale` | `'ko'` or `'en'` | Language for all output. Defaults to `'ko'`. The language is not taken from `LANG` or other system settings. An unsupported value makes `createEnvTool` throw `Unsupported locale: <value>. Use 'ko' or 'en'.` immediately. Configuration text such as `title`, `group`, `description`, `source`, `toggle`, feature names, `purpose`, and `validate` or `warnings` messages is not translated. |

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
- Use `protect` for values such as data encryption keys, where making a new key can make existing data unreadable. When empty, entering the existing key is the default. If input is left empty, generation requires confirming that this is a new environment in a confirmation prompt whose default is No. Existing values cannot be changed by automatic generation, additional settings, or the editor. With sequential prompts, `setup` stops if the existing key has a format error. If the key you enter has a format error, only that key is asked for again.

### Validation, warnings, recommendations, and retired keys

- `validate(values)` returns format issues in the form `{ key, type, message? }[]`. If a key has both a value template error and a configured validation error, the template error takes precedence. Do not put actual passwords or keys in error or warning messages.
- `warnings(values)` returns `string[]`. Each message is displayed with `Warning — ...`; it does not fail the check.
- Configure `recommendations`, for example, as `[{ when: 'MAIL_ENABLED', keys: ['FROM_NAME'], purpose: 'sender name' }]`. If the switch is on and a key is empty, envpanel reports `Missing settings for sender name: FROM_NAME`. This is a warning, not a failure, and `setup` asks whether to fill it in. `when` must be a toggle field and `keys` must exist in `fields`.
- Use `env` instead of `when` to recommend keys only in selected runtime environments. For example, `[{ env: 'production', keys: ['SENTRY_DSN'], purpose: 'production error reporting' }]` reports `Missing settings for production error reporting: SENTRY_DSN` when `SENTRY_DSN` is empty in production. `env` can be a string or an array, and each value must be in `environment.values`. It cannot be used with `when`. Guidance shows `[Suggested in production]` in that environment and `[Optional (suggested in production)]` in other environments.
- A key present in a file but absent from `fields` is reported as an old name when it is in use, as a retired key when `isRetired(key)` returns true, as a library key when `isLibraryKey(key)` returns true, or as a key not read by the app otherwise. None of these are check failures.
- A check passes (`envCheckPassed`) when at least one file was read, there are no file problems, no required fields are missing, and there are no format errors. Warnings, feature bundles, old names, retired keys, and library keys do not affect whether it passes. The `cli` exit code uses the same conditions. `check --warn` always exits with 0.
- For example, use `isLibraryKey` as `(key) => /^(PG|AWS_)/.test(key) || key === 'NODE_OPTIONS'`. These keys are reported separately as `Keys read by libraries — PGHOST`.

### Multiple env files

```js
createEnvTool({
  environment: { key: 'APP_ENV', values: ['development', 'production'] },
  defaultFiles: (env) => [`.env.${env}`, `.env.ai.${env}`],
  fields: { /* ... */ },
})
```

- Files are selected in this order: multiple `--file` options (or the `files` option), a single `--file` option, `defaultFiles` when neither is given, or `.env` when nothing is declared. Specifying both `file` and `files`, or an empty list, is an error. The same path is read only once.
- When a key appears in multiple files, the first file's value wins, including an empty value. This is the same rule as NestJS `ConfigModule.forRoot({ envFilePath: [...] })`.
- A missing file specified with `files` is a file problem. `defaultFiles` candidates may be missing, but the check fails as having no files if none can be read. A directory or other non-regular file in `files` or `defaultFiles` is a file problem. Problems are reported as `File problem — .env.ai.production (is a directory)` and fail the check. A single missing file fails with `File not found. Create it with setup.`
- `setup` writes only to the first file, creating it if needed. The remaining files are read only and used to determine requirements and recommendations. Values from other files are not asked for again or copied into the first file. The file list selected at startup stays the same if the environment changes.

### Feature bundles

```js
features: [
  { name: 'File storage', keys: ['S3_BUCKET', 'S3_REGION'] },
],
```

- These features are enabled by values rather than a switch key. A bundle is on when all its keys are filled. Otherwise it is partial when at least one key has a value of its own or under an old name, and off when none does. Keys filled through alternatives count as filled only for the on state.
- Checks report partial bundles as `Partially configured — File storage: S3_REGION`, and off bundles as `Disabled features — File storage`. Neither is a failure.
- `setup` asks whether to fill the remaining keys in a partial bundle. It does not ask about off bundles; users can choose them in additional settings. Guidance shows `[Optional (required with the File storage feature)]`.
- Declaring a bundle name twice or using a key absent from `fields` is an error.

### Alternatives and old names

```js
fields: {
  ALERT_WEBHOOK_URL: { alternatives: ['SLACK_WEBHOOK_URL'] },
  SLACK_WEBHOOK_URL: {},
  JWT_SECRET: { required: true, renamedFrom: 'JWT_KEY' },
},
```

- Use `alternatives` when the app falls back to another key, as in `process.env.A ?? process.env.B`. If any alternative has a value, the key counts as filled for required, feature bundle, and recommendation checks, and `setup` does not ask for it. An alternative must be another key declared in `fields`; alternatives of an alternative are not followed. Format validation checks each key's own value.
- Use `renamedFrom` when a key has been renamed and the app still reads the old name, as in `process.env.NEW ?? process.env.OLD`. If the new name is empty and the old name has a value, it counts as filled and checks report `Old name — JWT_KEY; use JWT_SECRET instead`. This is not a failure. Do not declare old names in `fields`.
- `setup` asks whether to rename an old name with a value in the target file. The editor asks when it opens. See File handling for how the change is written.
- A name is not treated as retired while it is in use as an old name, even when `isRetired` returns true.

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

The editor shows the `Groups` list, keys in the current group, and help on one screen. Required fields, errors, and the number of changes appear at the top. Values stay in memory until saved. Secret values are masked on screen and while editing; editing starts with an empty input. Pressing Enter with it empty keeps the existing value. An existing protected key cannot be changed. The editor does not use a mouse, and terminal text selection and copying continue to work. When multiple files are read, the title shows the number of read-only files. Values from another file show `Other file`; values filled through an old name or alternative show `Old name` or `Alternate`. Values from another file show only the state of switches and choice fields and are not written to the target file. The `Groups` list shows bundle states as `On`, `Partial`, and `Off`; missing keys in a partial bundle show `Needed`.

Field status labels are `Set`, `Empty`, `Invalid`, `Changed`, `Generated`, `Suggested`, `Protected`, `Editing`, `Other file`, `Old name`, `Alternate`, `Needed`, `Optional`, and `Default`.

![English save confirmation dialog listing changed keys, required keys set, empty keys, and save actions.](docs/images/save.en.svg)

Pressing `Ctrl+S` shows the changed keys and empty required keys and asks whether to save.

| Shortcut | Action |
| --- | --- |
| Up, Down | Move between fields |
| Left, Right, Tab, Shift+Tab | Switch between the `Groups` list and key list |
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

1. Shows the target file and environment. It also shows files read only and gives the reason for files it could not read, such as `File problem — <path> (not found)`. Existing values are not displayed. Ctrl+C can cancel before saving.
2. If the target file has keys under old names, asks whether to rename them.
3. Asks whether to use each feature switch.
4. Generates empty required fields marked for generation and prompts for the rest by group. It does not ask for values filled by another file, an old name, or an alternative. Invalid values are requested again.
5. If a recommendation for an enabled feature or the current environment is empty, asks whether to fill it in.
6. If any feature bundle is partial, asks whether to fill its remaining values.
7. Additional settings let users choose a group and keys to fill optional values or change existing ones.
8. If retired keys exist, asks whether to comment them out. The default answer is Yes.
9. Shows a change summary and asks to save. Then prints the check result.

### File handling

- By default, existing comments, order, and unregistered keys are preserved. New files have a three-line header for each group: divider, title, divider. The divider is `# ` followed by 58 `=` characters, and the title is the group name or the text from `groupHeaders`. The `# [Group name]` headers written by 0.1.0 are replaced with the new header when you run `tidy` or `setup --clean`.
- Retired keys and optional keys cleared of their values are moved under `# --- setup-env: <reason> (<YYYY-MM-DD>) ---` at the end of the file as comments. The reasons are `not read by the app` and `using default`, respectively. Cleared keys keep their names but not their values.
- `--clean` rewrites fields in group order. Comments and retired keys remain only in the original backup. Other unregistered keys are grouped under an `Unregistered keys` header. `tidy` performs the same cleanup without prompting. Saving stops if a line cannot be parsed, keys are duplicated, or values differ before and after cleanup.
- When saving an existing file, envpanel backs it up as `<file>.bak-<UTC timestamp>`, for example, `.env.bak-2026-12-16T01-02-03-456Z`. It writes a temporary file in the same directory and then replaces the target. If the target cannot be replaced, such as when a container mounts a single file, envpanel writes directly to the target. In this case, the backup is created inside the container and is removed when the container is deleted. Mount a directory to keep the backup. If the target changes while setup is running, it stops without overwriting it.
- New files and backups have permission `0600`. Existing file permissions and ownership are preserved, and the backup retains the original owner.
- `setup` and `tidy` handle only regular files. Symbolic links and `.env.example` are rejected. If there are no changes, the file is not written.
- Values are written without quotes when dotenv, docker compose `env_file`, and `docker run --env-file` read them the same way. Values containing spaces, `#`, `$`, or backticks, or starting with a quote, are wrapped in single quotes. If such a value contains a single quote, it is wrapped in double quotes. If it also contains `$`, a double quote, or a backslash, it is wrapped in backticks; only dotenv reads this notation correctly. Spaces alone do not cause quoting in one-line PEMs or in values that end in a backslash. `docker run --env-file` keeps wrapping quotes as part of the value. This format is not intended for files read with the shell's `source` command.
- Renaming an old name changes only the key name on that line. Its value and quotes stay the same. If a line for the new name already exists, its value is filled and the old line is commented out without its value under the reason `moved to new name`.
- Files read only are never written.
- After saving, if the target file or backup is inside a git repository and git does not ignore it, envpanel prints `File is not ignored by git. Make sure not to commit it: <file>`. Saving continues. The check is skipped if git is unavailable or the file is outside a repository.

## Tidying and example files

### tidy

`tidy` rewrites the target file without prompting, using the same method as `setup --clean`.

- Renames old names (`renamedFrom`) to their new names.
- Removes optional fields with empty values. The app uses the default. Empty required fields are kept.
- Removes retired keys and comments, including commented-out key lines. Removed lines remain only in the original backup.
- Groups keys in declaration order and collects unregistered keys under an `Unregistered keys` header.
- If a line cannot be parsed, a key is duplicated, or a value differs before and after tidying, it leaves the file unchanged and stops.
- Repeated `--file` options tidy only the first file. The other files are read only for values used to determine required fields.
- Missing files, symbolic links, and `.env.example` are rejected.
- If there are no changes, the file is not written. Reports show key names but never values.

With the README quick start configuration and this `.env`:

<!-- envpanel:input tidy-preview .env -->

```dotenv
MAIL_ENABLED=true
# Value from the ops team
SMTP_PASSWORD=app-password
PORT=
NODE_OPTIONS=--max-old-space-size=4096
SESSION_SECRET=local-session-secret
```

Output of `node env.cjs tidy --dry-run`:

<!-- envpanel:output tidy-preview -->

```text
Tidy preview: .env (not saved)
  Removed empty value — PORT (using default 8080)
  Removed comments — 1 line
  Unregistered keys — NODE_OPTIONS (moved to the end)
```

Without `--dry-run`, the first line is `Tidied: .env` and the last line is `Original backup: .env.bak-<UTC timestamp>`. The tidied `.env` is:

<!-- envpanel:output tidy-result -->

```text
# ==========================================================
# Server
# ==========================================================
SESSION_SECRET=local-session-secret

# ==========================================================
# Mail
# ==========================================================
MAIL_ENABLED=true
SMTP_PASSWORD=app-password

# ==========================================================
# Unregistered keys
# ==========================================================
NODE_OPTIONS=--max-old-space-size=4096
```

### example

`example` generates example file contents from the declaration. It does not read `.env`, so it works even when no values exist.

- It adds the same headers as `tidy` for each group, and a `# [required condition] description` comment for each field. The descriptions are the format rules and guidance shown by `guide`.
- Required fields and the environment key use active lines (`KEY=`); optional fields use commented lines (`# KEY=`). An empty active line for an optional field makes the app read an empty string instead of using its default.
- Public defaults are used as values. Values are left empty when there is no default or when the field is secret. The selected environment is used for the environment key.
- Required conditions are evaluated for the environment selected by `--env`.
- `--write` saves to `.env.example` or a file specified by `--file`. The filename must end in `.example`; directories and symbolic links are rejected. If the contents match, the file is not written; otherwise it is overwritten without a backup.
- `--check` compares the file with the declaration. Line ending differences (LF and CRLF) are ignored.

Output of `node env.cjs example` with the README quick start configuration:

<!-- envpanel:output example-quick-start -->

```text
# ==========================================================
# Server
# ==========================================================
# [Optional] HTTP port
# PORT=8080

# [Required] Generated automatically when empty. Existing values are kept.
SESSION_SECRET=

# ==========================================================
# Mail
# ==========================================================
# [Optional] true or false
# MAIL_ENABLED=false

# [Required when MAIL_ENABLED=true] How to get it: Create an app password in your mail provider's SMTP settings.
# SMTP_PASSWORD=
```

In CI, check that the example file matches the declaration:

```yaml
- run: node env.cjs example --check
```

## Code scan

`scan` reads source code to find keys read by the code but not declared in `fields`. It does not read `.env`, so it can run in CI without secrets. The parser it uses ships with envpanel, so there is nothing else to install.

```js
createEnvTool({
  locale: 'en',
  fields: {
    PORT: { default: '8080' },
    MAIL_ENABLED: { toggle: 'Email delivery' },
    SMTP_PASSWORD: { required: { when: 'MAIL_ENABLED' }, secret: true },
  },
  scan: { ignore: ['NODE_ENV'] },
})
```

| Option | Type | Description |
| --- | --- | --- |
| `include` | `string[]` | Folders or files to read. Defaults to `['src']`. |
| `exclude` | `(file) => boolean` | Additional files to skip from folders. Receives a relative path with `/` separators, such as `src/legacy/old.ts`. |
| `calls` | `string[]` | Functions or methods outside the scanned code whose first argument is an env key name. For example, `'env.get'`. |
| `ignore` | `string[]` or `(key) => boolean` | Keys that may be read without being declared. |

- Folders are scanned for `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, and `.cjs` files. It skips `node_modules`, folders beginning with `.`, `__tests__`, `__mocks__`, `__fixtures__`, test files (`*.spec.*`, `*.test.*`, `*.e2e-spec.*`), and declaration files (`*.d.ts`); symbolic links are not followed. Files and folders listed directly in `include` are read even when these rules would skip them. Exclude build output folders that fall within the scan scope. A missing path or a scan with no files to read is an error.
- Recognized key reads are `process.env.KEY`, `process.env['KEY']`, `const { KEY } = process.env`, `'KEY' in process.env`, and `import.meta.env.KEY`. Reads through `import process from 'node:process'`, `globalThis.process`, or a parameter typed `NodeJS.ProcessEnv` count the same way.
- When `process.env` is stored under another name (`const env = process.env`), passed as a function argument, object property, or class member, or imported from another file, the scan follows it and finds the keys where it is read. Other files are found through relative paths, `paths` in `tsconfig.json` and `jsconfig.json` (including `extends` and `references`), and `imports` in `package.json`.
- Functions that take a key name and read env, such as `function numberEnv(key) { return process.env[key] }`, are found without configuration. The key and its location are taken from each call site. When a key comes from a constant, an object or array value, an enum, a string union type, or a template string, every possible value is listed.
- NestJS `ConfigService` `get` and `getOrThrow` calls are found without configuration. When env is validated with a zod, Joi, yup, envalid, or t3-env schema, or with `validationSchema` or `validate` in `ConfigModule.forRoot`, the keys in the schema are found on their schema lines. The result of Vite's `loadEnv(...)` also counts as env.
- List a function in `calls` only when its code is outside the scanned files. An entry matches when the dotted name ends with that entry. `'env.get'` also matches `this.env.get('PORT')`. A short entry such as `'get'` also matches other `get` calls.
- For `ConfigService` and `calls`, the first argument counts as an env key only when it is a string made of uppercase letters, digits, and underscores; settings paths such as `'database.host'` are skipped.
- Assignments such as `process.env.KEY = ...`, `delete`, `Object.assign(process.env, ...)`, and `Object.defineProperty(process.env, ...)` do not count as reads. Text in comments and strings is ignored.
- Places where the key cannot be determined from the code are reported with their locations as reads with an unknown key. They do not fail the scan. Examples are `process.env[name]` with a key decided at run time, passing `process.env` to a function outside the scanned code or to a child process (`spawn(cmd, args, { env: process.env })`), walking all of it as in `Object.keys(process.env)`, and `export const env = process.env` with no file importing it.
- Files that cannot be parsed because of a syntax error are reported as files that could not be read, with the error location. Keys in those files are not found, but they do not fail the scan.
- Keys read by the code are classified in this order: keys in `fields` are declared; old names in `renamedFrom` pass; keys for which `isRetired(key)` is true are retired keys read by the code; keys for which `isLibraryKey(key)` is true or which appear in `ignore` pass; the remaining keys are undeclared. There is no default allowlist. Add undeclared keys such as `NODE_ENV` or Vite's `import.meta.env.MODE` to `ignore`.
- A retired key read by the code is one that `isRetired` classifies as retired even though the code still uses it. If it stays retired, `setup` comments it out and the app loses its value.
- Declarations that are not found in code are listed as `declarations not found in code` with `--verbose`. They may be read only by a library, so they do not fail the scan.
- `scanPassed` passes when there are no undeclared keys and no retired keys read by the code. The `cli` exit code uses the same conditions.

Suppose `src` has these three files for the configuration above.

`src/env.ts`

```ts
export function numberEnv(key: string, fallback: number) {
  return Number(process.env[key] ?? fallback)
}
```

`src/mail.ts`

```ts
export function mailEnabled() {
  return process.env.MAIL_ENABLED === 'true'
}

export function smtpHost() {
  return process.env.SMTP_HOST
}

export function setting(name: string) {
  return process.env[name]
}
```

`src/server.ts`

```ts
import { numberEnv } from './env'

const port = Number(process.env.PORT ?? 8080)
const timeout = numberEnv('SMTP_TIMEOUT', 30)
if (process.env.NODE_ENV !== 'production') console.log(port, timeout)
```

Output of `node env.cjs scan --verbose`. The exit code is 1.

```text
Code scan src (3 files)
2 undeclared keys
  SMTP_HOST — src/mail.ts:6
  SMTP_TIMEOUT — src/server.ts:4
1 read with an unknown key
  src/mail.ts:10 process.env[name]
1 declaration not found in code — SMTP_PASSWORD
```

`numberEnv` takes a key name and reads env, so `SMTP_TIMEOUT` is found at its call site, `src/server.ts:4`. `setting` has no callers, so its key is unknown and `process.env[name]` is reported. Without `--verbose`, the last line is omitted.

In CI, run this without a `.env` file:

```yaml
- run: node env.cjs scan
```

## Programmatic use

The package is CommonJS and can also be imported from ESM with `import { createEnvTool } from 'envpanel'`. Type declarations are included.

`createEnvTool(config)` returns `setup`, `check`, `guide`, `scan`, `tidy`, `example`, and `cli`. All options are optional. The default target is `.env` in the current directory, or the `defaultFiles` list when declared.

| Function | Signature and result |
| --- | --- |
| `guide` | `guide({ env?, key? })` returns an array of guidance strings (`string[]`). |
| `check` | `check({ rootDir?, file?, files?, env? })` returns `EnvCheckResult`, with `env`, `file`, `files`, `fileExists`, `fileProblems`, `switches`, `features`, `warnings`, `validationIssues`, `missingCodeKeys`, `missingRequiredKeys`, `missingHelp`, `missingCodeKeyGroups`, `legacyKeys`, `libraryKeys`, `unusedKeys`, and `retiredKeys`. `files` lists files read; `fileProblems` has `{ file, reason }` (`missing`, `directory`, `not-file`); `features` has `{ name, keys, state, missing }` (`on`, `partial`, `off`); and `legacyKeys` has `{ key, preferred }`. |
| `setup` | `setup({ rootDir?, file?, files?, env?, clean?, mode?, prompts?, output?, terminal? })` returns `Promise<{ changed, backupFile?, check }>`. |
| `scan` | `scan({ rootDir? })` returns `EnvScanResult`. It has `include`, `fileCount`, `keys`, `undeclaredKeys`, `retiredKeys`, `unknownReads`, `unreadFiles`, and `unreadFields`. `keys`, `undeclaredKeys`, and `retiredKeys` have `{ key, sites }`, where `sites` have `{ file, line }`. `unknownReads` have `{ file, line, text }`, and `unreadFiles` have `{ file, line, message }`. |
| `tidy` | `tidy({ rootDir?, file?, files?, env?, dryRun? })` returns `TidyResult`, with `env`, `file`, `changed`, `written`, `backupFile`, `renamed`, `blankRemoved`, `retiredRemoved`, `commentLinesRemoved`, `unregisteredKeys`, and `warnings`. `renamed` has `{ key, preferred }`; `blankRemoved` has `{ key, fallback? }`. It contains no file values. It throws if the target is missing or cannot be tidied. |
| `example` | `example({ env? })` returns the example file contents as a string. It does not read or write files. |
| `cli` | `cli(command, args = process.argv.slice(2))` prints the result and sets `process.exitCode`. command is `setup`, `check`, `guide`, `scan`, `tidy`, or `example`. An unlisted command prints an error and sets `process.exitCode` to 1. |

`prompts` is a `SetupPrompts` object with `input`, `password`, `select`, `checkbox`, and `confirm` functions. `output` is a function that prints a line, defaulting to `console.log`. `terminal` accepts editor input, output, and an abort signal as `{ stdin, stdout, signal }`.

Helper functions:

| Function | Result |
| --- | --- |
| `envCheckPassed(result)` | A `boolean` indicating whether the check passed. |
| `formatCheckReport(result, verbose?)` | Check report lines as `string[]`. |
| `missingCheckPassed(result)` | A `boolean` indicating there are no missing required keys or file problems. It ignores format errors. |
| `formatMissingReport(result)` | `check --missing` report lines as `string[]`. |
| `scanPassed(result)` | A `boolean` indicating whether the code scan passed. |
| `formatScanReport(result, verbose?)` | Code scan report lines as `string[]`. |
| `formatTidyReport(result)` | `tidy` report lines as `string[]`. |
| `randomSecret()` | A Base64URL string from 32 random bytes. |
| `parseEnvFile(text, locale?)` | An `EnvFile` that preserves comments when edited. `locale` defaults to `'ko'`. |
| `formatValue(value, locale?)` | A representation dotenv reads back as the same value. `locale` selects the unsupported-format error language. |
| `checkValue(value, raw, locale?)` | A template format issue or `undefined`. `locale` defaults to `'ko'`. |
| `ruleText(value, unit?, locale?)`, `valueNote(value, unit, raw, locale?)` | Format rule and value description strings. `locale` defaults to `'ko'`. |
| `unitLabel(unit, locale?)`, `switchStates(value)` | Return the unit label and switch states. `locale` defaults to `'ko'` for `unitLabel`. |
| `valueFromJoi(description)` | Returns `{ value?, default? }` from Joi description JSON. |

Main types: `EnvConfig`, `EnvLocale`, `EnvField`, `EnvFeature`, `EnvRecommendation`, `EnvValue`, `EnvUnit`, `RequiredCondition`, `ValidationIssue`, `EnvOptions`, `SetupOptions`, `SetupPrompts`, `SetupResult`, `TidyOptions`, `TidyResult`, `EnvCheckResult`, `EnvScanConfig`, `EnvScanResult`, `EnvCodeKey`, `EnvCodeSite`, `EnvUnknownRead`, `EnvLine`, `EnvLineKind`, `EnvKeyGroup`, and `Values`.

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

`pnpm test` checks only the results of the scan performance tests (`test/scan-performance.spec.ts`), not how long they take. To enforce the time limits as well, run `pnpm test:perf` while nothing else is using the CPU.

`test/examples.spec.ts` compares the sample output in the READMEs, GUIDEs, and examples documents, including the English versions, with actual output. When you change interface text, update that sample output too.

Interface text goes in both `src/messages/ko.ts` and `src/messages/en.ts`. `test/locale.spec.ts` fails if a string literal elsewhere in `src` contains Hangul.

The Korean screenshots (`docs/images/*.svg`) and English screenshots (`docs/images/*.en.svg`) are generated together with `pnpm screenshots`. Regenerate them when the editor screen changes.

