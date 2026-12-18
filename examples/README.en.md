# Examples

[한국어](README.md)

These examples use English configuration text and `locale: 'en'`. Copy an `env.en.cjs` file to your project as `env.cjs`, review the keys with `node env.cjs guide`, and fill in values with `node env.cjs setup`. To run an example inside this repository, first run `pnpm install` and `pnpm build` at the repository root, then run `node examples/<folder>/env.en.cjs <command>`.

| Example | Shows |
| --- | --- |
| [environments](#environments) | Required keys per runtime environment, environment-dependent defaults, and keys recommended only in production. |
| [features](#features) | Feature switches with conditional requirements, recommendations, feature bundles enabled by values, and custom validation and warnings. |
| [secrets](#secrets) | Generated secrets, protected encryption keys, and turning off name-based secret detection. |
| [nestjs](#nestjs) | Sharing the app's Joi schema and reading several env files in the same order as ConfigModule. |

## environments

[env.en.cjs](environments/env.en.cjs) selects local, staging, or production with `APP_ENV`. `CORS_ORIGINS` is required only in staging and production, and the `LOG_LEVEL` default is debug in local and info elsewhere. An empty `SENTRY_DSN` in production produces only a warning. `DATABASE_URL` contains a password, so `secret: true` masks it regardless of its name.

Output of `node env.en.cjs guide --env production`:

<!-- envpanel:output environments-guide -->

```text
Environment variable guide (production). Does not read or change .env.

[Server]
  [Environment] APP_ENV (default production)
    one of local, staging, production
    Environment
  [Optional] PORT (default 3000)
    integer between 1 and 65535
  [Optional] LOG_LEVEL (default info)
    one of debug, info, warn
  [Required in production] CORS_ORIGINS
    Comma-separated allowed origins

[Database]
  [Required] DATABASE_URL
    How to get it: Use the form postgres://user:password@host:5432/dbname.

[Monitoring]
  [Suggested in production] SENTRY_DSN
    https://docs.sentry.io/
```

With this `.env`:

<!-- envpanel:input environments-check .env -->

```dotenv
APP_ENV=production
DATABASE_URL=postgres://app:app@localhost:5432/orders
PORT=80a
```

Output of `node env.en.cjs check --env production`. A required key is missing and there is a format error, so the exit code is 1.

<!-- envpanel:output environments-check -->

```text
File .env, environment production
1 required key missing
  [Required in production] CORS_ORIGINS
    Comma-separated allowed origins
Invalid — PORT (Enter a number)
Warning — Missing settings for production error reporting: SENTRY_DSN
```

`check` and `guide` do not read `APP_ENV` from the file. Without `--env` they use the first value in `environment.values` (local), so add `--env production` when checking production settings.

## features

In [env.en.cjs](features/env.en.cjs), `MAIL_ENABLED` is the email delivery switch. When it is on, `SMTP_HOST`, `SMTP_USER`, and `SMTP_PASSWORD` become required, and an empty `MAIL_FROM_NAME` produces a warning. `S3_BUCKET`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY` form a feature bundle enabled by values instead of a switch. Once any of them has a value, the empty ones are reported. `validate` checks the bucket name format, and `warnings` flags SMTP port 25.

With this `.env`:

<!-- envpanel:input features-check .env -->

```dotenv
MAIL_ENABLED=true
SMTP_HOST=smtp.example.com
SMTP_PORT=25
S3_BUCKET=My_Bucket
```

Output of `node env.en.cjs check`. Warnings and feature bundle notices are not failures. The missing required keys and the format error make the exit code 1.

<!-- envpanel:output features-check -->

```text
File .env, Email delivery on (MAIL_ENABLED)
2 required keys missing
  [Required when MAIL_ENABLED=true] SMTP_PASSWORD
    How to get it: Create an app password in your mail provider.
  [Required when MAIL_ENABLED=true] SMTP_USER
Invalid — S3_BUCKET (Use 3–63 lowercase letters, numbers, dots, or hyphens)
Warning — Missing settings for sender name: MAIL_FROM_NAME
Warning — Cloud providers often block SMTP port 25.
Partially configured — File storage: S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY
```

## secrets

[env.en.cjs](secrets/env.en.cjs) shows four ways to handle secret values.

- `SESSION_SECRET` uses `generate: randomSecret`, so `setup` creates it when it is empty and keeps an existing value.
- `DATA_ENCRYPTION_KEY` uses `protect: true`. When it is empty, entering the existing key is the default, and a new key is generated only after you confirm that this is a new environment. `setup` does not change an existing value.
- `PAYMENT_SECRET_KEY` has `SECRET` in its name, so it is masked in input and on screen.
- `PAYMENT_CLIENT_KEY` ends with `_KEY`, so it would be treated as a secret, but it is a public key exposed to browsers, so `secret: false` turns that off.

Output of `node env.en.cjs guide`:

<!-- envpanel:output secrets-guide -->

```text
Environment variable guide. Does not read or change .env.

[Security]
  [Required] SESSION_SECRET
    Key that signs login sessions
    Generated automatically when empty. Existing values are kept.
  [Required] DATA_ENCRYPTION_KEY
    Key that encrypts stored personal data. Changing it makes existing data unreadable.
    Enter the existing key by default. When empty, a new key is generated only after you confirm this is a new environment.

[Payments]
  [Required] PAYMENT_SECRET_KEY
    How to get it: Copy it from the API keys page in your payment provider's admin console.
  [Required] PAYMENT_CLIENT_KEY
    Public key exposed to browsers
```

## nestjs

The Joi schema that a NestJS app passes to `ConfigModule` lives in [env.schema.cjs](nestjs/env.schema.cjs), and [env.en.cjs](nestjs/env.en.cjs) reads formats, defaults, and required flags from the same schema. Schema changes are reflected in `setup`, `check`, and `guide`. `valueFromJoi` does not read whether a key is required, so the example's `fromSchema` reads `flags.presence` from the `describe()` result. The app side looks like this:

```ts
// src/app.module.ts
const env = process.env.NODE_ENV ?? 'development'

ConfigModule.forRoot({
  envFilePath: [`.env.${env}.local`, `.env.${env}`],
  validationSchema: require('../env.schema.cjs'),
})
```

`defaultFiles` in `env.en.cjs` reads the same two files in the same order. When a key is in both files, the first file wins. `setup` writes only to the first file (`.env.development.local`) and only reads `.env.development`, which holds values shared by the team.

Output of `node env.en.cjs guide`. The Joi rules appear as value formats.

<!-- envpanel:output nestjs-guide -->

```text
Environment variable guide (development). Does not read or change .env.

[Server]
  [Environment] NODE_ENV (default development)
    one of development, production
  [Optional] PORT (default 3000)
    integer between 0 and 65535
  [Optional] LOG_LEVEL (default info)
    one of debug, info, warn
  [Optional] CACHE_TTL (default 60)
    integer at least 1 (in seconds)

[Database]
  [Required] DATABASE_URL
```

With these two files:

<!-- envpanel:input nestjs-check .env.development.local -->

```dotenv
DATABASE_URL=postgres://app:app@localhost:5432/app
```

<!-- envpanel:input nestjs-check .env.development -->

```dotenv
NODE_ENV=development
PORT=3001
```

Output of `node env.en.cjs check`:

<!-- envpanel:output nestjs-check -->

```text
File .env.development.local, .env.development, environment development
Required keys and formats passed
```

`node env.en.cjs scan` also finds keys read through `ConfigService` `get` and `getOrThrow` and compares them with the declaration. It assumes the app code is in `src`.
