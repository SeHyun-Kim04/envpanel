# 변경 기록

배포 버전별 주요 변경을 적습니다. 버전 번호는 유의적 버전(Semantic Versioning)을 따릅니다.

## 미출시

- 여러 env 파일을 읽습니다. `check`와 `setup`의 `files` 옵션, 여러 번 지정하는 `--file`, 설정의 `defaultFiles`를 추가했습니다. `setup`은 첫 파일에만 씁니다.
- 값으로 켜지는 기능 묶음(`features`), 환경별 권장(`recommendations`의 `env`), 대체 키(`alternatives`), 옛 이름(`renamedFrom`), 라이브러리 키 분류(`isLibraryKey`)를 추가했습니다.
- 점검 결과에 `files`, `fileProblems`, `features`, `legacyKeys`, `libraryKeys`를 추가했습니다. `files`나 `defaultFiles`로 읽을 때 파일 문제는 점검 실패입니다.
- `setup`이 저장한 파일과 백업이 git에서 무시되지 않으면 경고합니다.
- `EnvFile.rename`이 소문자나 밑줄로 시작하는 키 이름도 받습니다.
- MIT 라이선스를 적용했습니다. 0.1.0은 라이선스 없이(UNLICENSED) 배포됐습니다.
- README를 줄이고 상세 문서(GUIDE.md)를 추가했습니다. 두 문서 모두 영어 번역(README.en.md, GUIDE.en.md)이 있습니다.
- 취약점 신고 안내(SECURITY.md)를 추가했습니다.
- package.json에 저장소, 이슈, 키워드 정보를 추가했습니다.

## 0.1.0

- 첫 배포: 대화형 설정(setup), 점검(check), 항목 안내(guide), 전체 화면 편집기.
