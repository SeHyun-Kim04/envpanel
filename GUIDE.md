# envpanel 가이드

[English](GUIDE.en.md)

설치와 빠른 시작은 [README](README.md)에 있습니다.

## 명령과 옵션

| 명령 | 옵션 | 설명 |
| --- | --- | --- |
| `guide [KEY]` | `--env <환경>` | 전체 항목 또는 지정한 항목의 안내를 출력합니다. 파일을 읽거나 쓰지 않습니다. 등록되지 않은 `KEY`는 오류입니다. |
| `setup` | `--file <경로>`, `--env <환경>`, `--clean`, `--plain`, `--guide` | `.env`를 대화형으로 설정합니다. `--file`의 기본값은 현재 디렉터리의 `.env`입니다. |
| `check` | `--file <경로>`, `--env <환경>`, `--verbose`, `--warn`, `--guide` | 파일을 읽어 누락과 형식 오류를 점검합니다. `--verbose`는 그룹별 미설정 항목을 추가로 출력합니다. `--warn`은 점검 결과를 표준 오류로 출력하고 종료 코드 0으로 끝냅니다. |

`setup`과 `check`에 `--guide`를 붙이면 대상 파일에 접근하지 않고 안내만 출력합니다. 모르는 옵션이나 값이 없는 `--env`, `--file`은 오류입니다.

종료 코드는 다음과 같습니다.

- `guide`는 0입니다.
- `check`는 통과 시 0, 실패 시 1입니다.
- `setup`은 설정을 마친 뒤 점검이 통과하면 0, 아니면 1입니다. 오류, 중단, 취소는 1입니다.
- `check --warn`은 점검 결과와 관계없이 0입니다.

`--env`를 생략하면 `setup`은 기존 파일의 환경 값이 지원 목록에 있을 때 그 값을 이어 쓰고, 그렇지 않으면 `environment.values`의 첫 값을 사용합니다. `check`와 `guide`는 첫 값을 사용합니다. 새 파일에는 선택한 환경 값을 기록합니다.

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

### EnvConfig

| 옵션 | 형식 | 설명 |
| --- | --- | --- |
| `fields` | `Record<string, EnvField>` | 환경 변수 키와 필드 설정입니다. |
| `title` | `string` | 편집기 화면 제목입니다. |
| `groupHeaders` | `Record<string, string>` | 그룹별 파일 머리줄과 안내에 표시할 문구입니다. |
| `environment` | `{ key, values }` | 실행 환경 키와 허용 값 목록입니다. |
| `recommendations` | `{ when, keys, purpose }[]` | 기능 사용 시 권장하지만 필수는 아닌 항목입니다. |
| `validate` | `(values) => ValidationIssue[]` | 값 형식 오류를 반환합니다. |
| `warnings` | `(values) => string[]` | 실패로 처리하지 않는 주의 문구를 반환합니다. |
| `isRetired` | `(key) => boolean` | 폐기된 키인지 판정합니다. |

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
- `protect`는 데이터 암호화 키처럼 새 키를 만들면 기존 데이터를 읽지 못할 수 있는 값에 지정합니다. 비어 있을 때는 기존 키를 직접 입력하는 것이 기본입니다. 입력을 비우면 기본 선택이 아니요인 확인 질문에서 새 환경임을 확인해야 생성합니다. 기존 값은 자동 생성, 추가 설정, 편집기에서 바꾸지 않습니다. 기존 키나 직접 입력한 보호 키가 형식 오류면 다시 묻지 않고 `setup`을 중단합니다.

### 검사, 경고, 추천, 폐기 키

- `validate(values)`는 `{ key, type, message? }[]` 형식의 오류를 반환합니다. 같은 키에 값 템플릿 오류와 설정한 검사 오류가 모두 있으면 템플릿 오류가 우선합니다. 오류나 경고 문구에 실제 비밀번호 또는 키를 넣지 않습니다.
- `warnings(values)`는 `string[]`을 반환합니다. 각 문구는 `주의 — ...`로 표시되며 점검 실패가 아닙니다.
- `recommendations`는 예를 들어 `[{ when: 'MAIL_ENABLED', keys: ['FROM_NAME'], purpose: '발신자 이름 표시' }]`로 설정합니다. 스위치가 켜졌는데 키가 비어 있으면 `발신자 이름 표시 설정 누락: FROM_NAME` 경고를 표시합니다. 실패는 아니며 `setup`에서 채울지 묻습니다. `when`은 toggle 필드여야 하고 `keys`는 `fields`에 있어야 합니다.
- 파일에 있지만 `fields`에 없는 키는 `isRetired(key)`가 true이면 폐기된 키, 아니면 앱에서 읽지 않는 키로 보고합니다. 둘 다 점검 실패가 아닙니다.
- 점검 통과 조건(`envCheckPassed`)은 파일이 있고 필수 항목이 빠지지 않았으며 형식 오류가 없는 것입니다.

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

기능 목록, 현재 그룹의 키, 도움말을 한 화면에 보여 줍니다. 위쪽에는 필수 항목, 오류, 변경 수가 표시됩니다. 값은 저장 전까지 메모리에만 있습니다. 비밀값은 화면과 편집 중 가리며, 편집은 빈 입력에서 시작합니다. 비운 채 Enter를 누르면 기존 값을 유지합니다. 보호 키는 기존 값이 있으면 바꿀 수 없습니다. 마우스를 사용하지 않으며 터미널의 글자 선택과 복사는 그대로 됩니다.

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

1. 대상 파일과 환경을 보여 줍니다. 기존 값은 표시하지 않습니다. 저장 전까지 Ctrl+C로 취소할 수 있습니다.
2. 기능 스위치마다 사용 여부를 묻습니다.
3. 비어 있는 필수값은 생성 항목이면 자동 생성하고, 나머지는 그룹별로 입력받습니다. 형식 오류 값은 다시 묻습니다.
4. 켜진 기능의 추천 항목이 비어 있으면 채울지 묻습니다.
5. 추가 설정에서는 그룹과 키를 골라 생략 가능한 값을 넣거나 기존 값을 바꿉니다.
6. 폐기 키가 있으면 주석 처리할지 묻습니다. 기본 응답은 예입니다.
7. 변경 요약을 보여 주고 저장을 확인합니다. 저장 뒤 점검 결과를 출력합니다.

### 파일 처리

- 기본 설정은 기존 주석, 순서, 등록하지 않은 키를 보존합니다. 새 파일은 그룹마다 `# [그룹 이름]` 또는 `groupHeaders`의 머리줄을 붙여 씁니다.
- 폐기 키와 값을 비운 생략 가능 키는 파일 끝의 `# --- setup-env: <사유> (<YYYY-MM-DD>) ---` 아래에 주석 처리해 옮깁니다. 사유는 각각 `코드에서 읽지 않는 키`와 `기본값 사용`입니다. 값을 비운 키는 값 없이 키 이름만 남깁니다.
- `--clean`은 그룹별로 다시 정렬합니다. 주석과 폐기 키는 원본 백업에만 남기며, 등록되지 않은 다른 키는 `# [기타] 사용자 설정` 아래로 모읍니다. 해석할 수 없는 줄, 중복 키, 정리 전후 값의 차이가 있으면 저장을 중단합니다.
- 저장할 때 기존 파일을 `<파일>.bak-<UTC 시각>`으로 백업합니다. 예를 들어 `.env.bak-2026-12-16T01-02-03-456Z` 형식입니다. 같은 폴더의 임시 파일을 쓴 뒤 교체합니다. 입력 중 대상 파일이 바뀌었으면 덮어쓰지 않고 중단합니다.
- 새 파일과 백업은 권한 `0600`으로 만듭니다. 기존 파일의 권한과 소유자는 유지하며 백업도 소유자를 유지합니다.
- 일반 파일만 다룹니다. 심볼릭 링크와 `.env.example`은 거부합니다. 바뀐 내용이 없으면 파일을 쓰지 않습니다.

## 프로그램에서 호출하기

CommonJS 패키지이며 ESM에서도 `import { createEnvTool } from 'envpanel'`로 불러올 수 있습니다. 타입 선언을 포함합니다.

`createEnvTool(config)`은 `setup`, `check`, `guide`, `cli`를 반환합니다. 모든 옵션은 생략할 수 있으며 기본 대상 파일은 현재 디렉터리의 `.env`입니다.

| 함수 | 시그니처와 결과 |
| --- | --- |
| `guide` | `guide({ env?, key? })`는 안내 문자열 배열(`string[]`)을 반환합니다. |
| `check` | `check({ rootDir?, file?, env? })`는 `EnvCheckResult`를 반환합니다. 결과에는 `env`, `file`, `fileExists`, `switches`, `warnings`, `validationIssues`, `missingCodeKeys`, `missingRequiredKeys`, `missingHelp`, `missingCodeKeyGroups`, `unusedKeys`, `retiredKeys`가 있습니다. |
| `setup` | `setup({ rootDir?, file?, env?, clean?, mode?, prompts?, output?, terminal? })`는 `Promise<{ changed, backupFile?, check }>`를 반환합니다. |
| `cli` | `cli(command, args = process.argv.slice(2))`는 결과를 출력하고 `process.exitCode`를 설정합니다. command는 `setup`, `check`, `guide` 중 하나입니다. |

`prompts`는 `input`, `password`, `select`, `checkbox`, `confirm` 함수를 가진 `SetupPrompts` 객체입니다. `output`은 한 줄을 출력하는 함수이며 기본값은 `console.log`입니다. `terminal`은 편집기 입출력과 중단 신호를 받는 `{ stdin, stdout, signal }` 객체입니다.

보조 함수입니다.

| 함수 | 결과 |
| --- | --- |
| `envCheckPassed(result)` | 통과 여부인 `boolean`입니다. |
| `formatCheckReport(result, verbose?)` | 점검 보고서 줄인 `string[]`입니다. |
| `randomSecret()` | 32바이트 난수의 Base64URL 문자열입니다. |
| `parseEnvFile(text)` | 주석을 보존해 편집하는 `EnvFile`입니다. |
| `formatValue(value)` | dotenv가 같은 값으로 읽는 표기 문자열입니다. |
| `checkValue(value, raw)` | 템플릿 형식 오류 또는 `undefined`입니다. |
| `ruleText(value, unit?)`, `valueNote(value, unit, raw)` | 형식 규칙과 값 설명 문자열입니다. |
| `unitLabel(unit)`, `switchStates(value)` | 단위 이름과 스위치 상태를 반환합니다. |
| `valueFromJoi(description)` | Joi 설명 JSON에서 `{ value?, default? }`를 반환합니다. |

주요 타입은 `EnvConfig`, `EnvField`, `EnvValue`, `EnvUnit`, `RequiredCondition`, `ValidationIssue`, `EnvOptions`, `SetupOptions`, `SetupPrompts`, `SetupResult`, `EnvCheckResult`, `EnvLine`, `EnvLineKind`, `Values`입니다.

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

