# envpanel

[English](README.en.md)

Node.js 프로젝트의 `.env`를 대화형으로 채우고(`setup`), 빠진 값과 형식 오류를 점검하고(`check`), 항목별 준비 방법을 안내하는(`guide`) 라이브러리입니다. 키 목록을 코드로 한 번 선언하면 세 명령이 같은 필수 조건, 기본값, 형식 규칙을 사용합니다.

- 기능 스위치와 실행 환경에 따라 필수 항목이 달라집니다.
- 전체 화면 편집기나 순차 질문으로 값을 채웁니다.
- 비밀값을 가리고 자동 생성하며, 기존 암호화 키를 보호합니다.
- 기존 주석과 등록하지 않은 키를 보존하고, 저장 전에 원본을 백업합니다.

## 설치

```sh
pnpm add -D envpanel
```

Node.js 22 이상이 필요합니다. 앱 코드에서 직접 호출한다면 일반 의존성으로 설치합니다.

## 빠른 시작

다음 내용을 `env.cjs`로 저장합니다.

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

module.exports = tool

if (require.main === module) {
  const [command = 'setup', ...args] = process.argv.slice(2)
  void tool.cli(command, args)
}
```

```sh
node env.cjs guide                # 항목별 안내. 파일을 읽지 않습니다
node env.cjs guide SMTP_PASSWORD  # 한 항목만 안내
node env.cjs setup                # 대화형 설정
node env.cjs check --verbose      # 누락과 형식 점검
node env.cjs check --missing      # 필수 항목 누락만 한 줄로
node env.cjs tidy                 # 그룹 순서로 정리. 원본은 백업
node env.cjs example --write      # 선언으로 .env.example 생성
```

`node env.cjs guide`의 출력입니다.

```text
환경 변수 안내. .env를 읽거나 변경하지 않습니다.

[서버]
  [생략 가능] PORT (기본값 8080)
    HTTP 포트
  [필수] SESSION_SECRET
    필수값이 비어 있으면 자동 생성합니다. 기존 값은 유지합니다.

[메일]
  [생략 가능] MAIL_ENABLED (기본값 false)
    true 또는 false
  [MAIL_ENABLED=true일 때 필수] SMTP_PASSWORD
    준비 방법: 메일 서비스의 SMTP 설정에서 앱 비밀번호를 발급하세요.
```

`package.json` 스크립트에 등록해 쓰면 편합니다. 개발 서버를 막지 않고 누락만 알리려면 `"predev": "node env.cjs check --warn"`처럼 씁니다. `module.exports`로 내보낸 설정은 다른 스크립트에서 `require('./env.cjs')`로 다시 쓸 수 있습니다.

`node env.cjs tidy`는 기존 `.env`를 선언의 그룹 순서로 다시 쓰고 값이 빈 생략 가능 항목, 주석, 폐기 키를 지웁니다. 저장 전에 원본을 백업하며 `--dry-run`은 바뀔 내용만 보여 줍니다. `node env.cjs example --write`는 선언으로 `.env.example`을 만들고, CI에서 `node env.cjs example --check`를 실행하면 예시 파일이 선언과 어긋날 때 실패합니다. 결과 예는 [GUIDE.md](GUIDE.md#정리와-예시-파일)에 있습니다.

## 주요 필드 옵션

| 옵션 | 설명 |
| --- | --- |
| `required` | 필수 조건입니다. `true`, `{ when: '스위치 키' }`, `{ env: '환경' }`을 씁니다. |
| `toggle` | true/false 기능 스위치로 만듭니다. |
| `default` | 앱이 쓰는 공개 기본값입니다. |
| `secret` | 입력과 화면에서 가립니다. 키 이름에 `SECRET`, `PASSWORD`, `TOKEN` 등이 있으면 자동으로 켜집니다. |
| `generate` | 필수값이 비어 있으면 값을 만듭니다. 예: `randomSecret` |
| `protect` | 기존 암호화 키처럼 바꾸면 안 되는 값을 지킵니다. |
| `value` | 숫자, 선택지, 기간 같은 값 형식을 정합니다. |

전체 옵션, 명령 옵션과 종료 코드, setup 동작, 파일 처리, API는 [GUIDE.md](GUIDE.md)에 있습니다.

## 알아 둘 점

- 비밀값 보관이나 동기화 서비스가 아닙니다. 값은 지정한 로컬 파일에만 기록하며 네트워크를 쓰지 않습니다.
- `check`는 파일만 읽습니다. `process.env`는 보지 않으며 파일이 없으면 실패입니다.
- `tidy`는 주석을 지웁니다. 지운 줄은 원본 백업에만 남습니다.
- 전역 실행 파일(`bin`)이 없습니다. 위 예처럼 프로젝트에 스크립트를 둡니다.
- 화면과 안내 문구는 한국어만 지원합니다.

## 기여

버그와 제안은 [GitHub 이슈](https://github.com/SeHyun-Kim04/envpanel/issues)에 남겨 주세요. PR 전에 `pnpm verify`가 통과해야 하며, 동작을 바꾸면 테스트를 추가합니다. 화면 문구는 한국어로 씁니다. 개발 명령은 [GUIDE.md](GUIDE.md)의 개발 절에 있습니다.

## 보안과 라이선스

취약점은 공개 이슈 대신 [SECURITY.md](SECURITY.md)의 절차로 알려 주세요. MIT 라이선스이며 저작권자는 MakerKSH입니다. [LICENSE](LICENSE)
