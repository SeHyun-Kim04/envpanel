const { createEnvTool, randomSecret } = require('envpanel')

const tool = createEnvTool({
  fields: {
    // 비어 있으면 setup이 만듭니다. 기존 값은 유지합니다.
    SESSION_SECRET: { group: '보안', required: true, generate: randomSecret, description: '로그인 세션 서명 키' },
    // 바꾸면 기존 데이터를 읽지 못하는 키입니다. 기존 키 입력이 기본이고, 새 환경임을 확인해야 생성합니다.
    DATA_ENCRYPTION_KEY: {
      group: '보안',
      required: true,
      protect: true,
      generate: randomSecret,
      description: '저장된 개인정보를 암호화하는 키. 바꾸면 기존 데이터를 읽지 못합니다.',
    },
    // 이름에 SECRET이 있어 입력과 화면에서 가립니다.
    PAYMENT_SECRET_KEY: { group: '결제', required: true, source: '결제 대행사 관리자 화면의 API 키 메뉴에서 복사하세요.' },
    // 이름이 _KEY로 끝나 비밀값으로 추정되지만 공개 키라서 끕니다.
    PAYMENT_CLIENT_KEY: { group: '결제', required: true, secret: false, description: '브라우저에 노출되는 공개 키' },
  },
})

module.exports = tool

if (require.main === module) {
  const [command = 'setup', ...args] = process.argv.slice(2)
  void tool.cli(command, args)
}
