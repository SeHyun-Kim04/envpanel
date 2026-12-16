# envpanel

Node.js 22 이상에서 쓰는 `.env` 대화형 설정·점검·안내 도구입니다. 프로젝트의 키 목록을 한 번 정의하면 대화형 설정, 읽기 전용 점검, 항목별 안내에 같은 규칙이 적용됩니다. 런타임 의존성은 `@inquirer/prompts`와 `dotenv`입니다.

## 설치 및 사용하기

```sh
pnpm add envpanel
```

예를 들어 메일 발송을 켰을 때만 인증 정보가 필요한 서비스라면 다음 파일을 `env.cjs`로 저장합니다.

```js
const { createEnvTool, randomSecret } = require('envpanel')

const tool = createEnvTool({
  fields: {
    PORT: { group: '서버', default: '8080', description: 'HTTP 포트' },
    SESSION_SECRET: { group: '서버', required: true, generate: randomSecret },
    MAIL_ENABLED: { group: '메일', toggle: '메일 발송', default: 'false' },
    SMTP_PASSWORD: {
      group: '메일',
      required: { when: 'MAIL_ENABLED' },
      secret: true,
      source: '메일 서비스의 SMTP 설정에서 앱 비밀번호를 발급하세요.',
    },
  },
  validate(values) {
    if (values.PORT && !/^\d+$/.test(values.PORT)) {
      return [{ key: 'PORT', type: 'number', message: '포트 번호를 입력하세요.' }]
    }
    return []
  },
})

const [command = 'setup', ...args] = process.argv.slice(2)
if (!['setup', 'check', 'guide'].includes(command)) throw new Error('setup, check, guide 중 하나를 선택하세요.')
void tool.cli(command, args)
```

```sh
node env.cjs guide
node env.cjs guide SMTP_PASSWORD
node env.cjs setup --file .env
node env.cjs check --file .env --verbose
```

## 선언 규칙

- `required: true`는 항상 필수입니다. `required: { when: 'MAIL_ENABLED' }`는 지정한 `toggle`이 `true`일 때 필수입니다. `required: { env: 'production' }`는 선택한 `--env production`에서 필수이며, 여러 환경은 `{ env: ['staging', 'production'] }`으로 지정할 수 있습니다. 환경 조건에 지정한 값은 `environment.values`에 있어야 합니다. 그 외에는 선택 항목입니다.
- `description`에는 용도, `source`에는 준비 방법을 적습니다. `docsUrl`에 발급처나 문서 주소를 넣으면 별도 줄에 표시합니다. `default`에는 앱이 사용하는 공개 기본값이나 `env => 문자열` 함수를 넣습니다. 선택 항목은 사용자가 고른 경우에만 기록하므로 앱도 기본값을 처리해야 합니다.
- 환경 조건 필수값은 `validate`에서만 검사하지 말고 `required: { env: ... }`로 선언하세요. 같은 판정을 setup, check, guide에 적용해 해당 환경의 누락값을 모두 필수로 표시하고 설정합니다.
- `generate`는 비어 있는 필수값을 만드는 함수입니다. `randomSecret`은 32바이트 난수를 Base64URL로 인코딩합니다. 생성값은 숨기며 일반 생성 항목의 기존 값은 입력 방법을 선택한 경우에만 교체할 수 있습니다. 이미 발급된 외부 자격 증명에는 `secret: true`를 사용하세요.
- 데이터 암호화 키처럼 재발급 때 기존 데이터를 읽지 못하게 될 수 있는 값에는 `protect: true`를 지정하세요. 비어 있을 때는 먼저 기존 키를 직접 입력받고, 기존 값은 자동 생성이나 추가 설정에서 교체하지 않습니다. 입력을 비워 둔 경우 기본 거절 확인창에서 새 환경임을 직접 확인해야 생성합니다. 기존 보호 키나 직접 입력한 보호 키가 유효하지 않으면 반복해서 다시 묻지 않고 setup을 중단합니다. 보호 키도 기본적으로 비밀값으로 숨깁니다.
- `environment: { key: 'APP_ENV', values: ['local', 'production'] }`처럼 `fields`에 있는 환경 키를 지정하면 `--env`로 검사 환경을 선택할 수 있습니다. 생략 시 목록의 첫 환경을 사용하며 새 파일에 해당 환경을 기록합니다.
- `recommendations: [{ when: 'MAIL_ENABLED', keys: ['FROM_NAME'], purpose: '발신자 이름 표시' }]`는 기동을 막지 않는 누락 항목을 안내합니다. 참조하는 모든 키는 `fields`에 선언해야 합니다.
- `validate(values)`는 형식 오류 목록을, `warnings(values)`는 주의 문구 목록을 반환합니다. 오류와 안내 문구에는 실제 비밀번호나 키를 넣지 마세요. `isRetired(key)`로 폐기할 키를 지정할 수 있습니다.

## 프로그램에서 호출하기

`tool.guide({ env, key })`는 안내 문장 배열을 반환합니다. `key`를 생략하면 전체 항목을 보여 줍니다. `tool.check({ rootDir, file, env })`는 파일을 읽고 누락 항목과 형식 오류를 반환합니다. `envCheckPassed(result)`로 통과 여부를, `formatCheckReport(result, true)`로 상세 보고서를 얻습니다. `await tool.setup({ rootDir, file, env })`는 저장 여부, 백업 경로, 점검 결과를 반환합니다. 모든 옵션은 생략할 수 있으며 기본 대상은 현재 디렉터리의 `.env`입니다.

기본 설정은 기존 주석과 미등록 키를 보존합니다. `setup --clean`은 주석과 폐기 키를 백업에만 남깁니다. 새 파일과 원본 백업의 권한은 `0600`이며 기존 파일의 권한과 소유자는 유지합니다. `check --warn`은 점검 실패를 경고로만 처리합니다. `setup`과 `check` 모두 `--guide`를 붙이면 대상 파일에 접근하지 않습니다.

## 전체 화면 편집기

터미널이 80×24 이상이면 `setup`은 기능 목록, 현재 그룹의 키, 도움말을 한 화면에 보여 줍니다. 위쪽에는 필수 항목, 오류, 변경 수가 표시됩니다. 편집 중인 값은 메모리에만 반영되고 `Ctrl+S`로 저장을 확인합니다. `Esc`는 종료 확인을 열고, `Ctrl+C`, `Ctrl+Q`, `F10`은 종료 동작을 실행합니다. 저장하지 않은 변경을 버리고 종료할 수 있습니다.

- 위/아래로 항목을 이동하고 좌/우 또는 Tab으로 기능 목록과 키 목록을 오갑니다. PageUp/PageDown은 그룹을 바꿉니다.
- Enter로 값을 편집하고 Space로 스위치를 바꿉니다. Delete는 값을 비웁니다. 선택형 값은 목록에서 고릅니다.
- Ctrl+G는 생성 키를 만들고, Ctrl+N은 다음 필수 빈칸이나 형식 오류로 이동합니다. F1은 전체 단축키를 보여 줍니다.
- 비밀값은 화면과 편집 중 모두 가려집니다. 보호 키는 기존 값이 있으면 바꿀 수 없습니다.
- `mode: 'auto'`는 80×24 이상 TTY에서 편집기를 열고, 작은 창이나 비 TTY에서는 순차 질문으로 진행합니다. `mode: 'prompts'` 또는 `setup --plain`은 순차 질문을 선택합니다. `mode: 'editor'`는 TTY를 요구하며, 창이 작아도 편집기를 열어 크기 안내를 표시합니다. 비밀값은 기존 값이 있어도 입력 버퍼를 비워 시작하고 Enter로 확정하면 기존 값을 유지합니다.
- 마우스는 쓰지 않습니다. 터미널의 글자 선택과 복사는 그대로 됩니다.

`EnvField.value`는 다음 템플릿을 지정합니다. 생략하면 자유 입력이며 `toggle`은 boolean 스위치입니다.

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

`title`은 화면 제목입니다. `valueFromJoi(description)`는 Joi의 `describe()` 결과 JSON에서 boolean, 고정 선택지, 숫자 규칙, 기본값을 읽습니다. SDK는 Joi 패키지를 직접 불러오지 않습니다. 단위는 `unit`으로 지정하고, 기간 템플릿은 값 형식을 점검하고 사람이 읽는 시간도 보여 줍니다.

## 개발

이 폴더만 떼어 내도 타입 검사, 테스트, 빌드가 됩니다.

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

`pnpm build`는 `dist`에 JavaScript와 타입 선언을 만듭니다. 테스트는 `test/`에 있고 가짜 터미널 스트림으로 편집기를 끝까지 돌립니다. `test/package.spec.ts`는 소스가 package.json에 선언하지 않은 패키지나 폴더 밖 파일을 불러오면 실패합니다.
