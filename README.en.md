# envpanel

[한국어](README.md)

The prompts, the editor, guide output and error messages are currently in Korean only.

envpanel is a library for interactively filling a Node.js project's `.env` file with `setup`, checking missing values and format errors with `check`, and showing preparation instructions for each key with `guide`. Declare the key list once in code, and all three commands use the same required conditions, defaults, and format rules.

- Required fields can depend on feature switches and runtime environments.
- Fill values in a full-screen editor or through sequential prompts.
- Secret values are masked and can be generated, and existing encryption keys are protected.
- Existing comments and unregistered keys are preserved, and the original file is backed up before saving.

## Install

```sh
pnpm add -D envpanel
```

Node.js 22 or later is required. If application code calls envpanel directly, install it as a regular dependency.

## Quick start

Save the following as `env.cjs`.

```js
const { createEnvTool, randomSecret } = require('envpanel')

const tool = createEnvTool({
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

```sh
node env.cjs guide                # Guidance for every key. Does not read the file
node env.cjs guide SMTP_PASSWORD  # Guidance for one key
node env.cjs setup                # Interactive setup
node env.cjs check --verbose      # Check for missing values and format errors
node env.cjs check --missing      # Only missing required keys, on one line
node env.cjs tidy                 # Rewrite in group order, backing up the original
node env.cjs example --write      # Generate .env.example from the declaration
```

Output of `node env.cjs guide`. The tool's own text is Korean; group names, descriptions, and source text come from the configuration above.

```text
환경 변수 안내. .env를 읽거나 변경하지 않습니다.

[Server]
  [생략 가능] PORT (기본값 8080)
    HTTP port
  [필수] SESSION_SECRET
    필수값이 비어 있으면 자동 생성합니다. 기존 값은 유지합니다.

[Mail]
  [생략 가능] MAIL_ENABLED (기본값 false)
    true 또는 false
  [MAIL_ENABLED=true일 때 필수] SMTP_PASSWORD
    준비 방법: Create an app password in your mail provider's SMTP settings.
```

Register the commands as `package.json` scripts. To report missing values without blocking the development server, use `"predev": "node env.cjs check --warn"`. Because the configuration is exported with `module.exports`, other scripts can reuse it with `require('./env.cjs')`.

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

## Notes

- envpanel is not a secret storage or synchronization service. Values are written only to the specified local file, and no network requests are made.
- `check` reads only the file. It does not inspect `process.env`, and a missing file fails the check.
- `tidy` removes comments. Removed lines remain only in the original file's backup.
- There is no global executable (`bin`). Keep a script in your project as shown above.

## Contributing

Report bugs and suggestions in [GitHub issues](https://github.com/SeHyun-Kim04/envpanel/issues). `pnpm verify` must pass before a PR, and behavior changes need tests. Write interface text in Korean. Development commands are in the Development section of [GUIDE.en.md](GUIDE.en.md).

## Security and license

Report vulnerabilities through the procedure in [SECURITY.md](SECURITY.md), not through a public issue. MIT licensed. Copyright (c) MakerKSH. See [LICENSE](LICENSE).
