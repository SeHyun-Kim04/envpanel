# envpanel 가이드

[English](GUIDE.en.md)

설치와 빠른 시작은 [README](README.md)에 있습니다.

## 명령과 옵션

| 명령 | 옵션 | 설명 |
| --- | --- | --- |
| `guide [KEY]` | `--env <환경>` | 전체 항목 또는 지정한 항목의 안내를 출력합니다. 파일을 읽거나 쓰지 않습니다. 등록되지 않은 `KEY`는 오류입니다. |
| `setup` | `--file <경로>`, `--env <환경>`, `--clean`, `--plain`, `--guide` | `.env`를 대화형으로 설정합니다. `--file`의 기본값은 현재 디렉터리의 `.env`입니다. `--file`을 여러 번 주면 첫 파일에만 쓰고 나머지는 값만 읽습니다. |
| `check` | `--file <경로>`, `--env <환경>`, `--verbose`, `--missing`, `--warn`, `--guide` | 파일을 읽어 누락과 형식 오류를 점검합니다. `--file`을 여러 번 주면 모든 파일을 합쳐 점검합니다. `--verbose`는 그룹별 미설정 항목을 추가로 출력합니다. `--missing`은 필수 항목 누락만 한 줄로 출력하고 형식 오류는 실패로 치지 않습니다. `--verbose`와 함께 쓸 수 없습니다. `--warn`은 점검 결과를 표준 오류로 출력하고 종료 코드 0으로 끝냅니다. |
| `scan` | `--verbose`, `--warn` | 소스 코드를 읽어 코드가 읽는데 선언하지 않은 키를 찾습니다. `.env`를 읽지 않습니다. `--verbose`는 코드에서 찾지 못한 선언을 추가로 출력합니다. `--warn`은 결과를 표준 오류로 출력하고 종료 코드 0으로 끝냅니다. |
| `tidy` | `--file <경로>`, `--env <환경>`, `--dry-run` | 기존 파일을 질문 없이 그룹 순서로 정리합니다. `--file`을 여러 번 주면 첫 파일만 정리하고 나머지는 값만 읽습니다. `--dry-run`은 파일을 쓰지 않고 바뀔 내용만 출력합니다. |
| `example` | `--env <환경>`, `--file <경로>`, `--write`, `--check` | 선언으로 예시 파일 내용을 만들어 출력합니다. `--write`는 파일에 저장하고 `--check`는 파일이 선언과 같은지 비교합니다. `--file`의 기본값은 현재 디렉터리의 `.env.example`입니다. |

`setup`과 `check`에 `--guide`를 붙이면 대상 파일에 접근하지 않고 안내만 출력합니다. 모르는 옵션이나 값이 없는 `--env`, `--file`은 오류입니다. `guide`에는 `--file`을 여러 번 줄 수 없습니다. `--file`을 생략하고 `defaultFiles`를 선언했으면 그 목록을 읽습니다. `scan`은 `--verbose`와 `--warn` 외의 옵션을 받지 않습니다. `tidy`와 `example`은 표에 적은 옵션만 받으며 `--guide`도 받지 않습니다. `example`에는 `--file`을 한 번만 줄 수 있고 `--write`와 `--check`를 함께 쓸 수 없습니다. 목록에 없는 명령은 `알 수 없는 명령입니다` 오류를 출력합니다.

종료 코드는 다음과 같습니다.

- `guide`는 0입니다. 등록되지 않은 `KEY`를 지정하면 1입니다.
- `check`는 통과 시 0, 실패 시 1입니다.
- `setup`은 설정을 마친 뒤 점검이 통과하면 0, 아니면 1입니다. 오류, 중단, 취소는 1입니다.
- `scan`은 선언에 없는 키나 코드가 읽는 폐기 키가 있으면 1, 없으면 0입니다. 설정 오류도 1입니다.
- `check --missing`은 필수 항목 누락과 파일 문제가 없으면 0, 있으면 1입니다. 형식 오류는 보지 않습니다.
- `tidy`는 정리했거나 바꿀 내용이 없으면 0, 오류면 1입니다.
- `example`은 출력과 `--write`가 0입니다. `--check`는 파일이 선언과 같으면 0, 다르거나 없으면 1입니다. 오류는 1입니다.
- 목록에 없는 명령은 1입니다.
- `check --warn`과 `scan --warn`은 결과와 관계없이 0입니다. 모르는 옵션 같은 사용법 오류는 1입니다.

`--env`를 생략하면 `setup`과 `tidy`는 기존 파일의 환경 값이 지원 목록에 있을 때 그 값을 이어 쓰고, 그렇지 않으면 `environment.values`의 첫 값을 사용합니다. `check`, `guide`, `example`은 첫 값을 사용합니다. 새 파일에는 선택한 환경 값을 기록합니다.

## 필드 선언

### EnvField

| 옵션 | 형식 | 설명 |
| --- | --- | --- |
| `group` | `string` | 그룹 이름입니다. 생략하면 `기타` 그룹에 넣습니다. |
| `description` | `string` | 항목의 용도입니다. |
| `source` | `string` | 값을 준비하는 방법입니다. 안내에 준비 방법으로 표시합니다. |
| `docsUrl` | `string` | 안내에 별도 줄로 표시할 발급처 또는 문서 주소입니다. |
| `required` | `boolean` 또는 조건 객체 | 항상 또는 조건에 따라 필수인지 정합니다. |
| `toggle` | `string` | 기능 스위치의 표시 이름입니다. 해당 필드는 true 또는 false 값으로 처리합니다. |
| `value` | `EnvValue` | 값 형식 템플릿입니다. 생략하면 text입니다. |
| `unit` | `EnvUnit` | 숫자 템플릿의 단위입니다. |
| `default` | `string` 또는 함수 | 앱이 쓰는 공개 기본값입니다. 안내와 setup 화면에 표시하며 비밀값에는 표시하지 않습니다. 함수에는 선택한 환경 값이 전달됩니다. |
| `secret` | `boolean` | 비밀값 여부를 지정합니다. 이름으로 추정한 값을 `false`로 끌 수 있습니다. |
| `generate` | `() => string` | 필수값이 비어 있을 때 실행할 생성 함수입니다. |
| `protect` | `boolean` | 기존 데이터를 읽는 데 필요한 키처럼 교체를 막아야 할 값에 지정합니다. |
| `alternatives` | `string[]` | 이 키 대신 쓸 수 있는 다른 키입니다. 그중 하나에 값이 있으면 이 키가 비어 있어도 채워진 것으로 봅니다. |
| `renamedFrom` | `string` 또는 `string[]` | 이 키의 옛 이름입니다. 옛 이름에만 값이 있어도 채워진 것으로 보고 새 이름을 권장합니다. |

### EnvConfig

| 옵션 | 형식 | 설명 |
| --- | --- | --- |
| `fields` | `Record<string, EnvField>` | 환경 변수 키와 필드 설정입니다. |
| `title` | `string` | 편집기 화면 제목입니다. |
| `groupHeaders` | `Record<string, string>` | 그룹별 파일 머리줄의 제목 줄과 안내에 표시할 문구입니다. 앞에 `#`를 붙이지 않아도 됩니다. |
| `environment` | `{ key, values }` | 실행 환경 키와 허용 값 목록입니다. |
| `defaultFiles` | `string[]` 또는 `(env) => string[]` | `--file`을 생략했을 때 읽을 파일 목록입니다. 함수에는 선택한 환경이 전달됩니다. |
| `recommendations` | `{ when 또는 env, keys, purpose }[]` | 기능을 켰을 때나 지정한 환경에서 권장하지만 필수는 아닌 항목입니다. |
| `features` | `{ name, keys }[]` | 값으로 켜지는 기능 묶음입니다. |
| `validate` | `(values) => ValidationIssue[]` | 값 형식 오류를 반환합니다. |
| `warnings` | `(values) => string[]` | 실패로 처리하지 않는 주의 문구를 반환합니다. |
| `isRetired` | `(key) => boolean` | 폐기된 키인지 판정합니다. |
| `isLibraryKey` | `(key) => boolean` | 앱 코드가 아니라 라이브러리가 읽는 키인지 판정합니다. |
| `scan` | `EnvScanConfig` | 코드 점검의 범위와 규칙입니다. '코드 점검'에 있습니다. |
| `locale` | `'ko'` 또는 `'en'` | 모든 출력 문구의 언어입니다. 생략하면 `'ko'`입니다. `LANG` 같은 시스템 설정으로 언어를 정하지 않습니다. 지원하지 않는 값이면 `createEnvTool`이 `Unsupported locale: <value>. Use 'ko' or 'en'.` 오류를 즉시 냅니다. `title`, `group`, `description`, `source`, `toggle`, 기능 묶음 이름, `purpose`, `validate`와 `warnings`의 문구는 번역하지 않습니다. |

### 필수 조건

- `required: true`는 항상 필수입니다. `{ when: 'MAIL_ENABLED' }`는 지정한 기능 스위치가 true일 때 필수입니다. `when`에는 toggle 필드만 지정할 수 있으며, 아니면 `createEnvTool`이 오류를 냅니다.
- `{ env: 'production' }` 또는 `{ env: ['staging', 'production'] }`는 지정한 실행 환경에서 필수입니다. `environment` 설정이 있어야 하고 값은 `environment.values` 안에 있어야 합니다. TypeScript에서는 목록 밖 환경 이름이 컴파일 오류입니다. 나머지 항목은 생략할 수 있습니다.
- 환경에 따른 필수 항목은 `validate`에서만 검사하지 말고 `required: { env: ... }`로 선언합니다. 그래야 `setup`, `check`, `guide`가 모두 필수로 처리합니다.
- 키 이름은 `/^[A-Za-z_][A-Za-z0-9_]*$/` 형식이어야 합니다. 숫자로 시작할 수 없으며, 형식이 다르면 오류입니다.
- 생략 가능 항목은 사용자가 고른 경우에만 파일에 기록합니다. `default`에는 앱이 실제로 쓰는 값을 적고, 앱도 키가 없을 때 같은 기본값을 쓰도록 처리합니다.

### 실행 환경

`environment: { key: 'APP_ENV', values: ['local', 'production'] }`로 선언합니다. `key`는 `fields`에 있는 키여야 하며 `values`는 비어 있으면 안 됩니다. 이 키는 `values` 중 하나를 고르는 선택형 필드로 처리합니다. `validate`와 `warnings`에 전달되는 값에는 선택한 환경이 반영됩니다.

### 비밀값, 생성, 보호

- `secret`을 생략하면 키 이름에 `SECRET`, `PASSWORD`, `TOKEN`, `PRIVATE_KEY`, `API_KEY`, `INVOKE_URL`이 포함되거나 `_KEY`로 끝나거나 `_KEY_`를 포함할 때 비밀값으로 추정합니다. `secret: false`로 이름 추정을 끌 수 있습니다. `generate`나 `protect`가 있으면 항상 비밀값입니다.
- 비밀값은 입력 중과 화면에서 가리며 기존 값을 표시하지 않습니다. 비밀값에는 기본값을 제안하거나 표시하지 않습니다.
- `generate`는 필수값이 비어 있을 때 값을 만듭니다. `randomSecret()`은 32바이트 난수를 Base64URL로 인코딩합니다. 생성 항목의 기존 값은 유지하며 직접 입력을 선택한 경우에만 바꿉니다. 이미 발급된 외부 자격 증명에는 `generate` 대신 `secret: true`를 사용합니다.
- `protect`는 데이터 암호화 키처럼 새 키를 만들면 기존 데이터를 읽지 못할 수 있는 값에 지정합니다. 비어 있을 때는 기존 키를 직접 입력하는 것이 기본입니다. 입력을 비우면 기본 선택이 아니요인 확인 질문에서 새 환경임을 확인해야 생성합니다. 기존 값은 자동 생성, 추가 설정, 편집기에서 바꾸지 않습니다. 순차 질문에서는 기존 키가 형식 오류면 `setup`을 중단하고, 직접 입력한 값이 형식 오류면 그 키만 다시 묻습니다.

### 검사, 경고, 추천, 폐기 키

- `validate(values)`는 `{ key, type, message? }[]` 형식의 오류를 반환합니다. 같은 키에 값 템플릿 오류와 설정한 검사 오류가 모두 있으면 템플릿 오류가 우선합니다. 오류나 경고 문구에 실제 비밀번호 또는 키를 넣지 않습니다.
- `warnings(values)`는 `string[]`을 반환합니다. 각 문구는 `주의 — ...`로 표시되며 점검 실패가 아닙니다.
- `recommendations`는 예를 들어 `[{ when: 'MAIL_ENABLED', keys: ['FROM_NAME'], purpose: '발신자 이름 표시' }]`로 설정합니다. 스위치가 켜졌는데 키가 비어 있으면 `발신자 이름 표시 설정 누락: FROM_NAME` 경고를 표시합니다. 실패는 아니며 `setup`에서 채울지 묻습니다. `when`은 toggle 필드여야 하고 `keys`는 `fields`에 있어야 합니다.
- `when` 대신 `env`를 쓰면 지정한 실행 환경에서만 권장합니다. 예를 들어 `[{ env: 'production', keys: ['SENTRY_DSN'], purpose: '운영 오류 수집' }]`은 production에서 `SENTRY_DSN`이 비어 있으면 `운영 오류 수집 설정 누락: SENTRY_DSN` 경고를 표시합니다. `env`는 문자열이나 배열이며 `environment.values` 안에 있어야 합니다. `when`과 함께 쓸 수 없습니다. 안내에는 그 환경에서 `[production에서 권장]`, 다른 환경에서 `[생략 가능 (production에서 권장)]`으로 표시합니다.
- 파일에 있지만 `fields`에 없는 키는 사용 중인 옛 이름이면 옛 이름, `isRetired(key)`가 true이면 폐기된 키, `isLibraryKey(key)`가 true이면 라이브러리가 읽는 키, 나머지는 앱에서 읽지 않는 키로 보고합니다. 모두 점검 실패가 아닙니다.
- 점검 통과 조건(`envCheckPassed`)은 읽은 파일이 하나 이상 있고, 파일 문제가 없고, 필수 항목이 빠지지 않았으며 형식 오류가 없는 것입니다. 경고, 기능 묶음, 옛 이름, 폐기된 키, 라이브러리 키는 통과 여부에 영향을 주지 않습니다. `cli`의 종료 코드도 같은 조건을 씁니다. `check --warn`은 결과와 관계없이 0입니다.
- `isLibraryKey`는 예를 들어 `(key) => /^(PG|AWS_)/.test(key) || key === 'NODE_OPTIONS'`처럼 씁니다. 해당 키는 `라이브러리가 읽는 키 — PGHOST`처럼 따로 보고합니다.

### 여러 env 파일

```js
createEnvTool({
  environment: { key: 'APP_ENV', values: ['development', 'production'] },
  defaultFiles: (env) => [`.env.${env}`, `.env.ai.${env}`],
  fields: { /* ... */ },
})
```

- 읽을 파일은 이 순서로 정합니다. `--file`(또는 `files` 옵션)을 여러 개 주면 그 목록, 하나만 주면 그 파일, 둘 다 없고 `defaultFiles`가 있으면 그 목록, 아무것도 없으면 `.env`입니다. `file`과 `files`를 함께 주거나 빈 목록을 주면 오류입니다. 같은 경로는 한 번만 읽습니다.
- 같은 키가 여러 파일에 있으면 앞 파일의 값을 씁니다. 앞 파일의 빈 값도 우선합니다. NestJS `ConfigModule.forRoot({ envFilePath: [...] })`와 같은 규칙입니다.
- `files`로 지정한 파일이 없으면 파일 문제입니다. `defaultFiles` 후보는 없어도 되지만 하나도 읽지 못하면 파일이 없는 것으로 실패합니다. `files`나 `defaultFiles`의 경로가 디렉터리처럼 일반 파일이 아니면 파일 문제입니다. 파일 문제는 `파일 문제 — .env.ai.production (디렉터리입니다)`처럼 표시하며 점검 실패입니다. 파일을 하나만 지정하면 지금처럼 없을 때 '파일이 없습니다'로 실패합니다.
- `setup`은 첫 파일에만 씁니다. 첫 파일은 없으면 새로 만듭니다. 나머지 파일은 값만 읽어 필수와 권장 판정에 씁니다. 다른 파일에 있는 값은 다시 묻지 않고 첫 파일에 옮겨 적지도 않습니다. 시작할 때 정한 파일 목록은 환경을 바꿔도 그대로입니다.

### 기능 묶음

```js
features: [
  { name: '파일 저장', keys: ['S3_BUCKET', 'S3_REGION'] },
],
```

- 스위치 키 없이 값으로 켜는 기능입니다. 묶음의 키가 모두 채워졌으면 켜짐, 아니고 키 중 하나에라도 자기 값이나 옛 이름의 값이 있으면 일부만, 아니면 꺼짐입니다. 켜짐 판정에서는 대체 키로 채워진 키도 채워진 것으로 봅니다.
- 점검에서 일부만 설정된 묶음은 `기능 일부만 설정됨 — 파일 저장: S3_REGION`, 꺼진 묶음은 `꺼진 기능 — 파일 저장`으로 알립니다. 둘 다 실패가 아닙니다.
- `setup`은 일부만 설정된 묶음의 나머지 값을 채울지 묻습니다. 꺼진 묶음은 묻지 않으며 추가 설정에서 고를 수 있습니다. 안내에는 `[생략 가능 (파일 저장 기능에 함께 필요)]`로 표시합니다.
- 같은 이름의 묶음을 두 번 선언하거나 `fields`에 없는 키를 넣으면 오류입니다.

### 대체 키와 옛 이름

```js
fields: {
  ALERT_WEBHOOK_URL: { alternatives: ['SLACK_WEBHOOK_URL'] },
  SLACK_WEBHOOK_URL: {},
  JWT_SECRET: { required: true, renamedFrom: 'JWT_KEY' },
},
```

- `alternatives`는 앱이 `process.env.A ?? process.env.B`처럼 다른 키로 대신하는 경우에 씁니다. 대체 키 중 하나에 값이 있으면 필수, 기능 묶음, 권장 판정에서 채워진 것으로 보고 `setup`도 묻지 않습니다. 대체 키는 `fields`에 선언한 다른 키여야 하며 대체 키의 대체 키는 따라가지 않습니다. 형식 검사는 각 키의 자기 값만 봅니다.
- `renamedFrom`은 키 이름을 바꾸고 옛 이름도 읽는 경우(`process.env.NEW ?? process.env.OLD`)에 씁니다. 새 이름이 비어 있고 옛 이름에 값이 있으면 채워진 것으로 보고 점검에서 `옛 이름 — JWT_KEY 대신 JWT_SECRET 권장`을 알립니다. 실패는 아닙니다. 옛 이름은 `fields`에 선언하지 않습니다.
- `setup`은 대상 파일에 값이 있는 옛 이름을 새 이름으로 바꿀지 묻습니다. 편집기는 열 때 묻습니다. 파일에 반영하는 방식은 '파일 처리'에 있습니다.
- `isRetired`가 true인 이름이라도 옛 이름으로 사용 중이면 폐기된 키로 보지 않습니다.

## 값 템플릿

`value`는 `{ type: 'text' }`, `{ type: 'boolean' }`, `{ type: 'choice', options }`, `{ type: 'number', integer?, min?, max? }`, `{ type: 'duration' }` 중 하나입니다. 생략하면 text입니다. toggle 필드는 자동으로 boolean 스위치가 되며 true와 false 외의 값은 형식 오류입니다.

```js
fields: {
  MAIL_ENABLED: { toggle: '메일 발송' },
  RETRIES: { value: { type: 'number', integer: true, min: 1, max: 8 } },
  STORE_TTL: { value: { type: 'number', integer: true, min: 1 }, unit: 'day' },
  SESSION_LENGTH: { value: { type: 'duration' } },
  LOG_LEVEL: { value: { type: 'choice', options: ['info', 'debug'] } },
},
title: '서비스 설정',
```

`duration`은 숫자와 단위를 받습니다. `ms`, `s`, `m`, `h`, `d`, `w`, `y` 및 `sec`, `min`, `hour`, `day` 같은 긴 표기를 사용할 수 있습니다. 예를 들어 `15m`와 `7d`를 입력하면 사람이 읽는 시간도 표시합니다. `unit`은 `'ms'`, `'s'`, `'min'`, `'h'`, `'day'`, `'KB'`, `'MB'`, `'GB'` 중에서 지정합니다. 숫자 규칙 문구에 단위를 붙이며 시간 단위면 사람이 읽는 시간도 표시합니다.

Joi 스키마의 `describe()` 결과는 `valueFromJoi(description)`으로 템플릿에 옮길 수 있습니다.

```js
const Joi = require('joi')
const { valueFromJoi } = require('envpanel')

valueFromJoi(Joi.number().port().default(8080).describe())
// { default: '8080', value: { type: 'number', integer: true, min: 0, max: 65535 } }

valueFromJoi(Joi.string().valid('info', 'debug').default('info').describe())
// { default: 'info', value: { type: 'choice', options: ['info', 'debug'] } }
```

`boolean`, `valid()`로 고정한 문자열 선택지, 숫자의 정수·최소·최대·양수·포트 규칙과 `default`를 읽습니다. 나머지 타입은 빈 객체를 반환합니다. envpanel은 Joi를 불러오지 않고 `describe()`의 JSON만 읽습니다. 결과는 필드 설정에 펼쳐 넣습니다. 예를 들어 `PORT: { group: '서버', ...valueFromJoi(portSchema.describe()) }`로 사용합니다.

## setup 동작

### 화면 방식

`mode: 'auto'`가 기본값입니다. stdin과 stdout이 TTY이고 터미널이 80×24 이상이면 편집기를 엽니다. 창이 작으면 안내 후 순차 질문으로 진행하고, TTY가 아니어도 순차 질문으로 진행합니다. `prompts` 옵션을 전달해도 순차 질문을 사용합니다. `mode: 'prompts'` 또는 `--plain`은 순차 질문을 선택합니다. `mode: 'editor'`는 TTY가 아니면 오류입니다. 창 크기가 작아도 편집기를 열고 크기 안내를 표시합니다.

### 전체 화면 편집기

기능 목록, 현재 그룹의 키, 도움말을 한 화면에 보여 줍니다. 위쪽에는 필수 항목, 오류, 변경 수가 표시됩니다. 값은 저장 전까지 메모리에만 있습니다. 비밀값은 화면과 편집 중 가리며, 편집은 빈 입력에서 시작합니다. 비운 채 Enter를 누르면 기존 값을 유지합니다. 보호 키는 기존 값이 있으면 바꿀 수 없습니다. 마우스를 사용하지 않으며 터미널의 글자 선택과 복사는 그대로 됩니다. 여러 파일을 읽으면 제목에 읽기 전용 파일 수를 표시합니다. 다른 파일에서 온 값은 `다른 파일`, 옛 이름이나 대체 키로 채워진 값은 `옛 이름 사용`, `대체 키 사용`으로 표시합니다. 다른 파일의 값은 스위치와 선택형의 상태만 보여 주고 대상 파일에 쓰지 않습니다. 기능 목록에는 기능 묶음 상태(`켜짐`, `일부만`, `꺼짐`)를 표시하고, 일부만 설정된 묶음의 빈 키는 `함께 필요`로 표시합니다.

![저장 확인 창. 바뀐 항목, 입력한 필수 항목 수, 비어 있는 필수 키와 빈칸으로 이동, 그래도 저장, 취소 버튼이 보입니다.](docs/images/save.svg)

`Ctrl+S`를 누르면 바뀐 항목과 비어 있는 필수 키를 보여 주고 저장할지 묻습니다.

| 단축키 | 동작 |
| --- | --- |
| 위, 아래 | 항목 이동 |
| 왼쪽, 오른쪽, Tab, Shift+Tab | 기능 목록과 키 목록 전환 |
| PageUp, PageDown | 그룹 이동 |
| Enter | 값 편집. 선택형 값은 목록에서 고릅니다. |
| Space | 스위치 전환 |
| Delete, Backspace | 값 비우기 |
| Ctrl+G, F5 | 생성 키 만들기 |
| Ctrl+N, F4 | 다음 필수 빈칸이나 형식 오류로 이동 |
| Ctrl+S, F2 | 저장 확인 |
| F1 | 전체 단축키 표시 |
| Esc | 종료 확인 |
| Ctrl+C, Ctrl+Q, F10 | 종료. 저장하지 않은 변경은 버리고 나갈 수 있습니다. |

### 순차 질문

1. 대상 파일과 환경을 보여 줍니다. 값만 읽는 파일이 있으면 함께 보여 주고, 읽지 못한 파일은 이유를 알립니다. 기존 값은 표시하지 않습니다. 저장 전까지 Ctrl+C로 취소할 수 있습니다.
2. 대상 파일에 옛 이름 키가 있으면 새 이름으로 바꿀지 묻습니다.
3. 기능 스위치마다 사용 여부를 묻습니다.
4. 비어 있는 필수값은 생성 항목이면 자동 생성하고, 나머지는 그룹별로 입력받습니다. 다른 파일, 옛 이름, 대체 키로 채워진 값은 묻지 않습니다. 형식 오류 값은 다시 묻습니다.
5. 켜진 기능이나 현재 환경의 추천 항목이 비어 있으면 채울지 묻습니다.
6. 일부만 설정된 기능 묶음이 있으면 나머지 값을 채울지 묻습니다.
7. 추가 설정에서는 그룹과 키를 골라 생략 가능한 값을 넣거나 기존 값을 바꿉니다.
8. 폐기 키가 있으면 주석 처리할지 묻습니다. 기본 응답은 예입니다.
9. 변경 요약을 보여 주고 저장을 확인합니다. 저장 뒤 점검 결과를 출력합니다.

### 파일 처리

- 기본 설정은 기존 주석, 순서, 등록하지 않은 키를 보존합니다. 새 파일은 그룹마다 구분선, 제목, 구분선 세 줄의 머리줄을 붙여 씁니다. 구분선은 `# ` 뒤에 `=` 58개이고 제목은 그룹 이름 또는 `groupHeaders`의 문구입니다. 0.1.0이 쓴 `# [그룹 이름]` 머리줄은 `tidy`나 `setup --clean`을 실행하면 새 머리줄로 바뀝니다.
- 폐기 키와 값을 비운 생략 가능 키는 파일 끝의 `# --- setup-env: <사유> (<YYYY-MM-DD>) ---` 아래에 주석 처리해 옮깁니다. 사유는 각각 `코드에서 읽지 않는 키`와 `기본값 사용`입니다. 값을 비운 키는 값 없이 키 이름만 남깁니다.
- `--clean`은 그룹별로 다시 정렬합니다. 주석과 폐기 키는 원본 백업에만 남기며, 등록되지 않은 다른 키는 `등록하지 않은 키` 머리줄 아래로 모읍니다. 해석할 수 없는 줄, 중복 키, 정리 전후 값의 차이가 있으면 저장을 중단합니다. `tidy`는 질문 없이 같은 정리를 합니다.
- 저장할 때 기존 파일을 `<파일>.bak-<UTC 시각>`으로 백업합니다. 예를 들어 `.env.bak-2026-12-16T01-02-03-456Z` 형식입니다. 같은 폴더의 임시 파일을 쓴 뒤 교체합니다. 컨테이너에 파일 하나만 마운트한 경우처럼 교체할 수 없으면 대상 파일에 직접 씁니다. 이때 백업은 컨테이너 안에 생기므로 컨테이너를 지우면 함께 사라집니다. 백업을 남기려면 폴더를 마운트하세요. 입력 중 대상 파일이 바뀌었으면 덮어쓰지 않고 중단합니다.
- 새 파일과 백업은 권한 `0600`으로 만듭니다. 기존 파일의 권한과 소유자는 유지하며 백업도 소유자를 유지합니다.
- `setup`과 `tidy`는 일반 파일만 다룹니다. 심볼릭 링크와 `.env.example`은 거부합니다. 바뀐 내용이 없으면 파일을 쓰지 않습니다.
- 값은 dotenv, docker compose `env_file`, `docker run --env-file`이 똑같이 읽을 수 있으면 따옴표 없이 씁니다. 공백, `#`, `$`, 백틱이 있거나 따옴표로 시작하는 값은 작은따옴표로 감싸고, 그 값에 작은따옴표가 있으면 큰따옴표로 감쌉니다. `$`, 큰따옴표, 역슬래시까지 있어 큰따옴표를 쓸 수 없으면 백틱으로 감싸며, 이 표기는 dotenv만 바르게 읽습니다. 한 줄로 적은 PEM과 역슬래시로 끝나는 값은 공백만으로는 감싸지 않습니다. `docker run --env-file`은 감싼 따옴표도 값으로 읽습니다. 셸의 `source`로 읽는 용도에는 맞추지 않습니다.
- 옛 이름을 새 이름으로 바꾸면 그 줄의 이름만 바꿉니다. 값과 따옴표는 그대로입니다. 새 이름 줄이 이미 있으면 그 줄에 값을 옮기고 옛 줄은 `새 이름으로 옮김` 사유로 값 없이 주석 처리합니다.
- 값만 읽는 파일은 쓰지 않습니다.
- 저장한 파일과 백업이 git 저장소 안에 있는데 git이 무시하지 않으면 `git에서 무시되지 않는 파일입니다. 커밋하지 않도록 주의하세요: <파일>`을 출력합니다. 저장은 그대로 진행합니다. git이 없거나 저장소 밖이면 확인하지 않습니다.

## 정리와 예시 파일

### tidy

`tidy`는 대상 파일을 질문 없이 `setup --clean`과 같은 방식으로 다시 씁니다.

- 옛 이름(`renamedFrom`)을 새 이름으로 바꿉니다.
- 값이 빈 생략 가능 항목을 지웁니다. 앱은 기본값을 씁니다. 값이 빈 필수 항목은 남깁니다.
- 폐기 키와 주석을 지웁니다. 주석 처리한 키 줄도 지우며, 지운 줄은 원본 백업에만 남습니다.
- 선언 순서대로 그룹을 나누고, 등록하지 않은 키는 `등록하지 않은 키` 머리줄 아래로 모읍니다.
- 해석할 수 없는 줄이나 중복 키가 있거나 정리 전후 값이 달라지면 파일을 그대로 두고 중단합니다.
- `--file`을 여러 번 주면 첫 파일만 정리합니다. 나머지 파일은 필수 조건을 판단할 때 값만 읽습니다.
- 파일이 없거나 심볼릭 링크나 `.env.example`이면 거부합니다.
- 바뀐 내용이 없으면 파일을 쓰지 않습니다. 출력에는 키 이름만 나오고 값은 나오지 않습니다.

README 빠른 시작 설정에서 `.env`가 다음과 같을 때

<!-- envpanel:input tidy-preview .env -->

```dotenv
MAIL_ENABLED=true
# 운영에서 받은 값
SMTP_PASSWORD=app-password
PORT=
NODE_OPTIONS=--max-old-space-size=4096
SESSION_SECRET=local-session-secret
```

`node env.cjs tidy --dry-run`의 출력입니다.

<!-- envpanel:output tidy-preview -->

```text
정리 미리 보기: .env (저장하지 않음)
  빈 값 제거 — PORT (기본값 8080 사용)
  주석 제거 — 1줄
  등록하지 않은 키 — NODE_OPTIONS (맨 아래로 이동)
```

`--dry-run` 없이 실행하면 첫 줄이 `정리 완료: .env`가 되고 마지막에 `원본 백업: .env.bak-<UTC 시각>`이 붙습니다. 정리한 `.env`는 다음과 같습니다.

<!-- envpanel:output tidy-result -->

```text
# ==========================================================
# 서버
# ==========================================================
SESSION_SECRET=local-session-secret

# ==========================================================
# 메일
# ==========================================================
MAIL_ENABLED=true
SMTP_PASSWORD=app-password

# ==========================================================
# 등록하지 않은 키
# ==========================================================
NODE_OPTIONS=--max-old-space-size=4096
```

### example

`example`은 선언으로 예시 파일 내용을 만듭니다. `.env`를 읽지 않으므로 값이 없어도 실행할 수 있습니다.

- 그룹마다 `tidy`와 같은 머리줄을 붙이고, 항목마다 `# [필수 조건] 설명` 주석을 붙입니다. 설명은 `guide`가 보여 주는 형식 규칙과 안내 문구입니다.
- 필수 항목과 환경 키는 활성 줄(`KEY=`)로, 생략 가능한 항목은 주석 줄(`# KEY=`)로 씁니다. 생략 가능한 항목을 빈 활성 줄로 두면 앱이 기본값 대신 빈 문자열을 읽기 때문입니다.
- 값 자리에는 공개 기본값을 씁니다. 기본값이 없거나 비밀값이면 비웁니다. 환경 키에는 선택한 환경을 씁니다.
- 필수 조건은 `--env`로 고른 환경 기준입니다.
- `--write`는 `.env.example`(또는 `--file`로 지정한 파일)에 저장합니다. 파일 이름은 `.example`로 끝나야 하며 폴더와 심볼릭 링크는 거부합니다. 내용이 같으면 쓰지 않고, 다르면 백업 없이 덮어씁니다.
- `--check`는 파일이 선언과 같은지 비교합니다. 줄 끝(LF, CRLF) 차이는 무시합니다.

README 빠른 시작 설정에서 `node env.cjs example`의 출력입니다.

<!-- envpanel:output example-quick-start -->

```text
# ==========================================================
# 서버
# ==========================================================
# [생략 가능] HTTP 포트
# PORT=8080

# [필수] 필수값이 비어 있으면 자동 생성합니다. 기존 값은 유지합니다.
SESSION_SECRET=

# ==========================================================
# 메일
# ==========================================================
# [생략 가능] true 또는 false
# MAIL_ENABLED=false

# [MAIL_ENABLED=true일 때 필수] 준비 방법: 메일 서비스의 SMTP 설정에서 앱 비밀번호를 발급하세요.
# SMTP_PASSWORD=
```

CI에서는 다음처럼 예시 파일이 선언과 같은지 확인합니다.

```yaml
- run: node env.cjs example --check
```

## 코드 점검

`scan`은 소스 코드를 읽어 코드가 읽는데 `fields`에 선언하지 않은 키를 찾습니다. `.env`를 읽지 않으므로 비밀값이 없는 CI에서도 실행할 수 있습니다. 코드를 읽는 파서가 envpanel에 들어 있어 따로 설치할 패키지는 없습니다.

```js
createEnvTool({
  fields: {
    PORT: { default: '8080' },
    MAIL_ENABLED: { toggle: '메일 발송' },
    SMTP_PASSWORD: { required: { when: 'MAIL_ENABLED' }, secret: true },
  },
  scan: { ignore: ['NODE_ENV'] },
})
```

| 옵션 | 형식 | 설명 |
| --- | --- | --- |
| `include` | `string[]` | 읽을 폴더나 파일입니다. 기본값은 `['src']`입니다. |
| `exclude` | `(file) => boolean` | 폴더에서 찾은 파일 중 더 건너뛸 파일입니다. `src/legacy/old.ts`처럼 `/`로 구분한 상대 경로를 받습니다. |
| `calls` | `string[]` | 점검 범위 밖에 있어 코드를 읽을 수 없는 함수나 메서드 중 첫 인자로 env 키 이름을 받는 것입니다. 예: `'env.get'` |
| `ignore` | `string[]` 또는 `(key) => boolean` | 선언하지 않고 읽어도 되는 키입니다. |

- 폴더에서는 `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs` 파일을 읽습니다. `node_modules`, `.`으로 시작하는 폴더, `__tests__`, `__mocks__`, `__fixtures__`, 테스트 파일(`*.spec.*`, `*.test.*`, `*.e2e-spec.*`), 타입 선언 파일(`*.d.ts`)은 건너뛰고 심볼릭 링크는 따라가지 않습니다. `include`에 직접 적은 파일과 폴더는 이 규칙에 걸려도 읽습니다. 빌드 결과 폴더가 범위에 들어가면 `exclude`로 뺍니다. 경로가 없거나 읽을 파일이 하나도 없으면 오류입니다.
- 키로 읽는 형태는 `process.env.KEY`, `process.env['KEY']`, `const { KEY } = process.env`, `'KEY' in process.env`, `import.meta.env.KEY`입니다. `import process from 'node:process'`, `globalThis.process`, `NodeJS.ProcessEnv` 타입 매개변수로 읽어도 같습니다.
- `process.env`를 다른 이름에 담거나(`const env = process.env`) 함수 인자, 객체 속성, 클래스 멤버로 넘기거나 다른 파일에서 가져와도 따라가서 읽는 곳의 키를 찾습니다. 다른 파일은 상대 경로, `tsconfig.json`과 `jsconfig.json`의 `paths`(`extends`와 `references` 포함), `package.json`의 `imports`로 찾습니다.
- 키 이름을 받아 env를 읽는 함수(`function numberEnv(key) { return process.env[key] }`)는 따로 적지 않아도 찾습니다. 키와 위치는 그 함수를 부르는 곳에서 잡습니다. 키가 상수, 객체나 배열의 값, enum, 문자열 유니온 타입, 템플릿 문자열로 정해지면 가능한 값을 모두 펼칩니다.
- NestJS `ConfigService`의 `get`, `getOrThrow`는 따로 적지 않아도 잡습니다. zod, Joi, yup, envalid, t3-env 스키마나 `ConfigModule.forRoot`의 `validationSchema`, `validate`로 env를 검증하면 스키마에 적은 키도 그 줄에서 잡습니다. Vite 설정의 `loadEnv(...)` 결과도 env로 봅니다.
- `calls`는 점검 범위 밖에 있어 코드를 읽을 수 없는 함수에만 적습니다. 항목은 점으로 이은 이름의 끝이 같으면 맞습니다. `'env.get'`은 `this.env.get('PORT')`도 잡습니다. `'get'`처럼 짧게 적으면 다른 `get` 호출도 잡습니다.
- `ConfigService`와 `calls`로 읽는 키는 첫 인자가 대문자, 숫자, 밑줄로 된 문자열일 때만 env 키로 보며 `'database.host'` 같은 설정 경로는 건너뜁니다.
- `process.env.KEY = ...` 같은 대입, `delete`, `Object.assign(process.env, ...)`, `Object.defineProperty(process.env, ...)`는 읽기로 세지 않습니다. 주석과 문자열 안의 글자는 보지 않습니다.
- 코드만 보고 키를 알 수 없는 곳은 `키를 알 수 없는 읽기`로 위치를 알립니다. 실패는 아닙니다. 키가 실행 중에 정해지는 `process.env[name]`, `process.env`를 점검 범위 밖 함수나 자식 프로세스(`spawn(cmd, args, { env: process.env })`)에 넘기는 곳, `Object.keys(process.env)`처럼 통째로 훑는 곳, 가져다 쓰는 파일이 없는 `export const env = process.env`가 여기에 들어갑니다.
- 문법 오류로 파싱하지 못한 파일은 `읽지 못한 파일`로 오류 위치와 함께 알립니다. 그 파일의 키는 찾지 못하지만 실패는 아닙니다.
- 코드가 읽는 키는 이 순서로 판정합니다. `fields`에 있으면 선언된 키, `renamedFrom`의 옛 이름이면 통과, `isRetired(key)`가 true이면 코드가 읽는 폐기 키, `isLibraryKey(key)`가 true이거나 `ignore`에 있으면 통과, 나머지는 선언에 없는 키입니다. 기본 허용 목록은 없습니다. `NODE_ENV`나 Vite의 `import.meta.env.MODE`처럼 선언하지 않는 키는 `ignore`에 적습니다.
- 코드가 읽는 폐기 키는 `isRetired`가 아직 쓰는 키를 폐기로 판정한 경우입니다. 그대로 두면 `setup`이 그 키를 주석 처리해 앱이 값을 잃습니다.
- 선언했지만 코드에서 찾지 못한 키는 `--verbose`에서 `코드에서 찾지 못한 선언`으로 알립니다. 라이브러리만 읽는 키일 수 있어 실패로 보지 않습니다.
- 통과 조건(`scanPassed`)은 선언에 없는 키와 코드가 읽는 폐기 키가 없는 것입니다. `cli`의 종료 코드도 같은 조건을 씁니다.

위 설정에서 `src`에 다음 세 파일이 있다고 합시다.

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

`node env.cjs scan --verbose`의 출력입니다. 종료 코드는 1입니다.

```text
코드 점검 src (파일 3개)
선언에 없는 키 2개
  SMTP_HOST — src/mail.ts:6
  SMTP_TIMEOUT — src/server.ts:4
키를 알 수 없는 읽기 1곳
  src/mail.ts:10 process.env[name]
코드에서 찾지 못한 선언 1개 — SMTP_PASSWORD
```

`numberEnv`는 키 이름을 받아 env를 읽는 함수라서 `SMTP_TIMEOUT`을 부르는 곳인 `src/server.ts:4`에서 잡았습니다. `setting`은 부르는 곳이 없어 키를 알 수 없으므로 `process.env[name]`을 알립니다. `--verbose`가 없으면 마지막 줄을 출력하지 않습니다.

CI에서는 `.env` 없이 다음처럼 실행합니다.

```yaml
- run: node env.cjs scan
```

## 프로그램에서 호출하기

CommonJS 패키지이며 ESM에서도 `import { createEnvTool } from 'envpanel'`로 불러올 수 있습니다. 타입 선언을 포함합니다.

`createEnvTool(config)`은 `setup`, `check`, `guide`, `scan`, `tidy`, `example`, `cli`를 반환합니다. 모든 옵션은 생략할 수 있으며 기본 대상 파일은 현재 디렉터리의 `.env`입니다. `defaultFiles`를 선언했으면 그 목록입니다.

| 함수 | 시그니처와 결과 |
| --- | --- |
| `guide` | `guide({ env?, key? })`는 안내 문자열 배열(`string[]`)을 반환합니다. |
| `check` | `check({ rootDir?, file?, files?, env? })`는 `EnvCheckResult`를 반환합니다. 결과에는 `env`, `file`, `files`, `fileExists`, `fileProblems`, `switches`, `features`, `warnings`, `validationIssues`, `missingCodeKeys`, `missingRequiredKeys`, `missingHelp`, `missingCodeKeyGroups`, `legacyKeys`, `libraryKeys`, `unusedKeys`, `retiredKeys`가 있습니다. `files`는 읽은 파일, `fileProblems`는 `{ file, reason }`(`missing`, `directory`, `not-file`), `features`는 `{ name, keys, state, missing }`(`on`, `partial`, `off`), `legacyKeys`는 `{ key, preferred }`입니다. |
| `setup` | `setup({ rootDir?, file?, files?, env?, clean?, mode?, prompts?, output?, terminal? })`는 `Promise<{ changed, backupFile?, check }>`를 반환합니다. |
| `scan` | `scan({ rootDir? })`는 `EnvScanResult`를 반환합니다. 결과에는 `include`, `fileCount`, `keys`, `undeclaredKeys`, `retiredKeys`, `unknownReads`, `unreadFiles`, `unreadFields`가 있습니다. `keys`, `undeclaredKeys`, `retiredKeys`는 `{ key, sites }`이고 `sites`는 `{ file, line }`입니다. `unknownReads`는 `{ file, line, text }`, `unreadFiles`는 `{ file, line, message }`입니다. |
| `tidy` | `tidy({ rootDir?, file?, files?, env?, dryRun? })`는 `TidyResult`를 반환합니다. 결과에는 `env`, `file`, `changed`, `written`, `backupFile`, `renamed`, `blankRemoved`, `retiredRemoved`, `commentLinesRemoved`, `unregisteredKeys`, `warnings`가 있습니다. `renamed`는 `{ key, preferred }`, `blankRemoved`는 `{ key, fallback? }`이며 파일의 값은 담지 않습니다. 대상 파일이 없거나 정리할 수 없으면 오류를 던집니다. |
| `example` | `example({ env? })`는 예시 파일 내용 문자열을 반환합니다. 파일을 읽거나 쓰지 않습니다. |
| `cli` | `cli(command, args = process.argv.slice(2))`는 결과를 출력하고 `process.exitCode`를 설정합니다. command는 `setup`, `check`, `guide`, `scan`, `tidy`, `example` 중 하나입니다. 목록에 없으면 오류를 출력하고 `process.exitCode`를 1로 둡니다. |

`prompts`는 `input`, `password`, `select`, `checkbox`, `confirm` 함수를 가진 `SetupPrompts` 객체입니다. `output`은 한 줄을 출력하는 함수이며 기본값은 `console.log`입니다. `terminal`은 편집기 입출력과 중단 신호를 받는 `{ stdin, stdout, signal }` 객체입니다.

보조 함수입니다.

| 함수 | 결과 |
| --- | --- |
| `envCheckPassed(result)` | 통과 여부인 `boolean`입니다. |
| `formatCheckReport(result, verbose?)` | 점검 보고서 줄인 `string[]`입니다. |
| `missingCheckPassed(result)` | 필수 항목 누락과 파일 문제가 없는지인 `boolean`입니다. 형식 오류는 보지 않습니다. |
| `formatMissingReport(result)` | `check --missing` 보고서 줄인 `string[]`입니다. |
| `scanPassed(result)` | 코드 점검 통과 여부인 `boolean`입니다. |
| `formatScanReport(result, verbose?)` | 코드 점검 보고서 줄인 `string[]`입니다. |
| `formatTidyReport(result)` | `tidy` 보고서 줄인 `string[]`입니다. |
| `randomSecret()` | 32바이트 난수의 Base64URL 문자열입니다. |
| `parseEnvFile(text, locale?)` | 주석을 보존해 편집하는 `EnvFile`입니다. `locale`을 생략하면 `'ko'`입니다. |
| `formatValue(value, locale?)` | dotenv가 같은 값으로 읽는 표기 문자열입니다. 지원하지 않는 형식 오류 문구의 언어를 고릅니다. |
| `checkValue(value, raw, locale?)` | 템플릿 형식 오류 또는 `undefined`입니다. `locale`을 생략하면 `'ko'`입니다. |
| `ruleText(value, unit?, locale?)`, `valueNote(value, unit, raw, locale?)` | 형식 규칙과 값 설명 문자열입니다. `locale`을 생략하면 `'ko'`입니다. |
| `unitLabel(unit, locale?)`, `switchStates(value)` | 단위 이름과 스위치 상태를 반환합니다. `unitLabel`의 `locale`을 생략하면 `'ko'`입니다. |
| `valueFromJoi(description)` | Joi 설명 JSON에서 `{ value?, default? }`를 반환합니다. |

주요 타입은 `EnvConfig`, `EnvLocale`, `EnvField`, `EnvFeature`, `EnvRecommendation`, `EnvValue`, `EnvUnit`, `RequiredCondition`, `ValidationIssue`, `EnvOptions`, `SetupOptions`, `SetupPrompts`, `SetupResult`, `TidyOptions`, `TidyResult`, `EnvCheckResult`, `EnvScanConfig`, `EnvScanResult`, `EnvCodeKey`, `EnvCodeSite`, `EnvUnknownRead`, `EnvLine`, `EnvLineKind`, `EnvKeyGroup`, `Values`입니다.

## 개발

`pnpm install` 뒤 `pnpm verify`를 실행합니다. `pnpm verify`는 typecheck, test, build 순서로 실행합니다. 개별 명령도 사용할 수 있습니다.

```sh
pnpm install
pnpm verify
pnpm typecheck
pnpm test
pnpm build
```

`pnpm build`는 `dist`에 JavaScript와 타입 선언을 만듭니다. 테스트는 `test/`에 있으며 가짜 터미널 스트림으로 편집기를 끝까지 실행합니다. `test/package.spec.ts`는 `src`와 `test`가 `package.json`에 선언하지 않은 패키지나 저장소 밖 파일을 불러오면 실패합니다.

`pnpm test`는 scan 성능 테스트(`test/scan-performance.spec.ts`)의 결과만 확인하고 걸린 시간은 판정하지 않습니다. 시간 제한까지 확인하려면 다른 작업이 CPU를 쓰지 않을 때 `pnpm test:perf`를 실행합니다.

`test/examples.spec.ts`는 README, GUIDE, examples 문서(영어판 포함)의 출력 예를 실제 출력과 비교합니다. 화면 문구를 바꾸면 해당 출력 예도 고칩니다.

화면 문구는 `src/messages/ko.ts`와 `src/messages/en.ts`에 함께 넣습니다. `src`의 다른 파일 문자열에 한글이 있으면 `test/locale.spec.ts`가 실패합니다.

한국어 그림(`docs/images/*.svg`)과 영어 그림(`docs/images/*.en.svg`)은 `pnpm screenshots`로 함께 만듭니다. 편집기 화면이 바뀌면 다시 만들어 함께 커밋합니다.

