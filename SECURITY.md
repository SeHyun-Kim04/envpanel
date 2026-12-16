# 보안 정책

[English](#security-policy)

## 지원 버전

보안 수정은 가장 최근에 배포한 버전에만 합니다.

## 취약점 신고

취약점은 공개 이슈에 올리지 마세요. GitHub 저장소의 Security 탭에서 비공개로 신고해 주세요.

https://github.com/SeHyun-Kim04/envpanel/security/advisories/new

신고에는 영향을 받는 버전, 재현 절차, 예상되는 영향을 적어 주세요. 실제 비밀번호, 토큰, 키는 넣지 말고 가짜 값으로 재현해 주세요.

다음과 같은 문제가 신고 대상입니다.

- 비밀값이 터미널 출력, 오류 문구, 백업 파일에 노출됨
- 만들거나 백업한 파일의 권한이 의도보다 넓어짐
- 확인 없이 파일을 덮어써 기존 값을 잃음

## Security Policy

### Supported versions

Security fixes are made only for the latest published version.

### Reporting a vulnerability

Do not open a public issue for a vulnerability. Report it privately from the Security tab of the GitHub repository:

https://github.com/SeHyun-Kim04/envpanel/security/advisories/new

Include the affected version, steps to reproduce and the expected impact. Use fake values instead of real passwords, tokens or keys.

Examples of issues in scope:

- Secret values exposed in terminal output, error messages or backup files
- Created or backed-up files with wider permissions than intended
- Files overwritten without confirmation, losing existing values
