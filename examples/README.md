# 예시

[English](README.en.md)

상황별 설정 예시입니다. 쓰려는 폴더의 `env.cjs`를 프로젝트 루트에 복사한 뒤 `node env.cjs guide`로 항목을 확인하고 `node env.cjs setup`으로 값을 채웁니다. 이 저장소에서 바로 실행하려면 저장소 루트에서 `pnpm install`과 `pnpm build`를 먼저 실행합니다.

각 폴더의 `env.en.cjs`는 같은 예시를 영어 문구와 `locale: 'en'`으로 설정한 파일입니다.

| 예시 | 보여 주는 것 |
| --- | --- |
| [environments](#environments) | 실행 환경별 필수 항목, 환경마다 다른 기본값, 운영에서만 권장하는 항목 |
| [features](#features) | 기능 스위치와 조건부 필수, 권장 항목, 값으로 켜지는 기능 묶음, 직접 만든 검사와 경고 |
| [secrets](#secrets) | 비밀값 자동 생성, 암호화 키 보호, 이름으로 추정한 비밀값 끄기 |
| [nestjs](#nestjs) | 앱의 Joi 스키마 공유, ConfigModule과 같은 순서로 여러 env 파일 읽기 |

## environments

[env.cjs](environments/env.cjs)는 `APP_ENV`로 local, staging, production을 고릅니다. `CORS_ORIGINS`는 staging과 production에서만 필수이고, `LOG_LEVEL` 기본값은 local에서 debug, 나머지에서 info입니다. `SENTRY_DSN`은 production에서 비어 있으면 경고만 합니다. `DATABASE_URL`은 비밀번호가 들어가므로 이름과 관계없이 `secret: true`로 가립니다.

`node env.cjs guide --env production`의 출력입니다.

<!-- envpanel:output environments-guide -->

```text
환경 변수 안내 (production). .env를 읽거나 변경하지 않습니다.

[서버]
  [실행 환경] APP_ENV (기본값 production)
    local, staging, production 중 하나
    실행 환경
  [생략 가능] PORT (기본값 3000)
    1~65535 사이의 정수
  [생략 가능] LOG_LEVEL (기본값 info)
    debug, info, warn 중 하나
  [production에서 필수] CORS_ORIGINS
    쉼표로 구분한 허용 출처

[데이터베이스]
  [필수] DATABASE_URL
    준비 방법: postgres://사용자:비밀번호@호스트:5432/DB이름 형식으로 입력하세요.

[모니터링]
  [production에서 권장] SENTRY_DSN
    https://docs.sentry.io/
```

`.env`가 다음과 같을 때

<!-- envpanel:input environments-check .env -->

```dotenv
APP_ENV=production
DATABASE_URL=postgres://app:app@localhost:5432/orders
PORT=80a
```

`node env.cjs check --env production`의 출력입니다. 필수 항목이 빠지고 형식 오류가 있어 종료 코드는 1입니다.

<!-- envpanel:output environments-check -->

```text
파일 .env, 환경 production
필수 항목 누락 1개
  [production에서 필수] CORS_ORIGINS
    쉼표로 구분한 허용 출처
형식 오류 — PORT (숫자만 입력할 수 있습니다)
주의 — 운영 오류 수집 설정 누락: SENTRY_DSN
```

`check`와 `guide`는 파일의 `APP_ENV`를 읽지 않습니다. `--env`를 생략하면 `environment.values`의 첫 값(`local`)으로 판정하므로 운영 설정을 점검할 때는 `--env production`을 붙입니다.

## features

[env.cjs](features/env.cjs)에서 `MAIL_ENABLED`는 메일 발송 스위치입니다. 켜면 `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD`가 필수가 되고, `MAIL_FROM_NAME`이 비어 있으면 경고합니다. `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`는 스위치 없이 값으로 켜지는 기능 묶음입니다. 하나라도 채우면 빈 나머지를 알려 줍니다. `validate`는 버킷 이름 형식을, `warnings`는 SMTP 25번 포트를 점검합니다.

`.env`가 다음과 같을 때

<!-- envpanel:input features-check .env -->

```dotenv
MAIL_ENABLED=true
SMTP_HOST=smtp.example.com
SMTP_PORT=25
S3_BUCKET=My_Bucket
```

`node env.cjs check`의 출력입니다. 경고와 기능 묶음 알림은 실패가 아니며, 필수 항목 누락과 형식 오류 때문에 종료 코드는 1입니다.

<!-- envpanel:output features-check -->

```text
파일 .env, 메일 발송 켜짐 (MAIL_ENABLED)
필수 항목 누락 2개
  [MAIL_ENABLED=true일 때 필수] SMTP_PASSWORD
    준비 방법: 메일 서비스에서 앱 비밀번호를 발급하세요.
  [MAIL_ENABLED=true일 때 필수] SMTP_USER
형식 오류 — S3_BUCKET (소문자, 숫자, 점, 하이픈으로 3~63자)
주의 — 발신자 이름 표시 설정 누락: MAIL_FROM_NAME
주의 — SMTP 25번 포트는 클라우드에서 막혀 있는 경우가 많습니다.
기능 일부만 설정됨 — 파일 저장: S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY
```

## secrets

[env.cjs](secrets/env.cjs)는 비밀값을 다루는 네 가지 방식을 보여 줍니다.

- `SESSION_SECRET`은 `generate: randomSecret`이라 `setup`이 비어 있을 때 만들고, 기존 값은 유지합니다.
- `DATA_ENCRYPTION_KEY`는 `protect: true`입니다. 비어 있으면 기존 키 입력이 기본이고, 새 환경임을 확인해야 새 키를 만듭니다. 기존 값은 `setup`에서 바꾸지 않습니다.
- `PAYMENT_SECRET_KEY`는 이름에 `SECRET`이 있어 입력과 화면에서 가립니다.
- `PAYMENT_CLIENT_KEY`는 이름이 `_KEY`로 끝나 비밀값으로 추정되지만, 브라우저에 공개되는 키라서 `secret: false`로 끕니다.

`node env.cjs guide`의 출력입니다.

<!-- envpanel:output secrets-guide -->

```text
환경 변수 안내. .env를 읽거나 변경하지 않습니다.

[보안]
  [필수] SESSION_SECRET
    로그인 세션 서명 키
    필수값이 비어 있으면 자동 생성합니다. 기존 값은 유지합니다.
  [필수] DATA_ENCRYPTION_KEY
    저장된 개인정보를 암호화하는 키. 바꾸면 기존 데이터를 읽지 못합니다.
    기존 키 입력이 기본입니다. 비어 있을 때 새 환경임을 확인해야 새 키를 생성합니다.

[결제]
  [필수] PAYMENT_SECRET_KEY
    준비 방법: 결제 대행사 관리자 화면의 API 키 메뉴에서 복사하세요.
  [필수] PAYMENT_CLIENT_KEY
    브라우저에 노출되는 공개 키
```

## nestjs

NestJS 앱이 `ConfigModule`에 쓰는 Joi 스키마를 [env.schema.cjs](nestjs/env.schema.cjs)에 두고, [env.cjs](nestjs/env.cjs)가 같은 스키마에서 형식, 기본값, 필수 여부를 가져옵니다. 스키마를 고치면 `setup`, `check`, `guide`에도 반영됩니다. `valueFromJoi`는 필수 여부를 읽지 않으므로 예시의 `fromSchema`가 `describe()` 결과의 `flags.presence`로 따로 읽습니다. 앱 쪽 설정은 다음과 같습니다.

```ts
// src/app.module.ts
const env = process.env.NODE_ENV ?? 'development'

ConfigModule.forRoot({
  envFilePath: [`.env.${env}.local`, `.env.${env}`],
  validationSchema: require('../env.schema.cjs'),
})
```

`env.cjs`의 `defaultFiles`도 같은 순서로 두 파일을 읽습니다. 같은 키는 앞 파일이 우선합니다. `setup`은 첫 파일(`.env.development.local`)에만 쓰고, 팀이 함께 쓰는 값을 둔 `.env.development`는 읽기만 합니다.

`node env.cjs guide`의 출력입니다. Joi 규칙이 값 형식으로 바뀐 것을 볼 수 있습니다.

<!-- envpanel:output nestjs-guide -->

```text
환경 변수 안내 (development). .env를 읽거나 변경하지 않습니다.

[서버]
  [실행 환경] NODE_ENV (기본값 development)
    development, production 중 하나
  [생략 가능] PORT (기본값 3000)
    0~65535 사이의 정수
  [생략 가능] LOG_LEVEL (기본값 info)
    debug, info, warn 중 하나
  [생략 가능] CACHE_TTL (기본값 60)
    1 이상의 정수 (초 단위)

[데이터베이스]
  [필수] DATABASE_URL
```

두 파일이 다음과 같을 때

<!-- envpanel:input nestjs-check .env.development.local -->

```dotenv
DATABASE_URL=postgres://app:app@localhost:5432/app
```

<!-- envpanel:input nestjs-check .env.development -->

```dotenv
NODE_ENV=development
PORT=3001
```

`node env.cjs check`의 출력입니다.

<!-- envpanel:output nestjs-check -->

```text
파일 .env.development.local, .env.development, 환경 development
필수 항목과 형식 검사 통과
```

`node env.cjs scan`은 `ConfigService`의 `get`, `getOrThrow`로 읽는 키도 찾아 선언과 비교합니다. 앱 코드가 `src`에 있다고 보고 읽습니다.
