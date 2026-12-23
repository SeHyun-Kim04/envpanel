# envpanel

[![npm](https://img.shields.io/npm/v/envpanel)](https://www.npmjs.com/package/envpanel)
[![node](https://img.shields.io/node/v/envpanel)](https://nodejs.org/)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[한국어](README.md)

Declare the `.env` keys of a Node.js project once in code, then fill in values interactively with `setup`, check for missing values and format errors with `check`, and show how to prepare each key with `guide`. Use the same declaration to reorder an existing file by group with `tidy` and create `.env.example` with `example`. All commands share the same required conditions, defaults, and format rules.

![English setup editor with group status, server keys and values, and help for the selected key.](docs/images/editor.en.svg)

## When to use it

- New team members cannot tell from `.env.example` alone which values they need or where to get them.
- Some values are required only when a feature is on or in a particular environment.
- You want to keep secrets off the screen and avoid accidentally generating a new encryption key.
- You want to see missing values and format errors before starting the development server.
- `.env.example` has drifted from the declaration, or a long-lived `.env` has collected unused keys and comments.

## Features

- **Conditional requirements**: Make a key required only when a feature switch is on or in specified runtime environments.
- **Full-screen editor**: Edit values while seeing the status of each group. Small windows and non-TTY sessions fall back to sequential prompts.
- **Secret protection**: Secrets are masked in input and on screen, values such as session keys can be generated, and existing encryption keys are never overwritten.
- **Safe saving**: `setup` keeps existing comments and unregistered keys, and backs up the original file before saving.
- **Per-key guidance**: Shows the purpose, preparation steps, and documentation link for each key. It does not read the file, so it works before any value exists.
- **English output**: Set `locale: 'en'` to use English for guidance, check reports, the editor, errors, and comments written to files. The default is Korean. envpanel does not take the language from `LANG` or other system settings.

## Install

```sh
pnpm add -D envpanel
```

Node.js 22 or later is required. With npm, run `npm install -D envpanel`. If application code calls envpanel directly, install it as a regular dependency.

## Quick start

Save the following as `env.cjs`.

<!-- envpanel:config quick-start -->

```js
const { createEnvTool, randomSecret } = require('envpanel')

const tool = createEnvTool({
  locale: 'en',
  fields: {
    PORT: { group: 'Server', default: '8080', description: 'HTTP port' },
    SESSION_SECRET: { group: 'Server', required: true, generate: randomSecret },
    MAIL_ENABLED: { group: 'Mail', toggle: 'Email delivery', default: 'false' },
    SMTP_PASSWORD: {
      group: 'Mail',
      required: { when: 'MAIL_ENABLED' },
      secret: true,
      source: "Create an app password in your mail provider's SMTP settings.",
    },
  },
  validate(values) {
    if (values.PORT && !/^\d+$/.test(values.PORT)) {
      return [{ key: 'PORT', type: 'number', message: 'Enter a port number.' }]
    }
    return []
  },
})

module.exports = tool

if (require.main === module) {
  const [command = 'setup', ...args] = process.argv.slice(2)
  void tool.cli(command, args)
}
```

Set `locale: 'en'` for English output. Without it, output is Korean.

```sh
node env.cjs guide                # Guidance for every key. Does not read the file
node env.cjs guide SMTP_PASSWORD  # Guidance for one key
node env.cjs setup                # Interactive setup
node env.cjs check --verbose      # Check for missing values and format errors
node env.cjs check --missing      # Only missing required keys, on one line
node env.cjs scan                 # Find keys the code reads but does not declare
node env.cjs tidy                 # Rewrite in group order, backing up the original
node env.cjs example --write      # Generate .env.example from the declaration
```

Output of `node env.cjs guide`:

<!-- envpanel:output quick-start-guide -->

```text
Environment variable guide. Does not read or change .env.

[Server]
  [Optional] PORT (default 8080)
    HTTP port
  [Required] SESSION_SECRET
    Generated automatically when empty. Existing values are kept.

[Mail]
  [Optional] MAIL_ENABLED (default false)
    true or false
  [Required when MAIL_ENABLED=true] SMTP_PASSWORD
    How to get it: Create an app password in your mail provider's SMTP settings.
```

`check` reports missing values and format errors. With this `.env`:

<!-- envpanel:input quick-start-check .env -->

```dotenv
PORT=80a
MAIL_ENABLED=true
```

Output of `node env.cjs check`. The exit code is 1.

<!-- envpanel:output quick-start-check -->

```text
File .env, Email delivery on (MAIL_ENABLED)
2 required keys missing
  [Required] SESSION_SECRET
    Generated automatically when empty. Existing values are kept.
  [Required when MAIL_ENABLED=true] SMTP_PASSWORD
    How to get it: Create an app password in your mail provider's SMTP settings.
Invalid — PORT (Enter a port number.)
```

To see only missing required keys, run `node env.cjs check --missing`. Format errors do not count as failures. This is the output for the same `.env`; the exit code is 1.

<!-- envpanel:output quick-start-missing -->

```text
2 required keys missing — SESSION_SECRET, SMTP_PASSWORD
```

Register the commands as `package.json` scripts. To report missing values without blocking the development server, use `"predev": "node env.cjs check --warn"`. Because the configuration is exported with `module.exports`, other scripts can reuse it with `require('./env.cjs')`.

In CI, `node env.cjs scan` catches keys that the code reads but the configuration does not declare. It reads only source code, not `.env`, so it needs no secrets. It reads `src` by default. See [GUIDE.en.md](GUIDE.en.md#code-scan) for the files it reads and the rules.

`node env.cjs tidy` rewrites an existing `.env` in the declaration's group order and removes empty optional values, comments, and retired keys. It backs up the original before saving; `--dry-run` shows only what would change. `node env.cjs example --write` creates `.env.example` from the declaration. In CI, run `node env.cjs example --check` to fail when the example file has drifted from the declaration. See [GUIDE.en.md](GUIDE.en.md#tidying-and-example-files) for output examples.

## Main field options

| Option | Description |
| --- | --- |
| `required` | Required condition: `true`, `{ when: 'SWITCH_KEY' }`, or `{ env: 'environment' }`. |
| `toggle` | Makes the field a true/false feature switch. |
| `default` | Public default the app uses. |
| `secret` | Masks input and display. Turned on automatically when the key name contains `SECRET`, `PASSWORD`, `TOKEN`, or similar words. |
| `generate` | Generates a value when a required field is empty, for example with `randomSecret`. |
| `protect` | Guards values that must not change, such as existing encryption keys. |
| `value` | Sets a value format such as number, choice, or duration. |

All options, command options and exit codes, setup behavior, file handling, and the API are in [GUIDE.en.md](GUIDE.en.md).

## Examples

[examples](examples/README.en.md) has configurations and output for common cases.

- [Environment-specific required keys and defaults](examples/README.en.md#environments)
- [Feature switches, recommendations, and feature bundles](examples/README.en.md#features)
- [Generated secrets and protected encryption keys](examples/README.en.md#secrets)
- [NestJS: sharing a Joi schema and reading several env files](examples/README.en.md#nestjs)

## Notes

- envpanel is not a secret storage or synchronization service. Values are written only to the specified local file, and no network requests are made.
- `check` reads only the file. It does not inspect `process.env`, and a missing file fails the check.
- `tidy` removes comments. Removed lines remain only in the original file's backup.
- There is no global executable (`bin`). Keep a script in your project as shown above.

## Changelog

Changes for each version are in [CHANGELOG.en.md](CHANGELOG.en.md). Before 1.0, a minor version (0.x) can change configuration or output formats, so read it before upgrading.

## Contributing

Report bugs and suggestions in [GitHub issues](https://github.com/SeHyun-Kim04/envpanel/issues). `pnpm verify` must pass before a PR, and behavior changes need tests. Add interface text to both `src/messages/ko.ts` and `src/messages/en.ts`. Development commands are in the Development section of [GUIDE.en.md](GUIDE.en.md).

## Security and license

Report vulnerabilities through the procedure in [SECURITY.md](SECURITY.md), not through a public issue. MIT licensed. Copyright (c) MakerKSH. See [LICENSE](LICENSE).
