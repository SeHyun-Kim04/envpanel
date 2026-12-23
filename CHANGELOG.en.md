# Changelog

[한국어](CHANGELOG.md)

Notable changes for each released version. Version numbers follow [Semantic Versioning](https://semver.org/).

## 0.2.1 (2026-12-24)

- Values that dotenv, docker compose `env_file`, and `docker run --env-file` read the same way are now written without quotes. Previously, values such as `https://x.io/cb?a=1&b=2` and one-line PEMs were wrapped in single quotes, which `docker run --env-file` kept as part of the value.
- When quotes are needed for a value containing a single quote, double quotes are used. Previously, the value was wrapped in backticks, which docker compose kept as part of the value.
- Values with spaces that end in a backslash, such as `C:\Program Files\`, are written without quotes. Previously, the closing quote was read as escaped, causing docker compose to reject the file.
- `example` uses the same notation. If a default contains characters such as `*`, `&`, or non-ASCII characters, `example --check` may report a difference. Regenerate it with `example --write`.
- If the target file cannot be replaced, such as when a container mounts a single file, envpanel writes directly to it. Previously, saving failed with an `EBUSY` error.
- With sequential prompts, if you enter an invalid value for a protected key (`protect`), only that key is asked for again. Previously, `setup` stopped and did not save earlier entries.
- A quoted value that ends with a backslash, such as `PASSWORD='pa$s\'`, now ends on its own line, as dotenv reads it. A value with no closing quote also ends on its line. Previously, envpanel joined the lines below into that value, so changing that key and saving deleted the keys below it.

## 0.2.0 (2026-12-20)

- The `locale` option switches interface text to English. The default is Korean, and the keyboard hints shown below sequential prompts follow this setting too. The English documents use English output and English screenshots.
- Reads several env files. Added the `files` option of `check` and `setup`, repeated `--file` options, and `defaultFiles` in the configuration. `setup` writes only to the first file.
- Added feature bundles turned on by values (`features`), environment-specific recommendations (`env` in `recommendations`), alternatives (`alternatives`), old names (`renamedFrom`), and library key classification (`isLibraryKey`).
- Added `files`, `fileProblems`, `features`, `legacyKeys`, and `libraryKeys` to the check result. When files are read through `files` or `defaultFiles`, a file problem fails the check.
- `setup` warns when the saved file or its backup is not ignored by git.
- Added the `scan` command and the `scan` configuration, which find keys that the code reads but the configuration does not declare. It follows env when it is stored under another name or passed around, and also finds keys read by functions that take a key name, by `ConfigService`, and in validation schemas.
- Added `check --missing`. It shows only missing required keys on one line and does not count format errors as failures.
- Added the `tidy` command, which rewrites an existing file in group order without prompts. It backs up the original, and `--dry-run` shows only what would change.
- Added the `example` command, which creates `.env.example` from the declaration. `--write` saves it and `--check` verifies that the file matches the declaration.
- Group headers changed from the single line `# [Group name]` to three lines: a title between two dividers. New files from `setup`, `--clean`, `tidy`, and `example` use the same format, and the header above unregistered keys was renamed (`Unregistered keys` in English output). Run `tidy` or `setup --clean` to convert older headers.
- `cli` validates the command name. An unlisted command prints an error and exits with code 1, so the command check in `env.cjs` is no longer needed.
- `createEnvTool` returns `tidy` and `example`, and the package exports `formatMissingReport`, `missingCheckPassed`, `formatTidyReport`, and the types `TidyOptions` and `TidyResult`.
- `EnvFile.rename` accepts key names that start with a lowercase letter or an underscore.
- Licensed under MIT. Version 0.1.0 was published without a license (`UNLICENSED`).
- Shortened the README and added a detailed guide (GUIDE.md). Both have English translations (README.en.md, GUIDE.en.md).
- Added examples for common cases (examples/). Tests compare the sample output in the README and examples documents with actual output.
- Added badges and an editor screenshot to the README, and a save confirmation screenshot to the GUIDE. Screenshots are generated with `pnpm screenshots`.
- Added a vulnerability reporting policy (SECURITY.md, in English).
- Added repository, issue tracker, and keyword metadata to package.json.

## 0.1.0

- First release: interactive setup (`setup`), checks (`check`), key guidance (`guide`), and the full-screen editor.
