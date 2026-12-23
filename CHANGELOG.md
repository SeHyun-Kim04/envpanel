# 변경 기록

[English](CHANGELOG.en.md)

배포 버전별 주요 변경을 적습니다. 버전 번호는 [유의적 버전](https://semver.org/lang/ko/)을 따릅니다.

## 0.2.0 (2026-12-20)

- `locale` 옵션으로 화면 문구를 영어로 바꿀 수 있습니다. 기본은 한국어이며, 순차 질문 아래의 키 안내도 이 설정을 따릅니다. 영어 문서는 영어 출력과 영어 그림을 씁니다.
- 여러 env 파일을 읽습니다. `check`와 `setup`의 `files` 옵션, 여러 번 지정하는 `--file`, 설정의 `defaultFiles`를 추가했습니다. `setup`은 첫 파일에만 씁니다.
- 값으로 켜지는 기능 묶음(`features`), 환경별 권장(`recommendations`의 `env`), 대체 키(`alternatives`), 옛 이름(`renamedFrom`), 라이브러리 키 분류(`isLibraryKey`)를 추가했습니다.
- 점검 결과에 `files`, `fileProblems`, `features`, `legacyKeys`, `libraryKeys`를 추가했습니다. `files`나 `defaultFiles`로 읽을 때 파일 문제는 점검 실패입니다.
- `setup`이 저장한 파일과 백업이 git에서 무시되지 않으면 경고합니다.
- 코드가 읽는데 선언하지 않은 키를 찾는 `scan` 명령과 설정 `scan`을 추가했습니다. env를 다른 이름에 담거나 넘겨도 따라가며, 키 이름을 받아 읽는 함수, `ConfigService`, 스키마 검증의 키도 찾습니다.
- `check --missing`을 추가했습니다. 필수 항목 누락만 한 줄로 보여 주며 형식 오류는 실패로 치지 않습니다.
- 기존 파일을 질문 없이 그룹 순서로 정리하는 `tidy` 명령을 추가했습니다. 원본을 백업하며 `--dry-run`은 바뀔 내용만 보여 줍니다.
- 선언으로 `.env.example`을 만드는 `example` 명령을 추가했습니다. `--write`로 저장하고 `--check`로 선언과 다른지 확인합니다.
- 그룹 머리줄을 `# [그룹 이름]` 한 줄에서 구분선 사이에 제목을 둔 세 줄로 바꿨습니다. `setup`의 새 파일, `--clean`, `tidy`, `example`이 같은 형식을 쓰며, 등록하지 않은 키의 머리줄은 `# [기타] 사용자 설정`에서 `등록하지 않은 키`로 바뀌었습니다. 이전 머리줄은 `tidy`나 `setup --clean`으로 바꿀 수 있습니다.
- `cli`가 명령 이름을 검사합니다. 목록에 없으면 오류를 출력하고 종료 코드 1로 끝나므로 `env.cjs`의 명령 검사 줄이 필요 없습니다.
- `createEnvTool`이 `tidy`와 `example`을 반환하고, 패키지가 `formatMissingReport`, `missingCheckPassed`, `formatTidyReport`와 타입 `TidyOptions`, `TidyResult`를 내보냅니다.
- `EnvFile.rename`이 소문자나 밑줄로 시작하는 키 이름도 받습니다.
- MIT 라이선스를 적용했습니다. 0.1.0은 라이선스 없이(`UNLICENSED`) 배포됐습니다.
- README를 줄이고 상세 문서(GUIDE.md)를 추가했습니다. 두 문서 모두 영어 번역(README.en.md, GUIDE.en.md)이 있습니다.
- 상황별 사용 예시(examples/)를 추가했습니다. README와 예시 문서의 출력 예는 테스트가 실제 출력과 비교합니다.
- README에 배지와 편집기 화면 그림을, GUIDE에 저장 확인 화면 그림을 추가했습니다. 그림은 `pnpm screenshots`로 만듭니다.
- 취약점 신고 안내(SECURITY.md, 영문)를 추가했습니다.
- package.json에 저장소, 이슈, 키워드 정보를 추가했습니다.

## 0.1.0

- 첫 배포: 대화형 설정(`setup`), 점검(`check`), 항목 안내(`guide`), 전체 화면 편집기.
